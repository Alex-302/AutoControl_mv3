/**
 * AutoControl MV3 Service Worker — BRAIN
 *
 * In MV3 the extension must work WITHOUT the options page being open, so the
 * legacy core engine (config chain, window enumeration, z[750] trigger
 * execution) runs INSIDE this service worker. The core scripts are imported
 * via importScripts() after a small DOM shim (sw_prelude.js).
 *
 * Key responsibilities:
 * 1. Connect to native .exe component (riched.autocontrol)
 * 2. Run the handshake (10→20→67) and the in-SW config chain (→ type 60/21)
 * 3. Execute triggers (z[750]) directly in this worker
 * 4. Forward native messages to the settings page for UI-only updates
 * 5. Keep connection alive with retry logic + self-waker
 */
(() => {
  'use strict';

  // ======== LOGGING ========
  // §N references in comments point to Docs/FEATURES-MV3.md (feature status
  // & port gaps).
  /**
   * MV2-like silent console: SW diagnostics OFF by default (MV2 wrote
   * NOTHING to the console), enabled via Options → Advanced Options →
   * "Log service worker" (advOpts.logSw), live via storage.onChanged;
   * console.error stays. The patch runs BEFORE importScripts, so sw_prelude
   * + bundle logs are covered too. Startup output is buffered until the
   * async advOpts read resolves, then flushed (or discarded) and the final
   * sink is installed — with the flag off, NOT A SINGLE startup line appears.
   */
  const __acOrigConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    debug: console.debug.bind(console)
  };
  let AC_LOG_SW = false;       // MV2-like silence default; corrected by the read below
  let __acLogBuf = [];         // captured startup output (until the flag is known)
  let __acLogApplied = false;  // storage read resolved → flush + final sinks
  function __acEmitLog(m, args) { try { __acOrigConsole[m].apply(console, args); } catch (e) {} }
  /**
   * Apply the current AC_LOG_SW flag to the console methods and flush the
   * buffered startup output (runs after the async advOpts read resolves).
   */
  function __acApplyLogging() {
    if (!__acLogApplied) return; // still buffering
    const on = AC_LOG_SW;
    for (const m of ['log', 'info', 'warn', 'debug']) {
      try { console[m] = on ? __acOrigConsole[m] : function(){}; } catch (e) {}
    }
    if (__acLogBuf) {
      const buf = __acLogBuf; __acLogBuf = null;
      if (on) for (const [m, args] of buf) __acEmitLog(m, args);
    }
  }
  // Buffer-mode patch — runs BEFORE importScripts, so sw_prelude + bundle
  // init logs are captured too.
  for (const m of ['log', 'info', 'warn', 'debug']) {
    try {
      console[m] = function () {
        try { __acLogBuf.push([m, Array.prototype.slice.call(arguments)]); if (__acLogBuf.length > 400) __acLogBuf.shift(); } catch (e) {}
      };
    } catch (e) {}
  }

  // ======== PAGE-SCRIPTING OPTION (advOpts.noJsApi) ========
  // AC-MV3 (2026-12-31): Options → Advanced Options → "Disable page scripting
  // (JS API)". When ON the extension puts no code of its own into web pages:
  // the content-script file still runs, but installs nothing — no userScripts
  // execution (execUserFunc), no MAIN-world injection (execMainWorld /
  // runInPageCtx, including the USER_SCRIPT runInPageCtx channel), no
  // chrome.tabs.executeScript/insertCSS from the page shim, and file42.js
  // installs no bridge at all. Every worker-side injection entry point asks
  // __acJsApiGate() FIRST and answers "JS API disabled by option". The switch
  // NEVER reloads a tab, so it is documented as applying to pages AFTER they
  // are reloaded (an already-injected page keeps its bridge).
  // The flag is cached by the SAME read as advOpts.logSw below (one storage
  // read, one 500 ms safety net) and kept live through storage.onChanged,
  // exactly like AC_LOG_SW. Until that read resolves no injection path may run
  // page code: such calls are QUEUED and replayed (deferred, never dropped) —
  // the same trick __acLogBuf/__acLogApplied use for the console.
  let AC_NOJS_API = false;         // cached advOpts.noJsApi (shipped default: OFF)
  let __acNoJsApiApplied = false;  // the read resolved → the gate is decided
  let __acJsApiBuf = [];           // injection calls captured until it does
  const AC_NOJS_API_ERR = "JS API disabled by option";                 // answer to the caller
  const AC_NOJS_API_MARK = "[AC-MV3] JS API disabled by option — refused "; // + path name, ONE line per refusal
  const __AC_JSAPI_BUF_MAX = 200;  // a never-resolving read must not grow forever

  /**
   * Publish the cached option and release everything captured before the
   * storage read resolved. THE ONLY writer of AC_NOJS_API / self.__acNoJsApi.
   * @param {boolean} on — value of advOpts.noJsApi
   */
  function __acSetNoJsApi(on) {
    AC_NOJS_API = !!on;
    __acNoJsApiApplied = true;
    // Worker global: sw_core_bundle.js runs in this same global scope
    // (importScripts), so the bundle side of the option reads it from here.
    try { self.__acNoJsApi = AC_NOJS_API; } catch (e) {}
    __acFlushJsApiGate();
  }

  /** Replay every injection call captured while the flag was unknown. */
  function __acFlushJsApiGate() {
    if (!__acNoJsApiApplied || !__acJsApiBuf.length) return;
    const buf = __acJsApiBuf.splice(0, __acJsApiBuf.length);
    for (const job of buf) { try { job(); } catch (e) {} }
  }

  /**
   * THE gate in front of every worker path that runs code in a web page.
   * @param {string} path — entry-point name, appended to the refusal marker
   * @param {function} defer — re-runs the entry point once the flag is known
   *   (the 500 ms safety net guarantees this happens even if storage hangs)
   * @param {function} refuse — answers the caller with AC_NOJS_API_ERR
   * @returns {boolean} true → the caller must NOT proceed (deferred or refused)
   */
  function __acJsApiGate(path, defer, refuse) {
    if (!__acNoJsApiApplied) {
      if (__acJsApiBuf.length < __AC_JSAPI_BUF_MAX) { __acJsApiBuf.push(defer); return true; }
      // Queue full (a page flooding the SW while storage is stuck): answer it,
      // do not leave the caller until its own timeout. Still no page code.
      try { console.warn(AC_NOJS_API_MARK + path); } catch (e) {}
      try { refuse(); } catch (e) {}
      return true;
    }
    if (AC_NOJS_API) {
      // ONE marker line per refusal. console.warn is silent unless
      // advOpts.logSw is on — same convention as every other [AC-MV3] line.
      try { console.warn(AC_NOJS_API_MARK + path); } catch (e) {}
      try { refuse(); } catch (e) {}
      return true;
    }
    return false;
  }

  /**
   * Read-only view of the gate for HOT paths (chrome.tabs.executeScript /
   * insertCSS — every trigger action and the hover-probe injection go through
   * them). true means: the option is ALREADY READ and OFF, i.e. nothing can be
   * refused, so an entry point may do its work immediately and skip the
   * __acIsOwnExtensionTab lookup — no chrome.tabs.get round trip, no guard
   * timer on the shipped default path. AC_NOJS_API itself stays private to
   * this block (the ONLY writer is __acSetNoJsApi).
   * @returns {boolean} true = the flag is known and page scripting is allowed
   */
  function __acJsApiKnownOff() {
    return __acNoJsApiApplied && !AC_NOJS_API;
  }

  /**
   * AC-MV3 (2026-12-31): does `tabId` show THIS extension's own page (the
   * file71.html popup, _Fo)? The URL is read by the WORKER through
   * chrome.tabs.get — never taken from the message — so a web page cannot
   * claim to be the popup: it can put any url it likes in the message, it
   * cannot make tabs.get lie. Compares against chrome.runtime.id, so another
   * extension's page is not exempt either.
   * CALLED ONLY when the answer can matter: the two page-shim cases ask it
   * when the option is ON (an own-origin target is still injectable) or while
   * the storage read is pending; with the flag known and OFF they take the
   * __acJsApiKnownOff() fast path and never reach this function.
   * @param {number} tabId
   * @param {function(boolean)} cb — true = an own-extension document (exempt)
   */
  function __acIsOwnExtensionTab(tabId, cb) {
    let prefix = '';
    try { prefix = 'chrome-extension://' + chrome.runtime.id + '/'; } catch (e) {}
    let done = false;
    const fin = (v) => { if (done) return; done = true; cb(v); };
    if (!prefix || typeof tabId !== 'number') { fin(false); return; }
    try {
      chrome.tabs.get(tabId, (tab) => {
        try { void chrome.runtime.lastError; } catch (e) {}   // no such tab → not our popup
        fin(!!(tab && typeof tab.url === 'string' && tab.url.indexOf(prefix) === 0));
      });
    } catch (e) { fin(false); }
    setTimeout(() => fin(false), 2000); // a callback that never arrives must not hang the request
  }

  // AC-MV3 FIX (2026-12-31): publish the three read-only accessors of the gate
  // block on the shared worker global, so the sw_prelude injection helpers
  // (__acExecScriptFile / __acInjectCode / the chrome.tabs.insertCSS shim) decide
  // through THIS gate too. They call chrome.scripting.executeScript / insertCSS
  // directly and were measured (2026-12-31, Test/ac_asifunfixed_test.js arm W) to
  // be the page-injection paths the option could not see: with the option ON a
  // web page still received file43.js through file70 _wj → chrome.tabs.
  // executeScript → __acExecScriptFile, and no refusal marker was printed. The
  // published value is a function reference only — the cached flag itself stays
  // private to this block (its ONLY writer remains __acSetNoJsApi). Same channel
  // the site bridge already uses (self.__acNoJsApi). Runtime lookups only: this
  // runs once at boot, BEFORE the importScripts below loads the bundle that
  // defines the helpers, so no caller can run before the accessors exist.
  try {
    self.__acJsApiKnownOff = __acJsApiKnownOff;
    self.__acIsOwnExtensionTab = __acIsOwnExtensionTab;
    self.__acJsApiGate = __acJsApiGate;
  } catch (e) {}

  try {
    chrome.storage.local.get("advOpts", r => {
      AC_LOG_SW = !!(r && r.advOpts && r.advOpts.logSw);
      __acLogApplied = true;
      __acApplyLogging();
      // AC-MV3 (2026-12-31): the same read caches the page-scripting option —
      // one read serves both flags, so the gate opens as early as possible.
      __acSetNoJsApi(!!(r && r.advOpts && r.advOpts.noJsApi));
    });
  } catch (e) { __acLogApplied = true; __acApplyLogging(); __acSetNoJsApi(false); }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.advOpts) {
        AC_LOG_SW = !!((changes.advOpts.newValue || {}).logSw);
        __acApplyLogging();
        // Live, without a reload: the flag decides NEW injections only, so no
        // tab is touched here (see the "applies after reload" note above).
        __acSetNoJsApi(!!((changes.advOpts.newValue || {}).noJsApi));
      }
    });
  } catch(e) {}
  // Safety net: if the read never resolves, stop buffering (keeps current flag)
  // and release the queued injection calls (AC_NOJS_API keeps its default OFF,
  // so a hung storage read behaves exactly like the option being off).
  setTimeout(() => { if (!__acLogApplied) { __acLogApplied = true; __acApplyLogging(); } __acSetNoJsApi(AC_NOJS_API); }, 500);

  // AC-MV3 DIAG (2026-08-05): SW session start — distinguishes a fresh SW
  // instance from a long-lived one in the [AC-SW] state log (degradation
  // across script runs correlates with SW restarts).
  const __acSwStart = Date.now();
  let __acLastHeal = 0;

  // AC-MV3 DIAG (2026-08-05): SW state snapshot, attached to EVERY
  // execUserFunc response so the PAGE console shows it (no SW console
  // needed): up=SW session age (s, resets on SW restart), conn/hs=native
  // connection+handshake, if=_if.binSwtch present (config chain ran),
  // ek=trigger map size.
  /**
   * SW session state snapshot, attached to every execUserFunc response so the
   * page console can diagnose without the SW console.
   * @returns {{up:number, conn:boolean, hs:boolean, if:string, ek:number}}
   *   up=SW age (s), conn/hs=native connection+handshake, if=binSwtch present,
   *   ek=trigger map size.
   */
  function __acStateDump() {
    let ifOk = false, ek = 0;
    try { ifOk = !!(typeof _if === 'object' && _if && _if.binSwtch); } catch(e) {}
    try { ek = _ek ? Object.keys(_ek).length : 0; } catch(e) {}
    return { up: Math.round((Date.now() - __acSwStart) / 1000), conn: !!connected, hs: !!handshakeDone, if: ifOk ? 'ok' : 'EMPTY', ek };
  }

  // ======== RIGHT-CLICK FIX (v6+v7) ========
  // RCM/LCM bug on Chrome 150: the gesture preset compiles block:true under
  // keys 2 and 1026 → the native swallowed the right-button-up → the next
  // left click was read as a rocker combo (globally blocked until a manual
  // right click). v6 softens those blocks (stripRightButtonBlocks below),
  // v7 sends a synthetic Esc after a gesture (scheduleGestureEsc) to close
  // the stray context menu. Full chronology: Docs/archive/RIGHT-CLICK-ISSUE.md.
  //
  // AC-MV3 FIX (2026-08-30): v6 softened BOTH keys 2 and 1026 — that KILLED
  // mouse gestures: block:true on key 2 (right-button DOWN) is what makes the
  // native INTERCEPT the right button and start gesture recognition; with
  // block:false no gesture ever begins (user 2026-08-30: a freshly defined
  // simple gesture stopped working entirely; config dump showed
  // 2→{type:4,state:true,block:false} after stripping). The RCM/LCM bug is
  // caused by the swallowed right-button-UP (1026), not the DOWN — soften
  // ONLY 1026 and leave key 2's block intact.
  const STRIP_RBTN_BLOCK = true; // ← flip to false to send the original config

  // Softens right-button block entries in a type 60 payload (v6, updated
  // 2026-08-30): key 1026 (right-button-up) carries the gesture preset's
  // block entries — while the gesture is in state S and the action in D, the
  // native swallows the right-button-up. Softening ONLY the UP key lets the
  // release reach the native's state machine (fixing the RCM/LCM stick)
  // WITHOUT disabling gesture start (key 2 DOWN keeps its block so the
  // native still intercepts the right button). Details:
  // Docs/archive/RIGHT-CLICK-ISSUE.md.
  //
  // AC-MV3 FIX (2026-08-30, issue #1): the strip used to soften EVERY
  // block:true under key 1026 — including the USER's own right-click
  // override entries (block mode "up"): a RMB trigger compiles
  //   1026→{type:0, block:true, preconds:[{type:8(actionDone),value:1,actIdx}]}
  // which is what makes the native swallow the RMB release and keeps the
  // context menu closed (MV2 behavior). Softening it let the context menu
  // open after every right-click override ("right click menu override not
  // working"). The strip now softens ONLY the gesture-preset entries —
  // recognizable by their mouseGestState precond (type 11, the native
  // gesture state machine) — and leaves the user's actionDone-gated block
  // entries intact.
  /**
   * Soften the gesture-preset right-button-UP block entries (v6, RCM/LCM
   * fix; key 2 DOWN is deliberately left intact — its block:true is what
   * starts gesture recognition). Only entries gated on the native gesture
   * state machine (mouseGestState precond, type 11) are softened — those
   * are the ones that make the native swallow the RCM-up and stick its
   * pressed-button state. The user's own block:up entries (actionDone-
   * gated type:0, the right-click override) are PRESERVED so the context
   * menu stays suppressed after a right-click action (issue #1).
   * @param {object} payload — type-60 config payload
   * @returns {object} payload with softened gesture blocks (or the original unchanged)
   */
  function stripRightButtonBlocks(payload) {
    if (!payload || typeof payload !== 'object' || !payload.map || !payload.list) return payload;
    const RBTN_KEY_OFFSET = 22025; // mapKey = keyId + 22025 (native trigger id base)
    const RCM_UP_KEY = 1026;       // right-button-up eventId (2 | _mk)
    const PRECOND_MOUSE_GEST_STATE = 11; // {type:11,value:83('S')} — gesture-state gate (gesture-preset marker)
    let softened = 0;
    const newMap = {};
    const newList = payload.list.slice();
    for (const k of Object.keys(payload.map)) {
      const keyId = Number(k) - RBTN_KEY_OFFSET;
      if (keyId !== RCM_UP_KEY) { newMap[k] = payload.map[k]; continue; }
      const idxs = [];
      for (const idx of payload.map[k]) {
        const entry = newList[idx];
        const isGestureBlock = entry && entry.block &&
          Array.isArray(entry.preconds) &&
          entry.preconds.some(p => p && p.type === PRECOND_MOUSE_GEST_STATE);
        if (isGestureBlock) {
          // Keep the entry (gesture end entries are REQUIRED for the user's
          // gesture trigger to work), but drop the pass-through block so the
          // native's button-state machine sees the right-button release.
          newList[idx] = Object.assign({}, entry, { block: false });
          softened++;
        }
        idxs.push(idx);
      }
      if (idxs.length) newMap[k] = idxs; // key may now be empty → omit entirely
    }
    if (softened) {
      console.log("[AC-MV3] STRIP_RBTN_BLOCK: softened", softened, "gesture block entries (key 1026; user block:up entries preserved)");
      return Object.assign({}, payload, { map: newMap, list: newList });
    }
    return payload;
  }

  // ======== POST-GESTURE ESC TAP (v7, closes the stray context menu) ========
  // v6 (soften key 1026's block:true) fixed the left-click stick, BUT the right-button-up now
  // passes through to Chrome → a context menu pops open after every gesture.
  // v7 closes it automatically: shortly after a GESTURE fires (type 750), send
  // a synthetic Esc tap via type 300 (_Dt, SendInput):
  //    payload = [ 27, 1051 ]   (Esc down, Esc up; VK_ESCAPE=27, _mk=1024)
  // The native runs SendInput → Chrome receives VK_ESCAPE → the stray context
  // menu closes. Harmless if no menu is open.
  //
  // GESTURE DETECTION: we must NOT fire Esc after every trigger (hotkeys etc.)
  // — that would close user dialogs. Two signals identify a gesture:
  //   1. type 750 with `mouseGest` (native's own gesture marker), OR
  //   2. a type 760 (raw gesture action stream) seen within GESTURE_WINDOW_MS
  //      before the 750 — type 760 only flows while a gesture is being
  //      recognized, so it is a reliable gesture fingerprint.
  //
  // v5 (RCM+Esc synth) is REPLACED: a synthetic RCM click would land INSIDE
  // the just-opened context menu and activate a menu item — bad. Esc only.
  const RBTN_ESC_ENABLE = true;     // flip false to disable v7
  const RBTN_ESC_DELAY_MS = 20;   // delay after gesture fire (menu opens ~instantly; 20ms is safe)
  const GESTURE_WINDOW_MS = 2000;  // a 750 preceded by 760 within this window counts as a gesture
  let lastRaw760Time = 0;          // ts of the most recent type 760 (gesture stream)
  let escTimer = null;

  // ============ AC-CAPTURE heal (type 40 watchdog, 2026-08-09) ============
  // While ANY capture mode (type 40) is ON, the native streams raw 760s and
  // SUPPRESSES all 750 triggers — a lost/raced OFF leaves it stuck (gestures,
  // hotkeys and RMB die). Staged heal: 0→1 re-send type 40 false twice (the
  // two modes are tracked separately); 1→2 port drop → fresh engine; 2→3 SW
  // reload. Fast page-gone release when the last settings page closes while
  // armed. RECORDING GATE: never heal while the page armed capture (human
  // typing in the combo editor looks exactly like a flood). ROOT CAUSE of
  // "OFF never worked": postMsg coalesced `false || {}` → the OFF reached
  // the native as {} — fixed in postMsg (falsy-preserving).
  // Details: Docs/NATIVE_PROTOCOL.md §4.
  let __acCaptureT = 0;            // ts of the last type-40 sent (any source)
  let __acCaptureOn = false;       // last type-40 payload was truthy (capture armed — a recording may be in progress)
  let __acRaw760 = 0;              // consecutive 760s since the last 750 / type 40 / heal
  let __acRaw760Start = 0;         // ts of the first 760 in the current streak
  let __acCaptureStage = 0;        // 0=idle 1=OFF sent 2=reconnect issued 3=SW reload issued
  let __acCaptureHealAt = 0;       // next escalation time (stage 1/2)
  let __acExtPagesOpen = 0;        // open chrome-extension:// tabs (settings page)
  const AC_CAPTURE_HEAL_EVENTS = 10;       // page-open: ≥10 raw events in a streak (wheel spam is 30+/s)
  const AC_CAPTURE_HEAL_STREAK = 8000;     // page-open: streak older than this = stuck (deliberate recordings are denser or shorter)
  const AC_CAPTURE_HEAL_GRACE = 15000;     // page-open: no toggle for this long = nobody recording
  const AC_CAPTURE_HEAL_EVENTS_NOPAGE = 6; // page-closed: nobody can record without the settings page
  const AC_CAPTURE_HEAL_STREAK_NOPAGE = 3000;
  const AC_CAPTURE_HEAL_GRACE_NOPAGE = 3000;
  // Stale-armed release threshold (2026-08-30): an armed capture with NO 750
  // for this long is treated as a dead editor/test session and released.
  // 60s was too aggressive — the gesture tester (file30) re-arms ONLY on a
  // window focus event, so a >60s pause mid-testing released the capture and
  // the next draw was NOT recorded (user 2026-08-30 D-15: "line draws but
  // the gesture is not recorded" — first draw fine, after a pause nothing).
  // 5 min keeps the heal for genuinely stuck sessions (the user's original
  // stuck-capture episodes lasted hours) without cutting a thinking pause.
  const AC_CAPTURE_STALE_ARMED_MS = 300000;
  /**
   * Release a stuck native capture mode: send type 40 false twice (the two
   * capture modes — event / gesture — are tracked separately) and arm the
   * next escalation stage.
   * @param {string} reason — log reason
   * @param {number} [stage] — stage to set after the release (default 1)
   */
  function __acCaptureRelease(reason, stage) {
    try {
      console.warn(`[AC-CAPTURE] ${reason} — sending type 40 OFF (stage ${stage || 1})`);
      postMsg(40, false);
      // The native tracks the two capture modes (event / gesture) separately
      // (NATIVE_PROTOCOL.md §4: "Both modes can be active simultaneously") —
      // send false twice so both are cleared even if false only clears one.
      setTimeout(() => { try { postMsg(40, false); } catch(e) {} }, 60);
    } catch(e) {}
    __acCaptureOn = false;
    __acRaw760 = 0;
    __acRaw760Start = 0;
    __acCaptureStage = stage || 1;
    __acCaptureHealAt = Date.now() + 8000;
  }
  /**
   * Count open extension pages; if the LAST settings page closes while
   * capture is armed, release capture immediately (nobody can finish a
   * recording without the editor UI).
   */
  function __acCheckExtPages() {
    try {
      chrome.tabs.query({ url: [`chrome-extension://${chrome.runtime.id}/*`] }, tabs => {
        __acExtPagesOpen = (tabs || []).length;
        if (__acExtPagesOpen === 0 && __acCaptureOn && __acCaptureStage === 0) {
          __acCaptureRelease("last settings page closed while capture armed", 1);
        }
      });
    } catch(e) {}
  }

  /**
   * v7 RCM fix: shortly after a gesture fires, send a synthetic Esc tap
   * (type 300, [27, 1051]) to close the stray context menu opened by the
   * now-passing right-button-up.
   */
  function scheduleGestureEsc() {
    if (!RBTN_ESC_ENABLE) return;
    if (escTimer) clearTimeout(escTimer);
    escTimer = setTimeout(() => {
      escTimer = null;
      const ESC_DOWN = 27;    // 27 | _Lo(0)
      const ESC_UP   = 1051;  // 27 | _mk(1024)
      const payload = [ESC_DOWN, ESC_UP];
      try {
        // _Dt = 300 (SendInput), defined in the bundle's global lexical env.
        postMsg(_Dt, payload);
        console.warn("[AC-MV3] RBTN-ESC: sent synth [Esc-down,Esc-up]", JSON.stringify(payload));
      } catch(e) {
        console.warn("[AC-MV3] RBTN-ESC failed:", e.message);
      }
    }, RBTN_ESC_DELAY_MS);
  }

  // Timestamp of type 21 (startup) — used to measure when the trigger pipeline
  // becomes live (first type 750). "Hotkeys don't work right after startup"
  // usually means the first press happened inside this window.
  let startupSentTime = 0;
  let first750Time = 0;

  // ======== CORE ENGINE (SW-BRAIN) ========
  // All core scripts are bundled into ONE file and imported with a single
  // importScripts call. This is REQUIRED: Chrome does not share top-level
  // let/const/class declarations between SEPARATE importScripts calls (only
  // var/function declarations survive on the global object), which would
  // break the core engine (_we/_cg/_Yk/_Tj/_Ti/... are all const/let).
  // A single script evaluation gives the same semantics as main.html's
  // <script> tags (shared global lexical environment).
  //
  // Regenerate sw_core_bundle.js after editing any core file:
  //   $f=@('sw_prelude.js','file67.js','file91.js','file10.js','file32.js','file17.js','file13.js','file34_mv3.js','file56.js','file57.js','file74.js','file47.js','file73.js','file70.js','file25.js','file8.js','file95.js','file15.js','file48.js','file77.js','file37.js','file3.js','file24.js','file18.js','file41.js','file45.js','file50.js','file52.js','file59.js','file89.js','file93.js','file62_mv3.js','mv3_native_shim.js','file26.js','file49.js'); $o=foreach($x in $f){";`n/* ===== $x ===== */`n"+(Get-Content -Raw $x)}; [IO.File]::WriteAllText("$PWD\sw_core_bundle.js",$o,(New-Object System.Text.UTF8Encoding $false))
  // NOTE: file77.js MUST stay right after file48.js (its _Yh/userAPI needs
  // file48's top-level let; _Yh is a TDZ top-level let of file48). file26.js
  // (menu renderer) + file49.js (saveUrl) come LAST — they use _cu/_Lk from
  // mv3_native_shim.js. Deliberately NOT bundled (page/content script only):
  // file2/file30/file36/file75/file78*/file87/file0/file12 (UI),
  // file42/file43 (injected into tabs), file23.html (eval sandbox),
  // file53.js (playAudio — needs speechSynthesis), file77.js (userAPI page bridge).
  try {
    importScripts("sw_core_bundle.js");
    console.log("[AC-MV3] ✓ Core bundle loaded");
  } catch(e) {
    console.error("[AC-MV3] ✗ Core bundle load failed:", e.message);
  }

  // AC-MV3 FIX (2026-08-02, round 10): ACtl.switchState crashes with
  // "_if.binSwtch is not iterable" when the user has no binary switches —
  // _if = customEntities (set by _6s) and binSwtch key is absent → for..of
  // over undefined. Guarantee a default [] at the _Qj conversion point
  // (single choke point for all storage loads; _if/switchState read it).
  // Round 18 (2026-08-04) CRITICAL REGRESSION FIX: the round-17 "post-
  // conversion guard" fabricated `customEntities = {}` into ANY storage-read
  // result. _Mi() (batched write used by ACtl.var/pubVar/switchState saves)
  // writes the WHOLE read object back via _bd(), so an invented empty
  // customEntities WIPED all saved scripts/triggers/gestures from storage —
  // symptom: "script disappeared from settings after refresh" (runScript
  // returned OK instantly, _zs() → ""). Now: fill binSwtch ONLY inside an
  // already-present customEntities, never fabricate the key itself.
  if (typeof _Qj === 'function') {
    const __acOrigQj = _Qj;
    _Qj = function(a) {
      const r = __acOrigQj(a);
      try {
        if (r && r.customEntities && !r.customEntities.binSwtch) {
          r.customEntities.binSwtch = [];
        }
      } catch(e) {}
      return r;
    };
  }

  // AC-MV3 FIX (2026-08-29, site bridge): MV2 re-injected the webSettgs
  // bridge into ALREADY-OPEN site tabs after the config load
  // (`_zg({url:"*://www.autocontrol.app/*"})(c=>c.forEach(d=>_Zr(d.id)))`
  // in file62.js). The MV3 port (file62_mv3.js) lost that block — a tab
  // opened BEFORE the SW started (or before an extension reload) never
  // fires tabs.onUpdated "complete" again → Import/View stayed dead on
  // open pages even though the hostname gate matched. Re-inject at SW
  // start for both site hosts (mirror pages under /AutoControl_mv3/).
  // _Zr is a bundle global (top-level function declaration) — free
  // variable access from sw.js, same pattern as _Qj above.
  function __acReinjectSiteBridge() {
    if (typeof _Zr !== 'function') { console.error('[AC-SITE] reinject: _Zr not found'); return; }
    try {
      // file:// is NOT bridged (MV2 never supported it; needs the "Allow
      // access to file URLs" toggle to inject — the site bridge is for the
      // web hosts only). TEMP file:// bridge removed 2026-08-30.
      chrome.tabs.query({ url: ['*://www.autocontrol.app/*', '*://alex-302.github.io/*'] }, (tabs) => {
        const list = tabs || [];
        console.log('[AC-SITE] reinject: found ' + list.length + ' site tab(s)');
        for (const t of list) {
          try {
            const u = (t && (t.url || t.pendingUrl)) || '';
            if (!u) continue;
            if (u.indexOf('alex-302.github.io') !== -1 && u.indexOf('/AutoControl_mv3/') === -1) continue;
            console.log('[AC-SITE] reinject: tab ' + t.id + ' -> ' + u.slice(0, 120));
            try { _Zr(t.id); } catch (e) { console.error('[AC-SITE] reinject _Zr failed: ' + (e && e.message)); }
          } catch (e) {}
        }
      });
    } catch (e) { console.error('[AC-SITE] reinject query threw: ' + (e && e.message)); }
  }
  __acReinjectSiteBridge();
  // Re-inject a few times after SW start — covers tabs that reloaded after
  // the SW booted (injection is one-shot; onUpdated may have fired while
  // the SW was still starting or the page reloaded later).
  [2000, 6000, 12000].forEach((ms) => {
    setTimeout(() => { try { __acReinjectSiteBridge(); } catch (e) {} }, ms);
  });

  // AC-MV3 FIX (2026-08-29, site bridge Import): the site pages' Import
  // button reaches the SW as {imprtSttgs:<url>} and file48 m() calls
  // window._ja(url). In MV2 _ja lived in file78.js (background page); the
  // MV3 port does NOT bundle file78 (settings-page UI: jQuery, toasts,
  // permission prompts) → window._ja is undefined in the SW → the import
  // silently died (TypeError inside the onMessage listener). The SW bundle
  // DOES contain the whole merge pipeline (_9i storage load / _K dedupe /
  // _4p merge / _bd save / _ku config rebuild + native type 60, plus the
  // fetch shim _1p/_mg), so _ja is re-implemented here with the UI-free
  // parts (download → parse → merge-add → save → rebuild). _kp/_uw/_lj
  // (UI toasts, permission prompts) stay page-side.
  window._ja = _cg(function* (url) {
    const [text, xhr] = yield _mg(_1p(url, 'text'));
    if (!xhr || xhr.status !== 200) {
      console.error('[AC-MV3] site import: fetch failed - ' + url + ' (' + (xhr && xhr.status) + ')');
      return;
    }
    let data;
    try { data = JSON.parse(text); } catch (e) {
      console.error('[AC-MV3] site import: not a valid settings file - ' + url);
      return;
    }
    // AC-MV3 FIX (2026-08-30, site import permissions): MV2 asked for the
    // permissions required by the imported actions BEFORE importing
    // (file78 _lj → _Qk(_xk(a), "permMsgs/impSttgs", true)) — on denial the
    // import was skipped. The SW port skipped that step. The MV3 manifest
    // already grants scripting + <all_urls> (the "script" / site-access
    // perms), but notifications/downloads/bookmarks/sessions are OPTIONAL
    // and must be requested. Re-implement the MV2 _xk logic here (a
    // recursive walk of trigActList looking for action objects):
    //   runScript(!bkgrnd)/sendInput intoPage/copyElemUrl/openElemUrl/
    //   saveElemUrl → <all_urls> (already granted — skip)
    //   saveUrl/saveElemUrl method notif → notifications
    //   saveUrl/saveElemUrl method dwnlApi → downloads
    //   closedTabs trigger → sessions; bmFolder trigger → bookmarks
    const needPerms = [];
    const wantOrigins = [];
    (function walk(v) {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v)) { for (const x of v) walk(x); return; }
      if (typeof v.action === 'string') {
        const a = v.action, p = (v.params || {});
        if ((a === 'runScript' && !p.bkgrnd) || (a === 'sendInput' && p.intoPage) ||
            a === 'copyElemUrl' || a === 'openElemUrl' || a === 'saveElemUrl') {
          wantOrigins.push('<all_urls>');
        } else if (a === 'saveUrl' || a === 'saveElemUrl') {
          if (p.method === 'notif') needPerms.push('notifications');
          else if (p.method === 'dwnlApi') needPerms.push('downloads');
        }
        return;
      }
      if (v.type === 'closedTabs') needPerms.push('sessions');
      else if (v.type === 'bmFolder') needPerms.push('bookmarks');
      for (const k in v) walk(v[k]);
    })(data);
    const uniq = (arr) => arr.filter((x, i) => arr.indexOf(x) === i);
    const reqPerms = uniq(needPerms);
    const reqOrigins = uniq(wantOrigins);
    if (reqPerms.length || reqOrigins.length) {
      // chrome.permissions.request: promise-style in MV3 SW, callback-style
      // in some Chrome builds — handle both through the generator's
      // callback-runner (no `yield` of a raw Promise in this codebase).
      const granted = yield (cb) => {
        let done = false;
        const fin = (res) => { if (!done) { done = true; cb(!!res); } };
        try {
          const r = chrome.permissions.request(
            { permissions: reqPerms, origins: reqOrigins },
            (res) => { if (res !== undefined) fin(res); }
          );
          if (r && typeof r.then === 'function') r.then((res) => fin(res), () => fin(false));
          else if (r === undefined && !done) setTimeout(() => fin(false), 3000);
        } catch (e) { fin(false); }
      };
      if (!granted) {
        console.warn('[AC-MV3] site import: permission(s) denied — import skipped (' +
          reqPerms.join(',') + ' ' + reqOrigins.join(',') + ')');
        return;
      }
    }
    const _2d = { trigActList: [], customEntities: {}, toolbarBtns: {}, sections: [] };
    const merged = _Qj({}.add(_2d, data));
    _9i(_2d, (l) => {
      try {
        _K(l, merged, true, true);       // dedupe/renumber imported entities (MV2 _uw)
        const out = _4p(l, merged, false); // merge-add into existing settings
        _bd(out, () => { _ku(() => {}); }); // save + rebuild config → native type 60
        console.log('[AC-MV3] site import: settings imported from ' + url);
        // MV2 parity: on a site import the settings page opened (+ toast).
        // The toast machinery (_u/_Rg/_lj) is page-side (file78, not in the
        // SW bundle) — give visible feedback from the SW instead: a
        // notification + open/focus the settings page.
        try {
          chrome.notifications.create('acImportOk', {
            type: 'basic',
            iconUrl: 'AutoCtrl/logo32.png',
            title: 'AutoControl',
            message: 'Settings imported successfully.'
          });
        } catch (e) {}
        try {
          const optsUrl = chrome.runtime.getURL('main.html');
          chrome.tabs.query({ url: optsUrl }, (tabs) => {
            if (tabs && tabs[0]) { chrome.tabs.update(tabs[0].id, { active: true }); }
            else { chrome.tabs.create({ url: optsUrl }); }
          });
        } catch (e) {}
      } catch (e) {
        console.error('[AC-MV3] site import: merge failed - ' + (e && e.message));
      }
    });
  });

  // ZERO-PROXY BUILD (2026-08-03): the native host chain is
  // AutoControlZero.exe (proxy/launcher, host manifest path) -> spawns
  // AutoCtrl_2025.4.22.0.exe (the real engine) from %LocalAppData%\AutoControl\
  // with arg "152". Verified: the full exe crashes with a C++ exception when
  // launched directly (no Zero), so Zero is REQUIRED. _F (NH0-update,
  // file93.js) refreshes Zero itself from file69.dat - keep it active.

  // AC-MV3 FIX (2026-08-02, round 12): ACtl.import / getFile('module') uses
  // dynamic import(blobUrl) in the USER_SCRIPT world. The world's DEFAULT
  // CSP is the ISOLATED-world CSP (script-src 'self' 'wasm-unsafe-eval'
  // ...chrome-extension://..., NO blob:) — so blob: module loads were
  // rejected even on pages without their own CSP (info.cern.ch). Relax the
  // default USER_SCRIPT world CSP once to allow blob:/data: (needed for
  // import and z-bundle evals) AND enable messaging APIs (USER_SCRIPT world ->
  // chrome.runtime.sendMessage / connect -> runtime.onUserScriptMessage /
  // onUserScriptConnect). This replaces the old window.postMessage bridge, which
  // any web page could also post into (2026-12-28).
  // configureWorld is per-extension; both properties are set in ONE call.
  let __acWorldConfigured = false;
  let __acWorldPromise = null;
  /**
   * Configure the USER_SCRIPT world (CSP + messaging). Safe to call from every
   * execute path: the shared promise is awaited; the configured flag is set
   * only AFTER configureWorld resolves, so a transient failure is retried.
   * @returns {Promise<void>}
   */
  function __acEnsureWorld() {
    if (__acWorldConfigured) return Promise.resolve();
    if (__acWorldPromise) return __acWorldPromise;
    try {
      if (chrome.userScripts && chrome.userScripts.configureWorld) {
        __acWorldPromise = chrome.userScripts.configureWorld({
          // 'unsafe-eval' is scoped to the isolated USER_SCRIPT world (the page
          // cannot reach it): z-bundle functions (J/C/K) are evaluated there
          // with window.FN (eval). Without it every z-bundle API call fails.
          csp: "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval' blob: data:; object-src 'self'",
          messaging: true
        }).then(() => {
          __acWorldConfigured = true;
          __acWorldPromise = null;
          console.log("[AC-MV3] userScripts world configured (csp + messaging)");
        }, (e) => {
          __acWorldPromise = null;
          console.warn("[AC-MV3] configureWorld failed:", e && e.message);
          throw e;
        });
        return __acWorldPromise;
      }
    } catch (e) { console.warn("[AC-MV3] configureWorld threw:", e && e.message); }
    // API not available (toggle off) — nothing to configure now; do not set
    // the flag so a later call configures once the API exists.
    return Promise.resolve();
  }

  // ======== USER_SCRIPT <-> SW PRIVATE MESSAGING (2026-12-28) ========
  // The USER_SCRIPT world talks to the SW ONLY through chrome.runtime.sendMessage
  // and a private port (chrome.runtime.connect). Neither channel is reachable
  // from a web page: the page cannot call chrome.runtime.* and the dedicated
  // runtime.onUserScriptMessage / onUserScriptConnect events accept only user
  // scripts of this extension. Values cross as tagged JSON (chrome messaging is
  // JSON, not structured clone) — undefined/NaN/Date/Map/Set survive.
  /**
   * Encode a value for chrome.runtime messaging (JSON). Tagged sentinels for
   * values JSON cannot carry (undefined, NaN/Infinity/-0, bigint, Date, RegExp,
   * Map, Set). Plain JSON data passes through unchanged.
   * @param {*} v
   * @returns {*}
   */
  function __acEncVal(v, seen) {
    const T = "\u0000acT";
    if (v === undefined) { const o = {}; o[T] = "u"; return o; }
    if (v === null) return null;
    const t = typeof v;
    if (t === "string" || t === "boolean") return v;
    if (t === "number") {
      if (v !== v) { const o = {}; o[T] = "NaN"; return o; }
      if (v === Infinity) { const o = {}; o[T] = "Inf"; return o; }
      if (v === -Infinity) { const o = {}; o[T] = "-Inf"; return o; }
      if (v === 0 && 1 / v === -Infinity) { const o = {}; o[T] = "-0"; return o; }
      return v;
    }
    if (t === "bigint") { const o = {}; o[T] = "b"; o.v = v.toString(); return o; }
    if (t === "function" || t === "symbol") { const o = {}; o[T] = "x"; return o; }
    seen = seen || [];
    if (seen.indexOf(v) !== -1) throw new Error("circular value");
    if (Array.isArray(v)) {
      seen.push(v);
      const a = new Array(v.length);
      for (let i = 0; i < v.length; i++) a[i] = __acEncVal(v[i], seen);
      seen.pop();
      return a;
    }
    if (v instanceof Date) { const o = {}; o[T] = "d"; o.v = v.getTime(); return o; }
    if (v instanceof RegExp) { const o = {}; o[T] = "r"; o.s = v.source; o.f = v.flags; return o; }
    if (v instanceof Map) {
      seen.push(v);
      const o = {}; o[T] = "m"; o.v = [];
      v.forEach((val, k) => { o.v.push([__acEncVal(k, seen), __acEncVal(val, seen)]); });
      seen.pop();
      return o;
    }
    if (v instanceof Set) {
      seen.push(v);
      const o = {}; o[T] = "s"; o.v = [];
      v.forEach((val) => { o.v.push(__acEncVal(val, seen)); });
      seen.pop();
      return o;
    }
    seen.push(v);
    const out = {};
    for (const k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) {
        Object.defineProperty(out, k, { value: __acEncVal(v[k], seen), enumerable: true, writable: true, configurable: true });
      }
    }
    seen.pop();
    return out;
  }
  /**
   * Decode a value encoded by __acEncVal. Arrays are decoded in place.
   * @param {*} v
   * @returns {*}
   */
  function __acDecVal(v) {
    const T = "\u0000acT";
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) v[i] = __acDecVal(v[i]);
      return v;
    }
    const tag = v[T];
    if (typeof tag === "string") {
      if (tag === "u") return undefined;
      if (tag === "NaN") return NaN;
      if (tag === "Inf") return Infinity;
      if (tag === "-Inf") return -Infinity;
      if (tag === "-0") return -0;
      if (tag === "b") { try { return BigInt(v.v); } catch (e) { return 0; } }
      if (tag === "d") return new Date(v.v);
      if (tag === "r") return new RegExp(v.s, v.f);
      if (tag === "m") { const m = new Map(); (v.v || []).forEach(p => m.set(__acDecVal(p[0]), __acDecVal(p[1]))); return m; }
      if (tag === "s") { const s = new Set(); (v.v || []).forEach(x => s.add(__acDecVal(x))); return s; }
      if (tag === "x") return undefined;
    }
    const out = {};
    for (const k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k)) {
        Object.defineProperty(out, k, { value: __acDecVal(v[k]), enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  }
  /**
   * Wrap a user-script response in a JSON-safe envelope.
   * @param {*} resp
   * @returns {object}
   */
  function __acUsWrap(resp) {
    try { return { __acUsRes: 1, v: __acEncVal(resp) }; }
    catch (e) { return { __acUsRes: 1, e: String(e && e.message || e) }; }
  }
  /**
   * The USER_SCRIPT proxy expects the exec user function result / mainWorld
   * result as an encoded envelope. file42 decodes execUserFuncResult.enc with the
   * same tagged format (decoder duplicated in file42).
   */

  // Pending execUserFunc results: id -> { tabId, frameId, timer }.
  const __acUsExecPending = new Map();
  // Private event ports from USER_SCRIPT worlds: "tabId:frameId" -> Set<Port>.
  const __acUserPorts = new Map();
  /**
   * Route an ACtl.* request coming from a USER_SCRIPT world to the existing
   * bundle handler (_Yh -> W). The sender's tab is the same sender.tab Chrome
   * supplies for content-script messages; scriptId/targetTabs/trigInstId were
   * embedded in the SW-generated wrapper closure (never trusted from a page).
   * @param {object} m
   * @param {object} sender
   * @param {function} send
   */
  function __acHandleUserApi(m, sender, send) {
    let finished = false;
    let counted = false;
    const finish = (resp) => {
      if (finished) return;
      finished = true;
      if (counted) { counted = false; try { --_rk; } catch (e) {} }
      try { send(resp); } catch (e) {}
    };
    if (!m || !Array.isArray(m.props) || typeof m.props[0] !== "string") { finish({ error: "ACtl: bad request" }); return; }
    // sender.tab is the normal Chrome path; fall back to the tabId/frameId
    // embedded by the SW in the wrapper closure (never from the page).
    const tabId = (sender && sender.tab && sender.tab.id) || (typeof m.tabId === "number" ? m.tabId : 0);
    if (!tabId) { finish({ error: "ACtl: no tab" }); return; }
    let tab = sender && sender.tab;
    if (!tab) {
      try { tab = (typeof _Yp !== "undefined" && _Yp[tabId]) || null; } catch (e) { tab = null; }
      if (!tab) tab = { id: tabId };
    }
    const req = {
      type: "userAPI",
      scriptId: typeof m.scriptId === "string" ? m.scriptId : "",
      props: m.props,
      args: Array.isArray(m.args) ? m.args : [],
      targetTabs: m.targetTabs === undefined ? null : m.targetTabs,
      trigInstId: typeof m.trigInstId === "string" ? m.trigInstId : ""
    };
    try { ++_rk; counted = true; } catch (e) {}
    if (typeof _Yh !== "function") { finish({ error: "ACtl: handler not ready" }); return; }
    try {
      _Yh(req, tab)((resp) => finish(resp));
    } catch (e) {
      finish({ error: "ACtl: " + String(e && e.message || e) });
    }
  }
  /**
   * Route a runInPageCtx MAIN-world request from a USER_SCRIPT world through
   * chrome.userScripts/scripting (same path as the old execMainWorld branch,
   * but the response goes back privately via sendResponse).
   * @param {object} m {__acUs:"mainWorld", code}
   * @param {object} sender
   * @param {function} send
   */
  function __acHandleUserMainWorld(m, sender, send) {
    // AC-MV3 (2026-12-31): "Disable page scripting (JS API)" — this channel is
    // runInPageCtx from a USER_SCRIPT world, i.e. code running in the PAGE.
    // Refused while the option is on (ONE marker line); the error travels in
    // the same envelope as every other failure of this channel (__acUsWrap).
    // Checked FIRST: a deferred call must not have touched anything yet.
    if (__acJsApiGate('userMainWorld',
        () => __acHandleUserMainWorld(m, sender, send),
        () => send(__acUsWrap({ error: AC_NOJS_API_ERR })))) return;
    const tabId = (sender && sender.tab && sender.tab.id) ? sender.tab.id : (typeof m.tabId === "number" ? m.tabId : 0);
    const frameId = (sender && typeof sender.frameId === "number") ? sender.frameId : (typeof m.frameId === "number" ? m.frameId : 0);
    if (!tabId || typeof m.code !== "string") { send(__acUsWrap({ error: "no tab or code" })); return; }
    const injectDetails = frameId ? { frameIds: [frameId] } : {};
    const wrapped = "try{" + m.code + "\n}catch(e){({__acError:String(e&&e.message||e)})}";
    if (!self.__acMainWorldChain) self.__acMainWorldChain = Promise.resolve();
    self.__acMainWorldChain = self.__acMainWorldChain.then(() => new Promise((res) => {
      let done = false;
      const fin = (val) => { if (done) return; done = true; send(val); try { res(); } catch (e) {} };
      try {
        __acInjectCode(tabId, wrapped, injectDetails, (results) => {
          const r = results && results[0];
          try { console.warn('[AC-MV3-EXEC-MAIN] res=' + (r && r.__acError ? 'ERR ' + String(r.__acError).slice(0, 120) : typeof r) + ' frame=' + frameId); } catch (e) {}
          if (r && r.__acError) fin(__acUsWrap({ error: String(r.__acError) }));
          else fin(__acUsWrap({ result: r }));
        });
        setTimeout(() => fin(__acUsWrap({ error: "runInPageCtx: injection timeout" })), 8000);
      } catch (e) { fin(__acUsWrap({ error: String(e && e.message || e) })); }
    })).catch(() => {});
  }
  /**
   * Register the dedicated USER_SCRIPT messaging events. These events are
   * delivered ONLY for messages sent by user scripts of this extension; web
   * pages cannot reach them.
   */
  function __acRegisterUserScriptMessaging() {
    try {
      if (chrome.runtime.onUserScriptMessage && chrome.runtime.onUserScriptMessage.addListener) {
        chrome.runtime.onUserScriptMessage.addListener((m, sender, sendRes) => {
          if (!m || typeof m !== "object" || typeof m.__acUs !== "string") return;
          if (m.__acUs === "api") {
            if (m.reqId) {
              __acHandleUserApi(m, sender, (resp) => { try { sendRes(__acUsWrap(resp)); } catch (e) {} });
            } else {
              __acHandleUserApi(m, sender, () => { try { sendRes(__acUsWrap(null)); } catch (e) {} });
            }
            return true;
          }
          if (m.__acUs === "mainWorld") {
            __acHandleUserMainWorld(m, sender, (resp) => { try { sendRes(resp); } catch (e) {} });
            return true;
          }
          if (m.__acUs === "execResult") {
            const id = typeof m.id === "string" ? m.id : "";
            const p = id && __acUsExecPending.get(id);
            if (p) {
              // AC-MV3 (2026-12-28): presence must be tested with
              // Number.isInteger, not truthiness — `p.tabId && sender.tab.id`
              // silently SKIPPED the mismatch check when a value was missing
              // (0/undefined), and the frame check was skipped unless
              // sender.frameId happened to be a number. A USER_SCRIPT world
              // could otherwise settle another frame's pending entry. The
              // pending entry always carries integers (execUserFunc registers
              // tabId/frameId from the SW-generated context), so a sender
              // without them is not the frame that was promised → drop.
              const sTab = (sender && sender.tab && Number.isInteger(sender.tab.id)) ? sender.tab.id : null;
              const sFrame = (sender && Number.isInteger(sender.frameId)) ? sender.frameId : null;
              if (Number.isInteger(p.tabId) && sTab !== p.tabId) {
                try { console.warn("[AC-MV3] execResult tab mismatch dropped id=" + id + " want=" + p.tabId + " got=" + sTab); } catch (e) {}
                return;
              }
              if (Number.isInteger(p.frameId) && sFrame !== p.frameId) {
                try { console.warn("[AC-MV3] execResult frame mismatch dropped id=" + id + " want=" + p.frameId + " got=" + sFrame); } catch (e) {}
                return;
              }
              __acUsExecPending.delete(id);
              try { clearTimeout(p.timer); } catch (e) {}
              try {
                chrome.tabs.sendMessage(p.tabId, { type: "execUserFuncResult", id: id, enc: m.body }, { frameId: p.frameId }, () => { try { void chrome.runtime.lastError; } catch (e) {} });
              } catch (e) {}
            }
            return;
          }
        });
      }
    } catch (e) { console.warn("[AC-MV3] onUserScriptMessage register failed:", e && e.message); }
    try {
      if (chrome.runtime.onUserScriptConnect && chrome.runtime.onUserScriptConnect.addListener) {
        chrome.runtime.onUserScriptConnect.addListener((port) => {
          if (!port || port.name !== "ac-us-evt") return;
          let portKey = null;
          let attachedSet = null;
          const attach = (tabId, frameId) => {
            if (portKey || !tabId) return;
            portKey = tabId + ":" + (frameId || 0);
            let set = __acUserPorts.get(portKey);
            if (!set) { set = new Set(); __acUserPorts.set(portKey, set); }
            attachedSet = set;
            set.add(port);
            port.onDisconnect.addListener(() => {
              try { attachedSet.delete(port); if (!attachedSet.size) __acUserPorts.delete(portKey); } catch (e) {}
            });
          };
          const sTab = port.sender && port.sender.tab ? port.sender.tab.id : 0;
          const sFrame = port.sender && typeof port.sender.frameId === "number" ? port.sender.frameId : 0;
          if (sTab) attach(sTab, sFrame);
          port.onMessage.addListener((m) => {
            if (!m || typeof m !== "object") return;
            if (!portKey && typeof m.tabId === "number") attach(m.tabId, typeof m.frameId === "number" ? m.frameId : 0);
            if (m.kind === "api") {
              __acHandleUserApi(m, port.sender, (resp) => {
                if (!m.reqId) return;
                try { port.postMessage({ kind: "apiRes", reqId: m.reqId, resp: __acUsWrap(resp) }); } catch (e) {}
              });
            }
          });
        });
      }
    } catch (e) { console.warn("[AC-MV3] onUserScriptConnect register failed:", e && e.message); }
  }
  __acRegisterUserScriptMessaging();
  try { __acEnsureWorld().catch(e => console.warn("[AC-MV3] startup configureWorld failed:", e && e.message)); } catch (e) {}

  // ======== ACTION QUEUE WATCHDOG (2026-08-02) ========
  // Monitors the action queue (_2y) for stuck items. If no "OK" log for >5s
  // while the queue has items, force-shift the stuck entry and restart.
  // This prevents the "queue freeze" bug where runScript promise never resolves.
  if (typeof _2y !== 'undefined' && typeof _6y === 'function' && typeof __acLog === 'function') {
    let __acWatchdogTimer = null;
    let __acLastOkTime = Date.now();
    const __acWatchdogInterval = 5000; // 5s timeout

    // Detect [AC-ACT] ... OK by hooking the bundle's __acLog DIRECTLY.
    // NOT console.warn: the async logging patch (__acApplyLogging — advOpts
    // storage read) REPLACES console.warn after this block, which silently
    // killed the old console.warn hook → __acLastOkTime froze at SW start →
    // spurious "Queue stuck! ... last OK <start>ms ago → force-shift"
    // dropped LIVE queue items (regression 2026-08-08; user VM 2026-08-09
    // 13:48:06: "Queue stuck! 1 items, last OK 136965ms ago" mid wheel-spin —
    // a skipped tab-switch step). __acLog is a top-level function declaration
    // of the imported bundle (classic script → global object property), so
    // reassigning it here is seen by every bundle call site.
    const _origActLog = __acLog;
    __acLog = function (t, m) {
      if (t === 'OK') __acLastOkTime = Date.now();
      return _origActLog(t, m);
    };

    /**
     * Action-queue watchdog tick: if the queue has items and no action
     * completed (OK marker) within the interval, force-shift the stuck entry.
     */
    function __acWatchdogCheck() {
      if (typeof _2y === 'undefined') {
        __acWatchdogTimer = null;
        return;
      }
      const queueLen = _2y.length;
      if (queueLen > 0 && Date.now() - __acLastOkTime > __acWatchdogInterval) {
        console.warn(`[AC-WATCHDOG] Queue stuck! ${queueLen} items, last OK ${Date.now()-__acLastOkTime}ms ago → force-shift`);
        try {
          _2y.shift();
          // Restart queue processing
          _6y();
        } catch(e) {
          console.error('[AC-WATCHDOG] Force-shift failed:', e.message);
        }
      }
      __acWatchdogTimer = setTimeout(__acWatchdogCheck, 2000);
    }
    __acWatchdogTimer = setTimeout(__acWatchdogCheck, 2000);
    console.log('[AC-MV3] ✓ Action queue watchdog armed (5s timeout)');
  }

  // ======== MENU / TOOLBAR-BUTTON SUPPORT ========
  // file26.js (menu renderer _Bp/_Jj/_8o path) is loaded via the bundle now,
  // but its icon pipeline (_Fh/_zr/_Ve) relies on Image/DOM-canvas which do
  // not exist in a service worker. Re-implement with fetch/OffscreenCanvas:
  //   - _Fh (icon → data URI) — callback-style, gif fallback on failure
  //   - _zr (image loader) — fetch + createImageBitmap
  //   - _Ve (canvas factory) — OffscreenCanvas
  // Also: MV3 renamed the toolbar-button context menu context from
  // "browser_action" to "action" — file47 _nk() still uses the old name, so
  // the toolbar context menus never appeared. Patch create() to translate it.
  if (typeof _Fh === 'function') {
    _Fh = (d, b, c, f) => (cb, err) => {
      fetch(d).then(r => r.blob()).then(blob => new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = rej;
        fr.readAsDataURL(blob);
      })).then(uri => cb(uri))
        .catch(() => cb("data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA="));
    };
  }
  if (typeof _zr === 'function') {
    _zr = (d, b, c) => (f, a) => {
      fetch(d, { mode: 'cors' }).then(r => r.blob()).then(blob => createImageBitmap(blob))
        .then(bmp => f(bmp))
        .catch(e => a ? a(Object.assign(Error("Failed to load image"), { fullUrl: d })) : f(null));
    };
  }
  if (typeof _Ve === 'function') {
    _Ve = (d, b, c) => {
      const f = new OffscreenCanvas(d || 1, b || 1);
      if (c) { const a = f.getContext('2d'); a.fillStyle = c; a.fillRect(0, 0, d, b); }
      return f;
    };
  }
  // _ij(a,b): fetch a → blob → b(objectURL). URL.createObjectURL is NOT
  // available in this SW, so pass through data URIs (from our _Fh patch) and
  // convert blobs to data URIs via FileReader (callback-style).
  if (typeof _ij === 'function') {
    _ij = (a, b) => {
      if (typeof a === 'string' && /^data:/i.test(a)) { b(a); return; }
      _1p(a, 'blob')(c => {
        if (!c) { b(void 0); return; }
        const fr = new FileReader();
        fr.onload = () => b(fr.result);
        fr.onerror = () => b(void 0);
        fr.readAsDataURL(c);
      });
    };
  }
  if (chrome.contextMenus && chrome.contextMenus.create) {
    const origCtxCreate = chrome.contextMenus.create.bind(chrome.contextMenus);
    const origCtxRemoveAll = chrome.contextMenus.removeAll.bind(chrome.contextMenus);
    chrome.contextMenus.create = (props, cb) => {
      if (props && Array.isArray(props.contexts)) {
        props.contexts = props.contexts.map(x => x === 'browser_action' ? 'action' : x);
      }
      // AC-MV3 FIX (2026-08-07): the SW creates the "Emergency repair" item
      // at startup (file47.js `_nk()` only runs on the settings page, so
      // after an extension reload the menu is gone until the page opens).
      // Once the SW owns it, skip duplicates from the page.
      if (props && props.id === 'reloadExtn' && self.__acCtxMenuOwned) return 0;
      return origCtxCreate(props, cb);
    };
    // AC-MV3 FIX (2026-08-08): file47.js `_nk()` calls contextMenus.removeAll()
    // on EVERY config-chain run (SW leader) — that deleted the SW-created
    // "Emergency repair" item, and the create patch above skipped recreating
    // it → the menu item vanished until the extension reloaded (user VM
    // 00:18). Recreate the item after any removeAll while the SW owns it.
    chrome.contextMenus.removeAll = (cb) => {
      origCtxRemoveAll(() => {
        if (self.__acCtxMenuOwned) {
          try {
            // MUST use origCtxCreate here — the patched create() returns 0
            // for reloadExtn while __acCtxMenuOwned (duplicate filter), which
            // would silently DROP the recreation → the menu item vanished
            // after every config-chain removeAll (user 2026-08-12).
            origCtxCreate(
              { id: "reloadExtn", title: "Emergency repair", contexts: ["action"] },
              () => {}
            );
          } catch(e) { console.warn("[AC-MV3] Emergency-repair menu recreate failed:", e.message); }
        }
        cb && cb();
      });
    };
    console.log("[AC-MV3] contextMenus.create patched: browser_action → action");
  }

  // ======== FIX Object.prototype .in POLYFILL ========
  // file67 defines .in as _Xt(this, ...a) with STRICT comparison (a === c).
  // In the sloppy-mode bundle, `this` of a method called on a primitive gets
  // BOXED (new String('x')), so 'x'.in('x') returned FALSE for everything.
  // (In main.html it worked because file67's own 'use strict' directive made
  // that script strict → no boxing.) This silently broke _fr (variant), _eh
  // isDownUp checks, and config compilation (spurious entries). Re-patch with
  // unboxing + indexOf so .in works in sloppy mode.
  // AC-MV3 FIX (2026-08-30): the indexOf version broke the bundle's ARRAY
  // idiom `x.in([...])` — keep() (file25 config compiler) calls `b.in(a)`
  // with a = the keep-list ARRAY; indexOf on the args array never matched →
  // keep("negate","oper") deleted EVERY property, incl. `negate:true` on
  // menuState preconds → every Ctrl+Tab trigger compiled as "menu 7 IS
  // open" → openMenu (needs menu closed) NEVER fired → the tab-switcher
  // list never opened after a reload (user 2026-08-30). Fix: keep file67's
  // _Xt semantics (flatten args one level via [].concat, strict ===) and
  // ADD the unboxing.
  try {
    // file67 defined 'in' via defineProperties → configurable:false (default),
    // but writable:true — so we can redefine the VALUE without configurable.
    Object.defineProperty(Object.prototype, 'in', {
      writable: true,
      value: function(...a) {
        const t = (this !== null && typeof this === 'object') ? this.valueOf() : this;
        for (const v of [].concat(...a)) if (v === t) return true;
        return false;
      }
    });
    console.log("[AC-MV3] .in polyfill re-patched → 'x'.in('x') =", "x".in("x"),
      "| 'y'.in('x') =", "y".in("x"),
      "| 'negate'.in(['negate','oper']) =", "negate".in(["negate", "oper"]));
  } catch(e) {
    console.warn("[AC-MV3] .in patch failed:", e.message);
  }

  // ======== GESTURE-DIRECTION ICONS (type _Xa=90) ========
  // The native shows the gesture trail/direction arrows using the icons sent
  // in type 90. The original pipeline (file3 _Ke/_l/_dd + file32 _zi/_Xi/_Hk)
  // needs canvas + fonts, so here it is re-implemented for the SW with
  // OffscreenCanvas + FontFace + FileReader (no DOM, no eval).
  /**
   * Draw a text glyph on an OffscreenCanvas (icon pipeline helper).
   * @param {string} text — glyph text
   * @param {string} font — CSS font shorthand (e.g. "16px/1 gestureDirs")
   * @param {string} color — fill color
   * @returns {OffscreenCanvas}
   */
  function swZi(text, font, color) {
    const c = new OffscreenCanvas(1, 1);
    const e = c.getContext('2d');
    e.font = font;
    const w = e.measureText(text || ' ').width;
    const h = parseInt(font, 10) || 16;
    c.width = Math.max(1, Math.ceil(w));
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';
    ctx.fillText(text || ' ', 0, 0);
    return c;
  }

  /**
   * Apply a list of canvas effects (resize/margin/shadow/background/corner
   * radius) to an OffscreenCanvas.
   * @param {OffscreenCanvas} d — source canvas
   * @param {Array<object>} effects — effect descriptors
   * @returns {Promise<OffscreenCanvas>}
   */
  async function swXi(d, effects) {
    for (const eff of effects) {
      if (!eff) continue;
      const b = new OffscreenCanvas(d.width, d.height);
      const e = b.getContext('2d');
      if (eff.resize) {
        let f = Array.isArray(eff.resize) ? eff.resize : String(eff.resize).trim().split(/\s+/);
        if (f.length === 1) f[1] = f[0];
        let a = +f[0] || parseFloat(f[0]) * b.width / 100;
        f = +f[1] || parseFloat(f[1]) * b.height / 100;
        b.width = Math.abs(a);
        b.height = Math.abs(f);
        e.scale(a / b.width, f / b.height);
        e.drawImage(d, a < 0 ? a : 0, f < 0 ? f : 0, b.width, b.height);
      } else if (eff.background) {
        e.fillStyle = eff.background;
        e.fillRect(0, 0, b.width, b.height);
        e.drawImage(d, 0, 0);
      } else if (eff.margin) {
        const a = String(eff.margin).trim().split(/\s+/);
        if (a.length === 1) a[1] = a[0];
        if (a.length === 2) a[2] = a[0];
        if (a.length === 3) a[3] = a[1];
        b.width += +a[1] + +a[3];
        b.height += +a[0] + +a[2];
        e.drawImage(d, +a[3], +a[0]);
      } else if (eff.shadow) {
        const a = String(eff.shadow).trim().split(/\s+/, 4);
        e.shadowOffsetX = +a[0];
        e.shadowOffsetY = +a[1];
        e.shadowBlur = +a[2];
        e.shadowColor = a[3];
        e.drawImage(d, 0, 0);
      } else if (eff.cornerRadius) {
        const r = String(eff.cornerRadius).trim().split(/\s+/);
        if (r.length === 1) r[1] = r[0];
        // Rounded-rect mask via canvas path — createImageBitmap can't decode SVG
        e.drawImage(d, 0, 0);
        e.globalCompositeOperation = 'destination-in';
        e.beginPath();
        e.roundRect(0, 0, b.width, b.height,
          [parseFloat(r[0]) * b.width / 100, parseFloat(r[1]) * b.height / 100]);
        e.fill();
      }
      d = b;
    }
    return d;
  }

  /**
   * Convert an OffscreenCanvas to a base64 PNG string.
   * @param {OffscreenCanvas} c
   * @returns {Promise<string>} base64 PNG without the data: prefix
   */
  function swHk(c) {
    return c.convertToBlob({ type: 'image/png' }).then(blob => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).replace(/^data:image\/png;base64,/, ''));
      fr.onerror = rej;
      fr.readAsDataURL(blob);
    }));
  }

  /**
   * Generate the 8 gesture-direction icons plus the translucent v/x status
   * icons (MV2 look) as base64 PNG strings.
   * @param {number} size — icon size in px
   * @param {string} color — glyph color
   * @returns {Promise<string[]>} icon data (base64 PNG)
   */
  async function swGenGestureIcons(size, color) {
    // Load the gestureDirs font (digit/arrow glyphs) — fallback to default font
    try {
      const ff = new FontFace('gestureDirs', 'url(' + chrome.runtime.getURL('res/gestureDirs.woff2') + ')');
      await ff.load();
      if (self.fonts && self.fonts.add) { try { self.fonts.add(ff); } catch(e) {} }
    } catch(e) {
      console.warn("[AC-MV3] gestureDirs font load failed:", e.message, "— using fallback font");
    }
    const icons = [];
    for (let d = 1; d <= 8; ++d) {
      let c = swZi(String(d), size + 'px/1 gestureDirs', color);
      c = await swXi(c, [{ margin: '3 0' }, { shadow: '2 2 4 rgba(0,0,0,.4)' }]);
      icons.push(await swHk(c));
    }
    const aSize = Math.round(0.77 * size);
    const r = Math.round(0.82 * size);
    const e2 = Math.round(size / 40);
    // AC-MV3 FIX (2026-08-08): match MV2's semi-transparent status icons
    // (file3 _dd): the GLYPH is drawn in the translucent status color and the
    // backing is a faint gray — NOT a solid dark glyph on a bright green/red
    // disc (that looked "garish" vs MV2's soft translucent look). The status
    // colors are slightly MORE transparent than MV2's .7 (user request
    // 2026-08-08: "make the red and green a bit more transparent") — .3 is the
    // user-tuned value (visually less intrusive).
    let v = swZi('v', aSize + 'px/1 gestureDirs', 'rgba(0,255,0,.3)');
    v = await swXi(v, [
      { resize: r },
      { margin: Math.round((1 - 0.82) * size) },
      { shadow: e2 + ' ' + e2 + ' 3 rgba(0,0,0,.7)' },
      { background: 'rgba(200,200,200, 0.2)' },
      { cornerRadius: '50%' }
    ]);
    icons.push(await swHk(v));
    let x = swZi('x', aSize + 'px/1 gestureDirs', 'rgba(255,0,0,.3)');
    x = await swXi(x, [
      { resize: r },
      { margin: Math.round((1 - 0.82) * size) },
      { shadow: e2 + ' ' + e2 + ' 3 rgba(0,0,0,.7)' },
      { background: 'rgba(200,200,200, 0.2)' },
      { cornerRadius: '50%' }
    ]);
    icons.push(await swHk(x));
    return icons;
  }

  // Display-config icons (type _Xa) — re-implemented for the SW (see above).
  // Original protocol preserved: {icons: [...base64...], ...display, colors}.
  // AC-MV3 FIX (2026-10-15): the gate was `if (!b.enabled)`, so a MISSING
  // `enabled` key — the setting has never been saved — was treated as OFF and
  // type 90 went out with `icons: []`, leaving the native nothing to draw the
  // gesture-direction HUD with. The settings UI renders such a checkbox as ON
  // (file30 `_ga`: `null == a.enabled ? true : a.enabled`), and MV2/file3 only
  // clears the icons on `0 == b.enabled` (0/false = off). Use the MV2 gate and
  // always send `enabled` explicitly, so the engine cannot read a missing key
  // as "disabled". Do NOT revert to `!b.enabled`.
  if (typeof _6t === 'function') {
    _6t = (b = {}) => {
      b = b || {};
      const colors = b.colors === 'dark'
        ? { color: 'white', bgColor: 2130706432 }
        : { color: '#555555', bgColor: 2147483647 };
      const send = icons => {
        try {
          const payload = Object.assign({ icons }, b, colors);
          payload.enabled = !(0 == b.enabled);
          _Lk(_Xa, payload);
          console.log("[AC-MV3] _6t type 90 enabled=" + payload.enabled +
            " icons=" + ((icons && icons.length) || 0) + " size=" + (b.size || 30));
        }
        catch(e) { console.warn("[AC-MV3] _6t send error:", e); }
      };
      if (0 == b.enabled) { send([]); return; }
      swGenGestureIcons(b.size || 30, colors.color)
        .then(send)
        .catch(e => {
          console.warn("[AC-MV3] _6t icon generation failed:", e.message);
          send([]);
        });
    };
  }

  /**
   * AC-MV3 FIX (2026-10-15): re-read `mouseGest.display` and push type 90.
   * Two gaps it closes:
   *  (a) icon generation is async — the first push of a session can finish
   *      before the native port is ready and be lost (re-pushed after the
   *      config chain, when the handshake is done);
   *  (b) in MV3 the settings page cannot generate the icons itself — its own
   *      `_6t` (file3, canvas) needs the `gestureDirs` @font-face that lived
   *      on the MV2 background page (`file63.html`) — so a checkbox change
   *      must be answered from here.
   * Both paths are idempotent.
   */
  function __acPushGestureDisplay() {
    try {
      chrome.storage.local.get({ mouseGest: {} }, r => {
        try { if (typeof _6t === 'function') _6t(((r && r.mouseGest) || {}).display || {}); } catch (e) {}
      });
    } catch (e) {}
  }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.mouseGest) return;
      try { if (typeof _6t === 'function') _6t(((changes.mouseGest.newValue || {}).display) || {}); } catch (e) {}
    });
  } catch (e) {}

  // ======== RUN SCRIPT (background mode) — OFFSCREEN SANDBOX ========
  // file48.js `_A`/`_xj(0)` → `e()` creates `<iframe id=BGScript src="file23.html">`
  // (sandbox page, `unsafe-eval` allowed by manifest sandbox CSP) and sends the
  // script via postMessage. The SW has no DOM, so `_Uu` is replaced by a proxy
  // whose iframe lives in the offscreen document (offscreen.html): SW postMessage
  // → runtime.sendMessage{sandboxPost} → offscreen → iframe; results come back
  // via {sandboxMessage} → __acDispatchSandboxMessage → file48's "message" handler.
  let _acOffscreenPromise = null;
  let _acBgIframeOnload = null;

  /**
   * Ensure the offscreen document exists (created once; reused on errors).
   * @returns {Promise<void>}
   */
  function _acEnsureOffscreen() {
    if (!_acOffscreenPromise) {
      const create = (reasons) => chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons,
        // DOM_SCRAPING: available since Chrome 109 (our minimum). IFRAME_SCRIPTING
        // is only Chrome 116+; DOM_SCRAPING covers creating DOM nodes incl. iframes.
        // AUDIO_PLAYBACK (Chrome 116+): the offscreen doc plays playAudio sounds
        // (FEATURES-MV3.md §7-1) — the reason also exempts it from autoplay restrictions.
        justification: "Run Script actions execute user JS in a sandboxed iframe (file23.html); playAudio actions play sounds (file53 engine)"
      });
      _acOffscreenPromise = create(["DOM_SCRAPING", "AUDIO_PLAYBACK"]).catch(e => {
        // "Only a single offscreen document may be created" — fine, reuse it.
        const m = String(e && e.message || e).toLowerCase();
        if (m.includes("already")) return;
        if (m.includes("reason") || m.includes("invalid")) {
          // AUDIO_PLAYBACK is Chrome 116+ — unknown reason throws on older
          // Chrome; fall back to DOM_SCRAPING only (audio may still play).
          return create(["DOM_SCRAPING"]).catch(e2 => {
            if (!String(e2 && e2.message || e2).toLowerCase().includes("already")) {
              console.warn("[AC-MV3] offscreen create failed:", e2 && e2.message || e2);
            }
          });
        }
        console.warn("[AC-MV3] offscreen create failed:", e && e.message || e);
      });
    }
    return _acOffscreenPromise;
  }

  // Replace _Uu (used by file48 e()) with a proxy fragment: .children[0] is a
  // fake iframe whose contentWindow.postMessage forwards to the offscreen
  // document's real sandbox iframe. `onload` fires once the offscreen iframe
  // is confirmed ready (file48 e() yields on it before posting the script).
  // Only the BGScript iframe case is intercepted; other _Uu callers (file95:
  // `_Uu(g).querySelectorAll`) still get the original template behavior.
  if (typeof _Uu === 'function') {
    const _origUu = _Uu;
    _Uu = (html) => {
      if (typeof html === 'string' && html.includes('BGScript')) {
        const fakeIframe = {
          set onload(cb) { _acBgIframeOnload = cb; },
          contentWindow: {
            postMessage: (data) => {
              _acEnsureOffscreen().then(() => {
                try {
                  chrome.runtime.sendMessage({ cmd: "sandboxPost", data })
                    .then(r => {
                      // iframe ready → resume file48's yield (onload callback)
                      if (r && r.ok && _acBgIframeOnload) {
                        const cb = _acBgIframeOnload;
                        _acBgIframeOnload = null;
                        cb();
                      }
                    })
                    .catch(() => {});
                } catch(e) { /* ignore */ }
              });
            }
          }
        };
        return { children: [fakeIframe] };
      }
      return _origUu(html);
    };
  }

  // ======== playAudio (FEATURES-MV3.md §7-1) — route through the offscreen document ========
  // The bundle's _7r lazy-loads file53.js via a script tag — a NO-OP in the
  // SW (inert DOM shim) → the action hung the chain AND the queue; file53
  // also needs AudioContext/speechSynthesis (no worker APIs). playAudio is
  // intercepted at the LOOKUP — file37 _rf reads every action through _w(name,
  // params), a writable bundle global; _Du is DEEP-FROZEN, so patching
  // _Du.action.playAudio.value throws. The offscreen document loads the REAL
  // file53.js engine + polyfills; voice text templates are pre-expanded here;
  // the action completes immediately (MV2 semantics).
  // Details: Docs/FEATURES-MV3.md §7-1.
  try {
    if (typeof _w === "function") {
      const __acOrigW = _w;
      _w = function (a, b) {
        if (a === "playAudio") {
          // Same runner signature as the original _7r(b,d,a,c):
          // (tabGroups, done, params, runId) — complete the action
          // immediately (MV2 semantics), play in the offscreen doc.
          return (tabGroups, done, params, runId) => {
            try { __acPlayAudio(tabGroups, params, runId); }
            catch (e) { console.warn("[AC-AUDIO] _w wrapper failed:", e && e.message || e); }
            done(tabGroups);
          };
        }
        return __acOrigW(a, b);
      };
      console.warn("[AC-AUDIO] playAudio routed to the offscreen document via _w wrapper (file53.js engine, FEATURES-MV3.md §7-1)");
    }
  } catch (e) {
    console.warn("[AC-AUDIO] playAudio patch failed:", e && e.message || e);
  }
  let __acAudioSeq = 0;
  /**
   * Expand a voice-text template (angle-bracket syntax) to plain text using
   * the bundle's template machinery; plain strings pass through unchanged.
   * @param {object} params — playAudio params (text, usesTabs)
   * @param {Array} tabGroups — target tabs for <title>/<url> templates
   * @param {function(string):void} cb — callback with the expanded text
   */
  function __acVoiceText(params, tabGroups, cb) {
    // Plain text (no template object) — fast path, no bundle machinery.
    if (!params || typeof params.text !== "object" || params.text === null) {
      cb(params && typeof params.text === "string" ? params.text : "");
      return;
    }
    let tabs;
    try {
      tabs = (params.usesTabs && typeof _qd === "function") ? (_qd(tabGroups) || []) : [0];
    } catch (e) { tabs = [0]; }
    let out = "";
    const next = (i) => {
      if (i >= tabs.length) { cb(out); return; }
      const l = tabs[i];
      let called = false;
      const settle = (txt) => {
        if (called) return;
        called = true;
        try { out += (txt || []).join("\n"); } catch (e) {}
        next(i + 1);
      };
      try {
        const tmpl = _Tt(params.text || "");
        const runner = _ai(0, _up, tmpl, _Yp[l]);
        // Safety: a template referencing clipboard/selection/etc. drains the
        // _Lw queue asynchronously — never wedge the voice path on a hang.
        const t = setTimeout(() => settle([]), 4000);
        runner((lines) => { clearTimeout(t); settle(lines); });
      } catch (e) { settle([]); }
    };
    next(0);
  }
  /**
   * Send a playAudio command to the offscreen document via runtime message.
   * @param {object} msg — {cmd:"playAudio", seq, tabGroups, runId, params}
   */
  function __acSendPlayAudio(msg) {
    _acEnsureOffscreen().then(() => {
      try {
        chrome.runtime.sendMessage(msg).then((r) => {
          if (!r || !r.ok) console.warn("[AC-AUDIO] offscreen playAudio failed:", (r && r.error) || r);
        }).catch((e) => console.warn("[AC-AUDIO] sendMessage failed:", e && e.message || e));
      } catch (e) {
        console.warn("[AC-AUDIO] sendMessage threw:", e && e.message || e);
      }
    }).catch((e) => console.warn("[AC-AUDIO] offscreen unavailable:", e && e.message || e));
  }
  /**
   * Route a playAudio action to the offscreen document (MV2 semantics: the
   * action completes immediately; the sound plays in the offscreen doc).
   * @param {Array} tabGroups
   * @param {object} params — playAudio action params
   * @param {number} [runId]
   */
  function __acPlayAudio(tabGroups, params, runId) {
    const p = params || {};
    const send = (prms) => __acSendPlayAudio({
      cmd: "playAudio",
      seq: ++__acAudioSeq,
      tabGroups: tabGroups || [],
      runId: runId || 0,
      params: prms
    });
    if (p.type === "voice") {
      // Fresh copy — never mutate the trigger-config params object (shared
      // across runs until the next config rebuild).
      __acVoiceText(p, tabGroups, (text) => {
        send(Object.assign({}, p, { text: text || "", usesTabs: false }));
      });
    } else {
      send(p);
    }
  }

  const NATIVE_HOST = "hrich.autocontrol";
  const MAX_RECONNECT_DELAY = 8000;

  let port = null, connected = false, connectTime = 0, portConnectedOk = false;
  let retries = 0, errors = 0, reconnectTimer = null;

  // _Sk captured at handshake — daily offset native uses to encode trigger IDs
  let handshakeSk = 0;
  // Tracks whether type 21 (startup) has been sent (must run AFTER config chain)
  let startupSent = false;
  // AC-MV3 FIX (2026-08-10, `_Wo(_Vs)`): "On startup" event fired once
  // per SW session (MV2 file61.js D(): `!G++ && !_nt("noStupEvt")` → _Wo(_Vs)).
  let __acStartupEvtSent = false;
  // Tracks whether type 72 (switch states) has been sent for the current handshake
  let type72Sent = false;
  // True once SW finished 10→20→67 (only then may the config chain / type 21 run)
  let handshakeDone = false;
  // Monotonic sequence counter for deduplicating broadcast messages in the shim
  let broadcastSeq = 0;
  // Engine auto-install: unpack file76.dat only ONCE per SW session. After the
  // unpack the engine file exists; a fresh Zero (via reconnect) starts it.
  let __acEngineUnpackAttempted = false;
  // AC-MV3 FIX (2026-08-07): deploy counter — the native installer
  // (Reinstall/Repair) DELETES the engine file, so a re-deploy must be
  // allowed after an earlier deploy this session; the cap prevents an
  // infinite deploy loop if something keeps removing the file (antivirus).
  let __acEngineDeploys = 0;
  // Connection generation — bumped on every connect(). Async callbacks
  // (postWithCb timeouts, onDisc, handshake chains) belonging to SUPERSEDED
  // ports must never act on the current connection: a stale type-10 timeout
  // used to fire onConnError, which killed the healthy port and started a
  // reconnect cascade (each new Zero spawns a duplicate engine → file check
  // stays 2 forever until a reload).
  let __acConnGen = 0;
  // True while a connect/handshake is in flight — page-driven reconnects must
  // NOT spawn a duplicate host mid-handshake (2026-08-06, orphan-engine fix:
  // every connectNative starts a new Zero→engine pair).
  let __acConnecting = false;
  // AC-MV3 FIX (2026-08-07): fresh-install auto-reload. Chrome CACHES a
  // failed "Specified native messaging host not found" lookup PER SW
  // INSTANCE — after the user installs the native from the install UI, the
  // same SW keeps failing connectNative until the extension reloads (the
  // reinstall path works because the SW connected once before — no cache).
  // The install UI (file2.js m(Infinity,1000)) pings type 920 every second;
  // count consecutive "native not ready" answers while the port is DEAD (a
  // live port with connected=false means Zero is up and the engine is
  // deploying — that must NEVER be interrupted). After 20 such pings, reload
  // the extension once; the fresh SW finds the host and the settings page
  // reopens automatically (see __acInstallAutoReload in proceedAfterFileCheck).
  let __acNotReadyPings = 0;
  let __acInstallAutoReloaded = false;
  // AC-MV3 FIX (2026-08-07): the native host has connected AT LEAST ONCE in
  // this SW session. Used to stop the auto-reconnect loop after an uninstall
  // (or when the host was never installed): if the host NEVER connected and
  // connectNative keeps failing, retrying forever is useless (the uninstall
  // case — user VM 18:15: gens 2-50+ "host not found" with no end). We stop
  // after __acMaxNeverConnectedFailures and wait for a page-driven reconnect
  // (install UI z() → {cmd:"reconnect"}) or an extension reload instead.
  let __acEverConnected = false;
  const __acMaxNeverConnectedFailures = 8;

  // Buffer for native messages — replay to pages that connect late
  let nativeMsgBuffer = [];
  const MAX_BUFFER_SIZE = 100;

  // ======== CONNECTION MANAGEMENT ========

  /**
   * Open the native messaging port (bumps the connection generation and
   * starts the handshake).
   */
  function connect() {
    cleanup();
    __acConnGen++;
    __acConnecting = true;
    const gen = __acConnGen;
    console.log("[AC-MV3] Connecting to native host:", NATIVE_HOST, "(gen " + gen + ")");
    try {
      port = chrome.runtime.connectNative(NATIVE_HOST);
      port.onMessage.addListener(onMsg);
      port.onDisconnect.addListener(() => {
        // AC-MV3 FIX (2026-08-08): consume the disconnect reason — Chrome
        // logs "Unchecked runtime.lastError: Native host has exited." (and
        // "Specified native messaging host not found" on a failed
        // connectNative) if the onDisconnect callback never reads
        // chrome.runtime.lastError. Both are EXPECTED here: the host exits
        // during Emergency Repair (we taskkill the engine and drop the port)
        // and when the host is not installed.
        // AC-MV3 (2026-10-10): a "host not found" disconnect during the
        // uninstall release is the proof that the native is REALLY gone (the
        // lastError usually surfaces HERE, not right after connectNative) —
        // the next successful connect is the reinstall and forces the sync.
        const __discErr = chrome.runtime.lastError;
        void __discErr;
        if (__discErr && Date.now() < __acZoneReleasedUntil) __acUninstallDone = true;
        onDisc(gen);
      });
      portConnectedOk = false;
      if (chrome.runtime.lastError) {
        console.warn("[AC-MV3] Connect error:", chrome.runtime.lastError.message);
        // AC-MV3 (2026-10-10): a failed connect during the uninstall release is
        // the proof that the native is REALLY gone — the next successful connect
        // is the reinstall and must force the bundle sync (the throttle would
        // otherwise skip it and the helper would be missing until a reload).
        if (Date.now() < __acZoneReleasedUntil) __acUninstallDone = true;
        scheduleRetry();
      } else {
        console.log("[AC-MV3] Port created, starting handshake...");
        doHandshake(gen);
      }
    } catch(e) {
      console.error("[AC-MV3] Connect exception:", e.message);
      if (Date.now() < __acZoneReleasedUntil) __acUninstallDone = true;
      scheduleRetry();
    }
  }

  function cleanup() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (port) { try { port.disconnect(); } catch(e) {} port = null; }
    connected = false;
    __acConnecting = false;
  }

  /**
   * Send monitor info to native (type 67 = _Ma).
   * Matches original _iy() in file70.js:
   *   _Lk(_Ma, [..._9j._Zw].map(([,b])=>_il(_df(b.bounds)).add({dpi:b.dpiX})), a)
   * where _df(bounds)={x:left,y:top,w:width,h:height} and _il(rect)={x:x+w/2,y:y+h/2}.
   * So each entry = {x:centerX, y:centerY, dpi:dpiX}.
   *
   * Must run in SW because chrome.system.display is only available here.
   */
  function sendMonitorInfo() {
    return new Promise(resolve => {
      if (!chrome.system || !chrome.system.display) {
        console.warn("[AC-MV3] chrome.system.display not available, sending empty monitors");
        postMsg(67, []);
        resolve();
        return;
      }
      // AC-MV3 FIX (2026-08-10): populate the bundle's monitor map _Zw via
      // file13 _Sf (MV2 called it at startup; the SW never did — only the
      // onDisplayChanged path via file62_mv3 did). _Fo/_Lh/_Uk/_Kg (the
      // file71.html popups) and monitor-based actions read _Zw for
      // positioning — with an empty map the no-hook notice popup crashed
      // ("Cannot read properties of undefined (reading 'workArea')", VM
      // 2026-08-10) and the user got no feedback at all (z[800], FEATURES-MV3.md §7-4).
      try { if (typeof _Sf === "function") _Sf(() => {}); }
      catch (e) { console.warn("[AC-MV3] _Sf (_Zw populate) error:", e); }
      chrome.system.display.getInfo(displays => {
        try {
          const monitors = displays.filter(d => d.isEnabled).map(d => {
            const b = d.bounds || {};
            // _df: {x:left, y:top, w:width, h:height}; _il: center point
            const x = (b.left || 0) + (b.width || 0) / 2;
            const y = (b.top || 0) + (b.height || 0) / 2;
            return { x, y, dpi: d.dpiX || 96 };
          });
          console.log("[AC-MV3] Sending monitor info (type 67):", monitors.length, "displays");
          postMsg(67, monitors);
        } catch(e) {
          console.warn("[AC-MV3] Monitor info error:", e);
          postMsg(67, []);
        }
        resolve();
      });
    });
  }

  /**
   * Schedule the next reconnect attempt with exponential backoff (capped at
   * MAX_RECONNECT_DELAY). After __acMaxNeverConnectedFailures CONSECUTIVE
   * failures the loop switches to a SLOW 60 s retry instead of stopping: the
   * host can come back (a reinstall in another browser registers all branches)
   * and a fresh handshake restores gestures without any user action (user
   * report 2026-10-11: browser B needed Emergency Repair after A was
   * reinstalled). The old cap did not actually stop the loop — onConnError
   * called scheduleRetry unconditionally, so the log showed 90+ attempts
   * every ~9 s.
   */
  function scheduleRetry() {
    cleanup();
    if (errors >= __acMaxNeverConnectedFailures) {
      reconnectTimer = setTimeout(connect, 60000);
      return;
    }
    const delay = Math.min(MAX_RECONNECT_DELAY,
      Math.pow(Math.max(retries, errors) + 1, 0.4) * 1000);
    reconnectTimer = setTimeout(connect, delay);
  }

  // AC-MV3 FIX (2026-08-03): engine auto-install — MV2 (file61.js generator D)
  // unpacked the bundled engine file76.dat when the file check answered 2
  // ("AutoCtrl_2025.4.22.0.exe not found") and wrote it into the host folder
  // via the running native (type 250, chunked; the Zero proxy handles it).
  // The port dropped that branch, so the engine had to be copied by hand
  // (README section 6.2). Restored here.
  //
  // Stale processes: every reconnect spawns a new Zero -> new engine; the old
  // engine processes can linger and CRASH the fresh one on type 140
  // (ACCESS_VIOLATION 0xC0000005). Before unpacking we taskkill all engine
  // processes so the freshly written engine runs alone.
  /**
   * Unpack the bundled engine (file76.dat) and write it into the host folder
   * via native type 250 (chunked write). Never deletes files and never
   * hard-kills the engine — only taskkills stale engine processes.
   * @returns {Promise<void>}
   */
  function unpackBundledEngine() {
    return new Promise(resolve => {
      try {
        if (typeof _3t !== 'function' || typeof _4u !== 'function') {
          console.warn("[AC-MV3] unpackBundledEngine: _3t/_4u not available in bundle");
          resolve(false);
          return;
        }
        const url = chrome.runtime.getURL("file76.dat");
        const write = () => {
          // _3t(url, "binary") reads the bundled file76.dat and DECRYPTS it
          // (file13 _7g .dat byte-shift) - returns the raw engine bytes.
          _3t(url, "binary")(data => {
            if (!data) { console.warn("[AC-MV3] file76.dat read failed"); resolve(false); return; }
            // _4u writes in chunks (type 250); result 0 = success (MV2 _F).
            _4u("AutoCtrl_2025.4.22.0.exe", data)(res => {
              const ok = (res === 0 || res === false || res === undefined || res === null);
              console.log("[AC-MV3] Engine write result:", res, "->", ok ? "OK" : "FAILED");
              resolve(ok);
            });
          });
        };
        const runCmd = (cmd, cb) => {
          if (typeof _iw !== 'function') { cb(); return; }
          try { _iw(cmd)(() => cb()); } catch(e) { cb(); }
        };
        // Kill lingering engine processes (they crash the fresh one on 140).
        // IMPORTANT (2026-08-04): NO "del /Q /F AutoCtrl_*.exe" here! The
        // native answers type 260 as soon as cmd.exe STARTS (~7ms), NOT when
        // the command finishes — so del runs ASYNC and can delete the freshly
        // written engine right after write() ("file flashed and vanished"
        // symptom: engine started, host exited, then file check stayed 2).
        // The type-250 write overwrites any existing file anyway.
        runCmd("taskkill /F /IM AutoCtrl_2025.4.22.0.exe", () => {
          setTimeout(() => write(), 500);
        });
      } catch(e) {
        console.warn("[AC-MV3] unpackBundledEngine error:", e.message);
        resolve(false);
      }
    });
  }

  // AC-MV3 FIX (2026-08-07): does the engine FILE exist on disk? The file
  // check answer 2 means "missing OR still starting" — this disambiguates via
  // the running Zero (type 260 `if exist`, getStdout; cmd CWD == the engine
  // data dir, verified by the [AC-DIAG] listing). resolve(true) when the
  // check cannot run — the caller then keeps the poll/give-up path.
  /**
   * Disambiguate the file-check answer 2 ("missing OR still starting"): ask
   * the native shell whether the engine file actually exists on disk.
   * @param {number} gen — connection generation (stale ports must not act)
   * @returns {Promise<boolean>} true if the file exists
   */
  function __acEngineFileExists(gen) {
    return new Promise(resolve => {
      if (typeof _iw !== 'function') { resolve(true); return; }
      try {
        _iw('if exist AutoCtrl_2025.4.22.0.exe (echo 1) else (echo 0)', ".", true)(r => {
          if (gen !== __acConnGen) { resolve(false); return; }
          const out = r && r.stdout ? String(r.stdout).trim() : "";
          resolve(out === "1");
        });
      } catch(e) { resolve(true); }
    });
  }

  // AC-MV3 DIAG (2026-08-05): empirically check whether the native engine ever
  // creates .tabs/.sess files (the MV2 forfiles cleanup — FEATURES-MV3.md §7-11 — suggests
  // they can accumulate; none seen on the dev machine so far).
  //
  // v2: uses getStdout (type 260 stdout capture — MV2 file30.js uninstall flow:
  // `_iw("dir /B *.exe", ".", !0)` → a.stdout), so NO temp file and NO _If/type
  // 255 read is involved. Lists BOTH the cmd CWD (to see where cmd actually
  // runs — the v1 temp-file failure suggests cmd CWD != engine data dir) and
  // the engine data dir by ABSOLUTE path (%LOCALAPPDATA%\AutoControl — where
  // settings.dat lives, confirmed on the dev machine). Quoting verified
  // locally: `cmd /S /C "echo [CWD] & dir /b & echo [DATA-DIR] & dir /b
  // "%LOCALAPPDATA%\AutoControl""` parses and lists both.
  // Throttled to once per 5 minutes (no log spam on reconnect loops).
  let __acLastDirDiag = 0;
  const __acDirDiagMinMs = 5 * 60 * 1000;
  /**
   * List the native data folder via type 260 getStdout (diagnostics only,
   * throttled after a successful connect).
   */
  function __acDiagListNativeDir() {
    try {
      const now = Date.now();
      if (now - __acLastDirDiag < __acDirDiagMinMs) return;
      if (typeof _iw !== 'function') {
        console.warn("[AC-DIAG] _iw not available — native folder listing skipped");
        return;
      }
      __acLastDirDiag = now;
      // Show the ACTUAL paths (cmd CWD %CD%, LOCALAPPDATA as seen by the
      // engine) + listings of CWD, the data dir and the LOCALAPPDATA parent —
      // 2026-08-05 finding: the engine's cmd sees 3 files (no settings.dat)
      // while the real %LOCALAPPDATA%\AutoControl has 4 → the engine runs
      // with a different CWD/env than expected.
      _iw('echo [CD]=%CD% & echo [APPDATA]=%LOCALAPPDATA% & echo [CWD] & dir /b & echo [DATA-DIR] & dir /b "%LOCALAPPDATA%\\AutoControl" & echo [PARENT] & dir /b "%LOCALAPPDATA%"', ".", true)(r => {
        try {
          const out = r && r.stdout ? String(r.stdout) : "";
          if (out) {
            console.log("[AC-DIAG] Native folder listing (type 260 stdout):\n" + out);
            // dir /b lines end with CRLF — match per line (the $ anchor alone
            // would never hit: the string ends with \n, not .sess).
            const hasSess = out.split(/\r?\n/).some(l => /\.(tabs|sess)$/i.test(l.trim()));
            console.log("[AC-DIAG] .tabs/.sess present:", hasSess ? "YES" : "no");
          } else {
            console.warn("[AC-DIAG] no stdout in response; raw:", JSON.stringify(r));
          }
        } catch(e) { console.warn("[AC-DIAG] listing log failed:", e.message); }
      });
    } catch(e) {
      console.warn("[AC-DIAG] native folder listing failed:", e.message);
    }
  }

  // AC-MV3 FIX (2026-08-05, FEATURES-MV3.md §7-11): forfiles cleanup of old .tabs/.sess
  // files — port of MV2 file61.js generator D:
  //   !G++ && !_nt("noStupEvt") { for(let c of ["tabs","sess"])
  //   _iw(`forfiles /m *.${c} /d -10 /c "cmd /c del /F /Q @path"`)(); _Wo(_Vs) }
  // The native engine writes these internal session snapshots into its data
  // dir; forfiles deletes only files OLDER THAN 10 days (/d -10) — pure
  // housekeeping. The engine's cmd CWD == the data dir (verified 2026-08-05
  // via the [AC-DIAG] listing), so the bare `*.tabs`/`*.sess` mask hits the
  // right folder.
  // Runs ONCE per SW session (MV2's !G++ counter); skipped when the
  // `noStupEvt` flag is set (MV2 _co sets it right before an update-triggered
  // reload). Fire-and-forget: the native acks type 260 when cmd STARTS — the
  // async del is fine here (nothing depends on the deleted files, unlike the
  // engine-write path where it caused "file flashed and vanished").
  let __acForfilesDone = false;
  /**
   * Clean up session/tab files older than 10 days (forfiles) — once per SW
   * session, skipped on noStupEvt, matching the MV2 behavior.
   */
  function __acForfilesCleanup() {
    if (__acForfilesDone || typeof _iw !== 'function') return;
    __acForfilesDone = true;
    chrome.storage.local.get(["noStupEvt"], items => {
      if (items && items.noStupEvt) {
        console.log("[AC-FORFILES] skipped (noStupEvt set — right after update reload)");
        return;
      }
      try {
        for (const ext of ["tabs", "sess"]) {
          _iw('forfiles /m *.' + ext + ' /d -10 /c "cmd /c del /F /Q @path"')(() => {});
        }
        console.log("[AC-FORFILES] cleanup scheduled: *.tabs / *.sess older than 10 days");
      } catch(e) {
        console.warn("[AC-FORFILES] cleanup failed:", e.message);
      }
    });
  }

  // AC-MV3 FIX (2026-08-06): orphaned-engine cleanup at connect.
  // Every connectNative spawns a NEW Zero→engine pair; a dead SW generation
  // leaves its engine orphaned (detached from Zero, holds global hooks — TWO
  // engine processes after browser start, one lingering after close). Kill
  // ONLY engines whose Zero parent is dead (wmic) — a LIVE pair of another
  // browser must keep working. Runs at handshake start BEFORE the file check
  // (our engine is not spawned yet). Disabling it did NOT fix the reinstall
  // issue (root cause: the installer wipes the engine file —
  // __acEngineFileExists/__acEngineDeploys). Details: AGENTS.md.
  const ORPHAN_KILL_ENABLED = true;
  let __acOrphanScanDone = false;
  /**
   * Kill orphan engine processes whose Zero launcher is dead (wmic scan).
   * Live engine/launcher pairs of other browsers are never touched.
   * @param {number} gen — connection generation guard
   */
  function __acKillOrphanEngines(gen) {
    if (__acOrphanScanDone || typeof _iw !== 'function') return;
    __acOrphanScanDone = true;
    const scan = (name, cb) => {
      try {
        _iw("wmic process where \"name='" + name + "'\" get ProcessId,ParentProcessId /FORMAT:CSV", ".", true)(r => {
          cb(r && r.stdout ? String(r.stdout) : "");
        });
      } catch(e) { cb(""); }
    };
    scan("AutoCtrl_2025.4.22.0.exe", engOut => {
      if (gen !== __acConnGen) return;
      scan("AutoControlZero.exe", zeroOut => {
        if (gen !== __acConnGen) return;
        try {
          // wmic /FORMAT:CSV lines: Node,ProcessId,ParentProcessId
          const zeroPids = new Set();
          for (const line of zeroOut.split(/\r?\n/)) {
            const p = line.trim().split(',');
            if (p.length >= 3 && /^\d+$/.test(p[1])) zeroPids.add(Number(p[1]));
          }
          const orphans = [];
          for (const line of engOut.split(/\r?\n/)) {
            const p = line.trim().split(',');
            if (p.length >= 3 && /^\d+$/.test(p[1]) && !zeroPids.has(Number(p[2]))) {
              orphans.push({ pid: Number(p[1]), parent: Number(p[2]) });
            }
          }
          if (!orphans.length) {
            console.log("[AC-ORPHAN] scan: no orphan engines (all Zero parents alive or none running)");
            return;
          }
          for (const o of orphans) {
            console.warn("[AC-ORPHAN] killing orphan engine pid=" + o.pid +
              " (Zero parent " + o.parent + " is dead)");
            try { _iw("taskkill /F /PID " + o.pid)(() => {}); } catch(e) {}
          }
        } catch(e) {
          console.warn("[AC-ORPHAN] scan failed:", e.message);
        }
      });
    });
  }

  // Success path of doHandshake's file check (10/20/67 -> window enum -> 72 ->
  // config chain -> 21). Extracted so the "engine missing" branch can re-run
  // the check after unpackBundledEngine() and then continue here.
  /**
   * Continue the handshake after the file check: engine deploy/re-deploy,
   * reconnect bookkeeping, config-chain start (with force on reconnect),
   * startup event and repair/install UX flags.
   */
  function proceedAfterFileCheck() {
    // Guard: a second (stale) chain must not re-run the handshake body.
    if (handshakeDone) {
      console.log("[AC-MV3] proceedAfterFileCheck skipped (handshake already done)");
      return;
    }
    // AC-MV3 (2026-10-10): after an uninstall, the FIRST successful connect that
    // follows a FAILED one (__acUninstallDone) is the reinstall — leave the
    // release window and FORCE the bundle sync (the 60 s throttle would skip it
    // and the zone helper would stay missing until an extension reload; user
    // report 2026-10-10). A connect that happens mid-uninstall (host still
    // registered) must NOT clear the window — the helper must stay down until
    // the uninstaller has finished.
    if (__acUninstallDone) {
      __acUninstallDone = false;
      __acZoneReleasedUntil = 0;
      __acNativeCheckForce = true;
      console.log("[AC-MV3-NATIVE] native is back after the uninstall — forcing the bundle sync");
    }
    portConnectedOk = true;
    connected = true;
    __acConnecting = false;
    __acEverConnected = true;
    connectTime = Date.now();
    retries = 0; errors = 0;
    startupSent = false; // reset for new connection
    type72Sent = false;
    handshakeDone = false;

    // DIAG (2026-08-05): log the native data folder contents on a good connect
    // (fire-and-forget; throttled).
    __acDiagListNativeDir();

    // FIX (2026-08-05, FEATURES-MV3.md §7-11): forfiles cleanup of old .tabs/.sess files
    // (once per SW session).
    __acForfilesCleanup();

    // AC-MV3 FIX (2026-08-07): persist the native-installed flag. MV3 never
    // wrote it (file61.js D() isn't in the bundle) — the settings page reads
    // `natHostInstalled` to decide install-UI vs "Something went wrong"
    // (file2.js `_nd` branch). Without this the install pane would re-appear
    // after every reload even with the native working. Triggers the debounced
    // storage.onChanged config rebuild — harmless (idempotent).
    // 2026-10-11: also clear `__acUninstalling` HERE (any successful handshake
    // means the native is back) — clearing it only in the __acUninstallDone
    // branch could leave a stale marker when the browser never reconnected
    // inside the 120 s release window, which would block the install-pane
    // watcher (mv3_shim.js) after a later reinstall.
    try { chrome.storage.local.set({ natHostInstalled: true, __acUninstalling: 0 }); } catch(e) {}
    __acNotReadyPings = 0;

    // AC-MV3 FIX (2026-08-08): Emergency Repair completion — the repair
    // RELOADED the SW (the MV2 background-page reload equivalent — see
    // __acEmergencyRestartNative). This FRESH SW just connected; show the
    // MV2 " OK " badge (flag was persisted in storage before the reload).
    // If the native is gone, the flag stays and the next successful connect
    // shows OK — acceptable.
    try {
      chrome.storage.local.get(["__acRepairBadge"], items => {
        if (items && items.__acRepairBadge) {
          chrome.storage.local.remove("__acRepairBadge");
          try {
            chrome.action.setBadgeBackgroundColor({ color: "#0F0" });
            chrome.action.setBadgeText({ text: " OK " });
          } catch(e) {}
          setTimeout(() => { try { chrome.action.setBadgeText({ text: "" }); } catch(e) {} }, 2000);
          console.log("[AC-MV3] Emergency repair complete — badge OK");
        }
      });
    } catch(e) {}

    // AC-MV3 FIX (2026-08-12, FEATURES-MV3.md §7-15): Emergency Repair
    // DIAGNOSTICS — __acEmergencyRestartNative persisted the one-shot
    // showNotif/diagnostics flags here (MV2: background-page localStorage,
    // file34 `_nt("showNotif")` branch). Replicate the MV2 flow with the now
    // working MV3 popup (_Fo → scripting.executeScript, shim): stuck keys →
    // _Kg (REPAIR COMPLETE + wildcard/Ignore-synthetic-input advice), foreign
    // profile → _Ht (window + report advice). Slight delay so the badge
    // settles first; failures are silent (popup is best-effort UX).
    try {
      chrome.storage.local.get(["__acRepairDiag"], items => {
        const d = items && items.__acRepairDiag;
        if (!d) {
          console.warn("[AC-MV3] repair diag: NOT found in storage (badge present, diagnostics missing) — repair ran without showNotif/diagnostics flags (update cycle / non-menu path)?");
          return;
        }
        console.warn("[AC-MV3] repair diag FOUND: show=" + !!d.showNotif + " downKeys=" + ((d.diagnostics && Array.isArray(d.diagnostics.downKeys)) ? d.diagnostics.downKeys.length : "n/a") + " actWinMine=" + (d.diagnostics && d.diagnostics.actWinMine));
        chrome.storage.local.remove("__acRepairDiag");
        const c = d.diagnostics;
        setTimeout(() => {
          try {
            if (!c) { console.warn("[AC-MV3] repair diag: diagnostics payload empty — nothing to show"); return; }
            if (Array.isArray(c.downKeys) && c.downKeys.length) {
              if (typeof _Kg === "function") { console.warn("[AC-MV3] repair diag: showing _Kg with " + c.downKeys.length + " stuck keys"); _Kg(c.downKeys); }
              else console.warn("[AC-MV3] repair diag: _Kg MISSING in bundle");
            } else if (c.actWinMine === 0) {
              console.warn("[AC-MV3] repair diag: foreign profile — showing _Ht");
              const b = c.lastFocusId || c.focusedId || (c.hndlToId && c.hndlToId[c.focusWin]);
              if (typeof _Ht === "function") {
                if (b && typeof _Ms === "function") _Ms(b, true, win => { try { _Ht(win); } catch(e) {} });
                else _Ht(null);
              }
              else console.warn("[AC-MV3] repair diag: _Ht MISSING in bundle");
            } else {
              console.warn("[AC-MV3] repair diag: no stuck keys and own profile (actWinMine=" + c.actWinMine + ") — MV2 shows nothing in this case");
            }
          } catch(e) { console.warn("[AC-MV3] repair diagnostics failed:", e.message); }
        }, 700);
      });
    } catch(e) {}

    // AC-MV3 FIX (2026-08-07): the install flow auto-reloaded the extension
    // (fresh-install host-not-found cache — see the type-920 branch). Reopen
    // the settings page now that the fresh SW connected, so the user lands on
    // the settings instead of a closed install pane. (Emergency Repair does
    // NOT set this flag — it reloads only the open page, MV2 semantics.)
    try {
      chrome.storage.local.get(["__acInstallAutoReload"], items => {
        if (items && items.__acInstallAutoReload) {
          chrome.storage.local.remove("__acInstallAutoReload");
          console.log("[AC-MV3] Install auto-reload pending — opening options page");
          try { chrome.runtime.openOptionsPage(); } catch(e) {}
        }
      });
    } catch(e) {}

    // CRITICAL: Record _Sk (daily offset) at handshake time — same value native uses.
    // Native encodes trigger IDs as triggerIndex + _Sk, so we must capture _Sk here.
    handshakeSk = Date.now() / 864E5 | 0;
    // AC-MV3 FIX (2026-09-04): keep the BUNDLE's _Sk in sync with our
    // handshakeSk. mv3_native_shim.js sets `_Sk = Date.now()/864E5|0` on
    // EVERY nativeConfigReady (incl. force config refresh after a settings
    // save) — after midnight that drifts from the handshake value the
    // engine actually encodes with → z[750] decodes every 750 id off by one
    // day → triggerId wrong → actions silently never execute while the SW
    // gate logs "executing" (user 2026-09-04: all wheel actions died after
    // editing an action). The shim's _Sk is a bundle global (accessible as a
    // free variable here) — overwrite it with the authoritative handshakeSk
    // (and again right before each 750 dispatch, see __acDispatchTrigger750).
    try { _Sk = handshakeSk; } catch(e) {}
    console.log("[AC-MV3] _Sk (daily offset) captured at handshake:", handshakeSk);

    // AC-CAPTURE heal: a fresh engine (escalation reconnect) starts with
    // capture OFF — reset the flood counters and give it 8s to prove itself
    // before the last-resort SW reload.
    if (__acCaptureStage === 2) {
      console.warn("[AC-CAPTURE] fresh engine after reconnect — flood must stop");
      __acRaw760 = 0;
      __acRaw760Start = 0;
      __acCaptureHealAt = Date.now() + 8000;
    }

    // CRITICAL FIX: Handshake order must EXACTLY match original (file61.js generator D):
    //   type 10 → 20 → 67(monitors, _iy) → [WINDOW ENUM _Ry/_oj] → 72 → [CONFIG CHAIN _lr/_Gf → type 60] → 21 (LAST)
    //
    // The SW sends 10/20/67, then broadcasts "nativeConfigReady" to the page.
    // The PAGE runs window enumeration (_Ry/_oj) → sends "windowEnumDone" → SW sends 72.
    // The PAGE then runs config chain (_lr/_Gf → type 60) → sends "configLoaded" → SW sends 21.
    //
    // NOTE: type 67 (monitors) MUST be sent by the SW, not the page/content script,
    // because chrome.system.display.getInfo is only available in the SW context.
    //
    // CRITICAL: Do NOT send type 40! The original never sends type 40 during startup.
    // Type 40 is only sent by _0d() when the user opens a combo editor / gesture tester.
    // Sending type 40 with `true` puts native into raw capture mode, suppressing type 750.

    const cv = (navigator.userAgent.match(/\bchrome\/(\d+)/i) || [0,"0"])[1]|0;
    chrome.storage.local.get(["installTime", "switchStates"], items => {
      const iTime = items.installTime || Date.now()/1E3|0;
      // Original file10 computes _fr by filtering UA tokens via .in(); the
      // bundle evaluated with the BROKEN .in, so _fr is unfiltered garbage.
      // Recompute the variant exactly like the original: filter out the
      // standard UA tokens → [] in modern Chrome.
      const variant = (navigator.userAgent.match(/\w+(?=\/\d+\b)/g) || [])
        .filter(x => !["Mozilla", "AppleWebKit", "Chrome", "Safari", "Version"].includes(x));
      console.log("[AC-MV3] Sending init (type 20), iTime:", iTime, "crVer:", cv, "variant:", JSON.stringify(variant));
      postMsg(20, { iTime, crVer: cv, variant });

      // Small delay for native to process init
      setTimeout(() => {
        // Send monitor info (type 67 = _Ma) — matches original _iy().
        sendMonitorInfo().then(() => {
          // SW handshake is complete (10→20→67): the config chain may now run.
          // SW-BRAIN: dispatch directly to the in-SW core engine (window enum →
          // type 72 → config chain → type 60 → type 21), and also notify the
          // settings page for UI state.
          handshakeDone = true;
          // AC-MV3 FIX (2026-08-07): dispatch with force:true so the bundle's
          // configChainStarted guard (mv3_native_shim.js) is RESET on a
          // reconnect — otherwise the config chain never re-runs after the
          // native reconnects (e.g. after a native reinstall/repair that kills
          // the host): no type 60, no type 21 → the fresh engine never starts
          // emitting triggers (user VM 16:59: engine up but hotkeys dead;
          // log: "Config chain already started, skipping duplicate
          // nativeConfigReady"). force is a no-op on the first handshake.
          __acDispatch({ type: "nativeConfigReady", connected: true, time: connectTime, force: true });
          broadcast({ type: "nativeConfigReady", connected: true, time: connectTime, force: true });
          console.log("[AC-MV3] Running in-SW config chain: window enum → 72 → config → 21");
        });
      }, 50);
    });

    // Keepalive alarm
    chrome.alarms.create("ac-keepalive", { periodInMinutes: 1 });
    startKeepalive();

    // The auto-reload flag is consumed; re-arm it for the next failure episode.
    try { chrome.storage.local.remove("__acAutoReloaded"); } catch(e) {}

    console.log("[AC-MV3] Native connected successfully!");
    // Broadcast nativeConfigReady above (inside the storage.get callback) is the
    // primary signal telling the page to run window enum + config chain.

    // AC-MV3 NATIVE BUNDLE SYNC (2026-10-10): verify the deployed engine + zone
    // helper against the bundled payloads (patched engine / helper) and deploy
    // them when missing or outdated. Delayed so the config chain settles first;
    // throttled inside (__acEnsureNativeBundle).
    setTimeout(() => { try { __acEnsureNativeBundle(); } catch (e) {} }, 2500);
  }

  // Kill lingering AutoCtrl engine processes via the CURRENT native connection
  // (type 260 cmd). Orphaned engines (from Zeros whose ports died) crash the
  // Zero answers the file check with 2 while the engine is STILL STARTING
  // (even when the engine file is already in place) - the engine needs a
  // moment to come up after Zero spawns it. After the unpack, POLL the file
  // check instead of failing and reconnecting: every reconnect spawns a new
  // Zero -> new engine process, lingering duplicates crash the engine on
  // type 140. Polling gives the engine time and keeps a single process.
  /**
   * Poll the file check until the engine is ready or the attempts run out.
   * @param {number} tries — max attempts
   * @param {number} intervalMs — delay between attempts
   * @param {number} gen — connection generation guard
   * @returns {Promise<boolean>} true when the engine is ready
   */
  function waitForEngineReady(tries, intervalMs, gen) {
    return new Promise(resolve => {
      let n = 0;
      const step = () => {
        if (gen !== __acConnGen) { resolve(false); return; } // superseded port
        n++;
        postWithCb(10, { fileName: "AutoCtrl_2025.4.22.0.exe" }, 9000)
          .then(r2 => {
            if (gen !== __acConnGen) return; // superseded — do not act
            if (r2 !== 2 && r2 !== undefined && r2 !== null && r2 !== "CB-TIMEOUT") {
              console.log("[AC-MV3] Engine ready (file check answer:", r2, ") after", n, "poll(s)");
              resolve(true);
              return;
            }
            if (n >= tries) { resolve(false); return; }
            setTimeout(step, intervalMs);
          })
          .catch(() => {
            if (gen !== __acConnGen) return; // superseded — do not act
            if (n >= tries) { resolve(false); return; }
            setTimeout(step, intervalMs);
          });
      };
      step();
    });
  }

  /**
   * Full handshake: file check (10) → init (20) → monitors (67) → window
   * enum (335/400) → switch states (72) → config chain → startup (21, LAST).
   * @param {number} gen — connection generation
   */
  function doHandshake(gen) {
    console.log("[AC-MV3] Handshake: sending file check (type 10)...");
    // AC-MV3 FIX (2026-08-06): kill orphaned engines from dead SW generations
    // BEFORE our file check spawns the fresh pair (fire-and-forget, gen-guarded).
    // TEMP (2026-08-07): gated by ORPHAN_KILL_ENABLED while testing without it.
    if (ORPHAN_KILL_ENABLED) __acKillOrphanEngines(gen);
    // Send file check first (original protocol)
    postWithCb(10, { fileName: "AutoCtrl_2025.4.22.0.exe" }, 9000)
      .then(r => {
        if (gen !== __acConnGen) return; // superseded connection
        console.log("[AC-MV3] Handshake response:", r);
        if (r === undefined || r === null || r === "CB-TIMEOUT") {
          console.warn("[AC-MV3] File check failed, response:", r);
          onConnError("native not found", gen);
          return;
        }

        // AC-MV3 FIX: engine auto-install (MV2 file61.js D). Answer 2 =
        // engine missing OR still starting. CLEAN FLOW (no del, no nuke, no
        // reload, no reconnect loop): poll → unpack file76.dat once per
        // session (taskkill stale engine processes; NO `del /Q /F` — the
        // native acks type 260 when cmd.exe STARTS, ~7ms) → poll on the SAME
        // port → one clean reconnect → give up with guidance.
        // Details: Docs/FEATURES-MV3.md §7-3.
        if (r === 2) {
          if (!__acEngineUnpackAttempted) {
            console.warn("[AC-MV3] Engine missing/starting (answer 2) — waiting for it to come up");
            waitForEngineReady(3, 1000, gen).then(ready => {
              if (gen !== __acConnGen) return;
              if (ready) { proceedAfterFileCheck(); return; }
              __acEngineUnpackAttempted = true;
              __acEngineDeploys++;
              console.warn("[AC-MV3] Engine not up — unpacking file76.dat → AutoCtrl_2025.4.22.0.exe");
              unpackBundledEngine().then(ok => {
                if (gen !== __acConnGen) return; // superseded
                if (!ok) {
                  console.warn("[AC-MV3] Engine unpack failed — manual copy required (see README section 6.2)");
                  onConnError("engine unpack failed", gen);
                  return;
                }
                // Reset retry counters for a fast single reconnect cycle.
                retries = 0; errors = 0;
                console.log("[AC-MV3] Engine written — polling on the same port (MV2 style)");
                waitForEngineReady(5, 1000, gen).then(ready2 => {
                  if (gen !== __acConnGen) return; // superseded
                  if (ready2) { proceedAfterFileCheck(); return; }
                  // Zero may only start the engine at ITS own startup — one
                  // clean reconnect; the fresh Zero finds the file.
                  console.warn("[AC-MV3] Engine written but Zero did not pick it up — clean reconnect");
                  handshakeDone = false;
                  startupSent = false;
                  type72Sent = false;
                  if (port) { try { port.disconnect(); } catch(e) {} port = null; }
                  connected = false;
                  scheduleRetry();
                });
              });
            });
          } else {
            // Unpack already attempted this session — poll patiently, then
            // check whether the engine FILE actually exists: the native
            // installer (Reinstall/Repair) DELETES it, so a re-deploy must
            // be possible even after an earlier deploy this session (user VM
            // 2026-08-07: SW reported "Engine still missing after unpack"
            // right after a reinstall wiped the file). NO onConnError
            // (infinite loop), NO nukeHostTree, NO chrome.runtime.reload.
            waitForEngineReady(5, 1000, gen).then(ready3 => {
              if (gen !== __acConnGen) return;
              if (ready3) { proceedAfterFileCheck(); return; }
              __acEngineFileExists(gen).then(exists => {
                if (gen !== __acConnGen) return; // superseded
                if (!exists && __acEngineDeploys < 2) {
                  // File is gone despite our earlier deploy — the installer
                  // wiped it. Re-deploy (capped: no infinite deploy loop).
                  __acEngineDeploys++;
                  console.warn("[AC-MV3] Engine file missing on disk after earlier deploy — re-unpacking (removed by reinstall?)");
                  console.warn("[AC-MV3] Engine not up — unpacking file76.dat → AutoCtrl_2025.4.22.0.exe");
                  unpackBundledEngine().then(ok => {
                    if (gen !== __acConnGen) return; // superseded
                    if (!ok) {
                      console.warn("[AC-MV3] Engine unpack failed — manual copy required (see README section 6.2)");
                      onConnError("engine unpack failed", gen);
                      return;
                    }
                    // Reset retry counters for a fast single reconnect cycle.
                    retries = 0; errors = 0;
                    console.log("[AC-MV3] Engine written — polling on the same port (MV2 style)");
                    waitForEngineReady(5, 1000, gen).then(ready2 => {
                      if (gen !== __acConnGen) return; // superseded
                      if (ready2) { proceedAfterFileCheck(); return; }
                      // Zero may only start the engine at ITS own startup —
                      // one clean reconnect; the fresh Zero finds the file.
                      console.warn("[AC-MV3] Engine written but Zero did not pick it up — clean reconnect");
                      handshakeDone = false;
                      startupSent = false;
                      type72Sent = false;
                      if (port) { try { port.disconnect(); } catch(e) {} port = null; }
                      connected = false;
                      scheduleRetry();
                    });
                  });
                  return;
                }
                console.error("[AC-MV3] Engine still missing after unpack — giving up. Check Task Manager for orphaned AutoCtrl_*.exe / AutoControlZero.exe processes (duplicates crash the fresh engine).");
                console.error("[AC-MV3] Manual fallback: copy AutoControl_native\\patched\\AutoCtrl_2025.4.22.0.v19.exe over %UserProfile%\\AppData\\Local\\AutoControl\\AutoCtrl_2025.4.22.0.exe and reload the extension (README section 6.2).");
                if (port) { try { port.disconnect(); } catch(e) {} port = null; }
                connected = false;
              });
            });
          }
          return;
        }

        proceedAfterFileCheck();
      })
      .catch(err => {
        if (gen !== __acConnGen) return; // superseded connection — ignore
        console.warn("[AC-MV3] Handshake failed:", err.message);
        onConnError("init failed", gen);
      });
  }

  // Called by the page (via cmd "windowEnumDone") once _Ry/_oj window enumeration completes.
  // Sends type 72 (switch states) — strictly AFTER window enum, matching the original
  // file61.js generator D ordering: window enum → type 72 → config → type 21.
  /**
   * Send the switch states (type 72) for the current handshake (once).
   */
  function sendType72() {
    if (!connected || !handshakeDone || type72Sent) return;
    type72Sent = true;
    chrome.storage.local.get(["switchStates"], items => {
      const states = items.switchStates || {};
      console.log("[AC-MV3] Window enum done — sending switch states (type 72)...");
      postMsg(72, { states });
    });
  }

  // Called by the page (via cmd "configLoaded") once _lr/_Gf config chain is complete.
  // Sends type 21 (startup) — strictly AFTER config, matching the original file61.js
  // generator D ordering: type 10→20→67→[windowEnum]→72→[config chain→type 60]→21 (LAST).
  //
  // CRITICAL: Do NOT send type 40! In the original MV2, type 40 (_Qr) is NEVER sent
  // during startup — it is only sent by _0d() when the user opens a combo editor or
  // gesture tester. Sending type 40 with `true` puts native into "raw capture mode"
  // (type 760 events flow to y callback), which SUPPRESSES normal trigger matching
  // (type 750 events stop). This was the root cause of type 750 never arriving.
  /**
   * Finish startup: fire the "On startup" trigger event once per session
   * (after type 21), matching MV2 semantics.
   */
  function finishStartup() {
    if (!connected || !handshakeDone || startupSent) {
      console.log("[AC-MV3] finishStartup skipped (connected=" + connected + " startupSent=" + startupSent + ")");
      return;
    }
    startupSent = true;
    startupSentTime = Date.now();
    first750Time = 0;
    console.log("[AC-MV3] Config chain done by page — sending type 21 (startup)");

    // Type 21 = startup signal. In original this was the VERY LAST message in handshake.
    // Native starts emitting type 750 trigger events after receiving this.
    postMsg(21, null);

    // AC-MV3 FIX (2026-08-10, `_Wo(_Vs)`): fire the "On startup" trigger
    // event. MV2 file61.js D() called _Wo(_Vs) once per session right after
    // type 21 (`!G++ && !_nt("noStupEvt")`) — this is the "On startup" event
    // (file68.js: [_Vs]:{name:"On startup"}) that users can bind actions to.
    // The port never called it → such triggers NEVER fired. _Wo(c) sends a
    // type-50 event batch to native ONLY when _uk[c] is set (a trigger uses
    // the event) and skips _8o dispatch for _Vs — so the call is a no-op
    // when no startup trigger is configured, and a real trigger otherwise.
    // noStupEvt parity: _co sets it before an update reload (in the SW it is
    // in-memory localStorage — it does not survive chrome.runtime.reload(),
    // so after a repair the event DOES fire; acceptable, even desirable).
    if (!__acStartupEvtSent && !_j("noStupEvt")) {
      __acStartupEvtSent = true;
      try { _Wo(_Vs); }
      catch (e) { console.warn("[AC-MV3] _Wo(_Vs) failed:", e); }
    }

    // No startup config re-send: proven useless (2026-08-02) — the native
    // skips byte-identical configs, and re-registering with block:true does not
    // heal the pass-through. The working fix is STRIP_RBTN_BLOCK above (the
    // sent config matches the fresh-install shape: no type-0/type-4 key-2
    // entries).
  }

  // Settings page saved changes → re-run the in-SW config chain so _ek/_pg/_su
  // stay in sync with what native re-registered (type 60).
  /**
   * Re-run the config chain in the SW (used by the live config rebuild and
   * the auto-heal path).
   */
  function refreshConfigInSW() {
    if (!connected || !handshakeDone) return;
    console.log("[AC-MV3] Config changed by settings page — refreshing in-SW config chain");
    __acDispatch({ type: "nativeConfigReady", connected: true, time: connectTime, force: true });
    broadcast({ type: "nativeConfigReady", connected: true, time: connectTime, force: true });
  }

  /**
   * Native connection error handler (stale-generation safe).
   * @param {string} reason — error description
   * @param {number} gen — connection generation the error belongs to
   */
  function onConnError(reason, gen) {
    if (gen !== undefined && gen !== __acConnGen) return; // stale port — ignore
    // AC-MV3 (2026-10-10): the file-check timeout is the other "host really
    // gone" signal during the uninstall release (see __acUninstallDone).
    if (reason === "native not found" && Date.now() < __acZoneReleasedUntil) __acUninstallDone = true;
    connected = false;
    // CRITICAL (2026-08-04): reset the handshake state so a RECONNECT re-runs
    // the FULL handshake (file check → init 20 → 67 → config → 21). Without
    // this the guard in proceedAfterFileCheck skipped the re-init and the
    // restarted engine got NO type 20 → it exited ~1s later ("Native host has
    // exited") — seen in gens 8-10 of the 00:54 log.
    handshakeDone = false;
    startupSent = false;
    type72Sent = false;
    if (port) { try { port.disconnect(); } catch(e) {} port = null; }
    // Verified install path (2026-08-03, README section 4.1): the UI installer
    // ("Reinstall native component" twice, second = Repair) deploys
    // AutoControlZero.exe + manifest + the HKCU NativeMessagingHosts registry
    // key (a plain folder copy alone does NOT register the host). The engine
    // AutoCtrl_2025.4.22.0.exe is deployed by the EXTENSION itself from
    // file76.dat (patched build) and the zone helper from ac_zone_helper.dat —
    // no manual copying is needed (2026-10-10).
    console.warn("[AC-MV3] Native connection failed (" + reason + "). " +
      "Install steps: in the extension choose 'Reinstall native component' twice " +
      "(second time 'Repair installation'); the extension then deploys the patched " +
      "engine and the zone helper itself. Reload the extension if the connection " +
      "does not come up (see README.md S4).");
    scheduleRetry();
  }

  /**
   * Native port disconnect handler: consumes chrome.runtime.lastError, cleans
   * up, and schedules a reconnect (unless the failure cap was reached).
   * @param {number} gen — connection generation the port belonged to
   */
  function onDisc(gen) {
    if (gen !== __acConnGen) return; // stale port — must not touch the current one
    const wasConnected = portConnectedOk;
    const lived = connectTime ? Date.now() - connectTime : 0;
    port = null; connected = false; portConnectedOk = false;
    __acConnecting = false;
    // Same reset as onConnError: a reconnect must re-run the FULL handshake
    // (init 20 etc.) for the restarted engine.
    handshakeDone = false;
    startupSent = false;
    type72Sent = false;

    // Diagnostic (2026-08-04): the engine can start (file check 0) and then
    // die ~1s later — usually a SECOND AutoControl client (e.g. the MV2
    // extension or an orphaned Zero from the installer) spawning its own
    // engine → 140 crash. Warn when the host exits suspiciously fast.
    if (wasConnected && lived > 0 && lived < 5000) {
      console.warn("[AC-MV3] Host exited " + lived + "ms after connect — engine may have crashed. " +
        "Check Task Manager for extra AutoCtrl_2025.4.22.0.exe / AutoControlZero.exe " +
        "processes and for a second loaded AutoControl extension (MV2).");
    }

    if (!wasConnected) errors++;
    else if (lived < 500) retries = Math.min(3, retries + 0.5);
    else if (lived > 3000) retries = 0;

    // AC-MV3 FIX (2026-08-07, reworked 2026-10-11): after N CONSECUTIVE
    // failed connects (host gone: uninstalled, never installed, broken
    // install) the FAST loop stops — but a SLOW 60 s retry continues (see
    // scheduleRetry), because the host can come back and must then be picked
    // up without any user action. User report 2026-10-11: browser B needed
    // Emergency Repair after A reinstalled the component — the old "stop
    // forever" was also not actually in effect (onConnError scheduled its
    // own fast retry, so the log showed 90+ attempts every ~9 s); the slow
    // retry makes the intent explicit AND keeps auto-recovery.
    // `errors` counts CONSECUTIVE failures: it resets on every successful
    // handshake (proceedAfterFileCheck), so a temporarily-down-but-alive
    // host (e.g. a Reinstall in progress) still reconnects when it comes
    // back up. The install UI's z() sends {cmd:"reconnect"} (resets
    // errors/retries) and B24's auto-reload covers the cached "host not
    // found" case — a REAL install still connects without a manual reload.
    if (errors >= __acMaxNeverConnectedFailures) {
      console.warn("[AC-MV3] Native host not found " + errors +
        "x in a row — switching to a slow 60 s retry (auto-recovers when the host returns). " +
        "Install the native component (install pane / Reinstall) or reload the extension.");
      broadcast({ type: "nativeDisconnected" });
      scheduleRetry();   // slow mode (see scheduleRetry) — no endless fast loop
      return;
    }

    scheduleRetry();
    broadcast({ type: "nativeDisconnected" });
  }

  // ======== NATIVE MESSAGING ========

  /**
   * Native protocol format (from file61.js):
   * Outgoing: {type: <num>, content: <obj>}  (callback inside content)
   * Incoming: Array [type, data] or Object {msgType: N, ...}
   */

  function onMsg(msg) {
    let type, data;
    if (Array.isArray(msg)) { type = msg[0]; data = msg[1]; }
    else { type = msg.msgType; data = Object.assign({}, msg); delete data.msgType; }

    // Log all incoming native messages for debugging (gated — chatty)
    if (AC_LOG_SW) console.log(`[AC-MV3-SW] ← Native msg type ${type}:`, data);

    // Detailed logging for version/error messages — the native's version and
    // any hook-conflict errors (type 800 "no-hook-notice") are critical for
    // diagnosing why keyboard shortcuts don't fire.
    if (type === 704 || type === 705 || type === 800) {
      try {
        console.warn("[AC-MV3-SW] native detail type", type, JSON.stringify(data));
      } catch(e) {}
    }
    // Detailed gesture-path logging — type 760 is the raw action stream the
    // native emits DURING a gesture (mouseMove/drag + action frames); type 750
    // is the final trigger fire. Logging both prominently with full fields is
    // essential for diagnosing the left-click-stick-after-gesture bug (v7 RBTN-ESC).
    if (type === 760) {
      // A 760 only flows while the native is recognizing a gesture — remember
      // it so a following 750 can be identified as a gesture fire (v7).
      lastRaw760Time = Date.now();
      // AC-CAPTURE heal (2026-08-09, staged): normal mode produces ZERO
      // 760s, so any raw stream with no recent capture toggle is suspect.
      // Page-open thresholds are CONSERVATIVE (15s grace) — a slow
      // deliberate recording (sparse gesture coords + key presses) must not
      // be interrupted (user VM 13:49: a premature OFF mid-recording broke
      // the native's gesture state → type 800 NH-except on the next trail
      // draw). With no settings page open, recording is impossible → fast
      // release. Escalation: OFF → reconnect → reload (see the stage block).
      if (!__acRaw760Start) __acRaw760Start = Date.now();
      __acRaw760++;
      const __acNow = Date.now();
      const __acNoToggle = __acNow - __acCaptureT;
      // AC-MV3 FIX (2026-08-30): stale-armed release. The page arms capture
      // (combo editor file68 / gesture tester file30 / devInput file79) and
      // is SUPPOSED to send OFF on close (file68 E(), file30 blur /
      // testGestureEnd, file79 f()). If the page died, reloaded or the OFF
      // was lost, __acCaptureOn stays true FOREVER and the recording gate
      // ("never heal while armed") blocks every heal — gestures/hotkeys die
      // silently while raw 760s keep flowing (user 2026-08-30: "gestures
      // fire on micro-moves, no trail drawn" — the native was in raw
      // capture, 750s suppressed). Release armed sessions that have seen no
      // 750 for AC_CAPTURE_STALE_ARMED_MS (5 min — NOT 60s: the gesture
      // tester file30 re-arms only on window focus, so a 60s pause released
      // a live test session, user D-15). If the user is still editing, the
      // next editor action re-arms capture immediately.
      if (__acCaptureOn && __acNoToggle > AC_CAPTURE_STALE_ARMED_MS) {
        __acCaptureRelease("capture armed for >" + (AC_CAPTURE_STALE_ARMED_MS / 60000) + "min with no 750 — stale editor/test session", 1);
      }
      if (__acCaptureStage === 0) {
        const __acNoPage = __acExtPagesOpen === 0;
        const __acEnough = __acNoPage
          ? (__acRaw760 >= AC_CAPTURE_HEAL_EVENTS_NOPAGE && __acNoToggle > AC_CAPTURE_HEAL_GRACE_NOPAGE && __acNow - __acRaw760Start > AC_CAPTURE_HEAL_STREAK_NOPAGE)
          : (
             // RECORDING GATE (2026-08-09, definitive): while __acCaptureOn
             // is true the page has a recording session armed (combo editor /
             // gesture tester) and may be typing/drawing at ANY speed — no
             // rate metric can tell human typing from a stuck flood (user VM
             // 14:47: 38 keys / 78 events / 16.3s looked "dense" by every
             // threshold). NEVER heal while armed: the editor's own OFF now
             // works and releases capture on close.
             // If the page ALREADY sent its OFF (__acCaptureOn === false)
             // yet raw 760s still flow — that is DEFINITELY a stuck native
             // (the page's OFF was lost/raced) → heal.
             !__acCaptureOn &&
             __acRaw760 >= AC_CAPTURE_HEAL_EVENTS &&
             __acNoToggle > AC_CAPTURE_HEAL_GRACE &&
             __acNow - __acRaw760Start > AC_CAPTURE_HEAL_STREAK);
        if (__acEnough) {
          __acCaptureRelease(__acNoPage
            ? "raw 760 streak (" + __acRaw760 + " events) with no settings page open and no capture toggle for " + __acNoToggle + "ms"
            : "raw 760 streak (" + __acRaw760 + " events over " + (__acNow - __acRaw760Start) + "ms) without 750s, capture OFF already sent (page released) but native still streaming, no toggle for " + __acNoToggle + "ms", 1);
        }
      } else if (__acCaptureStage === 1 && __acNow > __acCaptureHealAt) {
        // The OFF did not stop the flood → the engine is wedged (capture
        // flag lives in the engine) → fresh Zero+engine via a port drop.
        __acCaptureStage = 2;
        __acCaptureHealAt = __acNow + 12000;
        console.warn("[AC-CAPTURE] type 40 OFF did not stop the 760 flood — reconnecting native (fresh Zero+engine)");
        try { if (port) { port.disconnect(); } else { scheduleRetry(); } } catch(e) {}
      } else if (__acCaptureStage === 2 && __acNow > __acCaptureHealAt) {
        // Even a fresh engine floods → last resort: SW reload (proven heal).
        __acCaptureStage = 3;
        console.warn("[AC-CAPTURE] still flooding after reconnect — reloading SW (last resort)");
        try { chrome.runtime.reload(); } catch(e) {}
      }
      try {
        // 760 is chatty (one per gesture move frame) — log a compact summary.
        // Most diagnostic value: actionType, mouseGest, trigInstId, mouse pos.
        const aType = data && data.actionType;
        const mg = data && data.mouseGest;
        const ti = data && data.trigInstId;
        const mv = data && (data.mouse || data.x !== undefined);
        console.log(`[AC-MV3-SW] ← 760 actionType=${aType} mouseGest=${JSON.stringify(mg)} trigInstId=${ti}${mv ? ' (move)' : ''}`);
      } catch(e) {}
    }

    // Buffer native messages (except 710=promise resolution) for late-connecting pages
    if (type !== 710) {
      nativeMsgBuffer.push({ type, data, ts: Date.now() });
      if (nativeMsgBuffer.length > MAX_BUFFER_SIZE) nativeMsgBuffer.shift();
    }

    // AC-MV3 DIAG (2026-09-01): the patched engine (v3/v4) sends type 792
    // with the MSAA ROLE of the object under the cursor ({type:792,
    // content:<role>}) from FUN_0040b610. Expose it as window.__acZone for
    // zone-testing without clicks (see Test/zone-tests/README.md §8). The
    // native gates the 792 send on a toggle byte in its .acp section (VA
    // 0x4b5000, default OFF; build with --diag-on) — the get_accName tree
    // fix itself is NOT gated. A vanilla engine never sends 792.
    if (type === 792) {
      window.__acZone = data;
      console.log(`[AC-MV3-SW] ← 792 zone role=${data}`);
    }

    // SW-BRAIN: dispatch to the in-SW core handlers (z[750] execution etc.)
    // ZONE GATE (2026-09-03): for 750 the dispatch may be deferred until the
    // external zone helper confirms the cursor zone — the abandoned engine
    // cannot classify zone 12 (tab strip) itself (hover cache never
    // refreshes over the tabs; fresh MSAA from the LL-hook deadlocks — RE
    // doc §12). See __acDispatchTrigger750 below.
    if (type === 750) {
      broadcast({ type: "nativeMsg", nativeType: type, _live: true, data, _ts: Date.now() });
      __acDispatchTrigger750(data, _ts);
    } else {
      __acDispatch({ type: "nativeMsg", nativeType: type, _live: true, data, _ts: Date.now() });
      // Also forward to extension pages for UI-only updates
      broadcast({ type: "nativeMsg", nativeType: type, _live: true, data, _ts: Date.now() });
    }

    // Log type 750 (trigger event) prominently — page handles execution
    if (type === 750) {
      // AC-CAPTURE heal: a 750 means the trigger pipeline is alive — capture
      // is NOT stuck (or has been released). Reset the flood counter + stage.
      __acRaw760 = 0;
      __acRaw760Start = 0;
      __acCaptureStage = 0;
      // AC-MV3 FIX (2026-08-30): 750s are suppressed while the native is in
      // raw capture — their arrival proves capture is NOT active. Clear the
      // armed flag so a later 760 flood (a re-stuck native) is healable
      // instead of being blocked by the recording gate forever.
      if (__acCaptureOn) {
        __acCaptureOn = false;
        console.warn("[AC-CAPTURE] 750 arrived while armed — capture actually released, clearing armed flag");
      }
      const decoded = data && data.id ? (16777215 & (data.id - handshakeSk)) : '?';
      console.warn(`[AC-MV3-SW] ← Trigger 750 id=${data && data.id} (handshakeSk=${handshakeSk} → triggerId=${decoded})`);
      // Full payload — CRITICAL for the left-click-stick bug: we need to see whether
      // the native sets `mouseGest` (gesture fires) and what trigInstId/other
      // fields ride along. The heal (v5) gates on mouseGest; if the native
      // doesn't send it for this gesture trigger, the heal never fires.
      try { console.warn(`[AC-MV3-SW] ← 750 full data:`, JSON.stringify(data)); } catch(e) {}
      // First-trigger latency: how long after type 21 the pipeline became live.
      // A large value here explains "hotkeys missed right after startup".
      if (!first750Time && startupSentTime) {
        first750Time = Date.now();
        console.log(`[AC-MV3] First trigger ${decoded} arrived ${first750Time - startupSentTime}ms after type 21 — pipeline live`);
      }
      // Right-button post-gesture Esc tap (v7, see RBTN_ESC_ENABLE):
      // v6 (soften key 1026's block:true) fixed the left-click stick, but the
      // right-button-up
      // now passes through → Chrome opens a stray context menu after every
      // gesture. Fire a synthetic Esc (type 300/_Dt) shortly after the gesture
      // to close it. GESTURE DETECTION: `mouseGest` present in the 750, OR a
      // type 760 (raw gesture stream) arrived within GESTURE_WINDOW_MS — 760
      // only flows during gesture recognition, so this won't fire for hotkeys.
      if (RBTN_ESC_ENABLE && data && (data.mouseGest || (Date.now() - lastRaw760Time) < GESTURE_WINDOW_MS)) {
        try {
          console.log(`[AC-MV3] RBTN-ESC trigger: mouseGest=${JSON.stringify(data.mouseGest)} lastRaw760=${lastRaw760Time ? (Date.now() - lastRaw760Time) + 'ms ago' : 'never'} trigInstId=${data.trigInstId} id=${data.id}`);
          scheduleGestureEsc();
        } catch(e) {
          console.warn("[AC-MV3] RBTN-ESC failed:", e.message);
        }
      }
    }
  }

  /**
   * Send to native using original {type, content} format
   */
  function postMsg(type, payload = {}) {
    if (!port || !connected) return false;
    try {
      // Right-click fix: strip key-2 block/gesture-begin entries before the native sees
      // them (single choke point — covers startup chain, SW re-send AND settings
      // page saves, all routed through here).
      if (type === 60 && STRIP_RBTN_BLOCK) {
        payload = stripRightButtonBlocks(payload);
      }
      // AC-MV3 FIX (2026-08-09, ROOT CAUSE of the stuck-capture incidents):
      // `payload || {}` MANGLES falsy payloads — `false || {}` = `{}`, so
      // the type-40 OFF (postMsg(40, false)) reached the native as an EMPTY
      // OBJECT and capture was never disabled (user VM 12:55 & 13:49: raw
      // 760 floods until SW reload). Only coalesce null/undefined.
      const content = payload == null ? {} : payload;
      // AC-CAPTURE heal: track every type-40 at THE single choke point
      // (covers the page proxy, _acNativeSend and the bundle's _Lk — all
      // route through postMsg). Truthy = capture armed — the page may be
      // actively recording, the watchdog must NOT interrupt it; falsey = the
      // page released capture. The escalation stage is reset ONLY on ARMING
      // — the watchdog's own OFF (postMsg(40, false)) must not cancel its
      // own stage-1 escalation.
      if (type === 40) {
        __acCaptureT = Date.now();
        __acCaptureOn = !!payload;
        __acRaw760 = 0;
        __acRaw760Start = 0;
        if (payload) __acCaptureStage = 0;
      }
      port.postMessage({ type, content });
      if (type === 60) {
        const m = payload && typeof payload === 'object' ? payload : {};
        const mk = m.map ? Object.keys(m.map).map(Number) : [];
        const U = mk.filter(k => k - 22025 === 85).map(k => '[' + m.map[k].join(',') + ']');
        const keys = m.list && m.list.length ? m.list.filter(e => e && e.type === 1) : [];
        const blocks = m.list ? m.list.filter(e => e && e.block) : [];
        console.log("[AC-MV3] → Native type 60 (config) map:",
          mk.length, "keys:", mk.join(','),
          "| U(85):", U.length ? U.join(' ') : 'NONE',
          "| keyEvents:", keys.map(e => (e.key1 || 0) + '/' + (e.key2 || 0)).join(' '),
          "| blocked:", blocks.length,
          "| list:", Array.isArray(m.list) ? m.list.length : 0,
          "| urlTests:", Array.isArray(m.urlTests) ? m.urlTests.length : 0,
          "| gestures:", Array.isArray(m.gestures) ? m.gestures.length : 0);
        // Full dump of every keyboard key's list entries — what the native gets
        if (AC_LOG_SW) {
          const kbDump = [];
          for (const k of mk) {
            const key = k - 22025;
            // Keys 1..255 plus the wheel events (512=down/1536=up) — the wheel
            // entries carry the right-button-held precond (keyEvt:2) from the
            // "volume via right-click+wheel" triggers; fingerprint for
            // right-button-block issue.
            // Also key 1026 (right-button-up/_mk event) — the gesture preset's "_end"
            // entry registers under it (mapKey 22025+1026=23051).
            if (m.map[k] && ((key > 0 && key < 256) || key === 512 || key === 1536 || key === 1026)) {
              for (const idx of m.map[k]) {
                kbDump.push(key + '→' + JSON.stringify(m.list[idx]));
              }
            }
          }
          console.log("[AC-MV3] → keyboard config dump:", kbDump.join(' | '));
        }
      } else {
        console.log("[AC-MV3] → Native type", type);
      }
      // Synth-path logging — type 300 (SendInput) and 315 (input lock) are
      // emitted by RBTN-HEAL and by sendInput actions; log full payload for
      // diagnosing the left-click-stick bug.
      if (type === 300 || type === 315) {
        try { console.warn(`[AC-MV3] → synth type ${type} payload:`, JSON.stringify(payload)); } catch(e) {}
      }
      return true;
    } catch(e) { return false; }
  }

  /**
   * Send to native with callback, using original format from file61.js:
   *
   * Original: callback = e + l where e=random, l=parseInt(extId.substr(2,3),36)
   * Native echoes back just 'e' (subtracts l internally)
   *
   * So we store keyed by 'e', send 'e + l', match response against 'e'.
   */
  function postWithCb(type, payload = {}, timeout = 5000) {
    // Type 250 = file write (chunked, e.g. the 695 KB engine in 4 chunks).
    // On slow disks / with antivirus the write can take longer than 5s;
    // MV2 had NO timeout at all for such calls. Give it 30s.
    if (!timeout || timeout <= 5000) {
      if (type === 250) timeout = 30000;
      else if (type === 10) timeout = 9000; // file check (handshake)
    }
    const gen = __acConnGen; // the connection this send belongs to
    return new Promise((resolve, reject) => {
      if (!port) { reject(Error("no port")); return; }
      const e = 2130706431 * Math.random() | 0;
      const extId = chrome.runtime.id;
      const l = parseInt(extId.substr(2, 3), 36) || 13625; // "lkaihdpfpifdlgoapbfocpmekbokmcfd" -> 13625
      const sentCallback = e + l;
      const timer = timeout ? setTimeout(() => {
        // A send on a SUPERSEDED port must not act on the current connection:
        // no onConnError, no state change — just fail the promise quietly.
        if (gen !== __acConnGen) { reject(Error("stale")); return; }
        console.warn("[AC-MV3] postWithCb timeout for type", type, "e:", e);
        reject(Error("timeout"));
      }, timeout) : null;

      const handler = m => {
        let mt, md;
        if (Array.isArray(m)) { mt = m[0]; md = m[1]; }
        else { mt = m.msgType; md = m; }
        // Native echoes back just 'e' (without +l offset)
        if (mt === 710 && (md.id === e || md.id == e || md.id == sentCallback)) {
          if (gen !== __acConnGen) return; // stale — the promise is already dead
          port.onMessage.removeListener(handler);
          if (timer) clearTimeout(timer);
          console.log("[AC-MV3] postWithCb resolved type", type, "result:", md.params);
          resolve(md.params !== undefined ? md.params : md);
        }
      };
      port.onMessage.addListener(handler);

      // Build message: {type, content: payload, callback: e+l} for most types
      // For types 240,285,490: callback goes inside content
      const callbackInContent = type === 240 || type === 285 || type === 490;
      const msg = { type, content: payload };
      if (callbackInContent) {
        msg.content.callback = sentCallback;
      } else {
        msg.callback = sentCallback;
      }
      console.log("[AC-MV3] postWithCb type", type, "e:", e, "l:", l,
        "sent:", sentCallback, "msg:", JSON.stringify(msg).slice(0,120));
      try {
        port.postMessage(msg);
      } catch(e2) {
        port.onMessage.removeListener(handler);
        if (timer) clearTimeout(timer);
        reject(e2);
      }
    });
  }

  /**
   * Broadcast a native message to all extension pages (with the _sw flag so
   * page handlers skip re-processing); replays buffered messages to pages
   * that connect late.
   * @param {object} msg — message to broadcast
   */
  function broadcast(msg) {
    // The SW is ALWAYS the leader in SW-brain mode: the settings page must not
    // execute triggers or the config chain (its isLeader() gate checks _leader).
    const m = Object.assign({
      _sw: true,
      _seq: ++broadcastSeq,
      _leader: "sw"
    }, msg);
    // MV3: send to each extension page tab explicitly for reliable delivery
    chrome.tabs.query({ url: [`chrome-extension://${chrome.runtime.id}/*`] }, tabs => {
      console.log(`[AC-MV3-SW] broadcast "${msg.type}" (leader=${m._leader}) to ${tabs.length} tabs`);
      // AC-CAPTURE heal: if the last settings page is GONE while capture was
      // armed (an editor was open in it — combo editor / gesture tester /
      // devInput), nobody can ever send the type-40 OFF → the native would
      // stay stuck in capture (gestures/hotkeys/RMB dead) until a reload.
      // Release now: no page = no active recording.
      __acExtPagesOpen = tabs.length;
      if (tabs.length === 0 && __acCaptureOn && __acCaptureStage === 0) {
        __acCaptureRelease("last settings page closed while capture armed", 1);
      }
      for (const tab of tabs) {
        chrome.tabs.sendMessage(tab.id, m).then(() => {
          console.log(`[AC-MV3-SW]   ✓ tab ${tab.id}`);
        }).catch(err => {
          console.warn(`[AC-MV3-SW]   ✗ tab ${tab.id}: ${err.message}`);
        });
      }
    });
    // Also try runtime broadcast as fallback
    chrome.runtime.sendMessage(m).then(() => {
      console.log(`[AC-MV3-SW] broadcast "${msg.type}" via runtime ✓`);
    }).catch(err => {
      console.log(`[AC-MV3-SW] broadcast "${msg.type}" via runtime ✗: ${err.message}`);
    });
  }

  // ======== PAGE COMMUNICATION ========

  // Rate limiting for ping messages to native (type 920)
  let lastPingTime = 0;
  const MIN_PING_INTERVAL = 2000; // min 2s between pings

  // Cached "userScripts toggle is off" for execUserFunc (fail fast, no retries).
  // AC-MV3 hardening (2026-12-28): the latch used to be PERMANENT for
  // the SW lifetime and was set by a loose regex that also matched a
  // chrome.userScripts.configureWorld rejection — one transient failure
  // disabled every execUserFunc until an SW restart. Now: only a message that
  // really proves the toggle is off counts, it must repeat (__acExecUsFailStreak
  // reaches 2) before latching, a successful execute clears it, and a latch
  // never outlives __acExecUsFailTtlMs (a retry is then allowed; the existing
  // 3 s SW ack timeout still bounds the action queue).
  // AC-MV3 (2026-12-29): the streak is keyed by the CONTEXT that
  // produced the rejection — "tabId:frameId". Chrome also refuses
  // userScripts.execute with "'userScripts.execute' is not available in this
  // context." on pages where user scripts simply cannot run (toggle ON), so
  // strikes from one tab must never complete another tab's streak: two
  // strikes from the SAME context are required, and any successful execute
  // clears every strike (a success disproves the extension-wide toggle).
  let __acExecUsFailed = false;
  let __acExecUsFailStreak = {}; // "tabId:frameId" → consecutive toggle-off strikes
  let __acExecUsFailedAt = 0;
  const __acExecUsFailTtlMs = 60000;

  /**
   * Does a userScripts rejection message actually prove the "Allow user
   * scripts" toggle is OFF? Chrome's wording mentions user scripts; a
   * configureWorld rejection (world properties / CSP) does NOT prove it and
   * must not latch the flag (2026-12-28).
   * @param {string} m — the rejection text
   * @returns {boolean}
   */
  function __acUsToggleOffMsg(m) {
    const s = String(m || "");
    if (!s) return false;
    if (/configureworld|worldproperties|world propert/i.test(s)) return false;
    // AC-MV3 (2026-12-29): the wording Chrome Dev 162.0.8222.0 ACTUALLY
    // produces when "Allow user scripts" is OFF — captured live in the SW
    // (Test/cdp_v7_toggle_test.js, Test/LIVE-BASELINE.md §9):
    //     'userScripts.execute' is not available in this context.
    // Compared as an EXACT literal on purpose: Chrome reuses the phrase "is
    // not available in this context" for contexts where user scripts cannot
    // run even with the toggle ON, so only this verbatim sentence counts as
    // proof — a loose regex would let unrelated text latch the flag. The
    // generic branch below STAYS: other Chrome versions word toggle-off
    // differently, and the per-context streak keying (see the latch above)
    // absorbs the cross-context risk this wording brings.
    if (s === "'userScripts.execute' is not available in this context.") return true;
    return /allow user scripts/i.test(s) ||
      (/(user\s?scripts?|userscripts)/i.test(s) && /(not enabled|not granted|has not been granted|not allowed|disabled|denied|permission|enable|requires)/i.test(s));
  }

  // ======== EXECUSERFUNC DEDUP (LRU) ========
  // Two-tier dedup to prevent multiple script executions from the same trigger:
  //   1. __acExecInFlight  — Set of keys currently executing (concurrent guard).
  //      Released when execUserFuncDone arrives or after safety timeout.
  //   2. __acExecCompleted — LRU Map of recently-completed keys (post-hoc guard).
  //      Prevents "burst" duplicates that arrive AFTER the original finished.
  //      CRITICAL: Chrome may queue userScripts.execute calls internally and
  //      flush them in a burst seconds later. TTL must cover this window.
  // Key format: "tabId:scriptId:trigInstId"
  // Each trigger press gets a unique trigInstId from _Ai(), so legitimate re-presses
  // are never blocked — only true duplicates of the same press are suppressed.
  const __acExecInFlight = new Set();
  const __acExecInFlightTimers = new Map(); // key → timeoutId
  const __acExecCompleted = new Map(); // key → timestamp
  const __acExecDedupMax  = 50;       // LRU capacity
  const __acExecDedupTTL  = 15000;    // 15 s — Chrome may batch userScripts.execute;
                                       //      burst observed ~27s after first, but 15s
                                       //      covers the gap from the LAST press to burst
  const __acExecSafetyTTL = 10000;    // 10 s — in-flight keys expire as safety net

  /**
   * Check whether an execUserFunc dedup key is known (in-flight or completed).
   * @param {string} key — tabId:scriptId:trigInstId
   * @returns {boolean}
   */
  function __acExecDedupCheck(key) {
    // 1) In-flight check (concurrent duplicate from another frame / retry)
    if (__acExecInFlight.has(key)) {
      console.warn(`[AC-DUP] BLOCK in-flight  key=${key}`);
      return 'in-flight';
    }
    // 2) Recently-completed check (post-hoc burst duplicate)
    if (__acExecCompleted.has(key)) {
      const age = Date.now() - __acExecCompleted.get(key);
      if (age < __acExecDedupTTL) {
        console.warn(`[AC-DUP] BLOCK completed (${age}ms ago) key=${key}`);
        return 'completed';
      }
      __acExecCompleted.delete(key); // expired
    }
    return false;
  }

  /**
   * Acquire the execUserFunc dedup key (in-flight set).
   * @param {string} key
   * @returns {boolean} false if the key is already in flight
   */
  function __acExecDedupAcquire(key) {
    __acExecInFlight.add(key);
    // Safety timeout: if execution never completes, move to completed (not
    // just drop) so that late-arriving burst duplicates are still blocked.
    const tid = setTimeout(() => {
      __acExecInFlight.delete(key);
      __acExecInFlightTimers.delete(key);
      if (!__acExecCompleted.has(key)) __acExecCompleted.set(key, Date.now());
    }, __acExecSafetyTTL);
    __acExecInFlightTimers.set(key, tid);
  }

  /**
   * Release an execUserFunc dedup key and remember it as completed (LRU).
   * @param {string} key
   */
  function __acExecDedupRelease(key) {
    const tid = __acExecInFlightTimers.get(key);
    if (tid) { clearTimeout(tid); __acExecInFlightTimers.delete(key); }
    __acExecInFlight.delete(key);
    // Evict oldest if at capacity
    if (__acExecCompleted.size >= __acExecDedupMax) {
      const [oldest] = __acExecCompleted.keys();
      __acExecCompleted.delete(oldest);
    }
    // Skip if already in map (don't refresh timestamp — keep FIFO eviction)
    if (!__acExecCompleted.has(key)) {
      __acExecCompleted.set(key, Date.now());
    }
  }

  // AC-MV3 (2026-12-31): NAMED so a DEFERRED injection call can be replayed
  // (see __acJsApiGate): the replay re-enters this listener with the same
  // (msg, sender, sendRes), which is exactly how Chrome delivered it — every
  // branch above the gate is a pure comparison, so re-entry is idempotent and
  // the gate is the only thing that can defer.
  const __acOnRuntimeMessage = (msg, sender, sendRes) => {
    if (msg._sw) return false;

    // AC-MV3 (2026-12-28): everything below trusts the message
    // (postMsg/postWithCb reach the native, execUserFunc/execMainWorld run
    // caller-chosen code, acPopupResult carries a dialog answer, …) but the
    // channel itself is open to ANY other installed extension — the extension
    // id is fixed in manifest.json, so extension→extension messaging needs no
    // permission. Authenticate the sender: a message whose sender.id exists
    // and is not our own id is ignored (return false — other listeners still
    // see it). Messages with no sender.id (SW-side paths) keep working.
    if (sender && typeof sender.id === "string" && sender.id !== chrome.runtime.id) {
      try { console.warn("[AC-MV3] runtime message from foreign extension ignored cmd=" + (msg && (msg.cmd || msg.type))); } catch (e) {}
      return false;
    }

    // AC-MV3 FIX (2026-08-02, round 7): DO NOT handle userAPI here!
    // The bundle's file48 registers `_Yk.runtime.onMessage.addListener`
    // (live in the SW via importScripts) and its m() handler ALREADY
    // processes userAPI correctly — callback-style `_Yh(a,c)((...p)=>
    // d(...p))`, free-variable _Yh (file77 fills the lexical binding).
    // A second handler here caused DOUBLE execution of _Yh → W: for
    // setClipboard both ran F→K; the first K did `delete window[e]`, the
    // second got undefined → clipboard overwritten with "undefined"
    // (snipboard.io: E007 image data was not found on your clipboard).
    // Verified in mh_test.js: `userAPI dispatch: 1 answered of 1 listeners`.
    if (msg.type === "userAPI") return false;

    // AC-MV3 (2026-10-10): the settings' "Uninstall native component" flow asks
    // the SW to perform the WHOLE native cleanup (file30.js no longer runs the
    // original installer — it removes only the Chrome key and dies on a locked
    // directory). See __acUninstallNative.
    if (msg && msg.cmd === "acUninstallNative") {
      __acUninstallNative().then(ok => { if (sendRes) sendRes({ ok: !!ok }); });
      return true;
    }

    // AC-MV3 (2026-10-10): native connection state query for the uninstall flow
    // (file30.js). The page must reload into the install view only AFTER the
    // native is really gone — clearing natHostInstalled while the SW can still
    // reconnect lets the SW re-set it and the page keeps the normal UI (user
    // report: after the uninstall the settings page sometimes stayed on the
    // normal view instead of switching to the install pane).
    if (msg && msg.cmd === "nativeState") {
      if (sendRes) sendRes({ connected: !!connected, portOk: !!portConnectedOk, handshakeDone: !!handshakeDone });
      return true;
    }

    // AC-MV3 FIX (2026-08-12, FEATURES-MV3.md §7-15): file71 popup result
    // (button click / window close). The MV3 _Fo implementation
    // (mv3_native_shim, __acMv3Popup) fills the popup via
    // scripting.executeScript; the popup page reports the dialog result here
    // → __acResolvePopup resolves the _Fo callback (MV2: getViews + onunload).
    if (msg && msg.type === "acPopupResult") {
      if (typeof __acResolvePopup === "function") __acResolvePopup(msg.runId, !!msg.answer);
      if (sendRes) sendRes({ ok: true });
      return true;
    }
    // AC-MV3 FIX (2026-08-12, FEATURES-MV3.md §7-15): the file71.html popup
    // page requests its content from the SW (it cannot be filled via
    // scripting.executeScript — chrome-extension:// pages are not
    // injectable). __acPopupGetContent (shim) returns the pre-rendered html
    // + the window id for auto-sizing.
    if (msg && msg.type === "acPopupContent") {
      const c = typeof __acPopupGetContent === "function" ? __acPopupGetContent(msg.runId) : null;
      if (sendRes) sendRes(c || { html: "" });
      return true;
    }

    // AC-MV3 FIX (2026-08-02, round 11): runInPageCtx MAIN-world injection.
    // jsCode's window.runInPageCtx bridges here via file42 (acMainWorld
    // postMessage). We inject through chrome.userScripts.execute with
    // world 'MAIN' — API-injected code runs directly (NOT as an inline
    // <script>), so strict page CSP (unsafe-inline) does NOT block it
    // (TamperMonkey-style). The old <script>-element path was blocked on
    // CSP sites. Remaining limit: eval() INSIDE the user function in MAIN
    // world is still cut by page CSP without unsafe-eval (same as MV2).
    if (msg.type === "execMainWorld") {
      // AC-MV3 (2026-12-31): "Disable page scripting (JS API)" — the acMainWorld
      // relay from file42 injects into the page's MAIN world, so the option
      // refuses it (ONE marker line, error text "JS API disabled by option").
      // Refused at the TOP of the branch, before any target/frame is resolved:
      // a call that is only DEFERRED (the advOpts read has not resolved yet)
      // must not have touched anything, or the replay would double-count.
      if (__acJsApiGate('execMainWorld',
          () => __acOnRuntimeMessage(msg, sender, sendRes),
          () => sendRes({ error: AC_NOJS_API_ERR })) ) return true;
      const tabId = sender && sender.tab ? sender.tab.id : 0;
      if (!tabId || typeof msg.code !== "string") { sendRes({ error: "no tab or code" }); return true; }
      // AC-MV3 FIX (2026-08-12, FEATURES-MV3.md §7-5 follow-up): runInPageCtx
      // INSIDE a runInFrames function ran in the TOP frame — the message
      // came from the SUBFRAME's file42 (acMainWorld relay) but the target
      // had no frameIds → userScripts.execute defaulted to frame 0. Same fix
      // as B37 (execUserFunc): use sender.frameId. The return path was
      // already frame-correct (file42 posts acMainWorldRes to its own
      // window); only the injection target needed the frame.
      const frameId = sender && typeof sender.frameId === "number" ? sender.frameId : 0;
      const injectDetails = frameId ? { frameIds: [frameId] } : {};
      // AC-MV3 DIAG (round 16f): log what actually goes into the MAIN world
      // and what comes back — the RIPC res "ok" is silent even when the
      // injection fails (sendRes({result:undefined})), so these two lines are
      // the ONLY view of the injection: the proxy's own [AC-MV3-PROXY] init
      // log was removed 2026-12-28 (see the note in the {code} branch below).
      try { console.warn('[AC-MV3-EXEC-MAIN] code=' + String(msg.code).slice(0, 150) + ' frame=' + frameId); } catch (e) {}
      // Wrap in try/catch: userScripts.execute rejects the promise when the
      // script throws (and __acInjectCode would swallow it) — catching turns
      // the error into a result value instead.
      const wrapped = "try{" + msg.code + "\n}catch(e){({__acError:String(e&&e.message||e)})}";
      // AC-MV3 FIX (2026-08-02, round 15): serialize MAIN-world injections —
      // W()'s FUNC branch injects the funcExecLstnr listener FIRST, then
      // 'var m = fn'; if they run concurrently the {funcName} message may
      // reach the listener before window.m exists. A promise chain keeps
      // the order (each execute resolves after its code ran).
      if (!self.__acMainWorldChain) self.__acMainWorldChain = Promise.resolve();
      self.__acMainWorldChain = self.__acMainWorldChain.then(() => new Promise((res) => {
        __acInjectCode(tabId, wrapped, injectDetails, (results) => {
          const r = results && results[0];
          try { console.warn('[AC-MV3-EXEC-MAIN] res=' + (r && r.__acError ? 'ERR ' + String(r.__acError).slice(0, 120) : typeof r)); } catch (e) {}
          if (r && r.__acError) sendRes({ error: String(r.__acError) });
          else sendRes({ result: r });
          res();
        });
      })).catch(() => {});
      return true;
    }

    // file42.js fell back from eval (page CSP forbids it) — run the code in
    // the USER_SCRIPT world via chrome.userScripts; ACtl uses private runtime
    // messaging (onUserScriptMessage + port), never window.postMessage.
    if (msg.type === "execUserFunc") {
      // AC-MV3 (2026-12-31): "Disable page scripting (JS API)" — refuse BEFORE
      // anything else runs (and therefore before the userScripts fast-fail
      // block below): while the advOpts read is in flight the call is only
      // DEFERRED, and a deferral that had already acquired the dedup key would
      // answer its own replay with `dedup`. Answered exactly like the
      // userScripts-unavailable block below does — sendRes({error}) + true.
      // The wording deliberately says nothing about user scripts: file42's
      // __acUsToggleOff must not read a refusal as proof the "Allow user
      // scripts" toggle is off (mh_test B73 pins that).
      if (__acJsApiGate('execUserFunc',
          () => __acOnRuntimeMessage(msg, sender, sendRes),
          () => sendRes({ error: AC_NOJS_API_ERR })) ) return true;
      const tabId = sender && sender.tab ? sender.tab.id : 0;
      // AC-MV3 FIX (2026-08-10, FEATURES-MV3.md §7-5): runInFrames — execute in the
      // SENDER's frame, not always frame 0. file42 in a subframe → FN → SW →
      // userScripts.execute used to land in the TOP frame (frameIds:[0]): the
      // funcCode ran N times but always with the top frame's location/document
      // (MV2 eval'd it locally in each frame). sender.frameId (MV3 provides it
      // for content-script messages) restores per-frame execution; plain
      // script runs (file42 in frame 0) are unchanged (frameId 0).
      const frameId = sender && typeof sender.frameId === "number" ? sender.frameId : 0;
      const code = msg && msg.code, args = msg.args || [], id = msg.id;
      const ctx = (msg && msg.ctx) || {};
      const key = tabId + ":" + (ctx.scriptId || "") + ":" + (ctx.trigInstId || "");
      if (!tabId || typeof code !== "string") { sendRes({ error: "no tab or code" }); return true; }
      // AC-MV3 UX (2026-08-09): fail fast on protected pages (chrome://,
      // Web Store, extension pages) — Chrome rejects ALL injection there;
      // without this check the user gets a silent FAIL or a raw "Cannot
      // access a chrome:// URL" after the n() timeout.
      if (__acIsProtectedPage(sender && sender.tab && sender.tab.url)) {
        console.warn(`[AC-MV3] execUserFunc blocked — protected page tab=${tabId}`);
        __acNotifyProtected();
        sendRes({ error: __acProtectedMsg });
        return true;
      }
      // AC-MV3 diagnostic: file42→SW hop latency (file42 stamps t=Date.now()
      // before sending). Same wall-clock → comparable. 2026-08-05: also dump
      // the SW state per call — up=session age, conn/hs=connection+handshake,
      // if=_if.binSwtch present, ek=trigger count. Decides whether the
      // switchState/_Vj/var-delete failures are SW-restart artifacts.
      if (msg.t) console.warn(`[AC-SW] execUserFunc rcvd tab=${tabId} age=${Date.now()-msg.t}ms key=${key} up=${Math.round((Date.now()-__acSwStart)/1000)}s conn=${connected} hs=${handshakeDone} if=${(_if && _if.binSwtch) ? 'ok' : 'EMPTY'} ek=${_ek ? Object.keys(_ek).length : 0}`);
      // AC-MV3 dedup: suppress concurrent and post-hoc duplicates.
      // Each trigger press has a unique trigInstId — only true duplicates are blocked.
      if (key !== "::") {
        const dup = __acExecDedupCheck(key);
        if (dup) {
          // key included so the PAGE console shows WHICH call was blocked
          // (2026-08-05: dedup correlates with the ACtl.on tabLoadEnd timeout
          // in run 3 — need the key to identify the culprit).
          sendRes({ ok: true, dedup: true, dupType: dup, key, st: __acStateDump() });
          return true;
        }
        __acExecDedupAcquire(key);
      }
      // AC-MV3 FIX (2026-08-05): if the config chain hasn't populated _if/_ek
      // yet (e.g. the SW restarted and the reconnect/config chain stalled —
      // symptom: ACtl.switchState "_if.binSwtch is not iterable" from the
      // 2nd script run), re-run the FULL config chain (_lr→_Gf) on the first
      // API call. Heals _if.binSwtch (switchState) and _ek (trigger map)
      // WITHOUT an extension reload. Idempotent; NO handshakeDone guard —
      // the chain runs off storage (type 60 send fails silently when
      // disconnected). Throttled to once per 10 s.
      if (typeof _if === 'object' && (!_if || !_if.binSwtch) && (typeof _Gf === 'function' || typeof _lr === 'function')) {
        const now = Date.now();
        if (now - __acLastHeal > 10000) {
          __acLastHeal = now;
          console.warn("[AC-MV3] _if missing binSwtch — re-running config chain (_lr→_Gf)");
          try {
            if (typeof _lr === 'function') _lr(() => { try { _Gf({}, () => {}); } catch(e) {} });
            else _Gf({}, () => {});
          } catch(e) { console.warn("[AC-MV3] _Gf heal failed:", e.message); }
        }
      }
      // AC-MV3 (2026-12-28): fast-fail only while a confirmed toggle-off
      // latch is fresh; when it expires the call is tried again (the 3 s ack
      // timeout below still releases the action queue), and a missing API
      // always fails fast.
      const __acUsApi = !!(chrome.userScripts && chrome.userScripts.execute);
      if (__acUsApi && __acExecUsFailed && (Date.now() - __acExecUsFailedAt) < __acExecUsFailTtlMs) {
        sendRes({ error: "userScripts API unavailable — enable 'Allow user scripts' on chrome://extensions (Chrome 120+)" });
        return true;
      }
      if (__acExecUsFailed) { __acExecUsFailed = false; __acExecUsFailStreak = {}; }
      if (!__acUsApi) {
        sendRes({ error: "userScripts API unavailable — enable 'Allow user scripts' on chrome://extensions (Chrome 120+)" });
        return true;
      }
      const jsCode = `
        (function(){
          // AC-MV3 (2026-12-28): tagged codec (SW messaging is JSON, not
          // structured clone). Injected as source so both worlds share the format.
          var __acEnc = ${__acEncVal.toString()};
          var __acDec = ${__acDecVal.toString()};
          var __acCtx = ${JSON.stringify({
            scriptId: ctx.scriptId || "",
            targetTabs: ctx.targetTabs === undefined ? null : (ctx.targetTabs || null),
            trigInstId: ctx.trigInstId || "",
            tabId: tabId,
            frameId: frameId
          })};
          var __acUnwrap = function(r) {
            if (r && typeof r === "object" && r.__acUsRes === 1) {
              if (typeof r.e === "string") throw r.e;
              return __acDec(r.v);
            }
            return r;
          };
          // ACtl.on/off events: private port from the USER_SCRIPT world to SW.
          // Web pages cannot reach chrome.runtime.connect / onUserScriptConnect.
          // Created lazily on the first ACtl.on(); survives SW restarts (reconnect).
          window.__acEvtPort = window.__acEvtPort || null;
          var __acEnsureEvtPort = function() {
            if (window.__acEvtPort) return window.__acEvtPort;
            var p = chrome.runtime.connect({ name: "ac-us-evt" });
            window.__acEvtPort = p;
            p.onMessage.addListener(function(m) {
              if (!m || typeof m !== "object") return;
              if (m.kind === "evt") {
                if (m.funcName && m.del === 1) { try { delete window[m.funcName]; } catch(e) {} return; }
                var h = m.funcName ? window[m.funcName] : null;
                if (h) { try { h(m.event); } catch(e) {} }
                return;
              }
              if (m.kind === "apiRes") {
                try {
                  if (m.resp && typeof m.resp === "object" && typeof m.resp.e === "string") {
                    console.warn('[AC-MV3] ACtl.on registration error: ' + m.resp.e);
                    return;
                  }
                  var r = m.resp && typeof m.resp === "object" && m.resp.__acUsRes === 1 ? __acDec(m.resp.v) : null;
                  if (r && r.error) console.warn('[AC-MV3] ACtl.on registration error: ' + r.error);
                } catch(e) {}
              }
            });
            p.onDisconnect.addListener(function() {
              if (window.__acEvtPort === p) window.__acEvtPort = null;
              try { void chrome.runtime.lastError; } catch(e) {}
            });
            return p;
          };
          // AC-MV3 FIX (2026-08-02, round 8): FN (eval) must exist in the
          // USER_SCRIPT world too — the runInPageCtx file branch evaluates
          // z-bundles INSIDE a callback that runs here, but file42's FN
          // lives in the isolated world (separate window, invisible here).
          // eval IS allowed in user script worlds (not subject to page CSP).
          window.FN = function(a) { return eval("(" + a + ")"); };
          // AC-MV3 FIX (2026-08-02, round 8): runInPageCtx must exist in the
          // USER_SCRIPT world too. file42 (isolated world content script)
          // defines window.runInPageCtx in ITS world — separate JS context,
          // separate window. W()'s runInPageCtx case routes the call through
          // F() → execUserFunc, which lands HERE (USER_SCRIPT world), where
          // runInPageCtx was undefined → ReferenceError. Same semantics as
          // file42: (url[,again]) → script src; (func|{code}) → inline
          // script element (MAIN world — DOM is shared across worlds).
          // The W() FUNC branch additionally uses the 'funcExecLstnr' name
          // + a MAIN-world window.postMessage roundtrip (MAIN is the page's
          // own world; no extension privilege crosses it).
          window.__acRipc || (window.__acRipc = {});
          // AC-MV3 FIX (2026-08-02, round 15): W()'s FUNC branch defines a
          // MAIN-world global ('var m = fn') via ASYNC userScripts.execute,
          // then IMMEDIATELY posts {funcName:m}. The message can reach the
          // MAIN-world funcExecLstnr listener BEFORE window.m exists (MV2
          // was race-free because <script> executes synchronously on
          // append). Buffer such messages in the USER_SCRIPT world and flush
          // them once the pending var injection completes.
          // Round 15: state lives on WINDOW (__acPendingVar etc.) — every
          // execUserFunc injection re-runs this jsCode and would otherwise
          // re-wrap window.postMessage with a FRESH (null) pending state,
          // so the last wrapper never buffers (seen as a chain of 10+
          // postMessage wrappers). Guard: wrap only once.
          if (!window.__acPostWrapped) {
            window.__acPostWrapped = true;
            window.__acPendingVar = null;
            window.__acVarQueue = [];
            var __acOrigPost = window.postMessage.bind(window);
            window.postMessage = function(data, target) {
              if (data && typeof data === "object" && data.funcName &&
                  window.__acPendingVar && data.funcName === window.__acPendingVar.name) {
                window.__acVarQueue.push([data, target]);
                return;
              }
              __acOrigPost(data, target);
            };
            window.__acFlushVarQueue = function() {
              window.__acPendingVar = null;
              var q = window.__acVarQueue;
              window.__acVarQueue = [];
              for (var i = 0; i < q.length; i++) __acOrigPost(q[i][0], q[i][1]);
            };
          }
          // AC-MV3 FIX (2026-08-02, round 11): runInPageCtx now injects into
          // the MAIN world via chrome.userScripts — bridge: USER_SCRIPT world
          // -> postMessage(acMainWorld) -> file42 (isolated) ->
          // runtime.sendMessage(execMainWorld) -> SW __acInjectCode ->
          // userScripts.execute({world:'MAIN'}). API-injected code runs
          // DIRECTLY (NOT as an inline <script>), so strict page CSP
          // (unsafe-inline) does NOT block it — same as TamperMonkey.
          // The old <script>-element approach was blocked on CSP sites
          // (example.org). Round 10 semantics preserved: returns a CALLBACK
          // RUNNER (c)=>{...}; execUserFunc invokes function results with
          // __post. File/URL form: fetch the text in the USER_SCRIPT world
          // (exempt from page CSP), inject as code; fallback to <script src>.
          window.runInPageCtx = function(g, e) {
            if (e === undefined) { e = g; g = undefined; }
            return function(c) {
              c = c || function(){};
              if (g) { if (window.__acRipc[g]) return c({}); window.__acRipc[g] = true; }
              var rid = "__acm_" + Math.random().toString(36).slice(2);
              // AC-MV3 (2026-12-28): MAIN-world injection is requested from
              // the SW via chrome.runtime.sendMessage (onUserScriptMessage),
              // NOT via window.postMessage(acMainWorld), which the page can read.
              // AC-MV3 (2026-12-28): the per-call token minted by the
              // caller (W()'s runInPageCtx FUNC branch in file77) crosses to
              // the MAIN world ONLY inside the injected code — this
              // chrome.runtime message is invisible to the page and carries NO
              // token field (the acN one carried here until 2026-12-29 was
              // dead: __acHandleUserMainWorld reads only code/tabId/frameId),
              // and the {funcName,args} invoke a page can post carries none
              // either, so K never travels on a channel where the page could
              // read it before the answer is made. ONE token channel: the
              // {code,acN} argument of runInPageCtx — its acN is baked into
              // src by the {code} branch below (__acMsgNonce).
              var run = function(src) {
                try {
                  chrome.runtime.sendMessage({ __acUs: "mainWorld", code: src, tabId: __acCtx.tabId, frameId: __acCtx.frameId }, function(resp) {
                    try {
                      if (chrome.runtime.lastError) {
                        if (g) delete window.__acRipc[g];
                        c({ error: String(chrome.runtime.lastError.message || chrome.runtime.lastError) });
                        return;
                      }
                      resp = __acUnwrap(resp);
                      // AC-MV3 DIAG (round 16e): did the MAIN injection complete?
                      try { console.warn('[AC-MV3-RIPC] ' + (resp && resp.error ? 'err ' + resp.error : 'ok')); } catch (e) {}
                      // AC-MV3 round 15: this injection finished — release any
                      // buffered {funcName} postMessage for the pending var.
                      if (window.__acPendingVar && window.__acPendingVar.rid === rid) {
                        try { console.warn('[AC-MV3-RIPC] flush N=' + window.__acPendingVar.name); } catch (e) {}
                        window.__acFlushVarQueue();
                      }
                      if (resp && resp.error) { if (g) delete window.__acRipc[g]; c({ error: resp.error }); }
                      else c((resp && resp.result) || {});
                    } catch(e) { c({ error: String(e && e.message || e) }); }
                  });
                } catch (e) {
                  if (g) delete window.__acRipc[g];
                  c({ error: String(e && e.message || e) });
                }
              };
              if (typeof e === "string") {
                try {
                  fetch(e).then(function(r) {
                    if (!r.ok) throw new Error("HTTP " + r.status);
                    return r.text();
                  }).then(function(t) { run(t); })
                    .catch(function() {
                      var d2 = document.createElement("script");
                      d2.src = e;
                      d2.onload = function(){ this.remove(); c({}); };
                      d2.onerror = function(){ if (g) delete window.__acRipc[g]; this.remove(); c({ error: 'Unable to load URL "' + e + '"' }); };
                      (document.head || document.documentElement).appendChild(d2);
                    });
                  return;
                } catch (err) { run(String(e)); }
              } else if (typeof e === "function") {
                // AC-MV3 FIX (2026-08-06, round 16 — FEATURES-MV3.md §7-6): W()'s FUNC branch
                // installs its funcExecLstnr listener via
                // runInPageCtx("funcExecLstnr", fn). That listener reads
                // window[m] defined by a SEPARATE injection — in MV3 every
                // userScripts.execute is a different evaluation context, so
                // it never sees the var ("window[u.data.funcName] is not a
                // function"; buffering/ordering cannot fix this). The
                // single-injection proxy (see the {code} branch below)
                // answers the {funcName:m,args} message ITSELF from the same
                // context — so the funcExecLstnr installer is NO-OPED here
                // (otherwise it would answer first with the wrong error and
                // win the channel race). c({}) = ack immediately; the
                // result comes from the proxy.
                if (g === "funcExecLstnr") {
                  c({});
                  return;
                }
                run("(" + e + ")()");
              } else if (e && typeof e.code === "string") {
                // AC-MV3 LEGACY (marked 2026-12-31, the 2026-12-28 case notes, item 8):
                // NO SHIPPED CALLER REACHES THIS BRANCH ANYMORE. W()'s FUNC
                // branch (file77) now builds ONE self-contained IIFE string (it carries its own
                // __acEnc/__acDec copies) and takes the value back as the injection's completion
                // value, so nothing posts "var m = <fn>" since that rework, and the
                // funcExecLstnr installer is no-oped above. The proxy below therefore has no
                // producer in this build.
                // KEPT ON PURPOSE: it is the only place in this build that still documents the
                // {funcName,args} -> {response,funcName} contract that W()'s callback runner
                // (listener B) understands, and the only injection that can answer that message
                // from the same MAIN-world context. What would have to come back for it to run:
                // a caller posting {code:"var <name> = <function source>"} (the W() FUNC branch
                // of 2026-12-29) — and with it the {funcName,args} post a page could make itself,
                // which the 2026-12-31 rework removed, because acN only authenticates the REPLY, never
                // the invoke. Do not delete it without rewriting the proxy source check in
                // Test/mh_test.js (B69), which reads exactly this region.
                // AC-MV3 FIX (2026-08-06, round 16 — FEATURES-MV3.md §7-6, replaces rounds
                // 12-15): W()'s FUNC branch sends 'var m = <fn>' to define a
                // MAIN-world global, then IMMEDIATELY posts {funcName:m,args}
                // (buffered here until the injection completes — rounds
                // 14-15). Rounds 12-15 promoted 'var' to 'window.m' in a
                // SEPARATE injection, but the funcExecLstnr listener (also a
                // separate injection context) never saw window.m. FIX:
                // inject a SINGLE self-contained proxy that (a) sets
                // window.m, (b) installs its OWN listener for the
                // {funcName:m,args} message and answers it directly from the
                // same context via {response,funcName} — exactly what W()'s
                // callback runner (listener B) expects. No cross-injection
                // global sharing needed. Ends with void 0 so the
                // completion value is undefined (a function result would
                // make userScripts.execute/sendRes fail the structured
                // clone).
                var mm = e.code.match(/^var\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*([\\s\\S]*)$/);
                if (mm) {
                  window.__acPendingVar = { name: mm[1], rid: rid };
                  // NOTE (round 16d): mm[2] (the FUNC source) is appended via
                  // CONCATENATION — runtime, so its own double quotes are
                  // harmless (the literals are already closed). Only the
                  // quotes INSIDE the acProxy literal need escaping, and this
                  // jsCode is a TEMPLATE LITERAL — \" collapses to " one
                  // level, so the acProxy literal must DOUBLE-escape them
                  // (\\\" → \" in jsCode → " in the runtime acProxy string).
                  // AC-MV3 DIAG (round 16e): the proxy's console.warns were
                  // REMOVED 2026-12-28 (page-side silence is the repo
                  // convention; an init log carrying K would also hand the
                  // token to anyone watching the page console). Source check
                  // stays dropped (cross-world postMessage source mapping is
                  // unreliable MAIN←USER_SCRIPT — the funcName+args+id
                  // contract is unique enough).
                  // AC-MV3 (2026-12-28, one-way token): K is the
                  // caller's per-call token (minted by W()'s runInPageCtx
                  // FUNC branch in file77). It is deliberately NOT required
                  // in the invoke — the {funcName,args} post is visible to the
                  // page and a token inside the very post it authenticates is
                  // copied by any MAIN-world page listener, which could then
                  // send both the invoke and the reply. K travels only
                  // inside this injected code and is stamped into the ANSWER
                  // only (R.acN=K); file77's listener B requires it, so a
                  // page cannot inject an arbitrary return value (the reply
                  // cannot be invented by the page). Residual page influence: it may post
                  // {funcName,args} itself and run the real user function
                  // with its own args (real function, real result) —
                  // mitigation, not full closure (pending the return-value
                  // rework).
                  var __acMsgNonce = (e && typeof e.acN === "string") ? e.acN : "";
                  var acProxy = "(function(){/*AC-MV3-PROXY*/var N=" + JSON.stringify(mm[1]) +
                    ",F=" + mm[2] +
                    ",K=" + JSON.stringify(__acMsgNonce) +
                    ";window[N]=F;function H(e){var d=e.data;if(d&&d.funcName===N&&\\\"args\\\"in d){window.removeEventListener(\\\"message\\\",H);var o;try{o={result:F.apply(null,d.args||[])}}catch(x){o={error:String(x&&x.message||x)}}var P=function(r){try{var R={response:r,funcName:N};R.acN=K;window.postMessage(R,\\\"*\\\")}catch(z){}};if(o.error)P(o);else if(o.result&&typeof o.result.then===\\\"function\\\")o.result.then(function(v){P({result:v})},function(x2){P({error:String(x2&&x2.message||x2)})});else P(o)}}window.addEventListener(\\\"message\\\",H);void 0})()";
                  // K is already inside acProxy (baked above) — run() only ships the code.
                  run(acProxy);
                  // Safety: if acMainWorldRes never arrives, release the
                  // queue after 8s (n()'s delivery timeout is 6s — the retry
                  // completes the flow; 2s was too short for the one-time
                  // userScripts init ~4-5s on fresh tabs).
                  setTimeout(function() {
                    if (window.__acPendingVar && window.__acPendingVar.rid === rid) window.__acFlushVarQueue();
                  }, 8000);
                } else {
                  run(e.code);
                }
              } else {
                c({ error: "Invalid runInPageCtx argument" });
              }
            };
          };
          var __acResolve = function(h, D, A) {
            try {
              if (h && h.error != null) { A(String(h.error)); return; }
              var l = (h && h.funcCode != null) ? window.FN(h.funcCode)(...((h && h.args) || [])) : (h ? h.result : undefined);
              var resolveIter = function(v) {
                if (!v || typeof v !== "object" || !(Symbol.iterator in v)) return v;
                var ps = [];
                if (Array.isArray(v)) {
                  // Plain arrays keep their shape (openURL/getTabIds/...);
                  // nested {funcCode,args} entries are evaluated in place.
                  for (var pair of v.entries()) {
                    var t = pair[0], q = pair[1];
                    if (q && q.funcCode != null && q.args) {
                      var val = window.FN(q.funcCode)(...q.args);
                      if (val && typeof val.then === "function") {
                        (function(k) { ps.push(val.then(function(x) { v[k] = x; })); })(t);
                      } else { v[t] = val; }
                    }
                  }
                  if (ps.length) return Promise.all(ps).then(function() { return v; });
                  return v;
                }
                // J(...) iterable map: the old transport converted it via
                // __post to an array of [key, value] pairs — keep that shape.
                var arr = [];
                for (var kv of v) {
                  var key = kv[0], qv = kv[1];
                  if (qv && qv.funcCode != null && qv.args) {
                    var vv = window.FN(qv.funcCode)(...qv.args);
                    if (vv && typeof vv.then === "function") {
                      arr.push([key, null]);
                      (function(slot) { ps.push(vv.then(function(x) { arr[slot][1] = x; })); })(arr.length - 1);
                    } else arr.push([key, vv]);
                  } else arr.push([key, qv]);
                }
                if (ps.length) return Promise.all(ps).then(function() { return arr; });
                return arr;
              };
              var pr = Promise.resolve(l);
              pr = pr.then(function(v) {
                var out = resolveIter(v);
                if (out && typeof out.then === "function") return out.then(resolveIter);
                return out;
              });
              pr.then(function(v) { D(v); }, function(e) { A(String(e && e.message || e)); });
            } catch (e) { A(String(e && e.message || e)); }
          };
          var __acActl = new Proxy({}, { get: function(t, p) {
            if (p === "TAB_ID") return ${tabId};
            if (p === "STOP_CHAIN") return Object.freeze({ break: "inner" });
            if (p === "STOP_FULL_SEQ") return Object.freeze({ break: "outer" });
            return function() {
              var f = Array.prototype.slice.call(arguments);
              // AC-MV3: serialization functions in file77 W() read their data
              // from window BY NAME (K does 'let g=window[e]'), exactly like
              // file42's C() proxy does — store the data arg on window and
              // pass the name (same world: USER_SCRIPT). Unconditional, like
              // the original (even for strings — K coerces window[name]).
              if (p === "saveFile" && f.length > 1) {
                var k = "_" + Math.random().toString(36).slice(2);
                window[k] = f[1];
                f[1] = k;
              } else if (p === "setClipboard" && f.length) {
                var k = "_" + Math.random().toString(36).slice(2);
                window[k] = f[0];
                f[0] = k;
              }
              // ACtl.on: the event promise lives in THIS world; register the
              // handler at the SW via the private port (same port delivers the
              // events later — window.postMessage('acEvt') is gone).
              if (p === "on") {
                var g = "_evt_" + Math.random().toString(36).slice(2);
                var cb = (f.length && typeof f[f.length-1] === "function") ? f.pop() : null;
                var pr = new Promise(function(res) {
                  window[g] = function(d) {
                    if (d === "promise") return pr;
                    res(d);
                    if (cb) { try { cb(d); } catch(e) {} }
                  };
                });
                f.push({ FUNC: g });
                try {
                  var port = __acEnsureEvtPort();
                  port.postMessage({
                    kind: "api", local: 1,
                    reqId: "__acreg_" + Math.random().toString(36).slice(2),
                    props: [p].concat(f), args: f,
                    scriptId: __acCtx.scriptId, targetTabs: __acCtx.targetTabs, trigInstId: __acCtx.trigInstId,
                    tabId: __acCtx.tabId, frameId: __acCtx.frameId
                  });
                } catch (e) {
                  try { console.warn('[AC-MV3] ACtl.on registration failed: ' + (e && e.message || e)); } catch (z) {}
                }
                return pr;
              }
              // messaging is JSON — stringify functions like file42's C() proxy.
              f = f.map(function(h){ return typeof h === "function" ? { FUNC: h + "" } : h; });
              return new Promise(function(D, A) {
                var rid = "__ac_" + Math.random().toString(36).slice(2);
                try {
                  chrome.runtime.sendMessage({
                    __acUs: "api", reqId: rid,
                    props: [p].concat(f), args: f,
                    scriptId: __acCtx.scriptId, targetTabs: __acCtx.targetTabs, trigInstId: __acCtx.trigInstId,
                    tabId: __acCtx.tabId, frameId: __acCtx.frameId
                  }, function(resp) {
                    try {
                      if (chrome.runtime.lastError) {
                        A(String(chrome.runtime.lastError.message || chrome.runtime.lastError));
                        return;
                      }
                      resp = __acUnwrap(resp);
                      __acResolve(resp, D, A);
                    } catch (e) { A(String(e && e.message || e)); }
                  });
                } catch (e) { A(String(e && e.message || e)); }
              });
            };
          }});
          // AC-MV3 (2026-12-28): execUserFunc results return to the SW via
          // chrome.runtime.sendMessage (onUserScriptMessage) instead of the
          // window.postMessage('acUserApiRes') the page can read. SW then forwards
          // the result to file42 over chrome.tabs.sendMessage (private).
          var __post = function(res) {
            // Convert generator-backed iterables (captureTab → J(map), etc.)
            // to plain [key, value] arrays (JSON messaging has no functions).
            try {
              if (res && typeof res === "object" && Object.prototype.toString.call(res) !== "[object Module]" &&
                  typeof res[Symbol.iterator] === "function") {
                var arr = [];
                for (var it = res[Symbol.iterator](), s = it.next(); !s.done; s = it.next()) arr.push(s.value);
                res = arr;
              }
            } catch(e) {}
            var body;
            try { body = __acEnc({ result: res }); }
            catch(e) {
              var msg = String(e && e.message || e);
              try { body = __acEnc({ error: msg }); } catch(e2) { body = { error: msg }; }
            }
            try {
              chrome.runtime.sendMessage({ __acUs: "execResult", id: ${JSON.stringify(id)}, body: body }, function() { try { void chrome.runtime.lastError; } catch(e) {} });
            } catch(e) {}
          };
          var __postErr = function(err) {
            try {
              chrome.runtime.sendMessage({ __acUs: "execResult", id: ${JSON.stringify(id)}, body: __acEnc({ error: String(err && err.message || err) }) }, function() { try { void chrome.runtime.lastError; } catch(e) {} });
            } catch(e) {}
          };
          // AC-MV3 FIX (2026-08-02): user scripts reference the GLOBAL ACtl
          // (e.g. the built-in "Download all images" example uses
          // 'await ACtl.saveURL(...)'). The original MV2 made ACtl visible via
          // direct-eval closure capture (file42 new Function('ACtl',...) +
          // eval('('+funcCode+')')). In the USER_SCRIPT world no such binding
          // exists -> ReferenceError: 'ACtl is not defined'. Declare it as a
          // var of this IIFE — the evaluated function literal closes over it.
          var ACtl = __acActl;
          var p;
          // AC-MV3: pass ONLY the user args (original semantics) — ACtl comes
          // from the closure above, not from arguments[0].
          try { p = (${code}).apply(null, ${JSON.stringify(args)}); }
          catch (e) { p = Promise.reject(e); }
          // AC-MV3 FIX (2026-08-02, round 10): some W() paths return a
          // CALLBACK RUNNER instead of a value — runInPageCtx FUNC branch
          // returns q (cb-style: q(onDone)), file branch returns the
          // runInPageCtx runner. A function cannot cross postMessage
          // (DataCloneError), so invoke it callback-style with __post.
          if (typeof p === "function") {
            try { p(__post); return; }
            catch (e) { __postErr(e); return; }
          }
          Promise.resolve(p).then(__post, __postErr);
        })();`;
      // AC-MV3: guard sendRes — userScripts.execute may be slow; ensure the
      // response reaches file42 even if the promise hangs (service worker
      // suspension, Chrome throttling, etc.). Without a timeout, the action
      // queue blocks for 3–11 s.
      let responded = false;
      const safeSendRes = (r) => { if (!responded) { responded = true; sendRes(r); } };
      const t0 = performance.now();
      const timeoutId = setTimeout(() => {
        safeSendRes({ ok: true, timeout: true });
        if (key !== "::") __acExecDedupRelease(key);
        console.warn(`[AC-DUP] execUserFunc TIMEOUT tab=${tabId} script=${ctx.scriptId} +${Math.round(performance.now()-t0)}ms`);
      }, 3000); // 3 s safety timeout
      // AC-MV3 FIX (2026-08-10, FEATURES-MV3.md §7-5): target the SENDER's frame
      // (frameId) — plain script runs come from file42 in frame 0; runInFrames
      // subframe calls come from their own frame. userScripts.execute with
      // target:{tabId} alone injects into EVERY frame — each subframe creates
      // a user-script world context and delays the promise / floods the page
      // with duplicate script runs.
      // AC-MV3 (2026-12-28): exec result is sent by the injected wrapper via
      // chrome.runtime.sendMessage({__acUs:"execResult", id, body}). Register
      // the pending id BEFORE execute; onUserScriptMessage forwards it to
      // file42 over chrome.tabs.sendMessage (never window.postMessage).
      try {
        const pend = { tabId, frameId, timer: null };
        __acUsExecPending.set(id, pend);
        pend.timer = setTimeout(() => { try { __acUsExecPending.delete(id); } catch (e) {} }, 120000);
      } catch (e) {}
      __acEnsureWorld().then(() => chrome.userScripts.execute({
        target: { tabId, frameIds: [frameId] },
        js: [{ code: jsCode }],
        world: "USER_SCRIPT",
        injectImmediately: true
      })).then(() => {
        clearTimeout(timeoutId);
        if (key !== "::") __acExecDedupRelease(key);
        // AC-MV3 (2026-12-28): a successful execute disproves the cached
        // "toggle off" — clear the latch and every context's streak (a success
        // proves the extension-wide toggle is ON, so all strikes are void).
        __acExecUsFailed = false;
        __acExecUsFailStreak = {};
        console.log(`[AC-MV3] execUserFunc → userScripts.execute (tab ${tabId}) +${Math.round(performance.now()-t0)}ms`);
        safeSendRes({ ok: true, st: __acStateDump() });
      })
        .catch(e => {
          clearTimeout(timeoutId);
          if (key !== "::") __acExecDedupRelease(key);
          try { const p = __acUsExecPending.get(id); if (p) { clearTimeout(p.timer); __acUsExecPending.delete(id); } } catch (e2) {}
          const m = String(e && e.message || e);
          // AC-MV3 (2026-12-28): latch ONLY on a message that really
          // proves the "Allow user scripts" toggle is off, and only after it
          // repeats — a single configureWorld/other rejection must not disable
          // every execUserFunc for the SW lifetime.
          // AC-MV3 (2026-12-29): the streak is keyed by the SENDER's
          // context (tabId + frameId). Chrome can refuse userScripts.execute
          // with "'userScripts.execute' is not available in this context."
          // even with the toggle ON on pages where user scripts simply cannot
          // run — one such page must not fast-fail every other tab for the
          // whole TTL, so two strikes must come from the SAME context and a
          // strike from another tab cannot complete someone else's streak.
          if (__acUsToggleOffMsg(m)) {
            const ck = tabId + ":" + frameId;
            if (!(ck in __acExecUsFailStreak)) __acExecUsFailStreak[ck] = 0;
            if (++__acExecUsFailStreak[ck] >= 2) {
              __acExecUsFailed = true;
              __acExecUsFailedAt = Date.now();
              __acExecUsFailStreak = {}; // the latch consumed the evidence
              console.warn("[AC-MV3] userScripts reported disabled twice — execUserFunc fails fast for " + __acExecUsFailTtlMs + "ms: " + m);
            }
          }
          // AC-MV3 UX (2026-08-09): map Chrome's raw protected-page
          // rejection to the friendly message (the URL check also covers
          // the Web Store, whose rejection text varies across versions).
          if (/cannot access (a )?(chrome|chrome-extension|devtools)|Cannot access a chrome/i.test(m) ||
              __acIsProtectedPage(sender && sender.tab && sender.tab.url)) {
            __acNotifyProtected();
            safeSendRes({ error: __acProtectedMsg });
          } else {
            safeSendRes({ error: m });
          }
        });
      return true;
    }

    // AC-MV3 (2026-12-28): ACtl.on/off event delivery. file42 (content
    // script, sender.tab is its tab) forwards the event from SW's tab message
    // to the SW; SW pushes it to the USER_SCRIPT world's private port. The
    // page never sees the event and cannot inject one (no window messages).
    if (msg.type === "acEvtToUserScript") {
      const tabId = sender && sender.tab ? sender.tab.id : 0;
      const frameId = sender && typeof sender.frameId === "number" ? sender.frameId : 0;
      if (tabId && typeof msg.funcName === "string") {
        // Events are dispatched to the tab's top frame (file48 n() sends
        // frameId:0), so relay to EVERY USER_SCRIPT port of this tab. Each
        // world checks its own window[funcName] and ignores unknown handlers.
        for (const [k, set] of __acUserPorts) {
          if (k.indexOf(tabId + ":") !== 0) continue;
          for (const p of set) {
            try {
              // NOTE: msg.del === 1 (strict): Object.prototype.del is a bundle
              // polyfill (file67) — a truthiness test is always true!
              if (msg.del === 1) p.postMessage({ kind: "evt", funcName: msg.funcName, del: 1 });
              else p.postMessage({ kind: "evt", funcName: msg.funcName, event: msg.event });
            } catch (e) {}
          }
        }
      }
      if (sendRes) sendRes({ ok: true });
      return true;
    }

    // file42.js signals completion of an execUserFunc run → move key from
    // in-flight → completed (LRU) so post-hoc burst duplicates are suppressed.
    if (msg.type === "execUserFuncDone") {
      const k = (msg.tabId || "") + ":" + (msg.scriptId || "") + ":" + (msg.trigInstId || "");
      if (k !== ":::") __acExecDedupRelease(k);
      sendRes({ ok: true });
      return true;
    }

    switch (msg.cmd) {
      case "ping":
        const pingResponse = { ok: true, connected, leader: "sw" };
        // Send buffered native messages to newly connected page
        if (nativeMsgBuffer.length > 0 && connected) {
          pingResponse.buffered = nativeMsgBuffer.map(m => ({ ...m, _live: false }));
          console.log(`[AC-MV3-SW] Replaying ${nativeMsgBuffer.length} buffered messages to new page`);
        }
        sendRes(pingResponse); return true;
      case "sandboxMessage":
        // Offscreen document relays a result/userAPI message from the
        // file23.html sandbox iframe → dispatch to file48's "message" handler
        // (registers via window.addEventListener("message") → __acSandboxMsgListeners).
        if (typeof self.__acDispatchSandboxMessage === 'function') {
          self.__acDispatchSandboxMessage(msg.data);
        }
        sendRes({ ok: true }); return true;
      case "postMsg":
        // Settings page pushed a new config → refresh the in-SW trigger tables
        if (msg.type === 60) refreshConfigInSW();
        // AC-CAPTURE heal: type-40 tracking lives inside postMsg() (single
        // choke point — every send path routes through it).
        sendRes({ ok: postMsg(msg.type, msg.data) }); return true;
      case "postWithCb":
        // The settings-page installer panel pings the native every second
        // (file2.js m(Infinity, 1000)) while it is open. Until the engine is
        // up, Zero does NOT answer type 920 (ping is handled by the engine)
        // -> every ping would hang until its 5s timeout, flooding the console
        // with "timeout for type 920". While the handshake is not complete,
        // answer immediately without sending to the native.
        if (msg.type === 920 && !connected) {
          // AC-MV3 FIX (2026-08-07): fresh-install auto-reload. The install UI
          // pings every 1s while it waits for the native; if the host lookup
          // is cached as "not found" (per SW instance), retries never succeed
          // and the user would have to reload the extension manually. After
          // 20 pings with a DEAD port (never during an engine deploy — the
          // port is alive then), reload once; the fresh SW finds the host.
          if (!port) __acNotReadyPings++;
          if (!__acInstallAutoReloaded && !port && __acNotReadyPings >= 20) {
            __acInstallAutoReloaded = true;
            console.warn("[AC-MV3] Install UI pinging but host not found — auto-reloading extension (Chrome caches host-not-found per SW instance)");
            try { chrome.storage.local.set({ __acInstallAutoReload: 1 }); } catch(e) {}
            setTimeout(() => { try { chrome.runtime.reload(); } catch(e) {} }, 500);
          }
          sendRes({ ok: false, error: "native not ready" });
          return true;
        }
        // AC-MV3 FIX (2026-08-30): page boot ping (file2 m(3,500), type 920).
        // On the FIRST import after an extension reload the fresh settings tab
        // boots while the native is still busy with the SW startup burst (wmic
        // scans, window enum, ~30 type-400 moves, config chain) — it cannot
        // answer within the page's 500ms timeout → m() returns false → FALSE
        // "Native Component not working" dialog (NH-noConnex) on a healthy
        // install (previously hidden by the invisible page, exposed by the
        // forced-visible fix). The SW holds the live native port — answer
        // "pong" directly (same semantics as the native's ping reply).
        if (msg.type === 920 && connected && port && handshakeDone) {
          sendRes({ ok: true, result: "pong" });
          return true;
        }
        // Rate limit ping messages (type 920) to prevent native component overload
        if (msg.type === 920) {
          const now = Date.now();
          if (now - lastPingTime < MIN_PING_INTERVAL) {
            const wait = MIN_PING_INTERVAL - (now - lastPingTime);
            console.log(`[AC-MV3] Rate limiting ping, waiting ${wait}ms`);
            setTimeout(() => {
              lastPingTime = Date.now();
              postWithCb(msg.type, msg.data, msg.timeout)
                .then(r => sendRes({ ok: true, result: r }))
                .catch(e => sendRes({ ok: false, error: e.message }));
            }, wait);
          } else {
            lastPingTime = now;
          }
        }
        postWithCb(msg.type, msg.data, msg.timeout)
          .then(r => sendRes({ ok: true, result: r }))
          .catch(e => sendRes({ ok: false, error: e.message }));
        return true;
      case "acPlayNative":
        // Offscreen document → SW native bridge (playAudio FEATURES-MV3.md §7-1): the
        // offscreen doc has no native port. Type 255 (file READ — playAudio
        // "Sound file" actions) uses the bundle's _If — the chunked
        // reassembly (type 810 → file61 f store) is bundle-internal and
        // unreachable from raw postWithCb. Other types (294 = system sound
        // by alias) go through postWithCb raw.
        if (msg.type === 255 && typeof _If === "function") {
          try {
            _If(msg.payload && msg.payload.path)((r) => sendRes({ ok: true, result: r }));
          } catch (e) {
            sendRes({ ok: false, error: String(e && e.message || e) });
          }
          return true;
        }
        postWithCb(msg.type, msg.data || msg.payload, 8000)
          .then(r => sendRes({ ok: true, result: r }))
          .catch(e => sendRes({ ok: false, error: e.message }));
        return true;
      case "configLoaded":
        // Page finished _lr/_Gf config chain — now safe to send type 21 (startup)
        finishStartup();
        sendRes({ ok: true }); return true;
      case "windowEnumDone":
        // Page finished _Ry/_oj window enumeration — now safe to send type 72
        sendType72();
        sendRes({ ok: true }); return true;
      case "discardTabs":
        // Some chrome.tabs APIs (like discard) may not work from extension page context
        // in Chrome 150+. Route through SW where they're guaranteed available.
        Promise.all((msg.tabIds || []).map(id => chrome.tabs.discard(id)))
          .then(r => sendRes({ ok: true, result: r }))
          .catch(e => sendRes({ ok: false, error: e.message }));
        return true;
      case "reconnect":
        // AC-MV3 FIX (2026-08-06): never spawn a duplicate host while a
        // connection exists or a handshake is in flight — every connectNative
        // starts a NEW Zero→engine pair and the old engine would linger as an
        // orphan (file2.js z() sends reconnect twice after install/repair).
        if (__acConnecting || (connected && handshakeDone)) {
          sendRes({ ok: true, already: true });
          return true;
        }
        // AC-MV3 FIX (2026-08-07): a page-driven reconnect after a fresh
        // install must reset the never-connected failure counter (the
        // auto-retry loop may have stopped — see onDisc).
        errors = 0; retries = 0;
        connect(); sendRes({}); return true;
      case "getStatus":
        sendRes({ connected, connectTime }); return true;
      case "getOptPerms":
        chrome.permissions.getAll(r => sendRes(r)); return true;

      // Tabs
      case "tabsQuery":     chrome.tabs.query(msg.query, r => sendRes(r)); return true;
      case "tabsCreate":    chrome.tabs.create(msg.props, t => sendRes(t)); return true;
      case "tabsUpdate":    chrome.tabs.update(msg.tabId, msg.props, t => sendRes(t)); return true;
      case "tabsRemove":    chrome.tabs.remove(msg.tabIds, () => sendRes({})); return true;
      case "tabsGetZoom":   chrome.tabs.getZoom(msg.tabId, z => sendRes(z)); return true;
      case "tabsSetZoom":   chrome.tabs.setZoom(msg.tabId, msg.zoom, () => sendRes({})); return true;
      case "tabsMove":      chrome.tabs.move(msg.tabIds, msg.props, r => sendRes(r)); return true;
      case "tabsReload":    chrome.tabs.reload(msg.tabId, null, () => sendRes({})); return true;
      case "tabsDuplicate": chrome.tabs.duplicate(msg.tabId, t => sendRes(t)); return true;
      case "tabsDiscard":   chrome.tabs.discard(msg.tabId, () => sendRes({})); return true;
      case "tabsCapture":   chrome.tabs.captureVisibleTab(msg.winId, { format: "png" }, d => sendRes(d)); return true;

      // Windows
      case "winsGetAll":    chrome.windows.getAll({ populate: !!msg.populate }, r => sendRes(r)); return true;
      case "winsGet":       chrome.windows.get(msg.winId, { populate: !!msg.populate }, w => sendRes(w)); return true;
      case "winsCreate":    chrome.windows.create(msg.props, w => sendRes(w)); return true;
      case "winsUpdate":    chrome.windows.update(msg.winId, msg.props, () => sendRes({})); return true;
      case "winsRemove":    chrome.windows.remove(msg.winId, () => sendRes({})); return true;

      // Bookmarks
      case "bmGetTree":    chrome.bookmarks.getTree(r => sendRes(r)); return true;
      case "bmGetChildren": chrome.bookmarks.getChildren(msg.id, r => sendRes(r)); return true;
      case "bmCreate":     chrome.bookmarks.create(msg.props, r => sendRes(r)); return true;
      case "bmUpdate":     chrome.bookmarks.update(msg.id, msg.props, r => sendRes(r)); return true;
      case "bmRemove":     chrome.bookmarks.remove(msg.id, () => sendRes({})); return true;

      // Sessions
      case "sessGetRecent": chrome.sessions.getRecentlyClosed({ maxResults: msg.max || 25 }, r => sendRes(r)); return true;
      case "sessRestore":   chrome.sessions.restore(msg.sessionId, () => sendRes({})); return true;

      // Scripting
      // AC-MV3 (2026-12-31): both cases below are the WORKER side of the
      // chrome.tabs.executeScript / chrome.tabs.insertCSS shim (mv3_shim.js),
      // i.e. page scripting on behalf of an extension page — so the
      // "Disable page scripting (JS API)" option refuses them (ONE marker line
      // each). EXEMPTION: a request whose TARGET TAB is an own-origin page
      // still runs (the extension's own documents are not "web pages"). The
      // URL is read by the worker itself (__acIsOwnExtensionTab →
      // chrome.tabs.get + chrome.runtime.id), never from the message, so a web
      // page cannot claim the exemption by putting a url in the payload.
      // FAST PATH: the shipped default is the option OFF, where no decision has
      // to be made at all — __acJsApiKnownOff() injects directly. The tab
      // lookup (and its guard timer) is paid only when the option is ON or the
      // advOpts read is still pending: these cases are a hot path (file15
      // actions, file70 _wj, the file43.js hover probe).
      case "execScript": {
        const doInject = () => {
          if (msg.files && msg.files.length) {
            // NOTE: `matchAboutBlank` is NOT a valid target property in MV3
            // scripting.executeScript (only tabId/frameIds/documentIds/allFrames).
            chrome.scripting.executeScript({
              target: { tabId: msg.tabId, allFrames: !!msg.allFrames },
              files: msg.files,
              injectImmediately: true
            }).then(r => sendRes(r.map(x => x.result))).catch(e => sendRes({ error: e.message }));
          } else if (msg.func) {
            // Code strings cannot be evaluated in the SW (extension CSP forbids
            // eval/new Function) — inject via the page's MAIN world instead.
            __acInjectCode(msg.tabId, msg.func, { allFrames: !!msg.allFrames }, r => sendRes({ result: r }));
          } else {
            sendRes({ error: "nothing to inject" });
          }
        };
        if (__acJsApiKnownOff()) { doInject(); return true; }   // default: no tabs.get
        __acIsOwnExtensionTab(msg.tabId, (isOwn) => {
          if (isOwn) { doInject(); return; }
          if (__acJsApiGate('tabsExecuteScript',
              () => __acOnRuntimeMessage(msg, sender, sendRes),
              () => sendRes({ error: AC_NOJS_API_ERR }) )) return;
          doInject();
        });
        return true;
      }
      case "insertCSS": {
        const doInsert = () => {
          chrome.scripting.insertCSS({
            target: { tabId: msg.tabId }, files: msg.files
          }).then(() => sendRes({})).catch(e => sendRes({ error: e.message }));
        };
        if (__acJsApiKnownOff()) { doInsert(); return true; }   // default: no tabs.get
        __acIsOwnExtensionTab(msg.tabId, (isOwn) => {
          if (isOwn) { doInsert(); return; }
          if (__acJsApiGate('tabsInsertCSS',
              () => __acOnRuntimeMessage(msg, sender, sendRes),
              () => sendRes({ error: AC_NOJS_API_ERR }) )) return;
          doInsert();
        });
        return true;
      }

      // Permissions
      case "permsContains": chrome.permissions.contains(msg.perms, r => sendRes(r)); return true;
      case "permsRequest":  chrome.permissions.request(msg.perms, r => sendRes(r)); return true;
      case "permsRemove":   chrome.permissions.remove(msg.perms, r => sendRes(r)); return true;

      // Context menus
      case "ctxCreate":  chrome.contextMenus.create(msg.props, () => sendRes({})); return true;
      case "ctxRemoveAll": chrome.contextMenus.removeAll(() => sendRes({})); return true;
      case "ctxUpdate":  chrome.contextMenus.update(msg.id, msg.props, () => sendRes({})); return true;

      // Other
      case "getDisplayInfo": chrome.system.display.getInfo(r => sendRes(r)); return true;
      case "notifCreate": chrome.notifications.create(msg.opts, id => sendRes(id)); return true;
      case "idleQuery":   chrome.idle.queryState(msg.sec, s => sendRes(s)); return true;
      case "fileAcc":     chrome.extension.isAllowedFileSchemeAccess(r => sendRes(r)); return true;
      case "incogAcc":    chrome.extension.isAllowedIncognitoAccess(r => sendRes(r)); return true;
    }
    return false;
  };
  // AC-MV3 (2026-12-31): the listener is registered as the named const above so
  // __acJsApiGate can replay a DEFERRED injection call by re-entering it.
  chrome.runtime.onMessage.addListener(__acOnRuntimeMessage);

  // ======== KEEPALIVE ========

  // Send native keepalive every 25 seconds (native {type, content} format)
  let keepaliveInterval;

  chrome.alarms.onAlarm.addListener(a => {
    if (a.name !== "ac-keepalive") return;
    if (port && connected) {
      try { port.postMessage({ type: 905, content: {} }); } catch(e) {}
    }
    console.log("[AC-MV3] alarm tick: connected=" + connected + " handshakeDone=" + handshakeDone +
      " startupSent=" + startupSent);
  });

  // Also setInterval as backup (alarms can be delayed)
  /**
   * Keep the SW alive: chrome.alarms + a self-waker + the persistent native
   * port (any API call resets the SW idle timer).
   */
  function startKeepalive() {
    if (keepaliveInterval) clearInterval(keepaliveInterval);
    const sendPing = () => {
      if (port && connected) {
        try {
          port.postMessage({ type: 905, content: {} });
          console.log("[AC-MV3] Keepalive sent (905)");
        } catch(e) {
          console.warn("[AC-MV3] Keepalive failed:", e.message);
        }
      }
    };
    // Send first ping after 10s, then every 20s
    setTimeout(sendPing, 10000);
    keepaliveInterval = setInterval(sendPing, 20000);
  }

  // ======== INIT ========

  chrome.runtime.onInstalled.addListener(det => {
    if (det.reason === "install") chrome.runtime.openOptionsPage();
    // AC-MV3 (2026-10-10): an extension update/reload must not leave the
    // deployed engine/helper behind the bundle — force the native bundle sync
    // on the next handshake (and right now when already connected).
    __acNativeCheckForce = true;
    try { if (connected && handshakeDone) __acEnsureNativeBundle(true); } catch (e) {}
  });

  // AC-MV3 FIX (2026-08-08, FEATURES-MV3.md §7-7): NO chrome.action.onClicked listener here.
  // The BUNDLE (file62_mv3.js) is the single handler — it runs the trigger
  // assigned to the toolbar-icon click (storage key brwrAction.trigActId) or
  // falls back to _sh() which opens the settings page when no trigger is
  // assigned (exact MV2 semantics). An sw.js listener on the SAME
  // chrome.action.onClicked (browserAction is aliased to action in
  // sw_prelude.js) would fire openOptionsPage() UNCONDITIONALLY — breaking
  // the "assigned trigger → trigger only, no settings" case (legacy
  // brwrAction key from old .acs imports; not reachable via the current UI).

  // AC-MV3 FIX (2026-08-07): create the "Emergency repair" context-menu item
  // from the SW at startup. file47.js `_nk()` creates it only when the
  // settings page loads, so after an extension reload the menu item is gone
  // until the page opens. The create() patch above skips the page's duplicate
  // once __acCtxMenuOwned is set. The CLICK is handled by the BUNDLE
  // (file62_mv3.js onClicked → `_co(1,!0)` — badge Wait → type 55 → native
  // restarts the engine → reload of open settings tabs; `_co` was fixed for
  // the SW in file34_mv3.js). Do NOT add a sw.js onClicked handler here — it
  // would DUPLICATE the bundle's (two type-55 sends, badge race — user VM
  // 23:41: Wait blinked, no OK).
  try {
    chrome.contextMenus.removeAll(() => {
      try {
        chrome.contextMenus.create(
          { id: "reloadExtn", title: "Emergency repair", contexts: ["action"] },
          () => { self.__acCtxMenuOwned = true; }
        );
      } catch(e) { console.warn("[AC-MV3] Emergency-repair menu create failed:", e.message); }
    });
  } catch(e) { console.warn("[AC-MV3] contextMenus.removeAll failed:", e.message); }

  // AC-MV3 round 13 (2026-08-06): world-warmup (rounds 9-12) REMOVED — it was
  // harmful. Chrome SERIALIZES userScripts.execute PER TAB, and the first
  // execute on a fresh page costs ~4-5s (one-time userScripts subsystem
  // init). Warmup no-ops did NOT pre-create worlds; they only queued an
  // extra execute that BLOCKED the script's real calls behind its init
  // (user VM 19:27: first execUserFunc +4909ms — was +6-11ms before warmup;
  // runInPageCtx(func) still +4038ms). The 4-5s one-time cost is absorbed by
  // n()'s 8000ms fallback (round 13) instead — the first call simply waits,
  // no retry, no double execution. Subsequent calls on the tab are fast.

  // ======== FAVICON WARMUP (2026-08-08) ========
  // The favicon cache patch (mv3_native_shim.js) pre-fetches ONLY the tabs
  // present at init (~1s after load, via Google s2 into the in-SW _7o cache)
  // — and if _Yp is not populated yet (native handshake / window enum still
  // running), that pre-fetch does NOTHING. Result: the FIRST open of a
  // custom tab menu (openMenu → _Zs(chrome://favicon/…)) shows EMPTY icons
  // for every tab — the background load only helps the SECOND open.
  // FIX: (a) warm new tabs on chrome.tabs.onCreated + onUpdated (favIconUrl)
  // — calls the patched _Zs, which caches via Google s2 in the background;
  // (b) delayed sweeps at SW start (the init pre-fetch may run before _Yp
  // exists); (c) re-sweep after every config-chain completion (configLoaded)
  // — the fresh window enum has just populated _Yp.
  // NOTE: `_7o` (file13) and `_Yp` (file34_mv3) are top-level let/var of the
  // imported bundle — shared global lexical environment, accessible as free
  // variables here (same mechanism as _Yh). The patched _Zs is a global
  // function (file13 declaration + mv3_native_shim wrap).
  /**
   * Warm the favicon cache for a tab (both cache keys: raw favIconUrl and the
   * chrome://favicon/ form the menu asks for).
   * @param {object} tab — chrome.tabs.Tab
   */
  const __acFavWarm = (tab) => {
    try {
      if (!tab || typeof _Zs !== 'function') return;
      // Key 1: the raw favIconUrl (data: URIs resolve synchronously; https
      // URLs fetch via XHR).
      if (tab.favIconUrl) _Zs(tab.favIconUrl)(() => {});
      // Key 2 — THE MENU KEY: custom tab menus call _Zs("chrome://favicon/"
      // + url) (file26 `_ig`), which is a DIFFERENT cache key than the raw
      // favIconUrl. Warming only the raw key left the FIRST menu open empty
      // (user VM 2026-08-08 23:00: first open partial, second open ~all —
      // the first open's own background fetches filled the cache). The
      // patched _Zs handles the chrome://favicon/ key (Google s2 background
      // fill into _7o), so this pre-warms exactly what the menu will ask.
      const u = tab.url || tab.pendingUrl;
      if (u && !/^(data|javascript|chrome|about|view-source):/i.test(u)) {
        _Zs('chrome://favicon/' + u)(() => {});
      }
    } catch (e) {}
  };
  /**
   * Sweep all known tabs and warm their favicons into the cache.
   */
  const __acFavSweep = () => {
    try {
      if (typeof _Yp === 'object' && _Yp) {
        for (const id in _Yp) {
          const t = _Yp[id];
          if (t) __acFavWarm(t);
        }
      }
    } catch (e) {}
  };
  try {
    if (chrome.tabs && chrome.tabs.onCreated) chrome.tabs.onCreated.addListener(__acFavWarm);
    if (chrome.tabs && chrome.tabs.onUpdated) {
      chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (changeInfo && (changeInfo.favIconUrl || changeInfo.url)) {
          __acFavWarm({ favIconUrl: changeInfo.favIconUrl, url: changeInfo.url });
        }
      });
    }
    // Delayed passes: the bundle's init pre-fetch may run before _Yp is
    // populated (native handshake / enum) — re-sweep a few times at start.
    [1500, 4000, 9000].forEach(ms => setTimeout(__acFavSweep, ms));
    // AC-CAPTURE heal: track open extension pages — if the last settings
    // page closes while capture is armed (tester/combo editor open), release
    // capture fast (the page can no longer send its own type-40 OFF).
    if (chrome.tabs && chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(() => __acCheckExtPages());
    __acCheckExtPages();
    // AC-MV3 FIX (2026-08-30): stale-armed sweep — independent of the 760
    // stream (a stuck capture with an IDLE mouse produces no 760s, but still
    // suppresses 750s). Every 15s: release an armed capture that has seen no
    // 750 for AC_CAPTURE_STALE_ARMED_MS (5 min — see the 760 handler; the
    // page's own OFF never came — page died/reloaded or the editor session
    // was abandoned).
    setInterval(() => {
      try {
        if (__acCaptureOn && Date.now() - __acCaptureT > AC_CAPTURE_STALE_ARMED_MS) {
          __acCaptureRelease("capture armed for >" + (AC_CAPTURE_STALE_ARMED_MS / 60000) + "min with no 750 (sweep) — stale editor/test session", 1);
        }
      } catch(e) {}
    }, 15000);
  } catch (e) {}

  // Local command bridge: the in-SW core engine emits commands via
  // chrome.runtime.sendMessage (see sw_prelude.js) which are routed here.
  self.__acLocalHandlers = {
    ping: (m, cb) => {
      const r = { ok: true, connected, leader: "sw" };
      if (nativeMsgBuffer.length > 0 && connected) {
        r.buffered = nativeMsgBuffer.map(x => ({ ...x, _live: false }));
        console.log(`[AC-MV3-SW] Replaying ${nativeMsgBuffer.length} buffered messages to new page`);
      }
      cb && cb(r);
    },
    windowEnumDone: (m, cb) => { sendType72(); cb && cb({ ok: true }); },
    configLoaded: (m, cb) => {
      // AC-MV3 FIX (2026-08-08): push toolbar-button props (title/icon) to
      // the toolbar-button extensions whenever the config chain completes
      // (startup, reconnect, force refresh). MV2 called _Pk() in its startup
      // init (file62.js); the SW chain (_lr→_Gf) never did → buttons kept
      // their default icons until clicked (their own TBBtnInit only woke the
      // SW-brain then). _Pk is bundle-global (file47) and uses the sw.js-
      // patched _zr/_Ve (fetch + OffscreenCanvas) + the real
      // chrome.runtime.sendMessage — safe in the SW. Re-pushes after a
      // reconnect are harmless (idempotent setTitle/setIcon).
      if (typeof _Pk === 'function') { try { _Pk(); } catch (e) { console.warn('[AC-MV3] _Pk (toolbar buttons) failed:', e && e.message); } }
      // Favicon warmup: the config chain just ran → _Yp is fresh from the
      // window enum → fill the _7o cache for all known tabs (first menu
      // open shows icons).
      if (typeof __acFavSweep === 'function') { try { __acFavSweep(); } catch (e) {} }
      // Gesture display (type 90): the chain already called _6t via _lr, but
      // icon generation is async and the first push can race the native port
      // becoming ready — re-push now that the handshake is done (idempotent).
      if (typeof __acPushGestureDisplay === 'function') { try { __acPushGestureDisplay(); } catch (e) {} }
      finishStartup();
      cb && cb({ ok: true });
    },
    reconnect: (m, cb) => {
      if (__acConnecting || (connected && handshakeDone)) { cb && cb({ ok: true, already: true }); return; }
      // AC-MV3 FIX (2026-08-07): reset the never-connected failure counter so
      // a post-install reconnect works even after the auto-retry loop stopped.
      errors = 0; retries = 0;
      connect(); cb && cb({ ok: true });
    },
    getStatus: (m, cb) => cb({ connected, connectTime })
  };

  // Direct native send for the in-SW shim (bypasses self-messaging)
  self._acNativeSend = (a, b, c, g) => {
    if (c) {
      // AC-MV3 FIX (2026-08-08): Emergency Repair (type 55) with a DEAD port
      // cannot repair anything — the native host (Zero/engine) is not
      // installed or the engine files are gone. Open the options page: on a
      // fresh install the install pane shows (natHostInstalled absent);
      // otherwise the settings page. The bundle `_co(1,!0)` set the "Wait"
      // badge BEFORE the send — with no port there is no SW reload (the MV2
      // page-reload path) to replace it, so show the FINAL status here
      // (MV2's reloaded page does `_nt("showNotif")` → "Error" when the
      // native is down; user VM 01:55: badge stuck on "Wait" forever).
      if (a === 55 && !port) {
        console.warn("[AC-MV3] Emergency repair: native not connected (Zero/engine missing) — opening install page");
        try { chrome.runtime.openOptionsPage(); } catch(e) {}
        try {
          chrome.action.setBadgeBackgroundColor({ color: "#F00" });
          chrome.action.setBadgeText({ text: "Error" });
        } catch(e) {}
        setTimeout(() => { try { chrome.action.setBadgeText({ text: "" }); } catch(e) {} }, 2000);
        if (c) { try { c(_g); } catch(e) {} }
        return true;
      } else if (a === 55) {
        // MV2 semantics (file34.js _co(1) + file61.js _Lk): type 55 is sent,
        // then the extension RELOADS its background page → port drop → Zero
        // exits on EOF → the fresh page reconnects → fresh Zero+engine with
        // FRESH hooks. The SW IS the background page in MV3, so the repair
        // reloads the SW itself (chrome.runtime.reload()): user-verified
        // (VM 2026-08-08) — after an extension reload the hotkeys bind
        // IMMEDIATELY, whereas the port-drop-only cycle (FIX 14) sometimes
        // left the old engine alive without a working pipe (dead Zero) →
        // triggers never arrived. NO engine taskkill (FIX 14): hard-killing
        // leaves dangling global hooks → ~40s input stall (VM 01:36).
        // The badge OK is shown by the FRESH SW (storage flag __acRepairBadge
        // survives the reload; consumed in proceedAfterFileCheck).
        console.warn("[AC-MV3] Emergency repair: type 55 sent — reloading SW (MV2 background-page reload)");
        postWithCb(55, b, 5000).then(r => {
          try { c(r); } catch(e) {}
          __acEmergencyRestartNative();
        }).catch(() => {
          try { c(_g); } catch(e) {}
          __acEmergencyRestartNative();
        });
        return true;
      }
      // Type 250 (file write) needs a long timeout (see postWithCb).
      postWithCb(a, b, g || (a === 250 ? 30000 : 5000)).then(r => { try { c(r); } catch(e) {} })
        .catch(() => { try { c(_g); } catch(e) {} });
    } else {
      // AC-CAPTURE heal: type-40 tracking lives inside postMsg() (single
      // choke point — this path routes through it).
      postMsg(a, b);
    }
    return true;
  };

  // AC-MV3 FIX (2026-08-08): Emergency Repair = reload the SW itself — the
  // MV2 background-page-reload equivalent. A fresh SW re-runs connectNative
  // → fresh Zero → fresh engine with fresh hooks, and the settings page
  // re-arms via the shim. User-verified (VM 2026-08-08): hotkeys bind
  // IMMEDIATELY after an extension reload, whereas the port-drop-only cycle
  // (FIX 14) sometimes left the old engine alive without a working pipe.
  // The badge-OK flag is persisted in chrome.storage.local so the FRESH SW
  // can show it (consumed in proceedAfterFileCheck, like __acInstallAutoReload).
  /**
   * Emergency Repair: persist the badge-OK flag and reload the SW — the MV3
   * equivalent of the MV2 background-page reload (port drop → fresh Zero →
   * fresh engine). Never hard-kills the engine.
   */
  function __acEmergencyRestartNative() {
    // AC-MV3 FIX (2026-08-12, FEATURES-MV3.md §7-15): persist the repair
    // DIAGNOSTICS across the reload. MV2 kept showNotif/diagnostics in the
    // background page's real localStorage, which survived the reload; our
    // in-memory localStorage shim dies with the SW → the fresh SW's file34
    // `_nt("showNotif")` branch read null and never showed _Kg/_Ht. Read the
    // one-shot flags BEFORE the reload and hand them to the fresh SW via
    // chrome.storage.local (consumed in proceedAfterFileCheck, like
    // __acRepairBadge). _j reads without deleting — the memory dies anyway.
    try {
      if (typeof _j === 'function') {
        const diag = _j('diagnostics');
        const show = _j('showNotif');
        console.warn('[AC-MV3] repair persist: show=' + !!show + ' diag=' + (diag ? 'yes' : 'no'));
        if (show || diag) {
          chrome.storage.local.set({ __acRepairDiag: { showNotif: !!show, diagnostics: diag || null } }, () => {});
        }
      } else {
        console.warn('[AC-MV3] repair persist: _j MISSING — diagnostics not persisted');
      }
    } catch (e) { console.warn('[AC-MV3] repair diagnostics persist failed:', e.message); }
    try {
      chrome.storage.local.set({ __acRepairBadge: true }, () => {
        try { chrome.runtime.reload(); } catch(e) {}
      });
    } catch(e) {
      try { chrome.runtime.reload(); } catch(e2) {}
    }
  }

  // AC-MV3 FIX (2026-08-08): suppress "Could not establish connection"
  // unhandled rejections — page-less fire-and-forget broadcasts (no open
  // extension pages at SW start / after a native disconnect) reject with
  // this error and pollute the SW console ("Uncaught (in promise)"). Only
  // these connection errors are swallowed; real failures still surface.
  self.addEventListener('unhandledrejection', ev => {
    const m = ev && ev.reason && ev.reason.message;
    if (m && /Could not establish connection|Receiving end does not exist/.test(m)) {
      ev.preventDefault();
    }
  });

  connect();

  // ---- AC-MV3 ZONE GATE (2026-09-03, multi-zone 2026-09-12) ----
  // The abandoned engine cannot classify zones on Chrome 148+: its hover
  // cache never refreshes over the tabs AND a fresh MSAA call from the
  // LL-hook context deadlocks (RE doc §12). Workaround: the external helper
  // `ac_zone_helper` (native host, no hooks) answers "what zone is under the
  // cursor?" from a normal process context. Triggers with mouseOver preconds
  // are dispatched ONLY after the helper confirms the zone.
  // The helper answers a SET of zones ({zones:[...]}) because several zones
  // can match one point (the omnibox is inside the toolbar band, the page is
  // inside the browser window) — the engine evaluated every trigger's region
  // independently. The gate fires the trigger when the sets INTERSECT.
  // Supported zones: 1 window, 3 page, 4 title area, 12 tab, 15 close,
  // 16 new-tab "+", 17 speaker, 20 toolbar, 21 omnibox, 30 menu button,
  // 33 bookmark. NOT implemented (no MSAA signature yet): the 40-51 menu
  // items — see Docs/TODO-mouseover-zones.md.
  const ZONE_HOST = 'com.autocontrol.zonehelper';
  // Regions the helper can verify via MSAA. Menu-item regions (40-51) are
  // deliberately absent: the native menu has no MSAA signature, the engine
  // classifies those itself (engine zone ids 60-71 = UI 40-51 + 20).
  const __AC_ZONE_KNOWN = [1, 3, 4, 12, 15, 16, 17, 20, 21, 30, 33];
  // Zone answers are SHARED across the 750s of ONE physical wheel, but only for
  // a very short window measured from the REQUEST START (see __acZoneAsk):
  // one wheel makes the engine emit a 750 per matching trigger, those arrive
  // within a few ms and must see the SAME helper answer. A new wheel notch
  // must start a new request - the answer is only valid for the point it was
  // classified for (the helper's own point-keyed cache covers "the UI changed
  // under a stationary cursor"). A 120 ms time-only TTL used to be here and it
  // was WRONG: it froze the answer across a cursor move, so the gate could see
  // the OLD zone (user report 2026-10-25: a "Browser tab" wheel action fired
  // when the cursor was already over the page).
  const __AC_ZONE_BURST_MS = 15;
  let __acZoneShared = null;           // in-flight/shared query of the current burst
  let __acZoneSharedAt = 0;            // its START time (Date.now()), not the answer time
  let __acZoneSharedGen = 0;           // so an older promise cannot clear a newer one
  let __acZoneMap = null;              // {trigId: [regions]} from trigActList
  let __acZoneFree = {};               // {trigId: true} — some combo has NO mouse-over
  let __acZoneMapBuilt = false;
  let __acZonePort = null;             // warm connectNative port
  let __acZonePend = {};               // {seq: resolver}
  let __acZoneTabPend = {};            // {seq: resolver} - native type 485 answers
  // The tab under the cursor as the ZONE HELPER sees it. Kept here (not only in
  // the bundle's _kg) because the bundle CLEARS _kg whenever the tab list
  // changes: _rf runs `yield _Rf()` at the start of every action and that calls
  // _wd() → `_kg = null`. So a pre-dispatch refresh alone was undone by the
  // action itself (verified 2026-09-20: the filter saw kg=null although the
  // refresh had just set it).
  let __acHoveredTabId = null;
  let __acZoneSeq = 0;
  // Triggers whose ACTIONS can ask for the tab under the cursor, and whether the
  // map has been built yet. The pre-dispatch refresh (__acSetHoveredTab) costs an
  // accessibility walk (79-219 ms, measured) whenever the cursor is on a point
  // the helper has not classified yet - which is exactly the case for a wheel
  // over the tab strip. Running it for an action that never asks for the hovered
  // tab is pure latency: switching tabs with a wheel became noticeably delayed
  // while Alt+wheel (an action with no zone check) stayed instant (user report
  // 2026-10-05). Only the triggers that need it pay for it now.
  let __acHoverNeeded = {};
  let __acHoverNeededReady = false;

  function __acBuildZoneMap() {
    __acZoneMapBuilt = true;
    try {
      chrome.storage.local.get('trigActList', r => {
        const m = {};
        const free = {};
        const needHover = {};
        for (const [id, t] of (r.trigActList || [])) {
          // `disabled` groups are NOT compiled into the type-60 payload (see
          // _mh: `m.disabled || K(m.triggers …)`), so they must not gate
          // anything either.
          if (!t || t.disabled) continue;
          // Does any action of this trigger target the tab under the cursor?
          // `hoveredTabs` is the UI's "Hovered tab" (the STORAGE name - the
          // bundle's own field for the filter is `anyHvrd`, do not confuse
          // them); `eventTabs` is resolved from the hovered tab too when the
          // engine supplies no event tab (see the _pp patch below); any other
          // target ("currentTab", "tse:N", "allTabs", …) never reads the hover
          // position. Match loosely so a renamed target still counts.
          let hv = false;
          for (const a of (t.actions || [])) {
            const tg = a && a.targets;
            if (typeof tg === 'string' && (/hovered/i.test(tg) || tg === 'eventTabs')) hv = true;
          }
          if (hv) needHover[String(id)] = true;
          const zones = [];
          let unscoped = false;
          for (const tr of (t.triggers || [])) {
            const mo = tr && tr.preconds && tr.preconds.mouseOver;
            let scoped = false;
            if (Array.isArray(mo)) for (const x of mo) {
              if (x && x.region != null) {
                scoped = true;
                if (!zones.includes(x.region)) zones.push(x.region);
              }
            }
            if (!scoped) unscoped = true;   // this combo fires without a zone condition
          }
          if (zones.length) m[String(id)] = zones;
          if (unscoped) free[String(id)] = true;
        }
        __acZoneMap = m;
        __acZoneFree = free;
        __acHoverNeeded = needHover;
        __acHoverNeededReady = true;
        console.warn('[AC-MV3-ZONE] zone map:', JSON.stringify(m),
          'unscoped (no zone check):', JSON.stringify(Object.keys(free)),
          'need hovered tab:', JSON.stringify(Object.keys(needHover)));
      });
    } catch (e) {
      console.warn('[AC-MV3-ZONE] map build failed:', e.message);
    }
  }
  // Rebuild the zone map whenever the config changes (live, like the
  // config chain) — a stale map made zone-gated triggers silently dead
  // after the user edited a trigger (2026-09-03).
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.trigActList) {
        __acZoneMapBuilt = false;
        __acBuildZoneMap();
      }
    });
  } catch (e) {} // listener registration only — safe to ignore

  // Ask the helper for the zones under the cursor.
  // `noShare` = this request must neither reuse nor seed the burst share: the
  // 2.5 s keepalive pings with it, because its answer is not the dispatch
  // answer for the wheel the user is performing right now (it still opens /
  // keeps alive the native port and lets the helper refresh its own cache and
  // engine zone table - that is the keepalive's whole job).
  function __acZoneAsk(timeoutMs, noShare) {
    // released for uninstall: do not reconnect (would respawn the helper)
    if (Date.now() < __acZoneReleasedUntil) return Promise.resolve([-3]);
    // BURST SHARE (2026-09-12, rebuilt 2026-10-25): one physical input event
    // makes the engine emit a 750 for EVERY trigger that matches its key —
    // those arrive within a few ms, and each one used to re-ask the helper.
    // Between two of those queries the UI can CHANGE under the cursor (Chrome
    // scrolls the tab strip on wheel, a tab opens, ...), so the burst saw
    // DIFFERENT zones: the zone-15 trigger's 750 arrived just after the strip
    // scrolled and got zone 12 → skipped ("wheel over the tab's close button
    // does nothing"). Share ONE answer per burst instead — but bounded by the
    // REQUEST START time and only for a few ms: the helper's answer belongs to
    // the point it classified, so a new wheel notch (or the same notch after a
    // cursor move) must ask again. The old 120 ms TTL was time-only and
    // therefore also froze the answer across a cursor move.
    const now = Date.now();
    if (!noShare && __acZoneShared && (now - __acZoneSharedAt) <= __AC_ZONE_BURST_MS) {
      return __acZoneShared;
    }
    let gen = 0;
    if (!noShare) { gen = ++__acZoneSharedGen; __acZoneSharedAt = now; }
    const p = new Promise(res => {
      const id = ++__acZoneSeq;
      __acZonePend[id] = res;
      const t = setTimeout(() => { delete __acZonePend[id]; res([-2]); }, timeoutMs || 250);
      try {
        if (!__acZonePort) {
          __acZonePort = chrome.runtime.connectNative(ZONE_HOST);
          __acZonePort.onMessage.addListener(m => {
            if (m && m.__id != null && __acZoneTabPend[m.__id]) {
              const r = __acZoneTabPend[m.__id];
              delete __acZoneTabPend[m.__id];
              r({ hWnd: m.hWnd, index: m.index, title: m.title, x: m.x, y: m.y });
              return;
            }
            if (m && m.__id != null && __acZonePend[m.__id]) {
              const r = __acZonePend[m.__id];
              delete __acZonePend[m.__id];
              // AC-MV3 (2026-09-12): the helper answers the full matching SET
              // ({zones:[...]}) plus the most specific zone ({zone:N}) for
              // back-compat. Several zones can be true at the same point (the
              // omnibox is inside the toolbar band, the page is inside the
              // browser window) — the original engine evaluated each trigger's
              // region independently, so the gate must INTERSECT sets.
              r(Array.isArray(m.zones) && m.zones.length ? m.zones : [m.zone]);
            }
          });
          __acZonePort.onDisconnect.addListener(() => {
            __acZonePort = null;
            const pend = __acZonePend;
            __acZonePend = {};
            for (const k in pend) pend[k]([-1]);
            const tpend = __acZoneTabPend;
            __acZoneTabPend = {};
            for (const k in tpend) tpend[k](null);
          });
        }
        __acZonePort.postMessage({ __id: id });
      } catch (e) {
        clearTimeout(t);
        delete __acZonePend[id];
        res([-1]);
      }
    }).then(zs => {
      // Clear the share ONLY if it is still THIS promise's generation: a newer
      // request may already have replaced it (an older .then must not wipe it).
      if (!noShare && gen === __acZoneSharedGen) {
        __acZoneShared = null;
        __acZoneSharedAt = 0;
      }
      return zs;
    });
    if (!noShare) __acZoneShared = p;
    return p;
  }

  // --- native type 485: "which tab is under the mouse" ---------------------
  // The ORIGINAL engine answered this with the tab's identity (index or title)
  // because its a11y hit-test could see the tabs. On Chrome 148+ that
  // hit-test finds nothing, so the reply is only {hWnd,x,y} - and the bundle's
  // _ys() (file50) then resolves NO tab, caches an empty list and every
  // "hoveredTabs" action silently falls back to the ACTIVE tab:
  //   file59 _Mg:  c = _ys(); if (!c.length) c = [activeTab]
  // Measured 2026-09-20 with the wheel benchmark (_bench_watch.js): 12 wheel
  // notches over 4 different tabs -> every reload went to the ACTIVE tab
  // (user report: "on another tab it no longer reacts").
  // The zone helper CAN see the tab under the cursor (role 37 PAGETAB + its
  // position in the strip), so 485 is answered from there. If the helper is
  // down or the cursor is not over a tab, the original native call is used.
  function __acZoneTabAsk(timeoutMs) {
    return new Promise(res => {
      const id = ++__acZoneSeq;
      const t = setTimeout(() => { delete __acZoneTabPend[id]; res(null); }, timeoutMs || 400);
      try {
        // Opens the port (and the helper). `noShare`: a 1 ms port-opening ping
        // must never become the answer the zone gate sees.
        if (!__acZonePort) __acZoneAsk(1, true);
        if (!__acZonePort) { clearTimeout(t); return res(null); }
        __acZoneTabPend[id] = v => { clearTimeout(t); res(v); };
        __acZonePort.postMessage({ __id: id, tab: 1 });
      } catch (e) {
        clearTimeout(t);
        delete __acZoneTabPend[id];
        res(null);
      }
    });
  }

  try {
    if (typeof window._Vy === 'function' && !window.__acVyWrapped) {
      const __acOrigVy = window._Vy;
      window._Vy = function (a, b, c) {
        const orig = __acOrigVy(a, b, c);        // returns (cb) => _Lk(a,b,cb,c)
        if (a !== 485 || typeof orig !== 'function') return orig;
        return function (cb) {
          __acZoneTabAsk(400).then(info => {
            if (info && info.hWnd && typeof info.index === 'number' && info.index >= 0) {
              try { cb(info); } catch (e) {}
            } else {
              try { orig(cb); } catch (e) {}
            }
          }).catch(() => { try { orig(cb); } catch (e) {} });
        };
      };
      window.__acVyWrapped = true;
    }
  } catch (e) {}

  // --- the tab under the cursor: the SINGLE resolution point ------------------
  // `_ys()` (file50) is THE function that answers "which tab is under the
  // cursor": both the "Hovered tab" target (`_Mg` → `a.anyHvrd` → `_ys()`) and
  // the `hovered` tab-filter property (file59) go through it.
  // It returns the bundle's own cache `_kg` when set - and `_kg` is ONLY
  // dropped by `_wd()` (a tab-list change), so it is routinely STALE: user
  // report 2026-09-21 "on a fast cursor move the PREVIOUS tab reloads" (the
  // first wheel fills `_kg` with tab N, the next wheel over tab N+1 still sees
  // tab N). The pre-dispatch refresh (__acSetHoveredTab) cannot fix that alone:
  // `_rf` runs `yield _Rf()` FIRST in every action and that may call `_wd()` →
  // `_kg = null` → `_ys()` then starts its async resolution and returns `[]` →
  // `_Mg` falls back to the ACTIVE tab (the other half of the same report).
  // The helper (see __acSetHoveredTab) knows the tab under the cursor NOW, so:
  // when it does, that answer wins; otherwise the bundle resolves it as before
  // (cursor NOT over a tab → the documented active-tab fallback stays).
  try {
    if (typeof _ys === 'function' && !window.__acYsWrapped) {
      const __acOrigYs = _ys;
      _ys = function () {
        if (__acHoveredTabId != null) {
          // Do NOT call the original here: it would start the bundle's own
          // resolution, which asks the native 485 (answered from the helper by
          // the _Vy wrapper) - a SECOND accessibility walk per event. The helper
          // is single-threaded, so the two walks queue up and the answers arrive
          // 180-360 ms late (measured 2026-09-21: `TAB-REQ` twice per wheel,
          // the second answer 344 ms after the first), which made the tab
          // identity lag behind a fast cursor. `_kg` is only read by `_ys`
          // itself (`_wd()` clears it), so skipping the call is safe.
          try { __acOrigYs.apply(this, arguments); } catch (e) {}
          return [__acHoveredTabId];
        }
        return __acOrigYs.apply(this, arguments);
      };
      window.__acYsWrapped = true;
    }
  } catch (e) {}

  // --- "Event tab" target fallback ------------------------------------------
  // The "Event tab" target (file59 `eventTabs` → filter `evtTabs`) resolves to
  // `_Eh(_zw)` — the tab ids the ENGINE attached to the event. On Chrome 148+
  // the engine can no longer identify the tab under the mouse, so for a wheel /
  // click over the tab strip the event carries NO tab at all: the filter
  // returns an empty group and an action like "Reload tabs" does NOTHING
  // (user report 2026-09-20: "something does not work" — the trigger fired, the
  // action reported OK, and no tab reloaded).
  // The documented semantics for a tab-strip event IS that tab ("A tab in the
  // tab strip" → that tab; "any other part of the browser window gives the
  // active tab"), and the tab under the cursor is known (the zone helper, see
  // __acSetHoveredTab). So: when the engine supplied no event tab AND the
  // cursor really is over a tab, use that tab; otherwise keep the original
  // result (active-tab fallback stays for non-tab areas).
  try {
    // NOTE: wrapping window._Mg does NOT work — `_pp` (the filter table in
    // file59) captured the function object at load time, so the table itself
    // must be patched. `_pp` is a `const` OBJECT, but its properties are
    // writable; both `filter` and `posFilter` point at the same function.
    if (typeof _pp === 'object' && _pp && !window.__acMgWrapped) {
      const __acOrigFilter = _pp.filter;
      const __acFilter = function (b, a) {
        const r = __acOrigFilter(b, a);
        try {
          if (!a) return r;
          const empty = !r || !r.length || !r[0] || !r[0].length;
          if (!empty) return r;
          // "Event tab": the engine supplied no tab for the event.
          // "Hovered tab": the bundle's own resolution came back empty (its
          // _kg may have been cleared by _wd, see __acHoveredTabId).
          if (!(a.evtTabs || a.anyHvrd)) return r;
          const hv = (__acHoveredTabId != null) ? [__acHoveredTabId]
                   : (_kg && _kg.length ? _kg : null);
          if (hv) {
            const hit = b.filter(id => hv.indexOf(id) !== -1);
            if (hit.length) return [hit];
          }
        } catch (e) {}
        return r;
      };
      _pp.filter = __acFilter;
      _pp.posFilter = __acFilter;
      window.__acMgWrapped = true;
    }
  } catch (e) {}

  // --- hoveredTabs freshness -----------------------------------------------
  // The bundle resolves "the tab under the cursor" ONCE and caches it in the
  // global _kg (file50 `_ys`), and the cache is only dropped by _wd() — which
  // runs when the TAB LIST changed (file37 `_Rf` → `_Fk`). So an action kept
  // targeting the FIRST hovered tab: user report 2026-09-20 "it sticks on the
  // tabs where I scrolled — it works on them, but on another tab it no longer
  // reacts", and the wheel benchmark showed the cursor moving over 4 different
  // tabs while every single reload hit one and the same tab.
  // Before dispatching, refresh the cache from the zone helper, which sees the
  // tab under the cursor (the native 485 no longer identifies it, see above).
  // The helper answers from its own cache in a few ms; the timeout is short so
  // a dead helper cannot stall the action queue (the cache is then cleared and
  // the bundle resolves it on its own).
  function __acSetHoveredTab() {
    // 900 ms: the helper answers from its own cache in ~1 ms when its heartbeat
    // has already classified the point, but a FRESH accessibility walk takes
    // 60-300 ms and it COMPETES with the heartbeat's own zone walk (measured
    // 2026-10-04 in Chrome 148: the tab answer arrived in the same millisecond
    // the old 300 ms timeout fired, so the action fell back to the ACTIVE tab -
    // "reloads the active tab" on a burst of wheels). A missed answer means "no
    // hovered tab known", which is exactly that fallback, so waiting longer is
    // strictly better than giving up: the action runs a few hundred ms late
    // instead of on the wrong tab.
    return __acZoneTabAsk(900).then(info => {
      try {
        if (!info || typeof info.index !== 'number' || info.index < 0) { _kg = null; __acHoveredTabId = null; return; }
        let winId = null;
        try { winId = _Or && _Or[info.hWnd]; } catch (e) {}
        return new Promise(res => {
          try {
            chrome.tabs.query(winId != null ? { windowId: winId } : {}, tabs => {
              try {
                const list = (tabs || []).slice().sort((a, b) => a.index - b.index);
                const t = list[info.index];
                _kg = t ? [t.id] : null;
                __acHoveredTabId = t ? t.id : null;
              } catch (e) { _kg = null; __acHoveredTabId = null; }
              res();
            });
          } catch (e) { _kg = null; __acHoveredTabId = null; res(); }
        });
      } catch (e) { try { _kg = null; __acHoveredTabId = null; } catch (e2) {} }
    }).catch(() => { try { _kg = null; __acHoveredTabId = null; } catch (e) {} });
  }

  function __acDispatchTrigger750(data, ts) {
    // AC-MV3 FIX (2026-09-04): re-sync the bundle _Sk right before each
    // dispatch — mv3_native_shim.js re-stamps _Sk on every nativeConfigReady
    // (force config refresh) and can drift a day past the handshake value
    // the engine encodes with; z[750] then decodes triggerId wrong and the
    // action never runs even though this gate logs "executing". The engine's
    // authoritative offset is handshakeSk (captured at handshake).
    try { _Sk = handshakeSk; } catch(e) {}
    const decoded = data && data.id ? (16777215 & (data.id - handshakeSk)) : '?';
    const zid = String(decoded);
    const zones = __acZoneMap && __acZoneMap[zid];
    // The hovered-tab cache is refreshed right before the action runs (see
    // __acSetHoveredTab) — but ONLY for the triggers whose actions can ask for
    // the tab under the cursor (see __acHoverNeeded): the refresh costs an
    // accessibility walk on a new point, and paying it for "switch to the next
    // tab" only made the wheel slow. Until the map has been built the refresh
    // runs unconditionally (the safe, pre-2026-10-05 behaviour).
    const needHover = !__acHoverNeededReady || __acHoverNeeded[zid] === true;
    const doDispatch = () => (needHover ? __acSetHoveredTab() : Promise.resolve()).then(
      () => __acDispatch({ type: "nativeMsg", nativeType: 750, _live: true, data, _ts: ts }));
    if (!zones) { doDispatch(); return; }          // not zone-gated → as before
    // ONE ACTION, SEVERAL COMBOS (2026-09-13, user report): the native's 750
    // names the ACTION, not the combo that matched, so the regions collected
    // from ALL combos of an action used to be applied to every one of its 750s.
    // "Left Alt + Vert. Wheel" next to a "Vert. Wheel over Browser tab" combo
    // therefore fired ONLY while the cursor was over that zone (and adding
    // "mouse over Browser window" to it 'fixed' the trigger because zone 1
    // matches everywhere over the browser). A combo WITHOUT a mouse-over
    // condition must not be judged by its siblings' zones — the engine has
    // already applied the region decision for the region-scoped combos (v19
    // reads the very same helper table).
    if (__acZoneFree[zid]) {
      console.warn(`[AC-MV3-ZONE] trig ${zid}: a sibling combo has no mouse-over condition → executing without the zone check`);
      doDispatch();
      return;
    }
    // Only the regions the helper can actually verify are checked here. The
    // AutoControl MENU-ITEM regions (UI 40-51 → engine 60-71) are classified
    // by the ENGINE itself (it knows which menu item is hovered and of what
    // kind) — the helper has no signature for the native menu, so a trigger
    // whose regions are ALL menu-item regions must pass with the engine's
    // verdict. Otherwise the gate would block every menu-item trigger
    // ("wheel over a menu item" never fired — regression found 2026-09-12).
    const check = zones.filter(z => __AC_ZONE_KNOWN.indexOf(z) !== -1);
    if (!check.length) { doDispatch(); return; }   // engine-classified regions only
    // 500 ms: a FRESH helper classification (the cursor just moved) walks the
    // accessibility tree and can take 100-300 ms when Chrome's tree is waking.
    // With the old 250 ms the answer timed out (`zones=[-2]`), the gate SKIPPED
    // the trigger and the first wheel notch after a fast move did nothing
    // (user report 2026-09-21). The action runs a few hundred ms late instead of
    // not at all - the engine has already applied the same region decision.
    __acZoneAsk(500).then(zoneSet => {
      // Helper answers an ARRAY of all zones under the cursor; the trigger
      // fires when ANY of its verifiable regions is in that set.
      const zs = Array.isArray(zoneSet) ? zoneSet : [zoneSet];
      const hit = check.some(z => zs.indexOf(z) !== -1);
      if (hit) {
        console.warn(`[AC-MV3-ZONE] trig ${zid}: zones=[${zs.join(',')}] ∩ ${JSON.stringify(check)} → executing`);
        doDispatch();
      } else {
        console.warn(`[AC-MV3-ZONE] trig ${zid}: zones=[${zs.join(',')}] ∉ ${JSON.stringify(check)} → skipped`);
      }
    });
  }

  __acBuildZoneMap();

  // AC-MV3 ZONE KEEPALIVE (2026-09-12, v19 engine): the patched engine asks
  // the zone helper for the regions under the cursor (a table the helper keeps
  // in the engine's memory). Two things depend on the helper RUNNING:
  //   1. a trigger can only fire when the table says "this region matches", so
  //      without the helper nothing zone-gated ever fires (and the SW would
  //      never ask for a zone — the helper is started lazily by a zone request);
  //   2. the table must stay fresh while the cursor moves.
  // A periodic request solves both: it starts the helper after an SW restart,
  // keeps its background heartbeat alive and re-spawns it if it dies.
  // `noShare` (2026-10-25): the keepalive's answer must NOT seed or be shared
  // with the zone gate - a dispatch has to ask for the cursor position of ITS
  // OWN event, not reuse a ping that happened to be in flight.
  setInterval(() => {
    if (Date.now() < __acZoneReleasedUntil) return;   // released for uninstall
    // AC-MV3 (2026-10-11): the helper only matters while the engine is
    // connected (the engine asks it for the zone table; a 750 can only arrive
    // through the engine). Without this guard the interval kept calling
    // connectNative(helper) every 2.5 s while the main native was gone (the
    // uninstall window) — Chrome logged "Unchecked runtime.lastError:
    // Specified native messaging host not found" each time (user log A,
    // 2026-10-11). The helper is reconnected on demand by the next real ask.
    if (!connected) return;
    try { __acZoneAsk(300, true); } catch (e) {}
  }, 2500);

  // ======== NATIVE BUNDLE SYNC (2026-10-10): patched engine + zone helper ========
  // The extension ships the PATCHED engine (file76.dat) and the zone helper
  // (ac_zone_helper.dat). Both deployed copies are kept in sync with the bundle:
  //   * engine missing/foreign/unpatched -> taskkill + type-250 write + a clean
  //     reconnect (a fresh Zero spawns the new engine);
  //   * zone helper missing/outdated -> write + `reg add` for every known
  //     Chromium vendor branch (HKCU, no elevation) + a port reconnect to the
  //     new exe; a poisoned per-SW host-lookup cache is healed by ONE extension
  //     reload (same pattern as the fresh-install auto-reload).
  // The check runs once per SW session (short throttle) after a successful
  // handshake and is FORCED after an extension update/repair. The user-facing
  // notice (file71 popup + chrome.notifications) fires only when a deploy
  // actually failed. Full protocol: Docs/BUILD-NATIVE.md section D.
  const __AC_ENGINE_EXE = 'AutoCtrl_2025.4.22.0.exe';
  const __AC_HELPER_EXE = 'ac_zone_helper.exe';
  const __AC_HELPER_MANIFEST = 'com.autocontrol.zonehelper.json';
  const __AC_HELPER_DAT = 'ac_zone_helper.dat';
  const __AC_NATIVE_CHECK_TTL = 60 * 1000;
  // Bump when the registration payload changes (v2 = the engine host keys are
  // added for every vendor branch, 2026-10-10): existing installs that carry an
  // older marker re-register once, so the new keys appear without a helper
  // rewrite.
  const __AC_HOST_REG_VERSION = 2;
  // Every known Chromium vendor branch (HKCU). Opera/Vivaldi/Edge/Brave keep
  // their own keys; registering all of them is harmless and covers portables.
  const __AC_HELPER_REG_KEYS = [
    'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Google\\Chrome SxS\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Opera Software\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Vivaldi\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.autocontrol.zonehelper',
    'HKCU\\Software\\Yandex\\YandexBrowser\\NativeMessagingHosts\\com.autocontrol.zonehelper'
  ];
  // The same vendor branches for the ENGINE host (`hrich.autocontrol`). The
  // original installer registers ONLY the Chrome branch, so a second browser
  // (Vivaldi, Opera, Edge...) needs its own key or connectNative fails there
  // (user live report 2026-10-10: the second-browser install needed a manual
  // registry step). The engine manifest pins our extension ID in
  // allowed_origins, so registering every branch is safe; the manual README
  // commands stay as a fallback.
  const __AC_ENGINE_REG_KEYS = __AC_HELPER_REG_KEYS.map(k =>
    k.replace('com.autocontrol.zonehelper', 'hrich.autocontrol'));
  let __acNativeCheckRunning = false;
  let __acNativeCheckForce = false;
  let __acReloadScheduled = false;   // set when __acHelperVerify reloads the SW once
  // Uninstall release (2026-10-10): while the native component is being
  // uninstalled the zone helper must NOT be respawned (the uninstaller deletes
  // the folder and a running ac_zone_helper.exe locks its exe). The keepalive
  // and the helper sync stand down until this timestamp.
  let __acZoneReleasedUntil = 0;
  // set when a connect FAILS inside the release window: the native is really
  // gone, so the next successful connect is the reinstall and must force the
  // bundle sync (the 60 s check throttle would otherwise skip it and the zone
  // helper would stay missing until an extension reload — user report 2026-10-10)
  let __acUninstallDone = false;

  function __acSleep(ms) { return new Promise(r => setTimeout(r, ms)); }
  function __acStorageGet(key) {
    return new Promise(r => { try { chrome.storage.local.get([key], o => r(o && o[key])); } catch (e) { r(undefined); } });
  }
  function __acStorageSet(obj) { try { chrome.storage.local.set(obj); } catch (e) {} }
  /** Bound a promise so a stuck native round-trip cannot wedge the sync. */
  function __acTimeout(p, ms, fallback) {
    return new Promise(res => {
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; res(fallback); } }, ms);
      p.then(v => { if (!done) { done = true; clearTimeout(t); res(v); } },
             () => { if (!done) { done = true; clearTimeout(t); res(fallback); } });
    });
  }

  /** Read a file from the native host folder (type 255, binary). Resolves to
   *  the byte-string, null when the file does not exist, undefined on error. */
  function __acNativeRead(name) {
    return __acTimeout(new Promise(res => {
      if (typeof _If !== 'function') { res(undefined); return; }
      try {
        _If(name, '', 0, 786000)(r => {
          if (r && typeof r.content === 'string') res(r.content);
          else res(null);
        });
      } catch (e) { res(undefined); }
    }), 10000, undefined);
  }
  /** Decode a bundled .dat payload; resolves to its byte-string or null. */
  function __acBundlePayload(name) {
    return __acTimeout(new Promise(res => {
      if (typeof _3t !== 'function') { res(null); return; }
      try {
        _3t(chrome.runtime.getURL(name), 'binary')(d => res(typeof d === 'string' && d.length ? d : null));
      } catch (e) { res(null); }
    }), 10000, null);
  }
  /** Write a file through the native (type 250, chunked). */
  function __acNativeWrite(name, data) {
    return __acTimeout(new Promise(res => {
      if (typeof _4u !== 'function') { res(false); return; }
      try {
        _4u(name, data)(r => res(r === 0 || r === false || r === undefined || r === null));
      } catch (e) { res(false); }
    }), 30000, false);
  }
  /** Run a cmd.exe command through the native (type 260; ack when cmd STARTS). */
  function __acRunCmd(cmd) {
    return __acTimeout(new Promise(res => {
      if (typeof _iw !== 'function') { res(false); return; }
      try { _iw(cmd)(() => res(true)); } catch (e) { res(false); }
    }), 10000, false);
  }

  function __acHelperManifestText() {
    return JSON.stringify({
      name: 'com.autocontrol.zonehelper',
      description: 'AutoControl MV3 zone classifier helper',
      path: __AC_HELPER_EXE,
      type: 'stdio',
      allowed_origins: ['chrome-extension://' + chrome.runtime.id + '/']
    }, null, 2);
  }

  function __acRegisterHelperHost() {
    const helperManifest = '%LOCALAPPDATA%\\AutoControl\\' + __AC_HELPER_MANIFEST;
    const engineManifest = '%LOCALAPPDATA%\\AutoControl\\AutoControl.manifest';
    const addAll = (keys, manifest) => keys.reduce((p, key) =>
      p.then(() => __acRunCmd('reg add "' + key + '" /ve /t REG_SZ /d "' + manifest + '" /f')),
      Promise.resolve());
    return addAll(__AC_HELPER_REG_KEYS, helperManifest)
      .then(() => addAll(__AC_ENGINE_REG_KEYS, engineManifest))
      .then(() => console.log('[AC-MV3-NATIVE] native hosts registered for',
        __AC_HELPER_REG_KEYS.length, 'browser branches (engine + helper)'));
  }

  /** Warning UI: file71 popup (over pages) + chrome.notifications (optional perm). */
  function __acNativeWarn() {
    const title = 'AutoControl: native component problem';
    const body = 'The updated native component could not be installed or updated automatically, so many areas will not function properly when you hover over them. Select "Uninstall native component" in the settings, reinstall it, and then restart the extension.';
    console.warn('[AC-MV3-NATIVE] ' + title + ' — ' + body);
    try {
      if (typeof _Fo === 'function') {
        _Fo({ width: 560 },
          '<b>' + title + '</b> <hr b=2> ' + body +
          ' <hr b=3> <center><button yes>Open settings</button> <button>Close</button></center>',
          ans => { if (ans && ans.answer) { try { chrome.runtime.openOptionsPage(); } catch (e) {} } });
      }
    } catch (e) { console.warn('[AC-MV3-NATIVE] warning popup failed:', e.message); }
    try {
      if (chrome.notifications && chrome.notifications.create) {
        chrome.notifications.create('acNativeWarn_' + Date.now(), {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('AutoCtrl/logo32.png'),
          title: title,
          message: body
        }, () => { try { void chrome.runtime.lastError; } catch (e) {} });
      }
    } catch (e) { /* notifications permission not granted — the popup above is enough */ }
  }

  /** Wait until the zone helper answers; warns (and reloads once) when it never does. */
  function __acHelperVerify() {
    let tries = 0;
    // `noShare`: this is a health ping, not the answer for a wheel the user is
    // performing - a dead helper must not make the zone gate wait for THIS
    // 1500 ms timeout (the gate has its own, shorter one).
    const attempt = () => __acZoneAsk(1500, true).then(zs => {
      const ok = Array.isArray(zs) && zs.length && zs[0] >= 0;
      if (ok) { console.log('[AC-MV3-NATIVE] zone helper connected:', JSON.stringify(zs)); return true; }
      if (++tries >= 3) {
        console.warn('[AC-MV3-NATIVE] zone helper NOT responding:', JSON.stringify(zs));
        return __acStorageGet('__acHelperReloaded').then(done => {
          if (done) { __acNativeWarn(); return false; }
          __acReloadScheduled = true;
          __acStorageSet({ __acHelperReloaded: 1 });
          console.warn('[AC-MV3-NATIVE] helper host lookup may be cached as missing — reloading the extension once');
          setTimeout(() => { try { chrome.runtime.reload(); } catch (e) {} }, 1500);
          return false;
        });
      }
      return __acSleep(1200).then(attempt);
    });
    return attempt();
  }

  /**
   * Full native uninstall (settings → Uninstall native component). The
   * extension performs the WHOLE cleanup itself as ONE cmd chain (type 260) —
   * the original installer removes only the Chrome engine key and cannot
   * delete a directory locked by another browser's helper/engine ("Could not
   * delete the installation directory. Remove the extension from all your
   * browser profiles...", user report 2026-10-10). Chain order matters:
   *   1. delete all 16 host keys (8 branches x engine+helper) — the browsers
   *      can no longer respawn anything;
   *   2. kill every helper / engine / Zero (our own too; the cmd survives its
   *      parent's death — proven by the original uninstaller, which killed the
   *      engine and continued to its delete step);
   *   3. wait for the handles to be released, delete the helper files, the
   *      temp installer copy and the whole component directory (the `cd /d`
   *      is required: cmd's CWD is the directory being deleted);
   *   4. retry the `rd` once for slow handle release.
   * A reinstall is detected by the next successful connect (__acUninstallDone)
   * which clears the quiet window and forces the bundle sync.
   */
  function __acUninstallNative() {
    __acZoneReleasedUntil = Date.now() + 120000;
    console.log('[AC-MV3-NATIVE] uninstall: starting the full native cleanup');
    if (__acZonePort) { try { __acZonePort.disconnect(); } catch (e) {} __acZonePort = null; }
    __acStorageSet({ __acHelperReg: 0, __acUninstalling: 1 });
    const parts = [];
    __AC_HELPER_REG_KEYS.forEach(k => parts.push('reg delete "' + k + '" /f'));
    __AC_ENGINE_REG_KEYS.forEach(k => parts.push('reg delete "' + k + '" /f'));
    parts.push('taskkill /F /IM ' + __AC_HELPER_EXE);
    parts.push('taskkill /F /IM ' + __AC_ENGINE_EXE);
    parts.push('taskkill /F /IM AutoControlZero.exe');
    parts.push('ping -n 4 127.0.0.1 >nul');
    parts.push('del /F /Q ' + __AC_HELPER_EXE + ' ' + __AC_HELPER_MANIFEST);
    parts.push('del /F /Q "%TEMP%\\Native-Component.exe"');
    parts.push('cd /d "%LOCALAPPDATA%"');
    parts.push('rd /s /q "AutoControl"');
    parts.push('ping -n 2 127.0.0.1 >nul');
    parts.push('rd /s /q "AutoControl"');
    return __acRunCmd(parts.join(' & '))
      .then(ok => {
        console.log('[AC-MV3-NATIVE] uninstall: cleanup chain dispatched', ok ? 'OK' : 'FAILED');
        return ok;
      });
  }

  /** Deploy/refresh the zone helper + its host registration. */
  function __acSyncHelper() {
    if (Date.now() < __acZoneReleasedUntil) {
      console.log('[AC-MV3-NATIVE] helper sync skipped (released for uninstall)');
      return Promise.resolve();
    }
    return __acBundlePayload(__AC_HELPER_DAT).then(bundled => {
      if (!bundled) { console.warn('[AC-MV3-NATIVE] bundled helper payload missing'); return; }
      return __acNativeRead(__AC_HELPER_EXE).then(deployed => {
        if (deployed === undefined) { console.warn('[AC-MV3-NATIVE] helper read failed — skipped'); return; }
        const manifest = __acHelperManifestText();
        const writeAll = () => {
          // the running helper locks its exe: disconnect first (Chrome kills it)
          if (__acZonePort) { try { __acZonePort.disconnect(); } catch (e) {} __acZonePort = null; }
          return __acSleep(400)
            .then(() => __acNativeWrite(__AC_HELPER_EXE, bundled))
            .then(ok => {
              console.log('[AC-MV3-NATIVE] helper write:', ok ? 'OK' : 'FAILED');
              if (!ok) return false;
              return __acNativeWrite(__AC_HELPER_MANIFEST, manifest);
            })
            .then(ok => {
              if (ok === false) { __acNativeWarn(); return false; }
              return __acRegisterHelperHost().then(() => {
                __acStorageSet({ __acHelperReg: __AC_HOST_REG_VERSION, __acHelperReloaded: 0 });
                return true;
              });
            });
        };
        if (deployed !== bundled) {
          console.warn('[AC-MV3-NATIVE] helper ' + (deployed ? 'MISMATCH' : 'MISSING') + ' — deploying the bundled build');
          return writeAll().then(ok => ok === false ? false : __acHelperVerify());
        }
        // file is current: make sure the manifest matches (extension ID!) and the
        // host is registered at least once
        return __acNativeRead(__AC_HELPER_MANIFEST).then(mf => {
          let p = Promise.resolve();
          if (mf !== manifest) {
            console.log('[AC-MV3-NATIVE] helper manifest missing/outdated — writing');
            p = p.then(() => __acNativeWrite(__AC_HELPER_MANIFEST, manifest));
          }
          return p.then(() => __acStorageGet('__acHelperReg')).then(reg => {
            if (reg !== __AC_HOST_REG_VERSION) {
              return __acRegisterHelperHost().then(() => __acStorageSet({ __acHelperReg: __AC_HOST_REG_VERSION }));
            }
          }).then(() => __acHelperVerify());
        });
      });
    });
  }

  /** Deploy/refresh the patched engine (taskkill + write + clean reconnect). */
  function __acSyncEngine() {
    return __acBundlePayload('file76.dat').then(bundled => {
      if (!bundled) { console.warn('[AC-MV3-NATIVE] bundled engine payload missing'); return; }
      return __acNativeRead(__AC_ENGINE_EXE).then(deployed => {
        if (deployed === undefined) { console.warn('[AC-MV3-NATIVE] engine read failed — skipped'); return; }
        if (deployed === bundled) { console.log('[AC-MV3-NATIVE] engine OK: deployed == bundled patched build'); return; }
        console.warn('[AC-MV3-NATIVE] engine ' + (deployed ? 'MISMATCH' : 'MISSING') + ' — deploying the bundled patched build');
        const stop = deployed
          ? __acRunCmd('taskkill /F /IM ' + __AC_ENGINE_EXE).then(() => __acSleep(700))
          : Promise.resolve();
        return stop.then(() => __acNativeWrite(__AC_ENGINE_EXE, bundled)).then(ok => {
          console.log('[AC-MV3-NATIVE] engine write:', ok ? 'OK' : 'FAILED');
          if (!ok) { __acNativeWarn(); return; }
          // the old engine (if any) is gone and the file changed: reconnect so a
          // fresh Zero spawns the new engine (same final step as unpackBundledEngine)
          console.warn('[AC-MV3-NATIVE] engine replaced — clean reconnect');
          handshakeDone = false;
          startupSent = false;
          type72Sent = false;
          if (port) { try { port.disconnect(); } catch (e) {} port = null; }
          connected = false;
          scheduleRetry();
        });
      });
    });
  }

  /**
   * Entry point — call after a successful handshake. The HELPER is checked on
   * EVERY call (22 KB read, cheap — a missing helper must self-heal after an
   * uninstall/reinstall without waiting for the throttle or a reload); only the
   * ENGINE check (700 KB read) is throttled and force-able.
   */
  function __acEnsureNativeBundle(force) {
    if (__acNativeCheckRunning) return Promise.resolve(false);
    if (!connected || !portConnectedOk) return Promise.resolve(false);
    __acNativeCheckRunning = true;
    return __acStorageGet('__acNativeCheckAt').then(last => {
      const skipEngine = !force && !__acNativeCheckForce && last && (Date.now() - last < __AC_NATIVE_CHECK_TTL);
      __acNativeCheckForce = false;
      console.log('[AC-MV3-NATIVE] checking deployed engine + zone helper...' + (skipEngine ? ' (engine check throttled)' : ''));
      return __acSyncHelper()
        .then(() => skipEngine ? null : __acSyncEngine())
        .catch(e => console.warn('[AC-MV3-NATIVE] sync error:', e && e.message))
        .then(() => {
          // a scheduled reload re-checks with a fresh host lookup, so keep the
          // throttle stamp unset in that case
          if (!__acReloadScheduled) __acStorageSet({ __acNativeCheckAt: Date.now() });
          __acNativeCheckRunning = false;
          return true;
        });
    });
  }

  // TEST HOOK (2026-09-20): the SW internals are IIFE-local, so the zone gate
  // and the hovered-tab refresh cannot be driven from the console — and the
  // engine DROPS synthetic input, so a real 750 needs a physical wheel.
  // These let the CDP scripts exercise the exact production path:
  //   __acTest.dispatch750(_Sk + trigId)   - full gate + cache refresh + run
  //   __acTest.setHoveredTab()             - just the hovered-tab refresh
  //   __acTest.zoneAsk(t) / tabAsk(t)      - raw helper requests
  try {
    window.__acTest = {
      dispatch750: (id) => __acDispatchTrigger750({ id: id }, Date.now()),
      setHoveredTab: () => __acSetHoveredTab(),
      zoneAsk: (t) => __acZoneAsk(t),
      tabAsk: (t) => __acZoneTabAsk(t),
      // The tab the helper reported at the last refresh (SW-local: _kg is
      // wiped by the bundle's own _wd() during an action, this one is not).
      hoveredId: () => __acHoveredTabId,
      // Native bundle sync (2026-10-10) — live checks/deploys via CDP:
      nativeCheck: (force) => __acEnsureNativeBundle(force),
      nativeRead: (name) => __acNativeRead(name),
      nativeWrite: (name, data) => __acNativeWrite(name, data),
      helperRegister: () => __acRegisterHelperHost(),
      nativeWarn: () => __acNativeWarn()
    };
  } catch (e) {}

  // Self-waker: calling an extension API every 20s resets the SW idle timer
  // (Chrome 110+: "calling an extension API resets this timer"). Together with
  // the permanent native messaging port (Chrome 105+: connectNative keeps the
  // SW alive) this keeps the SW alive indefinitely — critical in SW-brain mode.
  setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);

  console.log("[AC-MV3] SW started (SW-brain), connecting to native host...");
  setTimeout(() => {
    console.log("[AC-MV3] Connection status:", {
      connected, port: !!port, portOk: portConnectedOk,
      core: typeof _6y === 'function' && typeof _Gf === 'function' ? 'LOADED' : 'MISSING',
      native: typeof _acNativeSend === 'function' ? 'hooked' : 'NOT hooked'
    });
  }, 3000);
})();
