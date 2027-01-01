// AC-MV3 SW harness: loads sw_core_bundle.js in a Node vm with stubbed
// chrome/DOM globals and verifies the SW-side invariants the port depends on.
// Covers: bundle load, _mh config compile, lexical _Yh binding, XHR shim,
// userAPI dispatch (exactly 1 answering listener), and the port-gap
// expectations tracked in FEATURES-MV3.md §7 (playAudio, saveUrl DNR,
// file:// gate, _9w inert loading, browserAction alias).
// §N references in comments point to Docs/FEATURES-MV3.md.
// Run: node Test/mh_test.js   (cwd-independent; paths are __dirname-based)
//
// NOTE (2026-09-13): the harness used to live in `mv3-build/` — that folder is
// the extension itself and must stay clean (it is loaded/packaged as-is), so
// the file moved to `Test/` next to the rest of the tooling. The extension
// folder is now always addressed as MV3 (see below); every `path.join(__dirname,
// '..', ...)` below still lands in the repo root, so only the extension-file
// reads need MV3.
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const MV3 = path.join(__dirname, '..', 'mv3-build'); // the extension (NEVER write here)
// ACS settings snapshot lives next to this file (renamed 2026-08-05)
const ACS = path.join(__dirname, 'AutoControl-settings-test.acs');

// ---------- result framework ----------
let passes = 0, gaps = 0, failures = 0, notes = 0;
function check(name, ok, detail) {
  if (!ok) { failures++; console.log('[FAIL] ' + name + ' - ' + (detail || '')); return; }
  passes++;
  console.log('[PASS] ' + name + (detail ? ' - ' + detail : ''));
}
function checkGap(name, currentlyBroken, detail, ref) {
  // Confirms a KNOWN broken state (FEATURES-MV3.md §7). If the gap
  // is gone, someone fixed it - the docs must be updated (informational, not a fail).
  if (currentlyBroken) { gaps++; console.log('[GAP ] ' + name + ' - ' + (detail || '') + ' (known; FEATURES-MV3.md §' + ref + ')'); }
  else { notes++; console.log('[FIXED?] ' + name + ' - ' + (detail || '') + ' gap no longer present - update FEATURES-MV3.md S' + ref + '!'); }
}
function note(name, detail) { notes++; console.log('[NOTE] ' + name + ' - ' + (detail || '')); }

// ---------- stubs ----------
// onMessage stub that RECORDS listeners (so we can simulate messages the
// way Chrome dispatches them to ALL registered listeners — the bundle's
// file48 m() handler AND any sw.js handler both receive every message).
const onMsgListeners = [];
const onMsg = { addListener: fn => onMsgListeners.push(fn) };
// Records listeners registered on chrome.action.onClicked by the bundle
// (file62_mv3 browserAction alias). sw.js registers a SECOND listener at
// runtime → both fire on one click (FEATURES-MV3.md §7-7).
const actionOnClickedListeners = [];
function makeStubCtx() {
  const noop = () => {};
  // Recording stubs for the MV3 _Fo popup path (B40/B41): windows.create
  // answers with a fake popup window, update/remove record, tabs.onUpdated
  // keeps its listeners (so the test can fire the "complete" event) and
  // scripting.executeScript records the injected call.
  const winUpdates = [], winRemoved = [], tabUpdatedListeners = [], scriptCalls = [], winCreated = [];
  const ctx = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    Intl,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36', language: 'en-US' },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    location: { href: 'chrome-extension://abc/main.html', search: '', pathname: '/main.html', hash: '', origin: 'chrome-extension://abc', hostname: 'abc', protocol: 'chrome-extension:' },
    history: {},
    document: {
      createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop, addEventListener: noop }),
      createDocumentFragment: () => ({ appendChild: noop }),
      addEventListener: noop,
      body: { appendChild: noop },
      documentElement: { style: {} },
      querySelector: () => null,
    },
    NodeList: function(){}, HTMLCollection: function(){},
    XMLHttpRequest: function(){}, Image: function(){},
    OffscreenCanvas: function(){},
    fetch: () => Promise.reject(new Error('no fetch')),
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    crypto: { getRandomValues: a => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } },
    chrome: {
      runtime: {
        id: 'abcdefghijklmnopqrstuvwxyzabcdef',
        getManifest: () => ({ short_name: 'AutoControl' }),
        getURL: p => 'chrome-extension://abc/' + p,
        sendMessage: noop, onMessage: onMsg, onConnect: { addListener: noop },
        onInstalled: { addListener: noop }, onStartup: { addListener: noop }, onUpdateAvailable: { addListener: noop }, onMessageExternal: { addListener: noop },
        connectNative: () => ({ postMessage: noop, onMessage: { addListener: noop }, onDisconnect: { addListener: noop } }),
      },
      action: { onClicked: { addListener: fn => actionOnClickedListeners.push(fn) } },
      downloads: { onChanged: { addListener: noop }, onDeterminingFilename: { addListener: noop }, download: noop, cancel: noop, erase: noop },
      idle: { onStateChanged: { addListener: noop }, queryState: noop },
      storage: { local: { get: (k, cb) => cb && cb({}), set: noop, clear: noop, remove: noop },
                sync: { get: (k, cb) => cb && cb({}), set: noop, clear: noop },
                managed: { get: (k, cb) => cb && cb({}) },
                onChanged: { addListener: noop } },
      windows: { getAll: (o, cb) => cb && cb([]), get: noop, create: (o, cb) => { winCreated.push(o); cb && cb({ id: 42, tabs: [{ id: 4242 }] }); }, update: (id, o, cb) => { winUpdates.push([id, o]); cb && cb(); }, remove: id => winRemoved.push(id), getLastFocused: (o, cb) => cb && cb(null),
                 onCreated: { addListener: noop }, onRemoved: { addListener: noop }, onFocusChanged: { addListener: noop }, onBoundsChanged: { addListener: noop } },
      tabs: { query: (q, cb) => cb && cb([]), get: noop, create: noop, update: noop, remove: noop, sendMessage: noop, executeScript: noop,
              onCreated: { addListener: noop }, onUpdated: { addListener: fn => tabUpdatedListeners.push(fn), removeListener: fn => { const i = tabUpdatedListeners.indexOf(fn); if (i >= 0) tabUpdatedListeners.splice(i, 1); } }, onRemoved: { addListener: noop }, onActivated: { addListener: noop }, onMoved: { addListener: noop }, onAttached: { addListener: noop }, onDetached: { addListener: noop }, onReplaced: { addListener: noop } },
      scripting: { executeScript: (o, cb) => { scriptCalls.push(o); cb && cb([]); } },
      system: { display: { getInfo: cb => cb && cb([]), onDisplayChanged: { addListener: noop } } },
      notifications: { create: noop, clear: noop, onButtonClicked: { addListener: noop }, onClosed: { addListener: noop } },
      contextMenus: { create: noop, onClicked: { addListener: noop } },
      declarativeNetRequest: { updateSessionRules: noop, getSessionRules: noop },
      alarms: { create: noop, onAlarm: { addListener: noop } },
      userScripts: { execute: noop },
      extension: { getBackgroundPage: () => null, isAllowedFileSchemeAccess: cb => cb && cb(false) },
      bookmarks: { getTree: cb => cb && cb([]) },
      sessions: { getRecentlyClosed: cb => cb && cb([]), onChanged: { addListener: noop, removeListener: noop } },
      commands: { getAll: cb => cb && cb([]) },
    },
  };
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  ctx.postMessage = () => {};
  ctx.requestAnimationFrame = cb => setTimeout(cb, 16);
  ctx.cancelAnimationFrame = clearTimeout;
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.__acWinUpdates = winUpdates;
  ctx.__acWinRemoved = winRemoved;
  ctx.__acTabUpdatedListeners = tabUpdatedListeners;
  ctx.__acScriptCalls = scriptCalls;
  ctx.__acWinCreated = winCreated;
  return ctx;
}

// ---------- load ----------
const bundle = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
const ctx = makeStubCtx();
ctx.onMsgListeners = onMsgListeners;
vm.createContext(ctx);
// AC-MV3 FIX (2026-08-10): storage results MUST be created in the vm realm.
// file67 defines Object.prototype.add/sc/... on the CONTEXT's Object; the old
// node-realm `{}` stub result lacked .sc() → any test that WRITES storage
// crashed in _Mi's batched flush (_bd → _bj → a.sc()) with "a.sc is not a
// function" (first hit: the z[800] smoke's _uf call, FEATURES-MV3.md §7-4). Real Chrome
// creates storage results in the extension realm (Object.prototype.sc exists),
// so this never happens in the SW — the stub now mirrors that.
ctx.chrome.storage.local.get = (k, cb) => cb && cb(vm.runInContext('({})', ctx));

try {
  vm.runInContext(bundle, ctx, { filename: 'sw_core_bundle.js' });
  console.log('[PASS] bundle loaded');
} catch (e) {
  console.log('BUNDLE LOAD ERROR:', e.message);
  console.log(e.stack.split('\n').slice(0, 5).join('\n'));
  process.exit(1);
}

// ---------- A. SW invariants (what sw.js depends on) ----------
// A1. _Yk must be the RAW chrome object in the SW. file91 (settings-FILE
// editor) redefines _Nh as an in-memory storage proxy, but only inside
// `if (_Uy)` — and _Uy is set only when the page URL has `?file=` (main.html
// file editor). In the SW (no query) the proxy must NOT be active, otherwise
// the whole config chain (_9i → _Yk.storage.local.get) would read an empty
// in-memory map instead of real storage.
check('_Yk is the raw chrome in the SW', vm.runInContext('_Yk === chrome', ctx),
  'typeof _Yk = ' + vm.runInContext('typeof _Yk', ctx) + '; file91 proxy is ?file=-gated');

// A2. z handler completeness — same set as file61.js.
const zRes = vm.runInContext(`(() => {
  const types = [750, 760, 70, 721, 730, 735, 740, 710, 800, 810, 704, 705, 715, 765, 905];
  const missing = types.filter(t => typeof z[t] !== 'function');
  return { missing, hasAdd: typeof z.add === 'function', count: Object.keys(z).length };
})()`, ctx);
check('z handler completeness', zRes.missing.length === 0 && zRes.hasAdd,
  '15/15 base types + add()' + (zRes.missing.length ? '; MISSING: ' + zRes.missing.join(',') : '; total keys ' + zRes.count));

// A2b. z[800] error classification (FEATURES-MV3.md §7-4, ported 2026-08-10).
// MV2 file61.js E() classified native errors: no-hook-notice (error counter
// _uf + the file71.html floating popup _Lh after 5 notices in 15s, unless
// the user disabled it), invalidExtId (install-age gate _2u), APDL
// (anti-piracy flag `_r`), NH-error segfault 0xC0000005 (error counter).
// The MV3 shim used to forward EVERYTHING to _Ot (telemetry — removed
// 2026-10-11 → the user got no feedback when the engine could not hook).
// Source checks for the ported branches + a runtime smoke: 4 no-hook-notice
// calls must not throw (the popup fires on the 5th — NOT triggered here),
// and unknown/segfault types must not throw either.
{
  const shim = fs.readFileSync(path.join(MV3, 'mv3_native_shim.js'), 'utf8');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const f70 = fs.readFileSync(path.join(MV3, 'file70.js'), 'utf8');
  const ok = shim.includes('"no-hook-notice"') && shim.includes('"invalidExtId"') &&
    shim.includes('_2u()') && shim.includes('"APDL"') && shim.includes('_r = true') &&
    shim.includes('_uf("segFault")') && !shim.includes('a.type || "native"');
  check('z[800] error classification ported (no-hook notif, invalidExtId, APDL, segFault)', ok,
    'classify=' + ok);
  // AC-MV3 FIX (2026-08-10, follow-ups): (1) _Zw (monitor map) was never
  // populated at SW startup → _Fo crashed on positioning (VM 22:13);
  // (2) the MV2 _Lh file71.html popup CANNOT work from the SW — _Fo needs
  // chrome.extension.getViews({windowId}) which does not exist in MV3 (the
  // prelude stubs it to []) → "Cannot read properties of undefined (reading
  // 'document')" (VM 22:20). The notice now uses chrome.notifications with
  // buttons (the original plan); without the permission it degrades
  // to the silent _uf counter. nhBusy is always reset (failure/dismiss/
  // button) so one hiccup never disables future notices.
  check('z[800] follow-up: _Zw populated at SW startup (_Sf in sendMonitorInfo)',
    sw.includes('typeof _Sf === "function"') && sw.includes('_Sf(() => {})'),
    'zwPopulate=' + (sw.includes('typeof _Sf === "function"') && sw.includes('_Sf(() => {})')));
  // AC-MV3 FIX (2026-08-10, `_Wo(_Vs)`): the "On startup" trigger event.
  // MV2 file61.js D() called _Wo(_Vs) once per session after type 21 (the
  // "On startup" event — file68 [_Vs]:{name:"On startup"}) → type 50 to
  // native → triggers bound to "On startup" fire. The port never called it →
  // such triggers never fired. sw.js finishStartup now calls _Wo(_Vs) after
  // postMsg(21) with a once-per-session guard + noStupEvt parity (MV2:
  // !G++ && !_nt("noStupEvt")). _Wo is a no-op unless a trigger uses the
  // event (_uk[30] check), so the call is harmless when none is configured.
  check('_Wo(_Vs) "On startup" event fired after type 21 (once per session)',
    sw.includes('_Wo(_Vs)') && sw.includes('__acStartupEvtSent') && sw.includes('_j("noStupEvt")'),
    'startupEvt=' + (sw.includes('_Wo(_Vs)') && sw.includes('__acStartupEvtSent')));
  check('z[800] follow-up: _Fo monitor fallback (any popup survives empty _Zw)',
    f70.includes('workArea:{left:0,top:0,width:400,height:200}'),
    'foFallback=' + f70.includes('workArea:{left:0,top:0,width:400,height:200}'));
  check('z[800] follow-up: no-hook notice via notifications (buttons, not the SW-broken _Lh popup)',
    shim.includes('onButtonClicked') && shim.includes("Don't show again") &&
    shim.includes('buttons:') && !shim.includes('_Lh(') &&
    shim.includes('no-hook notice notification failed') && shim.includes('nhBusy = false;'),
    'notifPath=' + (shim.includes('onButtonClicked') && shim.includes("Don't show again")) +
    ' noLh=' + !shim.includes('_Lh('));
  // AC-MV3 FIX (2026-08-10, follow-up 2): after the notice is shown the
  // series restarts (nhCount = 0) — the MV2 logic kept counting (6, 7, ...
  // never === 5), so answering "Keep showing" left the next 5-10 notices
  // silent until the 15s window expired (user VM report). "Keep showing"
  // now re-notifies after the NEXT 5 fresh notices; "Don't show again"
  // stays silent via nhOff. The message is also SHORT — Windows toast
  // truncation cut it off mid-sentence (~130 chars).
  check('z[800] follow-up: series restarts after showing + short message',
    shim.includes('nhCount = 0;') && shim.includes('clearTimeout(nhTimer); nhTimer = null;') &&
    shim.includes('Disable conflicting programs one by one') &&
    !shim.includes('ask on the support forum.'),
    'restart=' + shim.includes('nhCount = 0;') +
    ' shortMsg=' + shim.includes('Disable conflicting programs one by one'));
  vm.runInContext(`
    (function(){
      const mk = (o) => Object.assign({ add: () => ({}) }, o);
      for (let i = 0; i < 4; i++) z[800](mk({ type: "no-hook-notice", needed: true }));
      z[800](mk({ type: "no-hook-notice", needed: true })); // 5th — notification path (stub create)
      z[800](mk({ type: "unknown-err" }));
      z[800](mk({ type: "NH-error", code: 3221225477 }));
      z[800](mk({ type: "invalidExtId" }));
      z[800](mk({ type: "APDL", result: "x" }));
    })()
  `, ctx);
  check('z[800] runtime smoke: no-hook-notice x5 + unknown + segfault + invalidExtId + APDL do not throw', true,
    'dispatch ok (5th fires the notification stub, no throw)');
}

// A3. prelude browserAction -> action alias (MV3 renamed the API). file62_mv3
// registers its trigger listener through _Yk.browserAction; sw.js registers
// another one on chrome.action - both land on the SAME event.
check('prelude browserAction->action alias', vm.runInContext('chrome.browserAction === chrome.action', ctx),
  'file62_mv3 + sw.js listeners share one event (2 total -> S7-7)');
check('bundle registers exactly 1 action onClicked listener', actionOnClickedListeners.length === 1,
  actionOnClickedListeners.length + ' registered (file62_mv3 trigger; sw.js has NO own onClicked — FEATURES-MV3.md §7-7)');

// A4. scheme gate _As: http:// allowed; chrome:// and about: always restricted;
// file:// depends on the REAL chrome.extension.isAllowedFileSchemeAccess —
// since 2026-08-10 the prelude passes the real API through (FEATURES-MV3.md §7-8 FIXED):
// with the "Allow access to file URLs" toggle ON, file:// tabs are targetable
// by runInTab/runInFrames (MV2 parity); with it OFF they stay excluded. The
// harness stub returns false, so in THIS context file:// stays restricted —
// the source check below proves the pass-through (a real SW gets the real value).
check('_As scheme gate: http allowed', vm.runInContext(`_As('http://example.com')`, ctx) === false, 'http:// not restricted');
check('_As scheme gate: chrome:// restricted', vm.runInContext(`_As('chrome://extensions')`, ctx) === true, 'chrome:// restricted');
check('_As scheme gate: file:// restricted in harness (stub=false)', vm.runInContext(`_As('file:///C:/x')`, ctx) === true,
  'harness stub returns false; real SW queries the real API (toggle ON -> file:// targetable)');
check('prelude passes through the real file/incognito access APIs', bundle.includes('__acRealFileSchemeAccess') && bundle.includes('__acRealIncognitoAccess'),
  'FEATURES-MV3.md §7-8 FIXED 2026-08-10 — no more hardcoded false in the SW');

// A5. dynamic script loading (_9w) is a no-op in the SW: the prelude's
// document.head.appendChild is inert, so the onload callback never fires and
// callers would hang forever. playAudio (_7r -> _9w('/file53.js')) USED to
// stall the action chain on this (GAP S7-1) — since 2026-08-09 the playAudio
// action is replaced in sw.js and the sound plays in the OFFSCREEN document
// (the REAL file53.js engine is loaded THERE, where Web Audio +
// speechSynthesis exist — see A5b).
vm.runInContext(`
  (function(){ let c = false; _9w('/x.js', () => { c = true; }); setTimeout(() => { window.__nineWCalled = c; }, 80); })()
`, ctx);
setTimeout(() => {
  check('_9w script loading is inert in SW (playAudio no longer uses it)', ctx.__nineWCalled === false,
    'document.head.appendChild no-op — file53 plays offscreen (FEATURES-MV3.md §7-1)');
  check('playAudio action runner exists', vm.runInContext('typeof _7r === "function"', ctx), '_7r wired');
  check('file53 engine NOT loaded in the SW (plays offscreen)', vm.runInContext('typeof _lh === "undefined"', ctx),
    '_lh lives in the offscreen doc — sw.js replaces the _7r action (FEATURES-MV3.md §7-1)');
  // A5b. playAudio fix (FEATURES-MV3.md §7-1): _Du is DEEP-FROZEN by the bundle
  // (file62_mv3.js ends with `_Oo(_Du);` — deep freeze), so
  // `_Du.action.playAudio.value = ...` THROWS ("Cannot assign to read only
  // property 'value'", observed in the user VM 17:13:57.357 — the patch
  // failed and the ORIGINAL _7r ran → hang). The runner is intercepted at
  // the LOOKUP instead: file37's _rf reads every action through _w(name,
  // params) — a top-level function declaration of the imported bundle
  // (writable global, same mechanism as the _Uu patch). sw.js must wrap _w
  // for "playAudio"; offscreen.js must host the engine (file67 + file53
  // lazy load + polyfills).
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const off = fs.readFileSync(path.join(MV3, 'offscreen.js'), 'utf8');
    const swPatch = sw.includes('_w = function (a, b)') &&
      sw.includes('if (a === "playAudio")') &&
      sw.includes('cmd: "playAudio"') &&
      sw.includes('case "acPlayNative"') &&
      sw.includes('_If(msg.payload && msg.payload.path)') &&
      sw.includes('AUDIO_PLAYBACK') &&
      !sw.includes('_Du.action.playAudio.value = (tabGroups');  // frozen — assignment throws
    const offEngine = off.includes("'playAudio'") &&
      off.includes('file53.js') && off.includes('file67.js') &&
      off.includes('window._9j = window') && off.includes('window._od = 294') &&
      off.includes('window._Rk') && off.includes('window._Vy') &&
      off.includes('window._If') && off.includes('window._ql');
    check('sw.js: playAudio routed via _w wrapper (frozen _Du table, FEATURES-MV3.md §7-1)', swPatch,
      '_w intercept + playAudio cmd + acPlayNative bridge + _If route + AUDIO_PLAYBACK; no .value assignment');
    check('offscreen.js: hosts file53 engine + polyfills (FEATURES-MV3.md §7-1)', offEngine,
      'lazy load + _9j/_od/_Rk/_Vy/_If/_ql');
    // Runtime proof (bundle already loaded in ctx): the _w lookup returns the
    // frozen _7r runner for playAudio — exactly what the sw.js wrapper
    // intercepts — and _w is a writable global (function declaration), so the
    // wrapper assignment takes effect for all subsequent action dispatch.
    const wProbe = vm.runInContext(`
      (function(){
        var isFrozen = Object.isFrozen(_Du.action.playAudio);
        var resolves7r = _w("playAudio", {}) === _7r;
        var writable = false;
        try { var o = _w; _w = function(a,b){ return o(a,b); }; writable = _w !== o; _w = o; } catch(e) {}
        return { isFrozen: isFrozen, resolves7r: resolves7r, writable: writable };
      })()
    `, ctx);
    check('runtime: _w(playAudio) resolves frozen _7r; _w writable (FEATURES-MV3.md §7-1)',
      wProbe.isFrozen && wProbe.resolves7r && wProbe.writable,
      'frozen=' + wProbe.isFrozen + ' resolves7r=' + wProbe.resolves7r + ' writable=' + wProbe.writable);
  } catch(e) {
    check('sw.js: playAudio routed via _w wrapper (frozen _Du table, FEATURES-MV3.md §7-1)', false, e.message);
    check('offscreen.js: hosts file53 engine + polyfills (FEATURES-MV3.md §7-1)', false, e.message);
  }

  // A6. saveUrl notif/copy path: MV2 spoofed the Referer header via BLOCKING
  // webRequest (onBeforeSendHeaders + "blocking") — unavailable in MV3 (no
  // webRequest/webRequestBlocking permissions) → H() used to THROW at the
  // listener line and return {} → EVERY notif/copy save failed with
  // httpError (GAP FEATURES-MV3.md §7-2). FIXED 2026-08-09: file49 H() now uses a
  // declarativeNetRequest SESSION rule (modifyHeaders → set Referer) — DNR
  // rules DO apply to fetch() made in the extension's own service worker
  // (Chrome docs, "Interactions with service workers"). Requires the
  // declarativeNetRequestWithHostAccess permission in the manifest (no new
  // install warning — <all_urls> host permissions already present). The
  // dwnlApi path (file49 J() via chrome.downloads) is independent and
  // already worked.
  {
    const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
    const hasDnr = b.includes('updateSessionRules') &&
      b.includes('modifyHeaders') && b.includes('operation:"set"') &&
      b.includes('header:"Referer"');
    check('file49 H() uses declarativeNetRequest session rules (FEATURES-MV3.md §7-2)', hasDnr,
      'updateSessionRules + modifyHeaders set Referer (webRequest blocking gone)');
  }
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(MV3, 'manifest.json'), 'utf8'));
    const hasPerm = (manifest.permissions || []).includes('declarativeNetRequestWithHostAccess');
    check('manifest: declarativeNetRequestWithHostAccess permission (FEATURES-MV3.md §7-2)', hasPerm,
      'DNR permission declared; no warning with existing <all_urls> host perms');
  }
  // Rule cleanup: H() removes the session rule in the finally path (both on
  // success and on fetch failure) — the bundle must contain the removeRuleIds
  // call twice (add-with-replace + clearRule). H itself is a `let` inside
  // file49's block scope (unlike `var _nu`) — not reachable from here, so the
  // check is source-level like B25.
  {
    const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
    const removeCount = (b.match(/removeRuleIds:\[id\]/g) || []).length;
    check('file49 H(): DNR rule cleanup (removeRuleIds) present (FEATURES-MV3.md §7-2)', removeCount >= 2,
      removeCount + ' removeRuleIds:[id] occurrences (add-replace + finally cleanup)');
  }
  // A6b. notif-UI: chrome.notifications in the MV3 SW cannot load a data: URI
  // as iconUrl ("Unable to download all specified images." — user VM
  // 2026-08-09: every notif save threw AND the notification never showed).
  // E() must use a real extension resource (getURL) and guard the create/
  // update/clear calls so a notifications failure never kills the save
  // itself. REGRESSION FIX (2026-08-09): the first guard
  // `void 0===k||(update)||(create)` short-circuited when k was undefined —
  // if the initial create failed, NO final notification was ever made. Now:
  // `(void 0===k?0:(update))||(k=create)` — update only when k exists, else
  // create a fresh one (MV2 semantics). Plus [AC-NOTIF] diagnostics.
  {
    const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
    const realIcon = b.includes('getURL("AutoCtrl/logo32.png")') && !b.includes('iconUrl:"data:image/gif');
    const guarded = b.includes('(void 0===k?0:(yield d=>a.update(k,h,d)))') &&
      b.includes('case "clear":void 0===k||a.clear(k)') &&
      !b.includes('void 0===k||(yield d=>a.update(k,h,d))');
    const diag = b.includes('[AC-NOTIF] created k=') && b.includes('[AC-NOTIF] upd err:');
    check('file49 E(): notifications use real icon + guards (notif method, FEATURES-MV3.md §7-2)', realIcon && guarded,
      'getURL(logo32.png) + update/clear guarded (create try/catch) + k-undefined creates fresh');
    check('file49 E(): [AC-NOTIF] diagnostics present', diag,
      'created/upd err logs for VM diagnosis');
  }
  // A6c. dwnlApi + ABSOLUTE folder: chrome.downloads ignores absolute paths in
  // the filename suggest (relative to the Downloads dir only) — the file used
  // to land in Downloads. _nu now falls back to the native write path (I) when
  // the folder is absolute (drive letter / leading slash), so the folder is
  // always honored; relative folders still use the download manager.
  {
    const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
    check('file49 _nu: dwnlApi with absolute folder → native path (FEATURES-MV3.md §7-2)',
      b.includes('"dwnlApi"==c.method&&!r.match(/^[\\/\\\\]|:/)?yield J('),
      'absolute folder (drive/\\ prefix) routes to I() native write; relative → chrome.downloads');
  }
  check('file49 in bundle (saveUrl runner _nu)', vm.runInContext('typeof _nu === "function"', ctx), '_nu present -> dwnlApi path OK');
  check('chrome.downloads available in SW (optional perm)', vm.runInContext('typeof _Yk.downloads === "object"', ctx), 'dwnlApi method works');

  // A7. icon/menu machinery present in the bundle (patched at runtime by sw.js
  // with OffscreenCanvas/fetch implementations). NOTE: some of these are
  // top-level LET/const (lexical) - globalThis misses them, so use eval().
  const patched = vm.runInContext(`(() => { const out = []; const names = ['_Fh','_zr','_Ve','_ij','_6t','_Bp','_Uu']; for (const x of names) { try { if (typeof eval(x) !== 'undefined') out.push(x); } catch(e) {} } return out.join(','); })()`, ctx);
  check('menu/icon machinery present', patched.split(',').length === 7, patched);

  // A7b. Gesture status icons are semi-transparent like MV2 (2026-08-08):
  // the sw.js OffscreenCanvas pipeline must draw the v/x GLYPH in the
  // translucent status color on a faint gray backing — NOT a solid dark
  // glyph on a bright green/red disc (looked "garish" vs MV2). Status
  // colors .3 (user-tuned from .7 → .5 → .3 — visually less intrusive).
  {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const ok = sw.includes("swZi('v', aSize + 'px/1 gestureDirs', 'rgba(0,255,0,.3)')") &&
      sw.includes("swZi('x', aSize + 'px/1 gestureDirs', 'rgba(255,0,0,.3)')") &&
      sw.includes("{ background: 'rgba(200,200,200, 0.2)' }") &&
      sw.includes('AC-MV3 FIX (2026-08-08): match MV2\'s semi-transparent status icons');
    check('gesture status icons semi-transparent (MV2 look, 2026-08-08)', ok,
      'vxAlpha=' + ok);
  }

  // A7c. Gesture display HUD: a MISSING `enabled` must mean ON (2026-10-15).
  // The SW `_6t` patch gated with `!b.enabled`, so a setting that has never
  // been saved — which the settings UI shows as a TICKED checkbox (file30
  // `_ga`: `null == a.enabled ? true : a.enabled`) — sent type 90 with
  // `icons: []` and the native had nothing to draw the direction HUD with.
  // MV2/file3 only clears the icons on `0 == b.enabled` (0/false = off); the
  // fix uses that gate, always sends `enabled` explicitly, re-pushes type 90
  // when the setting changes (the page cannot generate the icons itself in
  // MV3) and adds the gestureDirs @font-face to the page CSS (MV2 kept it on
  // the background page file63.html only). Do NOT revert to `!b.enabled`.
  {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const css = fs.readFileSync(path.join(MV3, 'file46.css'), 'utf8');
    const gateOk = sw.includes('if (0 == b.enabled) { send([]); return; }') &&
      !sw.includes('if (!b.enabled) { send([]); return; }');
    const payloadOk = sw.includes('payload.enabled = !(0 == b.enabled)');
    const pushOk = sw.includes('function __acPushGestureDisplay') &&
      sw.includes('changes.mouseGest') &&
      sw.includes('chrome.storage.onChanged.addListener');
    const cssOk = css.includes('@font-face {font-family: gestureDirs; src: url(/res/gestureDirs.woff2)}');
    check('gesture display: missing enabled is ON (MV2 gate) + storage re-push + page font (2026-10-15)',
      gateOk && payloadOk && pushOk && cssOk,
      'gate=' + gateOk + ' payload=' + payloadOk + ' push=' + pushOk + ' css=' + cssOk);
  }

  // A8. Zero-proxy chain invariant (verified 2026-08-03): the host manifest
  // MUST point at AutoControlZero.exe (proxy/launcher) - the full engine
  // AutoCtrl_2025.4.22.0.exe crashes with a C++ exception when launched
  // directly (Zero spawns it with arg "152" from %LocalAppData%). Both exes
  // must be present in the install folder. Repo layout (2026-09-12): the
  // manifests stay at AutoControl_native\ root, the binaries live under
  // original\ (pristine + Zero), patched\ (current build) and patches\
  // (patch scripts: original -> current).
  try {
    const native = path.join(__dirname, '..', 'AutoControl_native');
    const manifestPath = path.join(native, 'AutoControl.manifest');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    check('zero-proxy host manifest', manifest.name === 'hrich.autocontrol' && manifest.path === 'AutoControlZero.exe',
      'path=' + manifest.path);
    const zeroOk = fs.existsSync(path.join(native, 'original', 'AutoControlZero.exe'));
    const fullOk = fs.existsSync(path.join(native, 'original', 'AutoCtrl_2025.4.22.0.exe'));
    check('zero-proxy: both exes present in install folder', zeroOk && fullOk,
      'Zero=' + zeroOk + ' full=' + fullOk);
    // One pristine original + one current build + the patch that produces it.
    const patchedOk = fs.existsSync(path.join(native, 'patched', 'AutoCtrl_2025.4.22.0.v19.exe'));
    const patcherOk = fs.existsSync(path.join(native, 'patches', 'patch_zones_v19.js'));
    check('native layout: original / patched / patches', patchedOk && patcherOk,
      'patched=' + patchedOk + ' patcher=' + patcherOk);
  } catch(e) {
    check('zero-proxy host manifest', false, e.message);
  }
  // A9. sw.js engine auto-install branch (2026-08-03): the file-check answer 2
  // ("engine missing or still starting") must poll first, then unpack
  // file76.dat (taskkill of stale engines, once per session), short-poll and
  // RECONNECT if Zero did not pick up the engine (Zero starts the engine at
  // its own startup).
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    check('sw.js engine auto-install branch',
      sw.includes('unpackBundledEngine') && sw.includes('proceedAfterFileCheck') &&
      sw.includes('waitForEngineReady') && sw.includes('taskkill') &&
      sw.includes('__acEngineUnpackAttempted') && sw.includes('r === 2'),
      'unpackBundledEngine/taskkill/__acEngineUnpackAttempted/waitForEngineReady present in sw.js');
  } catch(e) {
    check('sw.js engine auto-install branch', false, e.message);
  }
  // A10. sw.js stale-port protection (2026-08-04): async callbacks from
  // SUPERSEDED ports (postWithCb timeouts, onDisc, handshake chains) must
  // never act on the current connection — a stale type-10 timeout used to
  // fire onConnError, killing the healthy port and starting a reconnect
  // cascade (each new Zero spawns a duplicate engine → file check 2 forever
  // until a reload). The connection generation must be bumped per connect.
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    check('sw.js stale-port gen guard',
      sw.includes('__acConnGen') && sw.includes('doHandshake(gen)') &&
      sw.includes('onDisc(gen)') && sw.includes('onConnError(reason, gen)') &&
      sw.includes('reject(Error("stale"))') && sw.includes('__acEngineUnpackAttempted'),
      '__acConnGen bumped per connect; stale postWithCb/onDisc/onConnError bailed; unpack flag present');
  } catch(e) {
    check('sw.js stale-port gen guard', false, e.message);
  }
  // A11. sw.js engine deploy has NO self-deletion (2026-08-04): the native
  // acks type 260 when cmd.exe STARTS (~7ms), not when it finishes — so an
  // async "del /Q /F AutoCtrl_*.exe" deleted the freshly written engine right
  // after write() ("file flashed and vanished" symptom). No nukeHostTree, no
  // chrome.runtime.reload() in the DEPLOY AREA (closes the settings page).
  // NOTE (2026-08-07): chrome.runtime.reload() IS allowed elsewhere — the
  // fresh-install auto-reload (B24) uses it — so this check is scoped to the
  // deploy path (unpackBundledEngine through the r===2 block). Comment
  // mentions of the deleted command are fine; only actual EXECUTION matters.
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const execDel = /(?:_iw|runCmd)\(\s*"del \/Q \/F AutoCtrl_\*\.exe"/.test(sw);
    const nukeCall = /nukeHostTree\(/.test(sw);
    const r2Start = sw.indexOf('if (r === 2)');
    const deployArea = sw.substring(sw.indexOf('function unpackBundledEngine'),
      r2Start > 0 ? r2Start : sw.length);
    const deployReload = /chrome\.runtime\.reload\(/.test(deployArea);
    check('sw.js engine deploy: no self-deletion, no reload',
      !execDel &&
      !nukeCall &&
      !deployReload,
      'noExecDel=' + !execDel + ' noNuke=' + !nukeCall +
      ' noReload=' + !deployReload);
  } catch(e) {
    check('sw.js engine deploy: no self-deletion, no reload', false, e.message);
  }
  // A12. Engine deploy path: r===2 block must have retry reset + same-port
  // polling (MV2 D(true) style), but MUST NOT call chrome.runtime.reload()
  // (closes settings page). There are FIVE proceedAfterFileCheck calls now:
  // 1st in 'if(ready)', 2nd in 'if(ready2)', 3rd in the else 'if(ready3)',
  // 4th in the re-deploy branch (2026-08-07, reinstall path), 5th AFTER the
  // r===2 block closes — that is the block end.
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const r2Start = sw.indexOf('if (r === 2)');
    const p1 = sw.indexOf('proceedAfterFileCheck();', r2Start + 1);
    const p2 = sw.indexOf('proceedAfterFileCheck();', p1 + 1);
    const p3 = sw.indexOf('proceedAfterFileCheck();', p2 + 1);
    const p4 = sw.indexOf('proceedAfterFileCheck();', p3 + 1);
    const p5 = sw.indexOf('proceedAfterFileCheck();', p4 + 1);
    const r2Block = sw.substring(r2Start, p5 > 0 ? p5 : sw.length);
    check('sw.js engine deploy: no chrome.runtime.reload in r===2 path',
      !r2Block.includes('chrome.runtime.reload()') &&
      !/runCmd\(\s*"del \/Q \/F/.test(r2Block) &&
      r2Block.includes('retries = 0') && r2Block.includes('errors = 0') &&
      r2Block.includes('waitForEngineReady(5, 1000, gen)') &&
      r2Block.includes('scheduleRetry()') &&
      r2Block.includes('giving up'),
      'noReload=' + !r2Block.includes('chrome.runtime.reload()') +
      ' noDel=' + !/runCmd\(\s*"del \/Q \/F/.test(r2Block) +
      ' retryReset=' + (r2Block.includes('retries = 0') && r2Block.includes('errors = 0')) +
      ' poll5=' + r2Block.includes('waitForEngineReady(5, 1000, gen)') +
      ' retry=' + r2Block.includes('scheduleRetry()') +
      ' giveUp=' + r2Block.includes('giving up'));
  } catch(e) {
    check('sw.js engine deploy: no chrome.runtime.reload in r===2 path', false, e.message);
  }
  // A13. Engine deploy safety: after giving up, do NOT call onConnError
  // (which triggers scheduleRetry → infinite loop). The r===2 block must
  // have a "giving up" path that disconnects without scheduling retry.
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const r2Start = sw.indexOf('if (r === 2)');
    const p1 = sw.indexOf('proceedAfterFileCheck();', r2Start + 1);
    const p2 = sw.indexOf('proceedAfterFileCheck();', p1 + 1);
    const p3 = sw.indexOf('proceedAfterFileCheck();', p2 + 1);
    const p4 = sw.indexOf('proceedAfterFileCheck();', p3 + 1);
    const p5 = sw.indexOf('proceedAfterFileCheck();', p4 + 1);
    // Block end = the 5th occurrence (normal-path call right after r===2
    // closes); there are FOUR in-block calls since 2026-08-07 (re-deploy).
    const r2Block = sw.substring(r2Start, p5 > 0 ? p5 : sw.length);
    const hasGivingUp = /giving up|Gave up/i.test(r2Block);
    // The unpack-FAIL branch legitimately calls onConnError (real failure,
    // needs the retry path). The GIVE-UP path must NOT — split the block at
    // the 'giving up' marker and verify the tail has no onConnError call.
    const giveUpIdx = r2Block.search(/giving up|Gave up/i);
    const giveUpTail = giveUpIdx >= 0 ? r2Block.substring(giveUpIdx) : '';
    const noOnConnErrorInGiveUp = !/onConnError\(/.test(giveUpTail);
    const noNukeCall = !/nukeHostTree\(/.test(r2Block);
    check('sw.js engine deploy: no infinite loop after giving up',
      hasGivingUp && noOnConnErrorInGiveUp && noNukeCall,
      'givingUp=' + hasGivingUp + ' noOnConnErrorInGiveUp=' + noOnConnErrorInGiveUp +
      ' noNuke=' + noNukeCall);
  } catch(e) {
    check('sw.js engine deploy: no infinite loop after giving up', false, e.message);
  }
  // A14. _Qj patch must NOT fabricate customEntities (round-18 regression
  // guard): _Mi() (batched write used by ACtl.var/pubVar/switchState saves)
  // writes the WHOLE read result back to storage via _bd(), so an invented
  // empty customEntities would WIPE all saved scripts/triggers/gestures —
  // symptom: "script disappeared from settings after refresh". The patch may
  // only fill binSwtch INSIDE an already-present customEntities.
  try {
    const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
    const qjStart = sw.indexOf('__acOrigQj = _Qj');
    const qjEnd = sw.indexOf('return r;', qjStart);
    const qjBlock = qjStart >= 0 ? sw.substring(qjStart, qjEnd > 0 ? qjEnd : qjStart + 800) : '';
    const noFabricate = !/r\.customEntities\s*=\s*\{\}/.test(qjBlock);
    const hasBinSwtchGuard = /r\.customEntities\s*&&\s*!r\.customEntities\.binSwtch/.test(qjBlock);
    check('sw.js _Qj patch: never fabricates customEntities',
      noFabricate && hasBinSwtchGuard,
      'noFabricate=' + noFabricate + ' binSwtchGuard=' + hasBinSwtchGuard);
  } catch(e) {
    check('sw.js _Qj patch: never fabricates customEntities', false, e.message);
  }
}, 120);

// ---------- B. Port-fix source invariants (rounds 4-18, 2026-08-06) ----------
// Source-level guards for the fixes that live OUTSIDE the bundle (file42.js,
// sw.js) or inside it (file48.js, file77.js — checked via the bundle text,
// which is what actually runs in the SW).
// B1. file42.js re-injection guard: n() (file48) re-injects file42.js via
// scripting.executeScript on delivery timeout — every injection is a NEW
// isolated VM with its own listeners and r[id] map, so without a guard the
// same message is processed TWICE (double-K → setClipboard "undefined",
// lost promises → hung actions). The DOM is shared across isolated worlds,
// so the guard lives on `document`. CRITICAL: the guard must use an
// if-wrapper, NOT a top-level `return` — that is a SyntaxError in a classic
// script (Illegal return statement; broke file42 on 2026-08-06).
{
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const guardOk = /if\(!document\.__acF42\|\|2E4<Date\.now\(\)-\(document\.__acF42T\|\|0\)\)\{document\.__acF42=!0;/.test(f42);
  const noIllegalReturn = !/if\(document\.__acF42\)return;/.test(f42);
  const hbOk = /function u\(a,g\)\{document\.__acF42T=Date\.now\(\)/.test(f42);
  const braceBalanced = (f42.match(/\{/g) || []).length === (f42.match(/\}/g) || []).length;
  let syntaxOk = false;
  try { new vm.Script(f42, { filename: 'file42.js' }); syntaxOk = true; } catch (e) { syntaxOk = false; }
  check('file42.js: document re-injection guard (no top-level return)',
    guardOk && noIllegalReturn && hbOk && braceBalanced && syntaxOk,
    'guard=' + guardOk + ' noTopReturn=' + noIllegalReturn + ' heartbeat=' + hbOk +
    ' braces=' + braceBalanced + ' syntax=' + syntaxOk);
  // Dedup hit must pass the RAW value like the normal path — the setClipboard
  // consumer destructures the response (`let [b,c,f]=yield F(...)`); a
  // {result:...} wrapper would yield "Invalid argument types".
  const dedupRawOk = /_fdp\.pr\.then\(function\(b\)\{[\s\S]{0,400}?e\(b\)\}/.test(f42);
  const dedupNoWrap = !/_fdp\.pr\.then\(function\(b\)\{[\s\S]{0,400}?e\(\{result:b\}\)/.test(f42);
  check('file42.js: __acFnDedup hit passes raw value (not {result:...})',
    dedupRawOk && dedupNoWrap, 'raw=' + dedupRawOk + ' noWrap=' + dedupNoWrap);
}
// B2. file48.js `_A` trigInstId suffix: nested userAPI calls (runInTab,
// captureTab chains) must NOT carry the parent's raw trigInstId — the SW
// execUserFunc dedup (key = tabId:scriptId:trigInstId) would answer `dedup`
// for still-in-flight parents → `[null]` results (FEATURES-MV3.md §7-13). The `~`+random
// suffix (round 6 pattern) makes each nested call unique while retries of
// the SAME message keep the same suffix (dedup still works for bursts).
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const suffixOk = /trigInstId:\(k\|\|""\)\+"~"/.test(b);
  check('file48.js: _A sends unique ~trigInstId for nested calls', suffixOk,
    'bundle contains trigInstId:(k||"")+"~"');
}
// B3. file48.js n() delivery fallback timeout: 6000ms (round 14; 4000 → 8000
// → 6000). 4000ms fired on the FIRST userScripts.execute of a fresh page
// (one-time ~4-5s Chrome userScripts init) → retry → double execution.
// 8000ms made the KNOWN FEATURES-MV3.md §7-6 gap (runInPageCtx(func) — never returns a
// result) wait the FULL timeout (user VM 19:40: FAIL +8031ms). 6000ms:
// legit first calls (init ~4-5s) still fit, the gap FAILs in ~6s.
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const n6000Ok = /setTimeout\(\(\)=>fin1\(void 0,"timeout"\),6000\)/.test(b);
  const noN1500 = !/fin1\([^)]*\),1500\)/.test(b); // any arg form, 1500
  const noN4000 = !/fin1\([^)]*\),4000\)/.test(b); // any arg form, 4000
  const noN8000 = !/fin1\([^)]*\),8000\)/.test(b); // any arg form, 8000
  check('file48.js: n() fallback timeout is 6000ms', n6000Ok && noN1500 && noN4000 && noN8000,
    'has6000=' + n6000Ok + ' no1500=' + noN1500 + ' no4000=' + noN4000 + ' no8000=' + noN8000);
}
// B4. file42.js double-delivery dedup + the 2026-12-28 bridge fix:
// __acFnDedup (share the in-flight promise for identical z-bundle evals)
// stays. The page-reachable window.postMessage relays for acUserApi /
// acMainWorld / acUserApiRes / acEvt are REMOVED (any web page could post
// them and call ACtl). USER_SCRIPT <-> SW now uses chrome.runtime messaging
// (onUserScriptMessage) + a private port (onUserScriptConnect).
{
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const fnDedupOk = /__acFnDedup/.test(f42);
  const noApiDedup = !/__acApiDedup/.test(f42);
  const noOldDedup = !/__acOnce/.test(f42) && !/__acSeen/.test(f42);
  const f42Clean = !/d\.type\s*==\s*["']acUserApi["']/.test(f42) &&
    !/d\.type\s*==\s*["']acMainWorld["']/.test(f42) &&
    !/postMessage\(\{\s*type:\s*["']ac(UserApiRes|MainWorldRes|Evt)["']/.test(f42) &&
    // the only remaining window message listener is the chrome-less sandbox fallback
    (f42.match(/window\.addEventListener\("message"/g) || []).length === 1 &&
    f42.includes('if(y)window.addEventListener("message"');
  const swClean = !/window\.postMessage\(\{\s*type:\s*["']ac(UserApi|MainWorld|Evt|UserApiRes|MainWorldRes)["']/.test(sw) &&
    !/addEventListener\(\s*["']message["']\s*,\s*function\s*\(\s*ev\s*\)\s*\{[^}]{0,300}["']acEvt["']/.test(sw);
  const swNew = sw.includes('chrome.runtime.onUserScriptMessage.addListener') &&
    sw.includes('chrome.runtime.onUserScriptConnect.addListener') &&
    sw.includes('messaging: true') &&
    sw.includes('__acEnsureWorld().then') &&
    sw.includes('acEvtToUserScript') &&
    sw.includes('execUserFuncResult') &&
    sw.includes('__acUsExecPending');
  const f42New = f42.includes('__acExecPending') &&
    f42.includes('__acDecVal') &&
    f42.includes('execUserFuncResult') &&
    f42.includes('acEvtToUserScript') &&
    f42.includes('__acExecPending.set(id2, respond)') &&
    f42.includes('m.runtime.lastError');
  check('file42/sw 2026-12-28 bridge fix: page window-message relays removed; runtime messaging + private port used; __acFnDedup kept (no __acOnce)',
    fnDedupOk && noApiDedup && noOldDedup && f42Clean && swClean && swNew && f42New,
    'fnDedup=' + fnDedupOk + ' noApiDedup=' + noApiDedup + ' noOldDedup=' + noOldDedup +
    ' f42Clean=' + f42Clean + ' swClean=' + swClean + ' swNew=' + swNew + ' f42New=' + f42New);
  // Tagged codec round-trip (SW encoder + SW decoder) and parity marker in
  // file42's decoder. JSON messaging must preserve undefined/NaN/-0/Date/
  // Map/Set/BigInt and must reject circular values (__post turns that into
  // an error result instead of a silent hang).
  const extractFn = (src, name) => {
    const start = src.indexOf('function ' + name);
    if (start < 0) return '';
    let i = src.indexOf('{', start), depth = 0;
    for (let k = i; k < src.length; k++) {
      if (src[k] === '{') depth++;
      else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(start, k + 1); }
    }
    return '';
  };
  const encSrc = extractFn(sw, '__acEncVal');
  const decSrc = extractFn(sw, '__acDecVal');
  let codecOk = false, codecDetail = 'no-src';
  try {
    const rt = vm.runInNewContext(encSrc + ';\n' + decSrc + `;
      (() => {
        const enc = __acEncVal, dec = __acDecVal;
        const m = new Map([['a', undefined], ['b', NaN]]);
        const s = new Set([1, undefined]);
        const o = { a: undefined, b: [undefined, 1], d: new Date(1234567) };
        const out = {};
        out.u = dec(enc(undefined)) === undefined;
        out.nan = Number.isNaN(dec(enc(NaN)));
        out.inf = dec(enc(Infinity)) === Infinity;
        out.ninf = dec(enc(-Infinity)) === -Infinity;
        out.neg0 = Object.is(dec(enc(-0)), -0);
        out.big = dec(enc(12345678901234567890n)) === 12345678901234567890n;
        const dm = dec(enc(m)); out.map = dm instanceof Map && dm.get('a') === undefined && Number.isNaN(dm.get('b'));
        const ds = dec(enc(s)); out.set = ds instanceof Set && ds.has(1) && ds.has(undefined) && ds.size === 2;
        const do_ = dec(enc(o)); out.obj = do_.a === undefined && do_.b[0] === undefined && do_.b[1] === 1 && do_.d instanceof Date && do_.d.getTime() === 1234567;
        out.re = dec(enc(/ab/gi)).source === 'ab';
        out.proto = (() => {
          const p = dec(JSON.parse('{"__proto__":{"x":1},"a":2}'));
          return p.a === 2 && ({}).x === undefined && Object.prototype.hasOwnProperty.call(p, '__proto__');
        })();
        let cyc = null; try { const c = {}; c.self = c; enc(c); } catch (e) { cyc = true; }
        out.cycle = cyc === true;
        return out;
      })()`, {});
    codecOk = Object.values(rt).every(v => v === true);
    codecDetail = JSON.stringify(rt);
  } catch (e) { codecDetail = 'ERR ' + (e && e.message || e); }
  // file42 decoder parity: decode SW-encoded payloads with file42's own copy.
  let f42DecOk = false, f42DecDetail = 'no-src';
  try {
    const st = f42.indexOf('const __acDecVal=function(v){');
    let f42DecSrc = '';
    if (st >= 0) {
      let i = f42.indexOf('{', st), depth = 0;
      for (let k = i; k < f42.length; k++) {
        if (f42[k] === '{') depth++;
        else if (f42[k] === '}') { depth--; if (depth === 0) { f42DecSrc = f42.slice(st, k + 1); break; } }
      }
    }
    if (f42DecSrc) {
      const rt2 = vm.runInNewContext(encSrc + ';\n' + f42DecSrc + `;
        (() => {
          const enc = __acEncVal, dec = __acDecVal;
          return dec(enc(undefined)) === undefined &&
            Number.isNaN(dec(enc(NaN))) &&
            Object.is(dec(enc(-0)), -0) &&
            dec(enc(new Date(77))) instanceof Date &&
            dec(enc(new Map([['k', undefined]]))) instanceof Map &&
            dec(enc([1, undefined])).length === 2;
        })()`, {});
      f42DecOk = rt2 === true;
      f42DecDetail = String(rt2);
    }
  } catch (e) { f42DecDetail = 'ERR ' + (e && e.message || e); }
  const f42Dec = f42.includes('const __acDecVal=function(v)') &&
    f42.includes('tag==="u"') && f42.includes('tag==="m"') && f42.includes('tag==="s"') &&
    f42.includes('Object.defineProperty(out,k');
  check('2026-12-28 tagged codec: SW round-trip (undefined/NaN/-0/Date/Map/Set/BigInt/proto/circular) + file42 decoder round-trip',
    codecOk && f42Dec && f42DecOk, 'codec=' + codecOk + ' f42Dec=' + f42Dec + ' f42DecOk=' + f42DecOk +
    ' ' + codecDetail + ' f42=' + f42DecDetail);
}
// B5. 2026-08-06 F()-path diagnostics: n() retry-reason logging (why= +
// chrome.runtime.lastError at callback time — distinguishes "no listener"
// vs "port closed before response" vs real async response) and file42
// listener-ret + funcCode try/catch (an exception inside FN() closes the
// sendMessage channel → n() gets undefined → retry → dedup-hit cascade,
// the setClipboard first-try null).
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const whyOk = /trig='\+String\(c&&c\.trigInstId\)\.slice\(0,70\)\+' why='\+rs\+' h=/.test(b);
  const lastErrOk = /_Yk\.runtime\.lastError/.test(b);
  const retOk = /AC-F42\] listener ret/.test(f42);
  const threwOk = /AC-F42\] funcCode THREW/.test(f42);
  const curInOk = /AC-F42\] funcCode cur-in/.test(f42);
  const resCurOk = /AC-F42\] res rcvd id=.*cur=/.test(f42);
  // 2026-08-06 round 5 (REVERT of round 3): the scriptId branch must KEEP
  // x.__cur (NO finally-restore) — the chain is load-bearing. file42's
  // funcCode messages + acUserApi relay read scriptId/trigInstId from it,
  // and the SW-side dedup key + file67 W() on-case registration
  // (_lf(_Vj,...,h,[]) — with h=undefined the trigInstId level is skipped
  // → .push(c) on an object throws → tabLoadEnd registration never happens)
  // DEPEND on a non-empty trigInstId chain. Without it every F()
  // execUserFunc got key "tabId::" → SW __acExecCompleted (15s TTL) BLOCKed
  // all F() calls after the first (getTabInfo) → "_fr is not iterable"
  // cascade (VM run 14:01, 15/23). The funcCode branch STILL restores (FN
  // captures ctx synchronously — exactly 1 `finally{x.__cur=_s}`); its
  // empty-chain fallback now uses the message's own scriptId/trigInstId
  // instead of {} (belt-and-suspenders for the no-prior-scriptId edge).
  const f42NoScriptIdRestore = !/finally\{x\.__cur=_sc\}/.test(f42) &&
    /x\.__cur=\{scriptId:a\.scriptId,tabId:a\.tabId,targetTabs:a\.targetTabs,trigInstId:a\.trigInstId(?:\+\([^;]+\))?\}/.test(f42);
  const f42FuncRestore = (f42.match(/finally\{x\.__cur=_s\}/g) || []).length === 1;
  const f42FallbackCtx = /:\{scriptId:a\.scriptId,tabId:a\.tabId,trigInstId:\(\(a\.trigInstId\|\|""\)\+"~"/.test(f42);
  // 2026-08-06: heartbeat timer — a live file42 must keep document.__acF42T
  // fresh by TIMER, not only on message processing. Without it, a live
  // instance idle >20s looked dead → new injection → TWO live listeners →
  // double delivery (funcCode dedup-hit) → setClipboard null-vs-array race.
  const hbTimerOk = /setInterval\(function\(\)\{document\.__acF42T=Date\.now\(\)\},1E4\)/.test(f42);
  check('file48/file42: F()-path diagnostics present (trig in DLV-F, lastError, listener ret, funcCode THREW, cur-in, res-rcvd cur)',
    whyOk && lastErrOk && retOk && threwOk && curInOk && resCurOk,
    'why=' + whyOk + ' lastErr=' + lastErrOk + ' ret=' + retOk + ' threw=' + threwOk +
    ' curIn=' + curInOk + ' resCur=' + resCurOk);
  check('file42.js: scriptId branch KEEPS x.__cur chain (round-5 revert, no finally-restore)',
    f42NoScriptIdRestore, 'noScriptIdRestore=' + f42NoScriptIdRestore);
  check('file42.js: funcCode branch restores x.__cur + fallback uses message ids',
    f42FuncRestore && f42FallbackCtx, 'funcRestore=' + f42FuncRestore + ' fallbackCtx=' + f42FallbackCtx);
  check('file42.js: heartbeat kept fresh by timer (double-injection fix)',
    hbTimerOk, 'hbTimer=' + hbTimerOk);
  // 2026-08-06 round 6 (multi-instance response race — "without reload" FAIL):
  // the tab keeps STALE pre-guard file42 instances alive until the tab reloads
  // (an extension/SW reload does NOT remove content-script contexts). Every
  // funcCode message is processed by several instances → several K runs in the
  // SHARED user script world. K's `delete window[e]` made the 2nd+ K read
  // undefined → garbage responses (null) won the sendMessage channel race →
  // setClipboard "_fr is not iterable" (VM 14:30: F-> null + dedup-hit while
  // the fresh instance logged the correct funcCode val). Fixes:
  //  (a) K is NON-DESTRUCTIVE (every K returns the same array → race harmless);
  //  (b) the __acFnDedup entry stores a VALUE-promise (dedup-hit responds with
  //      the value, not the chained sendResponse return — which was true/false);
  //  (c) n() retries null responses once (same message → everyone dedup-hits
  //      onto the value-promise → converges on the correct value).
  const kNoDelete = /let g=window\[e\];\/\* AC-MV3 FIX \(2026-08-06, round 6\)/.test(b) &&
    !/let g=window\[e\];delete window\[e\]/.test(b);
  const f42ValuePr = /var _fpr=new Promise\(function\(_dV\)\{c\.then\(function\(v\)\{/.test(f42) &&
    /_dV\(v\)\}/.test(f42);
  // 2026-08-06 round 7 + 7b (long-script action hang + runInTab regression):
  // the scriptId branch used to wait for the WHOLE script's Promise before
  // answering → any script longer than n()'s 4000ms fallback (e.g. the API
  // test with a slow tabLoadEnd + 8s sleep) timed out → the runScript action
  // hung in the queue → WATCHDOG force-shift → subsequent RUN SCRIPTs
  // queued/failed (VM 15:03: "Queue stuck! 2 items", second run never
  // finished). Round 7: ack {result:true} IMMEDIATELY (fire-and-forget) —
  // the action result is unused for runScript (t=true in _A ignores errors).
  // Round 7b: the fire-and-forget must apply ONLY to the top-level RUN
  // SCRIPT — nested _A calls (runInTab/runInFrames) go through the SAME
  // scriptId branch and need their REAL result (round-7 made them return
  // [true], VM 15:17: "ACtl.runInTab true"). _A now marks the top-level call
  // with noWait:!0===t (t===true only from _To/_gr); file42 awaits the
  // promise (e({result:b})) when noWait is falsy.
  const f42ScriptAck = /if\(a\.noWait\)\{/.test(f42) &&
    /e\(\{result:!0\}\),!0\}/.test(f42) &&
    /e\(\{result:b\}\)/.test(f42) &&
    /\[AC-F42\] script done trig=/.test(f42);
  const f48NoWait = /noWait:!0===t/.test(b);
  const nNullRetry = /null!=h\|\|0<p\|\|c\.event/.test(b);
  check('file77.js: K is non-destructive (no delete window[e] — multi-instance race fix)',
    kNoDelete, 'kNoDelete=' + kNoDelete);
  check('file42.js: __acFnDedup stores a VALUE-promise (dedup-hit answers the value)',
    f42ValuePr, 'f42ValuePr=' + f42ValuePr);
  check('file42.js: scriptId branch acks top-level RUN SCRIPT, awaits nested _A (round-7b)',
    f42ScriptAck, 'f42ScriptAck=' + f42ScriptAck);
  check('file48.js: _A marks top-level RUN SCRIPT with noWait (nested calls return real results)',
    f48NoWait, 'f48NoWait=' + f48NoWait);
  check('file48.js: n() retries null responses once (same-message convergence)',
    nNullRetry, 'nNullRetry=' + nNullRetry);
}
// B5. file77.js switchState binSwtch guard: `_if` is assigned from
// different async storage reads (config chain race) — `for..of _if.binSwtch`
// threw "not iterable" when the key was absent. The guard `(_if.binSwtch||[])`
// is race-proof.
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const guardOk = /\(_if\.binSwtch\s*\|\|\s*\[\]\)/.test(b);
  check('file77.js: switchState binSwtch||[] guard in bundle', guardOk,
    'bundle contains (_if.binSwtch||[])');
}
// B6. sw.js diagnostics + config auto-heal: __acStateDump (attached to every
// execUserFunc response as st={up,conn,hs,if,ek}) and the _lr→_Gf rebuild
// when _if.binSwtch is missing (no handshakeDone guard, 10s throttle).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const dumpOk = /__acStateDump/.test(sw);
  const healOk = /__acLastHeal > 10000/.test(sw) && /_lr\(\(\) => \{[\s\S]{0,120}?_Gf\(\{\}, \(\) => \{\}\)/.test(sw);
  check('sw.js: __acStateDump + config auto-heal present', dumpOk && healOk,
    'stateDump=' + dumpOk + ' autoHeal=' + healOk);
}
// B7. Extension manifest declares file42.js as a STATIC content script
// (2026-08-06, round 8): n()'s on-demand injection is now a FALLBACK only.
// The manifest (Chrome-managed lifecycle) guarantees exactly ONE file42
// instance per page — eliminating the stale-instance/double-delivery class
// (rounds 4-6) on normal pages. chrome://, Web Store, file:// etc. still
// rely on n() (content_scripts can't run there). host_permissions
// ["<all_urls>"] already grants the match — no new permission warnings.
// Note: `persistAcrossSessions` is NOT a valid manifest content_scripts key
// (it is scripting.registerContentScripts-only) — deliberately absent.
{
  let mf = null;
  try { mf = JSON.parse(fs.readFileSync(path.join(MV3, 'manifest.json'), 'utf8')); }
  catch (e) { check('manifest.json: parses as JSON', false, e.message); }
  if (mf) {
    const cs = mf.content_scripts;
    const entry = Array.isArray(cs) ? cs.find(e => Array.isArray(e.js) && e.js.includes('file42.js')) : null;
    const csOk = !!entry &&
      Array.isArray(entry.matches) && entry.matches.includes('<all_urls>') &&
      (entry.run_at || 'document_idle') === 'document_idle' &&
      entry.all_frames !== true &&
      (entry.world || 'ISOLATED') === 'ISOLATED';
    check('manifest.json: content_scripts declares file42.js on <all_urls> (document_idle, top frame, ISOLATED)',
      csOk, entry ? ('js=' + entry.js.join(',') + ' matches=' + JSON.stringify(entry.matches) +
        ' run_at=' + (entry.run_at || 'document_idle') + ' all_frames=' + (entry.all_frames || false)) : 'no content_scripts');
  }
}
// B32. main.html declares UTF-8 charset (2026-08-08): without it, Chrome reads
// the page AND all its scripts (no per-file charset) as Windows-1252 → UTF-8
// symbols (—, ⚠) render as mojibake (â€”, âš) in the UI (user report:
// "Telemetry helps the developer... â€” nothing is sent"). All repo files are
// UTF-8 (AGENTS.md rule) — the meta must stay.
{
  const mh = fs.readFileSync(path.join(MV3, 'main.html'), 'utf8');
  const ok = mh.includes('<meta charset="utf-8">');
  check('main.html: <meta charset="utf-8"> present (page + scripts read as UTF-8, no mojibake)', ok,
    'charset=' + ok);
}
// B8-B11. World warmup (rounds 9-12) was REMOVED in round 13 (2026-08-06):
// Chrome SERIALIZES userScripts.execute PER TAB, and the FIRST execute on a
// fresh page costs ~4-5s one-time (userScripts subsystem init). Warmup
// no-ops did NOT pre-create worlds — they only queued an extra execute that
// BLOCKED the script's real calls behind its init (user VM 19:27: first
// execUserFunc +4909ms — was +6-11ms before warmup; runInPageCtx(func)
// still +4038ms). The one-time cost is now absorbed by n()'s 8000ms
// fallback (round 13): the first call waits, no retry, no double exec.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const noWarm = !/__acWarmMainWorlds|__acWarmTabs/.test(sw);
  const note13 = /round 13 \(2026-08-06\): world-warmup \(rounds 9-12\) REMOVED/.test(sw);
  check('sw.js: world-warmup removed (round 13 — it blocked the userScripts.execute queue)',
    noWarm && note13, 'noWarm=' + noWarm + ' note=' + note13);
}
// B12. file48.js n() fallback is 6000ms (round 14): the FIRST
// userScripts.execute on a fresh page costs ~4-5s one-time (Chrome inits
// its userScripts subsystem; user VM 19:27: first execUserFunc +4909ms).
// round 13's 8000ms made the known FEATURES-MV3.md §7-6 gap (runInPageCtx(func) — never
// returns) wait the FULL timeout (user VM 19:40: FAIL +8031ms). 6000ms is
// the compromise: legit first calls (init ~4-5s) still fit, the gap FAILs
// in ~6s instead of 8s.
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const has6000 = /fin1\(void 0,"timeout"\),6000\)/.test(b);
  const no8000 = !/fin1\(void 0,"timeout"\),8000\)/.test(b);
  check('file48.js: n() fallback timeout is 6000ms (round 14)',
    has6000 && no8000, 'has6000=' + has6000 + ' no8000=' + no8000);
}
// B13. sw.js single-injection proxy for runInPageCtx(func) (2026-08-06,
// round 16 — FEATURES-MV3.md §7-6): W()'s FUNC branch defines window.m via one injection
// and reads it from ANOTHER (the funcExecLstnr listener); in MV3 every
// userScripts.execute is a separate evaluation context, so the listener
// never sees the var ("window[u.data.funcName] is not a function").
// Fix in jsCode (sw.js only, no bundle rebuild):
//  (a) runInPageCtx("funcExecLstnr", fn) is NO-OPED (g === "funcExecLstnr")
//      — otherwise it answers first with the wrong error and wins the
//      channel race;
//  (b) the 'var m = <fn>' injection is replaced by a SINGLE self-contained
//      proxy (/*AC-MV3-PROXY*/) that sets window.m, installs its OWN
//      listener for {funcName:m,args} and answers via {response,funcName}
//      from the same context (closure over F — no cross-injection global
//      lookup). Ends with `void 0` so the completion value is cloneable
//      (a function result would reject userScripts.execute/sendRes).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const noOpOk = /if \(g === "funcExecLstnr"\) \{/.test(sw) &&
    /if \(g === "funcExecLstnr"\) \{\s*c\(\{\}\);\s*return;\s*\}/.test(sw);
  const proxyOk = /AC-MV3-PROXY/.test(sw) &&
    /window\[N\]=F/.test(sw) &&
    /\{response:r,funcName:N\}/.test(sw) &&
    /window\.__acPendingVar = \{ name: mm\[1\], rid: rid \}/.test(sw) &&
    /setTimeout\(function\(\) \{\s*if \(window\.__acPendingVar && window\.__acPendingVar\.rid === rid\) window\.__acFlushVarQueue\(\);\s*\}, 8000\)/.test(sw);
  // Round 16b-d: the FUNC source (mm[2]) is appended via CONCATENATION —
  // runtime, so its own double quotes are harmless. Only the quotes INSIDE
  // the acProxy literal need escaping, and jsCode is a TEMPLATE LITERAL
  // (\" collapses to " one level) → the literal DOUBLE-escapes them
  // (\\\" → \" in jsCode → " in the runtime acProxy string). Escaping mm[2]
  // via regex/split was WRONG (regex collapsed → Invalid regular expression,
  // user VM 20:24) and is not needed.
  const escOk = /,F=" \+ mm\[2\] \+/.test(sw) &&
    /\\\\\\"args\\\\\\"in d/.test(sw);
  check('sw.js: single-injection runInPageCtx(func) proxy + funcExecLstnr no-op (round 16, FEATURES-MV3.md §7-6)',
    noOpOk && proxyOk && escOk, 'noOp=' + noOpOk + ' proxy=' + proxyOk + ' esc=' + escOk);
}

// B20. sw.js orphan-engine cleanup + reconnect guard (2026-08-06): every
// connectNative spawns a NEW Zero→engine pair; a dead SW generation leaves
// its engine orphaned (detached from Zero, holds global hooks) — symptom:
// TWO AutoCtrl_2025.4.22.0.exe after browser start, one remains after close.
// __acKillOrphanEngines (at handshake start, before the file check) scans
// via wmic and taskkills ONLY engines whose AutoControlZero.exe parent is
// NOT alive — live pairs of other browsers are never touched (multi-browser
// setups). The reconnect handlers must NOT spawn a duplicate host while a
// connect/handshake is in flight or the connection is healthy.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  // The wmic query is built PARAMETRICALLY (`"name='" + name + "'"`), so check
  // the pattern, not the literal exe names.
  const orphanOk = sw.includes('__acKillOrphanEngines') &&
    sw.includes('wmic process where') &&
    /name='" \+ name \+ "'/.test(sw) &&
    sw.includes('get ProcessId,ParentProcessId /FORMAT:CSV') &&
    sw.includes('taskkill /F /PID ') &&
    sw.includes('__acKillOrphanEngines(gen);');
  const guardOk = (sw.match(/case "reconnect":/g) || []).length === 1 &&
    /case "reconnect":\s*\/\/ AC-MV3 FIX \(2026-08-06\): never spawn a duplicate host/.test(sw) &&
    /if \(__acConnecting \|\| \(connected && handshakeDone\)\)/.test(sw) &&
    /reconnect: \(m, cb\) => \{\s*if \(__acConnecting/.test(sw) &&
    sw.includes('__acConnecting = true;') && sw.includes('__acConnecting = false;');
  check('sw.js orphan-engine cleanup + healthy reconnect guard (2026-08-06)',
    orphanOk && guardOk, 'orphan=' + orphanOk + ' guard=' + guardOk);
}

// B21. sw.js engine re-deploy after a native reinstall (2026-08-07): the
// native installer (Reinstall/Repair) DELETES the engine file, so the
// "unpack once per session" flag must not block a re-deploy when the disk
// check says the file is gone. __acEngineFileExists (type 260 `if exist`)
// disambiguates the file-check answer 2 ("missing OR still starting");
// __acEngineDeploys caps re-deploys (antivirus loop safety).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const reOk = sw.includes('__acEngineFileExists') &&
    sw.includes('if exist AutoCtrl_2025.4.22.0.exe (echo 1) else (echo 0)') &&
    sw.includes('__acEngineDeploys') &&
    sw.includes('Engine file missing on disk after earlier deploy');
  check('sw.js engine re-deploy when installer wiped the file (2026-08-07)',
    reOk, 'reDeploy=' + reOk);
}

// B22. sw.js config-chain restart on reconnect (2026-08-07): after a native
// reinstall/repair (or ANY mid-SW reconnect) the bundle's configChainStarted
// guard (mv3_native_shim.js) blocks the config chain re-run → no type 60, no
// type 21 → the fresh engine never emits triggers (user VM 16:59: engine up
// but hotkeys dead; log: "Config chain already started, skipping duplicate
// nativeConfigReady"). proceedAfterFileCheck must dispatch nativeConfigReady
// with force:true (the bundle resets the guard on force).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const forceOk = /__acDispatch\(\{ type: "nativeConfigReady", connected: true, time: connectTime, force: true \}\)/.test(sw) &&
    /broadcast\(\{ type: "nativeConfigReady", connected: true, time: connectTime, force: true \}\)/.test(sw) &&
    sw.includes('configChainStarted guard');
  check('sw.js nativeConfigReady force:true on reconnect (config chain re-runs, 2026-08-07)',
    forceOk, 'force=' + forceOk);
}

// B23. Fresh-install UX: the settings page must OFFER INSTALLATION instead of
// "Something went wrong" (2026-08-07). mv3_shim.js hardcoded `window._nd =
// true` → file2.js (`_nd ? ping→natHostNotFound : install pane`) always took
// the error path on a fresh install (native never installed). Now the flag is
// storage-based ONLY: default false, `_nd` ALWAYS set from the storage read
// (including false — the SW ping callback must NOT override/persist it, or a
// stale connected during an uninstall would re-arm the flag → "Something went
// wrong" again, user VM 22:50). The flag is persisted by the SW on a REAL
// handshake (proceedAfterFileCheck) and cleared by the proper uninstall flow
// (file30.js `_ei`).
{
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  const shimOk = shim.includes('window._nd = false;') &&
    shim.includes("chrome.storage.local.get('natHostInstalled'") &&
    shim.includes('natHostInstalled not in storage') &&
    shim.includes('window._nd = !!(r && r.natHostInstalled)') &&
    !shim.includes('chrome.storage.local.set({ natHostInstalled: true })') &&
    !shim.includes('Without this, file2.js shows the install pane');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  // 2026-10-11: the connect path now also clears the __acUninstalling marker
  // in the SAME write (a stale marker would block the install-pane watcher
  // after a later reinstall) — allow extra keys.
  const swOk = /chrome\.storage\.local\.set\(\{ natHostInstalled: true[,}]/.test(sw);
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const f30Ok = f30.includes('chrome.storage.local.remove("natHostInstalled")') &&
    f30.includes('window._nd=!1');
  check('fresh-install UX: install UI offered instead of "Something went wrong" (2026-08-07)',
    shimOk && swOk && f30Ok, 'shim=' + shimOk + ' sw=' + swOk + ' uninstall=' + f30Ok);
}

// B24. Fresh-install auto-reconnect (2026-08-07): Chrome CACHES a failed
// "Specified native messaging host not found" lookup PER SW INSTANCE — after
// the user installs the native from the install UI, the same SW keeps failing
// connectNative until the extension reloads. The install UI (file2.js
// m(Infinity,1000)) pings type 920 every second; after 20 "native not ready"
// answers with a DEAD port (never during an engine deploy — the port is
// alive then), the SW sets __acInstallAutoReload and reloads itself once;
// the fresh SW finds the host and proceedAfterFileCheck reopens the options
// page automatically.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('__acNotReadyPings') &&
    sw.includes('__acInstallAutoReloaded') &&
    sw.includes('__acInstallAutoReload') &&
    sw.includes('chrome.runtime.reload()') &&
    sw.includes('chrome.runtime.openOptionsPage()') &&
    /__acNotReadyPings >= 20/.test(sw) &&
    /if \(!port\) __acNotReadyPings\+\+/.test(sw);
  check('sw.js fresh-install auto-reload + auto-open options (2026-08-07)',
    ok, 'autoReload=' + ok);
}

// B25. Uninstall/repair UX (2026-08-07): (1) after a native uninstall (or
// when the host was never installed) the SW must STOP the auto-reconnect loop
// once it's clear the host is gone — retrying forever spawns Zero attempts
// and console noise with no chance of success (user VM 18:15: gens 2-50+).
// The cap applies ONLY when the host NEVER connected this session
// (__acEverConnected); page-driven reconnects reset the counter. (2)
// Emergency Repair (context menu "reloadExtn") is handled by the BUNDLE
// (file62_mv3.js onClicked → `_co(1,!0)` — MV2 semantics: badge Wait →
// type 55 (_vh) → the NATIVE restarts the engine → badge OK → reload of open
// settings tabs). sw.js must NOT have its own onClicked handler (double
// handling: two type-55 sends + badge race — user VM 23:41: Wait blinked,
// no OK — and the bundle's location.reload() was a TypeError in the SW).
// `_co` in file34_mv3.js (IN bundle) is SW-safe: " OK " badge + 2s clear +
// `_Yk.tabs.reload` of chrome-extension tabs. (3) The menu item is created
// by the SW at startup (__acCtxMenuOwned skips the page's duplicate). (4)
// After a proper uninstall the settings page reloads itself to show the
// install pane (file30.js _ei). (5) 2026-08-08: type 55 with a DEAD port
// (native never installed / engine gone) → `_acNativeSend` opens the options
// page (install pane shows when natHostInstalled is absent) + an
// unhandledrejection guard silences "Could not establish connection" noise
// from page-less broadcasts at startup. (6) 2026-08-08: file47 `_nk()`
// (config chain, SW leader) calls contextMenus.removeAll() on every run —
// that deleted the SW's item and the create patch skipped recreating it →
// the menu item vanished until extension reload (user VM 00:18). The
// removeAll patch recreates reloadExtn while __acCtxMenuOwned. (7)
// onActivated (file62_mv3, IN bundle) guards `_cd[c]` undefined — with a
// dead native _cd stays empty → `e.activeTab=f` threw TypeError right after
// openOptionsPage (user VM 00:18). (8) 2026-08-08 (FIX 12): the MV2 engine
// restart on Emergency Repair comes from the background-page reload (port
// drop → Zero exit → fresh pair), NOT from type 55 itself — user VM 00:38:
// type 55 was sent, the native acked `true`, PID never changed. The SW
// replicates the cycle in place: __acEmergencyRestartNative (engine taskkill
// via _iw → port.disconnect → reconnect via onDisc) and shows the " OK "
// badge only after the reconnect succeeds (proceedAfterFileCheck); a failed
// reconnect shows red "Error" instead of hanging in Wait. The bundle _co
// only reloads the current page. (9) 2026-08-08: consume
// chrome.runtime.lastError in the onDisconnect listener — Chrome logs
// "Unchecked runtime.lastError: Native host has exited." otherwise (and
// "Specified native messaging host not found" on failed connectNative); both
// are EXPECTED (Emergency Repair kills the host; no-native installs fail the
// lookup). Also skip the "engine may have crashed" warning while
// __acRepairBadgePending is set (the exit is intentional during repair).
// (10) 2026-08-08 (FIX 14): NO taskkill in the repair cycle — hard-killing
// the engine (TerminateProcess) leaves its global hooks dangling in Windows
// and the fresh engine gets NO input for ~40s until Windows cleans them up
// (user VM 01:36: first trigger 43s after repair; MV2 never hard-killed —
// it just reloaded the background page). (11) 2026-08-08 (FIX 15): the
// repair RELOADS the SW (chrome.runtime.reload() = MV2 background-page
// reload) — user-verified that hotkeys bind immediately after an extension
// reload; the badge-OK flag survives via chrome.storage.local.__acRepairBadge.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const f34 = fs.readFileSync(path.join(MV3, 'file34_mv3.js'), 'utf8');
  const f62 = fs.readFileSync(path.join(MV3, 'file62_mv3.js'), 'utf8');
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const ok = sw.includes('__acEverConnected') &&
    sw.includes('__acMaxNeverConnectedFailures') &&
    /errors >= __acMaxNeverConnectedFailures/.test(sw) &&
    // 2026-10-11: the cap no longer STOPS the loop ("stopping auto-retry" was
    // a lie — onConnError scheduled its own fast retry, log showed 90+
    // attempts every ~9 s). It switches to a slow 60 s retry instead, so the
    // host coming back is picked up without any user action.
    sw.includes('switching to a slow 60 s retry') &&
    !sw.includes('stopping auto-retry') &&
    /errors = 0; retries = 0;\s*connect\(\)/.test(sw) &&
    sw.includes('__acCtxMenuOwned') &&
    /id: "reloadExtn", title: "Emergency repair", contexts: \["action\"\]/.test(sw) &&
    !/menuItemId === "reloadExtn"/.test(sw) &&
    !sw.includes('setBadgeText({ text: "Wait" })') &&
    // postWithCb(55 ...) IS allowed now (FIX 12): the SW sends type 55 as
    // part of the restart cycle, but ONLY inside the _acNativeSend a===55
    // branch (no own onClicked handler — the menuItemId check above).
    /postWithCb\(55,\s*b,\s*5000\)/.test(sw) &&
    sw.includes('a === 55 && !port') &&
    sw.includes('openOptionsPage()') &&
    sw.includes("addEventListener('unhandledrejection'") &&
    // 2026-08-08: file47 _nk() calls removeAll on every config-chain run —
    // that deleted the SW's Emergency-repair item (create patch skipped
    // recreating) → item vanished until extension reload. The removeAll
    // patch recreates it while the SW owns it. Also onActivated must guard
    // _cd[c] undefined (dead native → empty _cd → activeTab TypeError).
    sw.includes('chrome.contextMenus.removeAll = (cb) =>') &&
    sw.includes('Emergency-repair menu recreate failed') &&
    // 2026-08-12: the removeAll patch must recreate the item via the
    // ORIGINAL create — the patched create() returns 0 for reloadExtn while
    // __acCtxMenuOwned (duplicate filter), silently dropping the recreation
    // → the item vanished after every config-chain removeAll (user 2026-08-12).
    sw.includes('// MUST use origCtxCreate here') &&
    /origCtxCreate\(\s*\{ id: "reloadExtn"/.test(sw) &&
    !sw.includes("chrome.contextMenus.create(\n              { id: \"reloadExtn\", title: \"Emergency repair\"") &&
    // 2026-08-08 (FIX 12): type 55 alone does NOT restart the engine (user
    // VM 00:38: native acked `true`, PID unchanged — MV2's engine restart
    // came from the background-page reload → port drop → fresh Zero+engine).
    // FIX 14: no hard taskkill (dangling hooks → ~40s input stall, VM 01:36).
    // FIX 15 (2026-08-08): the repair RELOADS the SW itself —
    // chrome.runtime.reload() is the MV2 background-page reload equivalent
    // (user-verified: hotkeys bind IMMEDIATELY after an extension reload,
    // whereas the port-drop-only cycle sometimes left the old engine alive
    // without a working pipe). The badge-OK flag survives the reload in
    // chrome.storage.local (`__acRepairBadge`) and is consumed by the FRESH
    // SW in proceedAfterFileCheck (like __acInstallAutoReload).
    sw.includes('__acRepairBadge') &&
    sw.includes('reloading SW (MV2 background-page reload)') &&
    sw.includes('chrome.storage.local.set({ __acRepairBadge: true }') &&
    /chrome\.runtime\.reload\(\); \} catch\(e\) \{\}/.test(sw) &&
    sw.includes('items.__acRepairBadge') &&
    // 2026-08-08: dead-port repair (no native) must NOT leave the "Wait"
    // badge stuck — show "Error" (#F00, 2s) + clear, like MV2's reloaded
    // page does via _nt("showNotif") when the native is down (user VM
    // 01:55: badge stuck on "Wait" forever after opening the install page).
    sw.includes('setBadgeText({ text: "Error" })') &&
    !sw.includes('__acRepairBadgePending') &&
    !sw.includes('restarting native (engine will be replaced)') &&
    !sw.includes('reconnecting native (port drop, MV2-style)') &&
    !sw.includes('_iw("taskkill /F /IM AutoCtrl_2025.4.22.0.exe")(() => {}); } catch(e) {}\n    setTimeout(() => {\n      try { if (port) port.disconnect(); } catch(e) {}') &&
    sw.includes('Emergency repair complete') &&
    // 2026-08-08: consume chrome.runtime.lastError in onDisconnect (Chrome
    // logs "Unchecked runtime.lastError: Native host has exited." otherwise —
    // EXPECTED during Emergency Repair).
    sw.includes('void chrome.runtime.lastError') &&
    // 2026-08-08 (FEATURES-MV3.md §7-7): NO chrome.action.onClicked in sw.js — the bundle
    // file62_mv3.js is the single handler (trigger if brwrAction.trigActId is
    // assigned, else _sh() → settings = MV2 semantics). An sw.js listener on
    // the same event (browserAction aliased to action) would open the
    // settings page UNCONDITIONALLY on every icon click.
    !sw.includes('chrome.action.onClicked.addListener') &&
    f62.includes('AC-MV3 FIX (2026-08-08)') &&
    f62.includes('if(!e)return') &&
    !f34.includes('_Cr(" OK ","#0F0")') &&
    f34.includes('_Yk.tabs.reload') &&
    f30.includes('location.reload()');
  check('sw.js reconnect-loop stop + single-handler Emergency Repair via bundle _co (2026-08-07)',
    ok, 'uninstallRepair=' + ok);
}

// B26. Install pane must NOT auto-close (2026-08-07): file2.js x() used to
// start the pong ping-loop when _dh (native connected time) was set — on a
// fresh extension install with the native still present the pane closed
// itself ~1s later, before the user could read/download the installer. The
// ping-loop now starts ONLY after the user clicks Install (f() → t()); the
// pane transitions to settings via the 'ac-install-done' event dispatched by
// the shim when the SW reports connected AND natHostInstalled is in storage
// (leftover-native case, safe against the uninstall race — _ei removes the
// flag before the reload).
{
  const f2 = fs.readFileSync(path.join(MV3, 'file2.js'), 'utf8');
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  const ok = f2.includes('addEventListener("ac-install-done"') &&
    !f2.includes('_9j._dh&&setTimeout(()=>{b();t()},600)') &&
    shim.includes("dispatchEvent(new CustomEvent('ac-install-done'))");
  check('install pane does not auto-close; transitions via ac-install-done (2026-08-07)',
    ok, 'paneStays=' + ok);
}

// B27. Fast wheel-spin tab skipping (2026-08-08): switchRight/switchLeft
// resolve the base tab from _Np (the _Mg pos:next/prev filter), and _Np was
// refreshed ONLY by onActivated — asynchronously after the activation lands.
// Fast wheel spins (750 triggers every 30-100ms, user VM 02:12-02:13) could
// hit the STALE _Np → _xy returned the SAME neighbor tab → it was activated
// twice → visible skipped tab steps (the faster the spin, the more skips;
// every 750 DID fire — log shows ACT/OK for each). FIX: _Ph (file8, IN
// bundle) now optimistically sets `_Np=c` BEFORE `tabs.update`. FIX 18
// (2026-08-08): remaining skips came from STALE `_Yp[].active` flags — _Ph
// skips activation when `e.active` is true, but the flag was only refreshed
// by _Fu (window enum), never reset on real switches → wrap transitions
// through a previously-active tab skipped it AND left _Np stale. Now _Ph
// sets `e.active=!0` on activation and onActivated (file62_mv3, IN bundle)
// resets the old activeTab's flag + sets the new one.
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const ok = b.includes('_Np=c,e.active=!0,_Yk.tabs.update(c,{active:!0}') &&
    b.includes('_Yp[c].active=!1') &&
    b.includes('f.active=!0') &&
    b.includes('AC-MV3 FIX (2026-08-08): optimistically set _Np') &&
    b.includes('AC-MV3 FIX (2026-08-08): keep _Yp[].active flags in sync');
  check('file8 _Ph + file62 onActivated: optimistic _Np + active-flag sync (wheel-spin fix, 2026-08-08)',
    ok, 'phNp=' + ok);
}

// B52. file8 _9f/_Rh/_7f toggle actions read the FRESH tab state (2026-08-30,
// user issue: "right-btn => pin tab toggles only every 2-5 clicks").
// ROOT CAUSE: `_9f` (pinTabs) read `_Yp[c].pinned` — the SW tab cache that
// is only refreshed by the async window enum `_Fu`, which _Rf gates behind
// a 1500ms cache (`__acEnumCacheMs`). Clicks closer than ~1.5s after the
// last enum read a STALE pinned state → toggled the tab to the SAME value
// (a no-op) → "every other click does nothing" (verified live: 5 clicks →
// updates true,true,false,false,true — pairs of no-ops; 16 clicks → 32 _w
// lookups but only 3-4 visible toggles). FIX: in toggle mode (mode==_fa)
// read the state via a fresh `chrome.tabs.get` before the update. Same
// staleness applied to `_Rh` (muteTabs, read `_Yp[c].mutedInfo.muted`) and
// `_7f` (highlightTabs, read `_Yp[].highlighted` via `_go`).
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const f8 = fs.readFileSync(path.join(MV3, 'file8.js'), 'utf8');
  const ok =
    f8.includes('_Yk.tabs.get(c,t=>{t?_Yk.tabs.update(c,{[b.propName]:!t[b.propName]},d.onReady()):d.onReady()})') &&
    f8.includes('_Yk.tabs.get(c,t=>{t?_Yk.tabs.update(c,{muted:!(t.mutedInfo&&t.mutedInfo.muted)},d.onReady()):d.onReady()})') &&
    f8.includes('_Yk.tabs.get(g,t=>{let e=t?t.highlighted:_go(c)') &&
    !f8.includes('!_Yp[c][b.propName]') &&
    !f8.includes('!_Yp[c].mutedInfo.muted') &&
    b.includes('_Yk.tabs.get(c,t=>{t?_Yk.tabs.update(c,{[b.propName]:!t[b.propName]}') &&
    b.includes('_Yk.tabs.get(g,t=>{let e=t?t.highlighted:_go(c)');
  check('file8 _9f/_Rh/_7f: toggle reads FRESH tabs.get state (stale-_Yp enum-cache fix, 2026-08-30)',
    ok, 'freshToggle=' + ok);
}

// B28. Logging switches in the UI (2026-08-08): MV2-like silent console was a
// hardcoded flag; now it is three checkboxes in Options → Advanced Options
// (advOpts): "Log service worker" (logSw), "Log page scripts" (logPage),
// "Log settings page" (logSettings). Each runtime (SW / content script /
// settings page) reads its flag from chrome.storage.local advOpts and
// applies it live via storage.onChanged. Default = OFF (MV2-like silence;
// publishing default). console.error is always kept.
// Startup output is BUFFERED until the flag read resolves (no burst when off).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  const ok = f30.includes('_re("logSw",a.logSw,"hard")') &&
    f30.includes('_re("logPage",a.logPage,"hard")') &&
    f30.includes('_re("logSettings",a.logSettings,"hard")') &&
    sw.includes('r.advOpts && r.advOpts.logSw') &&
    sw.includes('__acApplyLogging()') &&
    f42.includes('r.advOpts&&r.advOpts.logPage') &&
    shim.includes('r.advOpts && r.advOpts.logSettings') &&
    shim.includes('AC_LOG_SETTINGS ? __acOrigConsole[m] : function(){}') &&
    // Publishing defaults are OFF (MV2-like silence).
    sw.includes('AC_LOG_SW = false') &&
    f42.includes('AC_LOG_PAGE=false') &&
    shim.includes('AC_LOG_SETTINGS = false') &&
    // Startup-burst buffering (2026-08-08): init logs are captured until the
    // async advOpts read resolves — with a flag off, NOT a single startup
    // line prints (observed: settings applied with a delay).
    sw.includes('__acLogBuf') && sw.includes('__acLogApplied') &&
    shim.includes('__acLogBuf') && shim.includes('__acLogApplied');
  check('logging switches: advOpts checkboxes + storage-driven AC_LOG_* (2026-08-08)', ok,
    'logOpts=' + ok);
}

// B29. Toolbar-button icons at browser start (2026-08-08): two-sided fix.
// (a) AutoControl SW: `_Pk()` (push btnProps — title/icon — to every
// configured toolbar-button extension) now runs on EVERY config-chain
// completion via the configLoaded local handler (MV2 called _Pk in its
// startup init file62.js; the SW chain _lr→_Gf never did → buttons kept
// their default icons until clicked).
// (b) Toolbar-button MV3 extensions: their SW is LAZY and never ran at
// browser start → the old one-shot getTitle check never sent TBBtnInit.
// bgPage.js now registers runtime.onStartup/onInstalled and RETRIES
// TBBtnInit (2s backoff, ~30 attempts) until AutoControl answers (btnProps
// sets __gotProps) or a custom title is already present.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes("typeof _Pk === 'function'") && sw.includes('_Pk();');
  const btnDirs = ['TOOLBAR-BUTTON-MV3', 'TOOLBAR-BUTTON-Duplicate-MV3',
    'TOOLBAR-BUTTON-Mute-MV3', 'TOOLBAR-BUTTON-Pin-MV3', 'TOOLBAR-BUTTON-Unload-MV3'];
  let btnsOk = true, missing = [];
  for (const d of btnDirs) {
    const p = path.join(__dirname, '..', 'Toolbar-buttons', d, 'bgPage.js');
    if (!fs.existsSync(p)) { missing.push(d + ' (no file)'); btnsOk = false; continue; }
    const b = fs.readFileSync(p, 'utf8');
    const f = b.includes('chrome.runtime.onStartup.addListener( requestInit )') &&
      b.includes('chrome.runtime.onInstalled.addListener( requestInit )') &&
      b.includes('setTimeout( tryOnce, 2000 )') &&
      b.includes('__gotProps = true ;') &&
      b.includes("'TBBtnInit'");
    if (!f) { missing.push(d); btnsOk = false; }
  }
  check('toolbar-button icons pushed at config-chain completion + button-side TBBtnInit retry (2026-08-08)',
    ok && btnsOk, 'swPush=' + ok + ' buttons=' + (btnsOk ? 'all 5 OK' : missing.join(',')));
}

// B30. Favicon warmup (2026-08-08): the favicon cache patch (mv3_native_shim)
// pre-fetches only tabs present at init — and if _Yp is not populated yet
// (native handshake still running), that pre-fetch does nothing → the FIRST
// open of a custom tab menu shows EMPTY icons. Fix in sw.js: warm on
// tabs.onCreated + onUpdated(favIconUrl) via the patched _Zs (Google s2
// background fill of _7o), delayed sweeps at SW start (1500/4000/9000ms),
// and a re-sweep after every config-chain completion (configLoaded → fresh
// _Yp from the window enum).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('const __acFavWarm = (tab) =>') &&
    sw.includes('const __acFavSweep = () =>') &&
    sw.includes('chrome.tabs.onCreated.addListener(__acFavWarm)') &&
    sw.includes('changeInfo.favIconUrl') &&
    sw.includes('[1500, 4000, 9000].forEach(ms => setTimeout(__acFavSweep, ms))') &&
    sw.includes('typeof _Yp') &&
    sw.includes('_Zs(tab.favIconUrl)(() => {})') &&
    sw.includes("_Zs('chrome://favicon/' + u)(() => {})") &&
    sw.includes('if (typeof __acFavSweep === \'function\') { try { __acFavSweep(); } catch (e) {} }');
  check('favicon warmup: tab-create/update hooks + startup sweeps + configLoaded re-sweep (2026-08-08)',
    ok, 'favWarm=' + ok);
}

// B31. Telemetry REMOVED (2026-10-11, privacy): the analytics endpoint
// (www.autocontrol.app/appEvent) no longer belongs to the original author, so
// the sender is gone entirely — `_Ot` (file13.js, IN the bundle) is a
// callback-only stub (~30 call sites still call it): no gate, no payload, no
// POST, and a stored or imported `advOpts.telemetry:true` is inert. The
// Advanced Options checkbox is gone from file30.js, and `_Zo` (the dead base)
// is gone from file10.js — the demo player (file36.js, UI-only, NOT in the
// bundle) builds its asset base from the mirror `_Zl`.
{
  const f13 = fs.readFileSync(path.join(MV3, 'file13.js'), 'utf8');
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const f10 = fs.readFileSync(path.join(MV3, 'file10.js'), 'utf8');
  const f36 = fs.readFileSync(path.join(MV3, 'file36.js'), 'utf8');
  const bndl = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const ok = f13.includes('function _Ot(a,b={},c){c&&c()}') &&
    !f13.includes('appEvent') && !f13.includes('__acTel') &&
    !f13.includes('[AC-TEL]') && !f13.includes('_Zo') &&
    !f30.includes('Send anonymous usage data') && !f30.includes('_re("telemetry"') &&
    !f10.includes('_Zo') && !f36.includes('_Zo') &&
    f36.includes('_Zl') && f36.includes('demos/${e}/') &&
    bndl.includes('function _Ot(a,b={},c){c&&c()}') &&
    !bndl.includes('appEvent') && !bndl.includes('__acTel') &&
    !bndl.includes('[AC-TEL]') && !bndl.includes('_Zo');
  check('telemetry removed: _Ot callback-only stub, no appEvent/gate/checkbox, _Zo gone (2026-10-11)',
    ok, 'telRemoved=' + ok);
}

// B33. Type-40 capture watchdog (2026-08-09, staged + definitive recording
// gate): the native's raw-capture mode (type 40, _Qr — combo editor /
// gesture tester / devInput) streams raw type-760 events and SUPPRESSES
// type-750 triggers. A lost/raced OFF leaves the native stuck
// (gestures/hotkeys/RMB dead). STAGES: 0→1 send type-40 false twice (60ms
// apart — event+gesture modes are independent); 1→2 if the flood continues
// ~8s → port drop (fresh Zero+engine — the capture flag lives in the
// engine); 2→3 still flooding → SW reload. Fast page-gone release: the last
// settings page closes while capture armed (tabs.onRemoved + broadcast).
// THE RECORDING GATE (2026-08-09, final): no RATE metric can tell human
// typing from a stuck flood (user VM 14:47: 38 keys / 78 events / 16.3s
// looked dense by every threshold) — so while __acCaptureOn is true (the
// page has a recording armed: editor open) the page-open path NEVER heals
// (the editor's own OFF works now and releases on close). It heals ONLY
// when the page ALREADY sent its OFF (__acCaptureOn === false) yet raw 760s
// still flow = DEFINITELY a stuck native. Type-40 tracking lives in
// postMsg() (single choke point: page proxy, _acNativeSend, bundle _Lk).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('AC_CAPTURE_HEAL_GRACE = 15000') &&
    sw.includes('let __acCaptureStage = 0') &&
    sw.includes('function __acCaptureRelease(reason, stage)') &&
    sw.includes('[AC-CAPTURE]') &&
    sw.includes('postMsg(40, false)') &&
    sw.includes('setTimeout(() => { try { postMsg(40, false); } catch(e) {} }, 60)') &&
    sw.includes('port.disconnect(); } else { scheduleRetry(); }') &&
    sw.includes('chrome.runtime.reload(); } catch(e) {}') &&
    sw.includes('function __acCheckExtPages()') &&
    sw.includes('chrome.tabs.onRemoved.addListener') &&
    // type-40 tracking moved into postMsg() (single choke point)
    sw.includes('__acCaptureOn = !!payload') &&
    sw.includes('if (payload) __acCaptureStage = 0') &&
    // the definitive recording gate: never heal while a recording is armed
    sw.includes('!__acCaptureOn &&') &&
    sw.includes('tabs.length === 0 && __acCaptureOn && __acCaptureStage === 0') &&
    sw.includes('__acRaw760Start = 0;') &&
    // stale-armed release (2026-08-30): an armed capture with no 750 for
    // AC_CAPTURE_STALE_ARMED_MS (5 min — raised from 60s, user D-15: the
    // gesture tester file30 re-arms only on window focus, so a 60s pause
    // released a LIVE test session) is a dead editor/test session (page
    // died/reloaded without OFF) — release it; a live recording re-arms on
    // the next editor action
    sw.includes('AC_CAPTURE_STALE_ARMED_MS = 300000') &&
    sw.includes('__acNoToggle > AC_CAPTURE_STALE_ARMED_MS') &&
    sw.includes('Date.now() - __acCaptureT > AC_CAPTURE_STALE_ARMED_MS') &&
    sw.includes('750 arrived while armed — capture actually released') &&
    sw.includes('setInterval(() => {') &&
    // negative: the SW must never ARM capture on its own
    !sw.includes('postMsg(40, true)') &&
    !sw.includes('postMsg(40, {mouseGest');
  check('capture watchdog: staged heal + page-gone release + recording gate (never heal while armed; heal only when OFF was sent but 760s persist) (2026-08-09)',
    ok, 'captureHeal=' + ok);
}

// B35. postMsg falsy-payload fix (2026-08-09, ROOT CAUSE of both
// stuck-capture incidents): `content: payload || {}` MANGLED `false` into
// `{}` — the type-40 OFF (postMsg(40, false)) reached the native as an EMPTY
// OBJECT, so capture was never disabled (user VM 12:55 & 13:49: raw 760
// floods with ZERO 750s until an SW reload spawned a fresh engine; every UI
// `_0d(!1)` was affected too). Fix: coalesce only null/undefined.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('const content = payload == null ? {} : payload;') &&
    sw.includes('port.postMessage({ type, content });') &&
    !sw.includes('content: payload || {}');
  check('postMsg preserves falsy payloads — type 40 false OFF actually reaches the native (2026-08-09)',
    ok, 'payloadFix=' + ok);
}

// B34. Action-queue watchdog OK-detector (2026-08-09): the watchdog detected
// `[AC-ACT] ... OK` by hooking console.warn, but the async logging patch
// (__acApplyLogging — advOpts storage read, added 2026-08-08) REPLACES
// console.warn after that block → the hook died → __acLastOkTime froze at
// SW start → spurious "Queue stuck! ... last OK <start>ms ago → force-shift"
// dropped LIVE queue items (user VM 2026-08-09 13:48:06, mid wheel-spin:
// "Queue stuck! 1 items, last OK 136965ms ago" — exactly SW start time).
// Fix: hook the bundle's __acLog directly (t === 'OK' is the exact
// completion marker; __acLog is a global function declaration of the
// imported bundle, so the reassignment is seen by all call sites).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('const _origActLog = __acLog') &&
    sw.includes('__acLog = function (t, m)') &&
    sw.includes("if (t === 'OK') __acLastOkTime = Date.now()") &&
    sw.includes('return _origActLog(t, m)') &&
    sw.includes("typeof _2y !== 'undefined' && typeof _6y === 'function' && typeof __acLog === 'function'") &&
    !sw.includes('Hook console.warn to detect [AC-ACT]');
  check('action-queue watchdog: OK-detector hooked via bundle __acLog (survives logging patch) (2026-08-09)',
    ok, 'wdHook=' + ok);
}

// ---------- user config (optional: skip if the .acs file is absent) ----------
if (!fs.existsSync(ACS)) {
  note('config compile skipped', 'missing ' + ACS);
} else {
const acs = JSON.parse(fs.readFileSync(ACS, 'utf8'));
const trigActList = acs.trigActList; // pairs array [id, data]

// ---------- compile ----------
const result = vm.runInContext(`
  (function(){
    const trigActList = ${JSON.stringify(trigActList)};
    const advOpts = ${JSON.stringify(acs.advOpts || {})};
    const mouseGest = ${JSON.stringify(acs.mouseGest || {})};
    const payload = _mh(trigActList, mouseGest, advOpts);
    return payload;
  })()
`, ctx);

// ---------- dump wheel entries (512/1536) ----------
console.log('=== map keys ===');
console.log(Object.keys(result.map).join(', '));
console.log('=== wheel entries: key 512 (wheel down) & 1536 (wheel up) ===');
for (const k of ['22537', '23561']) { // 22025+512, 22025+1536
  if (result.map[k]) {
    console.log('mapKey ' + k + ' → list idx ' + JSON.stringify(result.map[k]));
    for (const idx of result.map[k]) {
      console.log('  [' + idx + '] ' + JSON.stringify(result.list[idx]));
    }
  } else {
    console.log('mapKey ' + k + ' → NOT REGISTERED');
  }
}
console.log('=== all entries with type:14 (mouseOver precond) ===');
result.list.forEach((e, i) => {
  if (e && Array.isArray(e.preconds) && e.preconds.some(p => p && p.type === 14)) {
    console.log('  [' + i + '] ' + JSON.stringify(e));
  }
});
console.log('=== gestures count: ' + (result.gestures || []).length);
} // end optional config compile

// NOTE: the TAB-GATE payload strip (stripTabRegionFromWheelEntries) was
// REMOVED from sw.js on 2026-08-02 — the per-tab workaround is impossible
// (native UIA hit-test broken in Chrome 148+; 485/330 queries unreliable).
// This harness now only verifies that the user's config compiles through the
// real _mh and shows what the native receives for the wheel triggers.

// ---------- global visibility checks (what sw.js can reference) ----------
vm.runInContext(`console.log('globals: _Vy=' + typeof _Vy + ' _Lk=' + typeof _Lk +
  ' _trigActList=' + typeof _trigActList + ' _su=' + typeof _su +
  ' _No=' + typeof _No + ' _g=' + typeof _g + ' _Or=' + typeof _Or +
  ' _cd=' + typeof _cd + ' z=' + typeof z +
  ' _Yh=' + typeof _Yh + ' self._Yh=' + typeof self._Yh +
  ' window._Yh=' + typeof window._Yh + ' self._Vy=' + typeof self._Vy +
  ' selfIsGlobal=' + (self===globalThis) + ' selfIsWindow=' + (self===window) +
  ' _YhKeys=' + Object.keys(globalThis).filter(k=>/_Yh/.test(k)).join(','))`, ctx);

// ---------- XHR shim smoke test (file70 _Su / file77 saveURL need headers) ----------
// The prelude XHR shim now stores the fetch Response and exposes
// getResponseHeader/getAllResponseHeaders/responseURL — file70 _Su() and
// file77 O()/saveURL depend on them ("a.getResponseHeader is not a function"
// was the failure). This mimics the shim in a vm context.
vm.runInContext(`
  (function(){
    globalThis.fetch = (u) => Promise.resolve({
      status: 200, statusText: 'OK', url: u,
      headers: {
        get: n => (n === 'Content-Type' ? 'image/png' : null),
        forEach: cb => cb('image/png', 'Content-Type')
      },
      text: () => Promise.resolve('fake-body')
    });
    const x = new XMLHttpRequest();
    x.open('GET', 'http://x/img.png');
    x.responseType = 'text';
    x.onload = () => {
      console.log('XHR shim OK: status=' + x.status +
        ' body=' + x.response +
        ' ct=' + x.getResponseHeader('Content-Type') +
        ' cd=' + x.getResponseHeader('Content-Disposition') +
        ' url=' + x.responseURL +
        ' all=' + JSON.stringify(x.getAllResponseHeaders()));
    };
    x.onerror = e => console.log('XHR shim ERROR:', e && e.message || e);
    x.send();
  })()
`, ctx);

// ---------- BUNDLE onMessage listeners test (who handles userAPI?) ----------
// file48 registers `_Yk.runtime.onMessage.addListener` INSIDE the bundle —
// in the real SW this is a live listener alongside any sw.js handler.
// Chrome dispatches EVERY message to ALL listeners → userAPI (ACtl.*) was
// handled TWICE: sw.js handler + bundle m() → double _Yh → double W → e.g.
// setClipboard ran F→K twice (2× type 286). This test simulates Chrome
// dispatching to every registered listener and reports how many answered.
vm.runInContext(`
  (function(){
    const msg = {type:"userAPI", props:["sleep"], args:[10], scriptId:"t", targetTabs:null, trigInstId:"i"};
    const sender = { tab: { id: 1 } };
    let answers = 0;
    const results = [];
    onMsgListeners.forEach((fn, idx) => {
      let called = false;
      const cb = (r) => { called = true; answers++; results.push(idx + ':' + JSON.stringify(r && r.result !== undefined ? {result:true} : r)); };
      const ret = fn(msg, sender, cb);
      results.push(idx + ':ret=' + ret + (called ? ' called-sync' : ''));
    });
    setTimeout(() => {
      console.log('userAPI dispatch: ' + answers + ' answered of ' + onMsgListeners.length + ' listeners; details: ' + results.join(' | '));
    }, 100);
  })()
`, ctx);

// ---------- _Yh smoke test (userAPI handler) ----------
// _Yh is a top-level LET (file48) assigned by file77 — a GLOBAL LEXICAL
// binding, NOT a property of self. sw.js must reference it as a free
// variable (`typeof _Yh`), not `self._Yh`. AND it returns a CALLBACK-style
// runner (file67 `_us`), so sw.js must call `_Yh(msg, tab)(onOk, onErr)` —
// exactly like the original page handler in file48. This smoke test mimics
// sw.js's call for an ACtl.* request ("sleep").
vm.runInContext(`
  (function(){
    try{
      _Yh({props:["sleep"],args:[10],scriptId:"t",targetTabs:null,trigInstId:"i"}, {id:1})(
        r => console.log('_Yh smoke OK:', JSON.stringify(r)),
        e => console.log('_Yh smoke ERROR:', e && e.message || e)
      );
    }catch(e){ console.log('_Yh smoke THREW:', e && e.message || e); }
  })()
`, ctx);

// B36. Protected-pages UX (2026-08-09, runScript on chrome:// / Web
// Store): Chrome refuses ALL script injection on chrome://*, the Web Store,
// chrome-extension://, devtools:// and view-source: (platform restriction,
// identical in MV2 — NOT a port regression). RUN SCRIPT / ACtl.* used to
// fail silently or with a raw "Cannot access a chrome:// URL". Fix:
// (a) prelude helpers __acIsProtectedPage/__acProtectedMsg/
// __acNotifyProtected (bundle top-level — visible to the shim AND sw.js);
// (b) executeScript shim pre-checks the tab URL + maps the raw rejection;
// (c) sw.js execUserFunc fails fast on sender.tab.url and maps the catch.
{
  const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const helpers = b.includes('function __acIsProtectedPage') &&
    b.includes('__acProtectedMsg') &&
    b.includes('function __acNotifyProtected') &&
    b.includes('chromewebstore.google.com') &&
    // UNIQUE notification id per call (2026-08-09, user report: the toast
    // did not reappear on every call) — a fixed id silently updates the
    // still-visible toast instead of showing a fresh one. 1.5 s anti-spam
    // only (loops); the old 10 s throttle dropped every second manual run.
    b.includes('"acProtectedPage_" + (++__acProtNotifSeq) + "_" + now') &&
    b.includes('now - __acProtNotifAt < 1500');
  const shim = b.includes('function __acExecScriptFile') &&
    b.includes('__acIsProtectedPage(t.url') &&
    b.includes('cannot access (a )?(chrome|chrome-extension|devtools)') &&
    !b.includes('.catch(() => cb && cb(null));');
  const swA = sw.includes('__acIsProtectedPage(sender && sender.tab && sender.tab.url)') &&
    sw.includes('[AC-MV3] execUserFunc blocked — protected page');
  const swB = sw.includes('__acProtectedMsg') &&
    sw.includes('safeSendRes({ error: __acProtectedMsg })');
  check('protected-pages UX: prelude helpers + shim pre-check + execUserFunc fail-fast/map (runScript chrome://)',
    helpers && shim && swA && swB, 'helpers=' + helpers + ' shim=' + shim + ' swA=' + swA + ' swB=' + swB);
}

// B37. runInFrames subframes (2026-08-10, FEATURES-MV3.md §7-5): execUserFunc used to
// target frameIds:[0] ALWAYS — a subframe's file42 → FN → SW →
// userScripts.execute landed in the TOP frame, so runInFrames funcCode ran
// N times but always with the top frame's location/document (MV2 eval'd it
// locally in each frame). Fix: use sender.frameId (MV3 provides it for
// content-script messages) — subframe calls execute in their own frame,
// plain script runs (frame 0) are unchanged.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes('sender.frameId') &&
    sw.includes('frameIds: [frameId]') &&
    !sw.includes('frameIds: [0]') &&
    !sw.includes('target ONLY the main frame (frameIds:[0])');
  check('runInFrames subframes: execUserFunc targets sender.frameId (FEATURES-MV3.md §7-5)',
    ok, 'frameId=' + ok);
}

// B38. runInFrames cold-start retry (2026-08-10, FEATURES-MV3.md §7-5 follow-up): the
// first userScripts.execute in a fresh (sub)frame costs ~4-5s (Chrome creates
// the USER_SCRIPT world on first use); the SW acks early via its 3s safety
// timeout and the first result can be lost — observed: runInFrames first run
// returned only the top frame's null. file42's FN now re-sends execUserFunc
// ONCE if the SW acked with `timeout` and no acUserApiRes arrived within 6s
// (the world is warm by then → the retry succeeds). Mirrors the n() null-retry.
{
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const ok = f42.includes('if (h && h.timeout)') &&
    f42.includes('[AC-F42] execUserFunc cold-init retry') &&
    f42.includes('id2 = "__acr_"');
  check('runInFrames cold-start: file42 re-sends execUserFunc once on SW timeout (2026-08-10)',
    ok, 'coldRetry=' + ok);
}

// B39. runInFrames multi-frame dedup collision (2026-08-10, FEATURES-MV3.md §7-5
// follow-up): the SAME frmCBId message (carries scriptId → handled by the
// scriptId branch) is delivered to EVERY matching frame; trigInstId came
// from the message AS-IS → all frames sent execUserFunc with the SAME SW
// dedup key → the 2nd+ frames got BLOCK in-flight → {result:undefined} →
// null in the result (user VM: ["https://example.org/", null]). Fix: the
// scriptId branch appends a per-FRAME random to trigInstId when a.frmCBId
// is set (plain RUN SCRIPT unchanged).
{
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const ok = f42.includes('a.frmCBId?"~f"+(Math.random()+"").slice(2)') &&
    f42.includes('per-FRAME random to trigInstId');
  check('runInFrames multi-frame: per-frame trigInstId suffix for frmCBId messages (2026-08-10)',
    ok, 'frameSuffix=' + ok);
}

// B40. file71 popup from the SW — _Fo replaced by the MV3 implementation
// (2026-08-12, FEATURES-MV3.md §7-15): MV2's _Fo (file70, IN bundle) filled
// the popup via chrome.extension.getViews({windowId}) — ABSENT in the MV3
// SW (prelude: () => []) → TypeError → empty window. The shim now
// overwrites window._Fo with __acMv3Popup: windows.create with a ?runId URL
// + the popup page (file71.html + file71_bridge.js) requests its content
// via chrome.runtime.sendMessage({type:"acPopupContent"}) — scripting.
// executeScript CANNOT inject into chrome-extension:// pages (user VM
// 2026-08-12: "Extension manifest must request permission to access this
// host" → empty window flash). Button result: acPopupResult → __acResolvePopup.
{
  const shim = fs.readFileSync(path.join(MV3, 'mv3_native_shim.js'), 'utf8');
  const bridge = fs.readFileSync(path.join(MV3, 'file71_bridge.js'), 'utf8');
  const f71 = fs.readFileSync(path.join(MV3, 'file71.html'), 'utf8');
  const ok = shim.includes('window._Fo = __acMv3Popup') &&
    shim.includes('window.__acResolvePopup = __acResolvePopup') &&
    shim.includes('window.__acPopupGetContent') &&
    shim.includes("?runId=' + runId") &&
    bridge.includes('acPopupContent') &&
    bridge.includes('acPopupResult') &&
    f71.includes('file71_bridge.js') &&
    shim.includes('FEATURES-MV3.md §7-15');
  const runtime = vm.runInContext(`typeof _Fo === 'function' && typeof window._Fo === 'function' &&
    typeof window.__acResolvePopup === 'function' && typeof window.__acPopupGetContent === 'function'`, ctx);
  check('MV3 _Fo: shim popup + content-bridge (acPopupContent/acPopupResult) + file71_bridge.js (2026-08-12)',
    ok && runtime, 'shim=' + ok + ' runtime=' + runtime);
}

// B41. MV3 _Fo popup flow (2026-08-12, FEATURES-MV3.md §7-15): _Fo(opts, html, cb)
// must (a) pre-convert <key>N</key> codes to names via the bundle's _Je
// (MV2 did it in onloaded inside the popup), (b) create the file71.html
// popup window with ?runId, (c) expose the content via __acPopupGetContent
// (what the popup page requests), (d) resolve the callback on acPopupResult
// and close the window. Simulates the Chrome events the stub records.
{
  const winCreated = ctx.__acWinCreated, winRemoved = ctx.__acWinRemoved;
  vm.runInContext(`_Fo({ width: 500, no: false, onloaded: () => {} }, '<key>65</key>hello', r => { window.__resolved = r; })`, ctx);
  const created = winCreated[0] || {};
  const runIdM = /[?&]runId=(\d+)/.exec(created.url || '');
  const winOk = !!(created.url && created.url.indexOf('file71.html') > -1) && !!runIdM && created.type === 'popup';
  const runId = runIdM ? +runIdM[1] : 0;
  const content = vm.runInContext(`window.__acPopupGetContent(${runId})`, ctx);
  const htmlConverted = content && content.html && content.html.indexOf('<key>65</key>') === -1 && content.html.indexOf('</key>') > -1;
  const winId = content && content.winId;
  vm.runInContext(`window.__acResolvePopup(${runId}, true)`, ctx);
  const resolved = ctx.__resolved;
  const resolveOk = resolved && resolved.answer === true && winRemoved.indexOf(winId) > -1;
  check('MV3 _Fo flow: popup window + key-name conversion + content bridge + result (2026-08-12)',
    winOk && htmlConverted && resolveOk && !!winId,
    'win=' + winOk + ' keysConverted=' + htmlConverted + ' resolved=' + (resolved && resolved.answer) + ' winRemoved=' + (winRemoved.indexOf(winId) > -1));
}

// B42. Repair diagnostics survive the SW reload (2026-08-12, FEATURES-MV3.md §7-15):
// MV2 kept showNotif/diagnostics in the background page's real localStorage;
// the MV3 in-memory shim dies with the SW → the fresh SW's file34 branch
// never ran → no REPAIR COMPLETE popup after Emergency Repair. sw.js now
// persists the one-shot flags (__acEmergencyRestartNative reads _j before
// the reload) and the fresh SW shows _Kg/_Ht from storage in
// proceedAfterFileCheck; the popup result arrives via acPopupResult.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const ok = sw.includes("_j('diagnostics')") &&
    sw.includes("_j('showNotif')") &&
    sw.includes('__acRepairDiag') &&
    sw.includes('chrome.storage.local.set({ __acRepairDiag:') &&
    sw.includes('chrome.storage.local.get(["__acRepairDiag"]') &&
    sw.includes('chrome.storage.local.remove("__acRepairDiag")') &&
    sw.includes('_Kg(c.downKeys)') &&
    sw.includes('_Ht(win)') &&
    sw.includes('msg.type === "acPopupResult"') &&
    sw.includes('__acResolvePopup(msg.runId, !!msg.answer)') &&
    sw.includes('msg.type === "acPopupContent"') &&
    sw.includes('__acPopupGetContent(msg.runId)');
  check('repair diagnostics: _j → storage persist (pre-reload) + _Kg/_Ht from storage (fresh SW) (2026-08-12)',
    ok, 'repairDiag=' + ok);
}

// B43. Context menu owned by the SW ONLY (2026-08-12, FEATURES-MV3.md §7-15):
// the settings page / offscreen must NOT run file47 `_nk()` — it calls the
// UNPATCHED chrome.contextMenus.removeAll (wipes the SW's "Emergency repair"
// item) and create() with contexts:["browser_action"] which is INVALID in MV3
// (the SW's create patch maps it to "action"; the page has no patch) → the
// item vanished right after opening the settings page (user 2026-08-12). The
// shim stubs window._nk outside the SW (importScripts check) and the
// Not-leader _if-populate branch no longer calls _nk.
{
  const shim = fs.readFileSync(path.join(MV3, 'mv3_native_shim.js'), 'utf8');
  const ok = shim.includes("if (typeof importScripts !== 'function')") &&
    shim.includes('window._nk = function() {};') &&
    shim.includes('NO _nk() on') &&
    // the Not-leader populate branch must not call _nk anymore
    !/_\u0036s\(\{\}, \(\) => \{\s*if \(typeof _nk === 'function'\)/.test(shim) &&
    !/_\u0036s\(\{\}, \(\) => \{\s*if \(typeof _nk/.test(shim);
  check('page/offscreen _nk neutralized; menu owned by SW (2026-08-12)', ok, 'nkNoop=' + ok);
}

// B44. file46.css help-hint glyph (2026-08-12): `h::before {content:'¿'}` —
// the file carried a single 0xBF byte (Windows-1252 `¿`) with NO @charset →
// Chrome decodes CSS as UTF-8 → invalid byte → U+FFFD replacement char in
// the UI (broken "?" in tgtsFld help hints). Fixed to proper UTF-8 C2 BF.
{
  const p = path.join(MV3, 'file46.css');
  const b = fs.readFileSync(p);
  // Every 0xBF must be the second byte of a C2 BF pair (proper UTF-8 ¿) —
  // a lone 0xBF (Windows-1252 remnant) would decode as U+FFFD.
  let lone = false;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0xBF && !(i > 0 && b[i - 1] === 0xC2)) { lone = true; break; }
  }
  const ok = !lone && !b.toString('utf8').includes('\uFFFD');
  check('file46.css: ¿ stored as valid UTF-8 (no lone 0xBF / no U+FFFD) (2026-08-12)', ok,
    'utf8¿=' + ok);
}

// B45. Offscreen-document log marker (2026-08-12, TODO "offscreen logs"):
// the offscreen has its OWN inspector (chrome://extensions → "Inspect views:
// Offscreen document") — its console output must carry the [AC-OFFSCREEN] prefix
// so it is never confused with the SW console ([AC-MV3]/[AC-SW] lines).
{
  const off = fs.readFileSync(path.join(MV3, 'offscreen.js'), 'utf8');
  const calls = off.match(/console\.(warn|log|error)\(/g) || [];
  // Every console call must start its first argument with the [AC-OFFSCREEN] marker.
  const firstArgs = (off.match(/console\.(?:warn|log|error)\(\s*(['"`])(.*?)\1/gs) || [])
    .map(m => m.replace(/^console\.(?:warn|log|error)\(\s*['"`]/, ''));
  const unprefixed = firstArgs.filter(s => s.indexOf('[AC-OFFSCREEN]') !== 0).length;
  const allMarked = calls.length > 0 && unprefixed === 0 &&
    off.includes('LOG MARKER: all console output from this document uses the `[AC-OFFSCREEN]`');
  check('offscreen.js: all console calls carry the [AC-OFFSCREEN] marker (2026-08-12)', allMarked,
    'calls=' + calls.length + ' unprefixed=' + unprefixed);
}

// B46. runInPageCtx frame routing — BEHAVIOURAL pin (rewritten 2026-12-29).
// HISTORY / WHY REWRITTEN: this check used to be seven string greps ('injectDetails',
// 'frameIds: [frameId]', "' frame=' + frameId", the prelude's buildTarget strings) plus a
// runtime block that only CONSOLE.LOGGED its result and never asserted it. A grep proves a
// line exists, not that it decides anything — measured: with a regression applied that pins
// the handler's frameId to 0 (the exact behaviour Chrome shows on screen) mh_test stayed
// '[PASS] B46', because every grepped string is still in the file.
// The live measurement (Test/cdp_frameid_probe.js + Test/ac_probe_build.js, Chrome Dev
// 162.0.8222.0, logs %TEMP%\opencode\probe_head_child1.log and probe_pre_child1.log, recorded
// in Test/LIVE-BASELINE.md §17) is: a subframe's ACtl.runInPageCtx is served by code injected
// into the TOP frame — the dialog text carries href=…/ac_dialog.html and tag=top, its CDP
// frameId is the top frame's, and the SW logs [AC-MV3-EXEC-MAIN] res=object frame=0 while
// sender.frameId=16 proves Chrome delivered the child frame on the request. The same run on
// 09c7e93 (before the V2–V7 hardening bd2d4fe) is identical, and the three functions that own
// the decision (__acHandleUserApi, __acHandleUserMainWorld, __acInjectCode) are byte-identical
// between those revisions → the behaviour is PRE-EXISTING, not a regression, and the
// FEATURES-MV3.md §7-5 "fixed 2026-08-12" claim described a branch the shipped ACtl path
// never enters (the ACtl API channel carries no frame at all, so the bundle always asks for
// the tab, and the MAIN-world request is issued by the frame-0 dispatcher).
// WHAT THIS PIN DOES INSTEAD: it extracts the SHIPPED functions out of the SHIPPED files
// (sw.js, sw_prelude.js), runs them in-process against stub chrome.userScripts/scripting, and
// asserts the TARGET OBJECT they hand to Chrome. Teeth are proven by
// Test/ac_pin_mutation_test.js cases 'b46-mainworld-ignores-sender-frame' and
// 'b46-api-channel-carries-frame' (each regression must flip exactly one check to [FAIL]).
{
  const swSrc = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const preSrc = fs.readFileSync(path.join(MV3, 'sw_prelude.js'), 'utf8');
  // Balanced-brace extractor: strings and comments are skipped so a brace inside prose or a
  // template cannot cut the extraction short. Compilation is verified before anything runs —
  // half a function would otherwise read as "the routing is broken".
  const extractFn = (src, name, label) => {
    const key = 'function ' + name + '(';
    const i = src.indexOf(key);
    if (i < 0) return { err: 'no "' + key + '" in ' + label };
    const start = src.indexOf('{', i);
    if (start < 0) return { err: 'no body brace after ' + key + ' in ' + label };
    let depth = 0, text = null;
    for (let k = start; k < src.length; k++) {
      const c = src[k], n = src[k + 1];
      if (c === '/' && n === '/') { const e = src.indexOf('\n', k); k = e < 0 ? src.length : e; continue; }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', k + 2); k = e < 0 ? src.length : e + 1; continue; }
      if (c === '"' || c === "'" || c === '`') {
        const q = c; k++;
        while (k < src.length) { if (src[k] === '\\') { k += 2; continue; } if (src[k] === q) break; k++; }
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { text = src.slice(i, k + 1); break; } }
    }
    if (!text) return { err: 'unbalanced braces from ' + key + ' in ' + label };
    try { new vm.Script(text, { filename: label + ':' + name }); }
    catch (e) { return { err: 'extracted ' + name + ' does not compile: ' + (e && e.message || e) }; }
    return { text };
  };
  const need = [];
  const swFns = ['__acUsWrap', '__acHandleUserApi', '__acHandleUserMainWorld']
    .map(n => ({ name: n, r: extractFn(swSrc, n, 'sw.js') }));
  const inj = extractFn(preSrc, '__acInjectCode', 'sw_prelude.js');
  swFns.forEach(f => { if (!f.r.text) need.push(f.name + ': ' + f.r.err); });
  if (!inj.text) need.push('__acInjectCode: ' + inj.err);
  if (need.length) {
    check('runInPageCtx frame routing: shipped functions extractable (B46 behavioural, 2026-12-29)',
      false, need.join('; '));
  } else {
    const injected = [];   // every chrome.userScripts/scripting call, with its target
    const apiReqs = [];    // every request that reached the bundle's ACtl handler (_Yh)
    const apiSends = [];   // what __acHandleUserApi answered
    const sandbox = {
      console: { warn() {}, log() {}, error() {} },
      self: {},
      // The product's 8 s injection-timeout guard must NOT hold the harness process open, and
      // the guard itself is not what this pin measures → record and drop.
      setTimeout: (fn, ms) => { void fn; void ms; return 0; },
      clearTimeout: () => {},
      chrome: {
        userScripts: { execute: (o) => { injected.push({ via: 'userScripts', target: o && o.target, world: o && o.world, codeLen: (o && o.js && String(o.js[0].code) || '').length }); return Promise.resolve([{ result: { ok: 1 } }]); } },
        scripting: { executeScript: (o) => { injected.push({ via: 'scripting', target: o && o.target, world: o && o.world }); return Promise.resolve([{ result: { ok: 1 } }]); } },
        tabs: { sendMessage: (t, m, o, cb) => { injected.push({ via: 'tabs.sendMessage', target: o }); if (cb) cb(); } },
      },
      __acUsFailed: false,
      _rk: 0,
      __acUsExecPending: new Map(),
      // AC-MV3 (2026-12-31): __acHandleUserMainWorld now asks the page-scripting gate
      // (__acJsApiGate, sw.js) at its very top. This pin measures FRAME ROUTING, and the
      // option is OFF by default, so the gate answers "not refused". The gate itself —
      // refusal, deferral, replay — is what B74 runs; stubbing it here keeps the two
      // pins independent (a gate change must not read as broken routing).
      __acJsApiGate: () => false,
      // __acUsWrap's payload encoder is a sw.js helper outside this pin; the envelope is not
      // what is asserted, only the target, so a JSON copy is enough and keeps no secrets.
      __acEncVal: (v) => JSON.parse(JSON.stringify(v === undefined ? null : v)),
    };
    const vctx = vm.createContext(sandbox);
    const prelude = 'var __acUsFailed=false; var _rk=0; var __acCapturedReq=null;' +
      'var _Yh=function(req,tab){__acReqs.push({req:req,tabId:(tab&&tab.id)||null});return function(resp){__acSends.push(resp);};};';
    sandbox.__acReqs = apiReqs;
    sandbox.__acSends = apiSends;
    const body = swFns.map(f => f.r.text).join('\n') + '\n' + inj.text + '\n' +
      'var __acCallMainWorld=function(m,sender){__acHandleUserMainWorld(m,sender,function(){});};' +
      'var __acCallApi=function(m,sender){__acHandleUserApi(m,sender,function(r){__acSends.push(r);});};';
    let boot = null;
    try { vm.runInContext(prelude + body, vctx, { filename: 'B46-extracted' }); }
    catch (e) { boot = 'THREW while defining shipped functions: ' + (e && e.message || e); }
    if (boot) {
      check('runInPageCtx frame routing: shipped functions executable (B46 behavioural, 2026-12-29)',
        false, boot);
    } else {
      try {
        // (1) MAIN-world request from a CHILD sender must aim userScripts at THAT frame.
        vm.runInContext('__acCallMainWorld({__acUs:"mainWorld",code:"1+1",tabId:1,frameId:0},' +
          '{tab:{id:1},frameId:7});', vctx);
        // (2) and the top frame must keep the tab-default target (frameIds and allFrames are
        // mutually exclusive; frameId 0 is falsy, which is exactly why this needs its own case).
        vm.runInContext('__acCallMainWorld({__acUs:"mainWorld",code:"2+2",tabId:1,frameId:7},' +
          '{tab:{id:1},frameId:0});', vctx);
        // (3) the ACtl API channel a child's ACtl.runInPageCtx really uses.
        vm.runInContext('__acCallApi({props:["runInPageCtx",{FUNC:"function(){return 1}"}],' +
          'scriptId:"s1",args:[],targetTabs:null,trigInstId:"t1",tabId:1,reqId:"r1"},' +
          '{tab:{id:1},frameId:7});', vctx);
      } catch (e) {
        check('runInPageCtx frame routing: the shipped handlers run (B46 behavioural, 2026-12-29)',
          false, 'calls THREW: ' + (e && e.message || e));
      }
      const apiText = (swFns.find(f => f.name === '__acHandleUserApi').r.text || '');
      setTimeout(() => {
        const t1 = injected[0] && injected[0].target;
        const t2 = injected[1] && injected[1].target;
        const eq = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; } };
        check('runInPageCtx MAIN-world: a CHILD sender targets that frame (userScripts target {tabId,frameIds:[7]}) — shipped __acHandleUserMainWorld+__acInjectCode run in-process (B46, 2026-12-29)',
          injected.length >= 2 && injected[0].via === 'userScripts' && injected[0].world === 'MAIN' &&
            eq(t1, { tabId: 1, frameIds: [7] }),
          'calls=' + JSON.stringify(injected));
        check('runInPageCtx MAIN-world: the TOP-frame sender keeps the tab-default target ({tabId,allFrames:false}) — B46, 2026-12-29',
          injected.length >= 2 && eq(t2, { tabId: 1, allFrames: false }),
          'calls=' + JSON.stringify(injected));
        const req = apiReqs[0] && apiReqs[0].req;
        const keys = req ? Object.keys(req).sort().join(',') : '';
        check('runInPageCtx ACtl API channel is FRAME-BLIND: __acHandleUserApi builds its request without any frame identity (measured live 2026-12-29: a child request lands in the top frame — LIVE-BASELINE.md §17, FEATURES-MV3.md §7-5; if this goes RED the finding changed, update both)',
          apiReqs.length === 1 && apiReqs[0].tabId === 1 && !!req && req.type === 'userAPI' &&
            req.props && req.props[0] === 'runInPageCtx' && req.frameId === undefined &&
            req.frameIds === undefined && keys === 'args,props,scriptId,targetTabs,trigInstId,type' &&
            !/sender\s*\.\s*frameId|frameId\s*:/.test(apiText),
          'reqs=' + JSON.stringify(apiReqs) + ' requestKeys=' + keys +
            ' handlerMentionsFrameId=' + (/frameId/.test(apiText)));
      }, 90);
    }
  }
}

// B47. Site bridge (webSettgs) for the GitHub Pages mirror (2026-08-29):
// the Import/View/redirSttgs interception on the site pages fires when the
// tab hostname matches the site host. The mirror lives on
// alex-302.github.io → the gate now accepts _9n alongside _mo. The bridge
// script must run in the ISOLATED world — __acInjectCode (userScripts/MAIN)
// has no chrome.runtime, so the original _wj path would throw on
// sendMessage; chrome.scripting.executeScript with world:"ISOLATED" +
// func/args restores MV2 semantics (tabs.executeScript). NOTE: ScriptInjection
// has NO `code` property (that's tabs.executeScript) and NO `runAt` (use
// injectImmediately) — both throw "Unexpected property". _Zr hardened:
// (document.head||document.documentElement) at document_start + try/catch.
// sw.js __acReinjectSiteBridge() re-injects into ALREADY-OPEN tabs at SW
// start (MV2's _zg re-injection) + 2/6/12s later. file48 m() calls
// (window._ja||l)(url) directly (the MV2 l → _0s() → getViews path is
// EMPTY in the SW). sw.js re-implements window._ja with the bundle's
// UI-free pipeline (_1p/_mg fetch, _Qj, _9i, _K dedupe, _4p merge, _bd
// save, _ku rebuild) + MV2-style permission request (notifications/
// downloads/sessions/bookmarks from the imported actions; <all_urls> is
// already granted) — denial skips the import. TEMP file:// bridge
// REMOVED 2026-08-30 (was only for local testing; MV2 never bridged
// file:// — the reinject query now matches the two web hosts only).
{
  const f62 = fs.readFileSync(path.join(MV3, 'file62_mv3.js'), 'utf8');
  const f10 = fs.readFileSync(path.join(MV3, 'file10.js'), 'utf8');
  const f48 = fs.readFileSync(path.join(MV3, 'file48.js'), 'utf8');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const srcOk =
    f10.includes('_9n="alex-302.github.io"') &&
    f62.includes('hostname.in(_mo,_9n)') &&
    f62.includes('"file:"==(new URL(_zh(_Yp[c]))).protocol') &&
    f62.includes('world:"ISOLATED"') &&
    f62.includes('injectImmediately:true') &&
    f62.includes('func:b=>') &&
    f62.includes('args:["2025.4.22"]') &&
    f62.includes('__acBridge') &&
    !f62.includes('code:`(function(){') &&
    !f62.includes('runAt') &&
    f62.includes('_Yk.scripting.executeScript') &&
    f48.includes('(window._ja||l)(a.imprtSttgs)') &&
    sw.includes('__acReinjectSiteBridge') &&
    sw.includes('_Zr(t.id)') &&
    sw.includes('*://alex-302.github.io/*') &&
    sw.includes('*://www.autocontrol.app/*') &&
    // TEMP file:// bridge removed 2026-08-30 — must NOT be in the query
    // or the reinject loop anymore
    !sw.includes("'file://*/*'") &&
    !sw.includes('fileTabs') &&
    !sw.includes('TEMP (2026-08-29)') &&
    sw.includes('window._ja = _cg') &&
    sw.includes('_K(l, merged, true, true)') &&
    sw.includes('_4p(l, merged, false)') &&
    sw.includes('_bd(out') &&
    sw.includes('_ku(() => {}') &&
    sw.includes('chrome.permissions.request') &&
    sw.includes('import skipped') &&
    sw.includes("needPerms.push('notifications')") &&
    sw.includes("chrome.notifications.create('acImportOk'") &&
    sw.includes('Settings imported successfully') &&
    sw.includes('chrome.tabs.create({ url: optsUrl })');
  // NOTE: the bundle as a whole legitimately contains `runAt` (file70 _wj
  // default for the tabs.executeScript shim) — assert only the _Zr
  // injection shape here.
  const bndOk = bundle.includes('_9n="alex-302.github.io"') &&
    bundle.includes('world:"ISOLATED"') &&
    bundle.includes('injectImmediately:true') &&
    bundle.includes('func:b=>') &&
    bundle.includes('(window._ja||l)(a.imprtSttgs)') &&
    bundle.includes('function _K(') && bundle.includes('function _4p(') &&
    bundle.includes('function _9i(') && bundle.includes('function _bd(');
  check('site bridge: mirror host + ISOLATED injectImmediately func + re-inject + SW _ja import + perms + m() direct call (2026-08-29)',
    srcOk && bndOk, 'src=' + srcOk + ' bundle=' + bndOk);
}

// B48. SFE Import (Import all in a View-opened editor tab) (2026-08-30):
// MV2 `_0s("none")` (file67) resolves the settings window via
// chrome.extension.getViews({tabId}) — mv3_shim.js stubbed ANY tabId lookup
// to [] → `a` stayed undefined → `_Xp(a)._Hu.wait()` threw → `_0j()` hung →
// file78 `_uw` never reached `_lj` → the import was a silent no-op. FIX
// (take 2): (a) chrome.extension.getViews DOES exist in MV3 extension pages
// (only the SW lacks it) — mv3_shim now calls the ORIGINAL for {tabId},
// restoring the MV2 semantics (the window that hosts that tab → _lj runs
// in the settings window when it is open); (b) file78 `_lj`/`_uw` write the
// merged result through REAL chrome.storage.local.set(_bj(a),h) instead of
// `_bd` — in the SFE tab `_Yk` is the file-proxy (file91 _Nh override), so
// `_bd` would write into the editor's file model `m` and the real settings
// would never change. The SW picks the write up via storage.onChanged →
// _Gf → native type 60. The [window] fallback remains only when the native
// getViews is unavailable and THIS page is main.html.
{
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  const f78 = fs.readFileSync(path.join(MV3, 'file78.js'), 'utf8');
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const srcOk =
    shim.includes('origGetViews(opts)') &&
    shim.includes('take 2') &&
    shim.includes("location.pathname.endsWith('/main.html')") &&
    shim.includes('return [window];');
  const swOk =
    sw.includes('msg.type === 920 && connected && port && handshakeDone') &&
    sw.includes('sendRes({ ok: true, result: "pong" })');
  const f78Ok =
    f78.includes('AC-MV3 FIX (2026-08-30)') &&
    f78.includes('chrome.storage.local.set(_bj(a),h)') &&
    f78.includes('REAL chrome.storage.local') &&
    f78.includes('Settings imported successfully') &&
    f78.includes('_lj _8f failed') &&
    f78.includes('_lj _ku failed') &&
    f78.includes('let _hsh="#"+_hp(b)') &&
    f78.includes('location.hash!=_hsh') &&
    f78.includes('_ids[_sid]=1;a.sections.push({id:_sid,name:"Imported actions"})') &&
    f78.includes('location.replace(location.pathname+"?_ac="+Date.now()+_hsh)') &&
    f78.includes('$("html").addClass("visible").css("display","block")') &&
    f78.includes('_lj done: hash=') &&
    f78.includes('_gs("dialog")') &&
    f78.includes('w.location&&/[?&]file=/.test(w.location.href') &&
    f78.includes('_Yk.tabs.create({url:_fuh,active:!0},g)') &&
    f78.split('chrome.storage.local.set(_bj(a),h)').length - 1 >= 2;
  check('SFE Import: orig getViews for tabId + _lj/_uw bypass the SFE file-proxy into real storage + fresh-tab #hash fallback + ping fast-path (2026-08-30)',
    srcOk && swOk && f78Ok, 'shim=' + srcOk + ' sw=' + swOk + ' file78=' + f78Ok);
}

// B49. File-open dialog (type 240) must not time out after 5s (2026-08-30):
// mv3_native_shim `_Lk` applies a DEFAULT 5s timeout to EVERY callback call
// (`g || 5000`). The MV2 file-open dialog is MODAL — the user may take
// longer than 5s to pick a file, so the native reply arrives after the
// SW's postWithCb timer fired → shim resolves the callback with `_g`
// ("CB-TIMEOUT") → `_xg` returned "CB-TIMEOUT" as the picked path →
// `?file=CB-TIMEOUT` → `_1()` false → fetch branch → "Unreachable URL"
// toast. FIX (file13 `_xg`): pass an explicit 60s timeout to `_Vy(_e,…)`
// and treat a "CB-TIMEOUT" answer as "no file picked" (return "") so the
// page never navigates to a garbage path. file13 is IN the bundle — rebuilt.
// Same cherry-pick: file62_mv3 onUpdated file:// gate (`&&_id` — no bridge
// injection noise on file:// when "Allow access to file URLs" is OFF).
// The sw.js __acReinjectSiteBridge file:// gate is GONE (TEMP bridge
// removed 2026-08-30 — the reinject query matches web hosts only).
{
  const f13 = fs.readFileSync(path.join(MV3, 'file13.js'), 'utf8');
  const f62 = fs.readFileSync(path.join(MV3, 'file62_mv3.js'), 'utf8');
  const bnd = bundle.includes('saveAs:c},6E4') && bundle.includes('"CB-TIMEOUT"==e?"":e') &&
    bundle.includes('protocol&&_id)&&_Zr(c)');
  const srcOk =
    f13.includes('saveAs:c},6E4') &&
    f13.includes('"CB-TIMEOUT"==e?"":e') &&
    f13.includes('let _xg=') &&
    f62.includes('protocol&&_id)&&_Zr(c)');
  check('file-open dialog: _xg 60s timeout + CB-TIMEOUT returns "" + file62 onUpdated file:// gate (2026-08-30)',
    srcOk && bnd, 'src=' + srcOk + ' bundle=' + bnd);
}

// B50. STRIP_RBTN_BLOCK must NOT kill mouse gestures (2026-08-30): v6
// softened block:true→false on BOTH keys 2 (RMB down) and 1026 (RMB up).
// block on key 2 DOWN is what makes the native INTERCEPT the right button
// and start gesture recognition — with block:false no gesture ever begins
// (user 2026-08-30: a freshly defined simple gesture stopped working
// entirely; config dump showed 2→{type:4,state:true,block:false} after
// stripping).
// The RCM/LCM stick is caused by the swallowed right-button-UP (1026), not
// the DOWN — soften ONLY 1026.
// UPDATE (2026-08-30, issue #1 "right click menu override not working"):
// the strip used to soften EVERY block:true under 1026 — including the
// USER's own right-click override entry (block mode "up" compiles
// 1026→{type:0,block:true,preconds:[actionDone]} — the thing that makes the
// native swallow the RMB release so the context menu stays closed).
// Softening it let the context menu open after every right-click action.
// The strip now softens ONLY the gesture-preset entries — recognizable by
// their mouseGestState precond (type 11) — and preserves the user's
// actionDone-gated block entries (verified live: RMB → no menu + trigger
// fires + LMB works, no PBC stick). Also: visibility safety net in
// mv3_shim (first open right after a reload can stall the boot → page
// stays hidden).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  const srcOk =
    sw.includes('if (keyId !== RCM_UP_KEY) { newMap[k] = payload.map[k]; continue; }') &&
    sw.includes('PRECOND_MOUSE_GEST_STATE') &&
    sw.includes('user block:up entries preserved') &&
    !sw.includes('keyId !== 2 && keyId !== RCM_UP_KEY') &&
    !sw.includes('block entries (key 2/1026)') &&
    shim.includes('Visibility safety net') &&
    shim.includes('!html.classList.contains(\'visible\')');
  // Runtime: compile the issue-#1 RMB trigger (block:2 = block-up) TOGETHER
  // with the rightButton gesture preset via the REAL _mh, then apply the
  // sw.js strip logic and assert: the gesture block on 1026 (mouseGestState
  // precond) is softened, the user's actionDone-gated block:up is PRESERVED,
  // and key 2 keeps its blocks (gesture start intact).
  const rt = vm.runInContext(`(() => {
    // mirror sw.js's .in re-patch (the vm bundle is sloppy too — file67's
    // _Xt boxes primitives → the mouse-button detection (_Ys via
    // a.type.in(_Lo,_mk)) would silently fail and the whole mouse
    // compilation (PBC, block-up entries) would be skipped — exactly the
    // B51 class of bug; the live SW has the patch, so the vm must too).
    try {
      Object.defineProperty(Object.prototype, 'in', {
        writable: true,
        value: function(...a) {
          const t = (this !== null && typeof this === 'object') ? this.valueOf() : this;
          for (const v of [].concat(...a)) if (v === t) return true;
          return false;
        }
      });
    } catch (e) { return { ok: false, detail: { patchErr: String(e) } }; }
    const ta = [
      ['54', {
        actions: [{ sequence: [{ action: 'setVolume', params: { mode: 'toggle', target: ':sys' } }], targets: 'hoveredTabs' }],
        sctnId: '3',
        triggers: [{ combins: [{ block: 2, eventId: 2, wildcard: 2 }] }]
      }]
    ];
    const mouseGest = _0p({ triggers: { preset: 'rightButton' }, timeout: 1.5 });
    const p = _mh(ta, mouseGest, {});
    const dumpAll = {};
    for (const k of Object.keys(p.map)) dumpAll[k] = p.map[k].map(i => p.list[i]);
    const up = (p.map[23051] || []).map(i => p.list[i]);
    const down = (p.map[22027] || []).map(i => p.list[i]);
    const userBlockUp = up.find(e => e.type === 0 && Array.isArray(e.preconds) && e.preconds.some(q => q && q.type === 8));
    const gestBlockUp = up.find(e => e.type === 0 && Array.isArray(e.preconds) && e.preconds.some(q => q && q.type === 11));
    const downBlocks = down.filter(e => e && e.block).length;
    // sw.js strip logic (mirror)
    const strip = (payload) => {
      const RBTN_KEY_OFFSET = 22025, RCM_UP_KEY = 1026, PRECOND_MOUSE_GEST_STATE = 11;
      const newMap = {}, newList = payload.list.slice();
      let softened = 0;
      for (const k of Object.keys(payload.map)) {
        const keyId = Number(k) - RBTN_KEY_OFFSET;
        if (keyId !== RCM_UP_KEY) { newMap[k] = payload.map[k]; continue; }
        const idxs = [];
        for (const idx of payload.map[k]) {
          const entry = newList[idx];
          const isGest = entry && entry.block && Array.isArray(entry.preconds) && entry.preconds.some(q => q && q.type === PRECOND_MOUSE_GEST_STATE);
          if (isGest) { newList[idx] = Object.assign({}, entry, { block: false }); softened++; }
          idxs.push(idx);
        }
        if (idxs.length) newMap[k] = idxs;
      }
      return { payload: softened ? { map: newMap, list: newList } : payload, softened };
    };
    const st = strip(p);
    const upAfter = (st.payload.map[23051] || []).map(i => st.payload.list[i]);
    const userAfter = upAfter.find(e => e.type === 0 && Array.isArray(e.preconds) && e.preconds.some(q => q && q.type === 8));
    const gestAfter = upAfter.find(e => e.type === 0 && Array.isArray(e.preconds) && e.preconds.some(q => q && q.type === 11));
    return {
      ok: !!(userBlockUp && userBlockUp.block === true && gestBlockUp && gestBlockUp.block === true &&
        downBlocks === 3 && st.softened === 1 &&
        userAfter && userAfter.block === true && gestAfter && gestAfter.block === false),
      detail: { downBlocks, userBlockUp: !!userBlockUp, gestBlockUp: !!gestBlockUp, softened: st.softened,
        userAfter: userAfter && userAfter.block, gestAfter: gestAfter && gestAfter.block,
        dump: JSON.stringify(dumpAll) }
    };
  })()`, ctx);
  check('STRIP_RBTN_BLOCK selective: softens ONLY gesture blocks on 1026, preserves user block:up override (issue #1) + visibility safety net (2026-08-30)',
    srcOk && rt.ok, 'src=' + srcOk + ' rt=' + JSON.stringify(rt.detail));
}

// B51. Object.prototype.in polyfill must handle BOTH call forms (2026-08-30):
// the bundle is sloppy (no 'use strict' at the top of the concatenation) →
// file67's `_Xt(this,...a)` boxes primitives → 'x'.in('x') was FALSE →
// sw.js re-patched .in with `a.indexOf(t)` — which BROKE the array idiom
// `x.in([...])` that keep() (file25 config compiler) relies on →
// keep("negate","oper") deleted EVERY property incl. negate:true on
// menuState preconds → every Ctrl+Tab trigger compiled as "menu 7 IS open"
// → openMenu (menu-closed trigger) NEVER fired → the tab-switcher list
// never opened after a reload (user 2026-08-30). The fix keeps file67's
// _Xt semantics (flatten args one level, strict ===) AND unboxes this.
// Source check: sw.js must contain the flattening implementation and NOT
// the indexOf version. Runtime check: patch .in like sw.js does, then
// compile the imported Smart Ctrl+Tab triggers via the REAL _mh and assert
// the menuState preconds carry their negate flags (closed-menu triggers
// negate:true, open-menu triggers plain).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const srcOk =
    sw.includes('for (const v of [].concat(...a)) if (v === t) return true;') &&
    !sw.includes('return a.indexOf(t) !== -1;');
  const rt = vm.runInContext(`(() => {
    // mirror sw.js's .in re-patch (the vm bundle is sloppy too — file67's
    // _Xt boxes primitives → broken the same way as in the SW)
    try {
      Object.defineProperty(Object.prototype, 'in', {
        writable: true,
        value: function(...a) {
          const t = (this !== null && typeof this === 'object') ? this.valueOf() : this;
          for (const v of [].concat(...a)) if (v === t) return true;
          return false;
        }
      });
    } catch (e) { return { err: String(e) }; }
    const scalarOk = 'x'.in('x') === true && 'y'.in('x') === false;
    const arrOk = 'negate'.in(['negate', 'oper']) === true && 'menuId'.in(['negate', 'oper']) === false;
    // the imported Smart Ctrl+Tab openMenu trigger (menuState negate:true)
    const ta = [
      ['116', {
        actions: [{ sequence: [{ action: 'openMenu', params: { menuId: 'menuSpec:7', style: 'dark' } }], targets: 'currentTab' }],
        triggers: [{
          combins: [{ block: 1, eventId: 9, holdPeriod: 400, noAutoRep: true, preconds: [{ keyEvt: 17 }], wildcard: 2 }],
          preconds: { menuState: [{ menuId: 'menuSpec:7', negate: true }] }
        }]
      }],
      ['117', {
        actions: [{ sequence: [{ action: 'moveSelectMark', params: { dir: 1 } }], targets: 'currentTab' }],
        triggers: [{
          combins: [{ block: 1, eventId: 9, holdPeriod: 0, noAutoRep: true, preconds: [{ keyEvt: 17 }], wildcard: 2 }],
          preconds: { menuState: [{ menuId: 'menuSpec:7', negate: false }] }
        }]
      }]
    ];
    const payload = _mh(ta, {}, {});
    // collect every type:13 (menuState) precond across ALL entries of a map key
    const menuPreconds = (key) => {
      const idxs = payload.map[key];
      if (!idxs) return null;
      const out = [];
      for (const i of idxs) {
        const pre = payload.list[i] && payload.list[i].preconds;
        if (!pre) continue;
        for (const p of pre) {
          if (p && p.type === 13 && p.menuNum === 7) out.push(!!p.negate);
        }
      }
      return out;
    };
    const n6145 = menuPreconds('28170');  // Tab held → openMenu (menu NOT open)
    const n9 = menuPreconds('22034');     // key 9: hold-arm (negate) + moveSelectMark (positive)
    return {
      scalarOk, arrOk,
      holdNeg: n6145 && n6145.includes(true) && !n6145.includes(false),
      key9HasNeg: n9 && n9.includes(true),
      key9HasPos: n9 && n9.includes(false)
    };
  })()`, ctx);
  const rtOk = rt && rt.scalarOk && rt.arrOk && rt.holdNeg === true && rt.key9HasNeg === true && rt.key9HasPos === true;
  check('.in polyfill: unboxes + flattens args (keep() preserves menuState negate → Ctrl+Tab smart switching compiles) (2026-08-30)',
    srcOk && rtOk, 'src=' + srcOk + ' rt=' + JSON.stringify(rt));
}

// ---------- A4b. file:// toggle-ON runtime branch (2026-08-10, FEATURES-MV3.md §7-8) ----------
// The main ctx stub returns false (toggle OFF) — deterministic. This second
// context simulates the "Allow access to file URLs" toggle ON: the prelude's
// pass-through calls the REAL (stubbed-true) API → file13 builds the scheme
// gate WITHOUT the file: restriction → file:// tabs ARE targetable by
// runInTab/runInFrames (MV2 parity; before the fix this was NEVER possible).
// Placed at the very end: loading the bundle a second time registers extra
// noop listeners into the shared harness arrays — nothing after this block
// consumes them (the userAPI dispatch test already ran above).
{
  const ctx2 = makeStubCtx();
  ctx2.chrome.extension.isAllowedFileSchemeAccess = cb => cb && cb(true);
  vm.createContext(ctx2);
  try {
    vm.runInContext(bundle, ctx2, { filename: 'sw_core_bundle.js' });
    const res = vm.runInContext(`_As('file:///C:/x')`, ctx2);
    check('_As scheme gate: file:// NOT restricted with toggle ON (stub=true)', res === false,
      'pass-through + real value -> file:// targetable (MV2 parity); got ' + res);
  } catch (e) {
    check('_As scheme gate: file:// NOT restricted with toggle ON (stub=true)', false, 'ctx2 load error: ' + e.message);
  }
}

// ---------- B53. Mouse-over zone gate (2026-09-12) ----------
// The zone selectivity lives in THREE files that are NOT in the bundle, so a
// silent regression in any of them kills mouse-over triggers with no other
// signal. Verified live behaviour this test pins down:
//  (a) sw.js `__AC_ZONE_KNOWN` = exactly the 11 regions the helper can
//      classify, and NO menu-item region (40-51) — the helper cannot see the
//      native menu, so those triggers MUST fall through to the engine's own
//      verdict (`if (!check.length) { doDispatch(); return; }`). Before that
//      pass-through every menu-item trigger was silently skipped.
//  (b) the zone answer is SHARED across the several 750s of ONE physical wheel
//      — one wheel makes the engine emit a 750 per matching trigger and Chrome
//      can scroll the tab strip in between (the burst used to see zone 15 then
//      zone 12 → "wheel over the close button does nothing"). Since 2026-10-25
//      the share is bounded by the REQUEST START time and only a few ms: the
//      old 120 ms time-only TTL also froze the answer across a CURSOR MOVE, so
//      the gate could see the old zone (user report: a wheel action bound to
//      "Browser tab" fired while the cursor was already over the page). The
//      keepalive must never seed that share (`noShare`).
//  (c) the decision is a SET INTERSECTION (the engine evaluated every region
//      independently, so one point matches several zones: the omnibox is
//      inside the toolbar band, the page inside the window).
//  (d) the helper source keeps the rules that took the longest to find: the
//      close/speaker halves of a tab button, the "+" under the tab list and
//      the right-edge rule that makes the "New Chrome available" pill count
//      as the browser-menu button (the kebab IS exposed in the a11y tree as
//      role 57 BUTTONMENU named "Chrome" - the earlier "missing" report was
//      made on an outdated Chrome 150 and could not be re-checked then).
//  (e) the engine patch builder exists and still contains the code-cave
//      trampoline (regions < 60 always match; menu regions 60-71 keep the
//      engine's native classification). Without it the engine DROPS the 750
//      for regions it cannot classify and the gate never sees them.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const TESTDIR = path.join(__dirname, '..', 'Test');
  const helper = fs.readFileSync(path.join(TESTDIR, 'ac_zone_helper.cs'), 'utf8');

  const mKnown = sw.match(/const __AC_ZONE_KNOWN = \[([^\]]*)\]/);
  const known = mKnown ? mKnown[1].split(',').map(s => parseInt(s.trim(), 10)) : [];
  const knownOk = known.length === 11 && [1, 3, 4, 12, 15, 16, 17, 20, 21, 30, 33].every(z => known.indexOf(z) !== -1);
  const noMenuRegions = known.every(z => z < 40);          // 40-51 = menu items
  const passThroughOk = sw.includes('if (!check.length) { doDispatch(); return; }');
  const intersectOk = /check\.some\(z => zs\.indexOf\(z\) !== -1\)|zs\.some\(z => check\.indexOf\(z\) !== -1\)/.test(sw);
  // 2026-10-25: NO time-only TTL cache any more (it froze the answer across a
  // cursor move). Instead: a SHORT burst share bounded by the REQUEST START
  // time (one physical wheel = several 750s), a generation guard so an older
  // promise cannot clear a newer one, and a `noShare` bypass for the keepalive.
  const noTtlCache = !/__AC_ZONE_CACHE_MS|__acZoneCacheZones|__acZoneCacheAt|__acZoneCachePend/.test(sw);
  const burstMs = sw.match(/const __AC_ZONE_BURST_MS = (\d+)/);
  const burstMsOk = !!burstMs && parseInt(burstMs[1], 10) > 0 && parseInt(burstMs[1], 10) <= 50;
  const burstStartOk = /if \(!noShare && __acZoneShared && \(now - __acZoneSharedAt\) <= __AC_ZONE_BURST_MS\)/.test(sw) &&
    /if \(!noShare\) \{ gen = \+\+__acZoneSharedGen; __acZoneSharedAt = now; \}/.test(sw);
  const burstGenOk = /if \(!noShare && gen === __acZoneSharedGen\) \{/.test(sw);
  const noShareSigOk = /function __acZoneAsk\(timeoutMs, noShare\)/.test(sw);
  const keepaliveNoShareOk = /if \(!connected\) return;\s*try \{ __acZoneAsk\(300, true\); \} catch \(e\) \{\}/.test(sw);

  // helper rules (see Docs/TODO-mouseover-zones.md §2d/§2e)
  const hPlus = helper.includes('PAGETABLIST');
  // 2026-09-20 (fifth fix, user report): the right-edge geometry rule must NOT
  // run in Opera/Vivaldi — their menu is on the LEFT (matched by name) and the
  // RIGHTMOST toolbar button there is the extensions-panel toggle (user report:
  // "the zone-30 action fires on the blue extensions-collapse button"). A
  // button named 'Extensions' is never the browser menu either.
  const hRightEdge = /MenuAtRightEdge\(\) && \(roles\[0\] == 43 \|\| roles\[0\] == 57\)/.test(helper) &&
    /browserName\.StartsWith\("opera"\)/.test(helper) &&
    /IndexOf\("extension", StringComparison\.OrdinalIgnoreCase\)/.test(helper) &&
    helper.includes('\\u0440\\u0430\\u0441\\u0448\\u0438\\u0440\\u0435\\u043d') &&
    helper.includes('60');
  const hDpi = helper.includes('SetProcessDPIAware');
  // 2026-09-12 (later): the speaker icon is NOT hit-testable (AOP returns the
  // PAGETAB), so the tab's CHILDREN are scanned for a button rect containing
  // the cursor and the close button is identified as the RIGHTMOST sibling
  // ("left/right half of the tab" used the tab's unreliable a11y rect and
  // reported the speaker icon as the close button — user report). The title
  // area (4) must cover the WHOLE top band (tab strip + toolbar), the
  // browser-UI rules must be gated on "not inside a DOCUMENT" (a page can
  // expose ARIA tablist/input/toolbar roles), zones are only reported for the
  // helper's OWN browser window (the original engine never fired over other
  // applications), and a background heartbeat keeps Chrome's a11y tree awake
  // (it sleeps after ~30 s and then EVERY point reports zone 4).
  const hTabButtons = helper.includes('TabButtonZone') && /hitLeft >= maxLeft/.test(helper);
  // 2026-09-20 (user correction): TITLE AREA (4) = the title bar / tab strip
  // row ONLY, per the action editor's own description ("When the mouse is over
  // the title bar or tab strip"). The toolbar and the omnibox are NOT part of
  // it (the 2026-09-12 "whole top band" reading of the illustration was wrong).
  const hTitleBand = /if \(stripNear \|\| isTabBtn\) zs\[n\+\+\] = Z_TITLE;/.test(helper) &&
    /!inToolbar && roles\[0\] == 16/.test(helper) &&
    !/inToolbar \|\| stripNear \|\| isTabBtn/.test(helper);
  // 2026-09-20 (second fix, user report): Opera's title row is a role-20
  // container ('Top bar container') that holds the tab bar, the TAB-SEARCH
  // BUTTON and the WINDOW CONTROLS — with NO toolbar (22) in its chain (and
  // no 37/60 either for the controls), so without this rule they get no zone
  // at all. The rule must require the container to be a BAND (half the window
  // height) and the point to be inside it.
  const hTopBarRow = /roles\[d\] != 20\) continue;/.test(helper) &&
    /\(rr\.B - rr\.T\) \* 2 < \(wr\.B - wr\.T\)/.test(helper) &&
    /WindowRectAt/.test(helper);
  // 2026-09-20 (third fix, user report): the omnibox GROUPING (20) must sit
  // BETWEEN the element and the toolbar (22) — Opera's toolbar buttons carry
  // the window-contents container ('Browser contents', 20) ABOVE the toolbar
  // ('Navigation', 22), and the old "any 20 above" test made EVERY toolbar
  // button answer the BOOKMARK zone (Snapshot/Translate/Reader/Profile all
  // reported 33). Opera's own bookmark button (the heart) is outside any
  // such group and needs the BY-NAME rule below.
  const hGroupBelowToolbar = /groupDepth < toolbarDepth/.test(helper) &&
    /roles\[d\] == 22 && toolbarDepth < 0/.test(helper);
  // 2026-09-20 (fourth fix, same session): Opera's real bookmark button
  // ('Add to bookmarks' / 'Edit bookmark') is structurally identical to the
  // other toolbar buttons — the group rule misses it, so it is matched BY
  // NAME (the same approach as the menu button; Russian via a unicode
  // escape). Without it the bookmark zone would not work in Opera at all.
  const hBookmarkByName = /bookmarkByName/.test(helper) &&
    /else if \(bookmarkByName && inToolbar\)/.test(helper) &&
    helper.includes('\\u0437\\u0430\\u043a\\u043b\\u0430\\u0434\\u043a');
  const hPageSafe = /bool ui = !inPage/.test(helper);
  const hOwnWindow = helper.includes('browserPid') && helper.includes('IsBrowserName');
  const hHeartbeat = helper.includes('Heartbeat') && helper.includes('CacheStore');
  // 2026-09-20 (eighth fix, "works but sometimes stops"): the ENGINE caches the
  // region verdict (FUN_00415bf0) and only recomputes it when >300 ms passed or
  // the cursor moved >3 px since the last computation — so if the helper's zone
  // TABLE is still stale when the engine reads it, the first wheel notch after
  // a move caches a wrong 0 and the next ones (within 300 ms) reuse it. The
  // write latency used to be ~170 ms (a 120 ms poll + classification); it is
  // now ~0 ms: a settled cursor is classified at once and a CONTINUOUS move is
  // throttled (the classification cost was 22.7% of a core without the
  // throttle, 11.6% with it).
  // 2026-10-25 (user report: a "Browser tab" wheel action fired while the
  // cursor was already over the page): the throttled classification left the
  // table claiming zone 12 for a point the cursor had LEFT, and the engine
  // consumed the wheel. The heartbeat now invalidates the table with a
  // PROVISIONAL write as soon as the cursor is >3 px from the point the table
  // was built for — through a FAST path that reuses the bound engine handle
  // (no process scan), [1] over our own browser / empty elsewhere — and that
  // write must happen even while `servingRequest` is true (a long tab walk
  // must not keep a stale table alive), so it sits BEFORE the
  // `!servingRequest && (settled || movingGate || keepTreeAwake)` gate. The
  // poll dropped to 10 ms.
  const hFastTable = /Thread\.Sleep\(10\)/.test(helper) &&
    /lastPollPt/.test(helper) &&
    /lastClassifyAt/.test(helper) &&
    /settled \|\| movingGate \|\| keepTreeAwake/.test(helper) &&
    !/Thread\.Sleep\(30\)/.test(helper) &&
    !/Thread\.Sleep\(120\)/.test(helper);
  const hFastWrite = /private static bool WriteZoneFlagsFast\(int\[\] zones\)/.test(helper) &&
    /if \(engPid == 0 \|\| engTable == 0\) return false;/.test(helper) &&
    /private static bool EnsureEngHandle\(\)/.test(helper) &&
    /engHandle = OpenProcess\(0x438/.test(helper) &&
    /private static bool WriteTablePage\(IntPtr h, int\[\] zones, string what\)/.test(helper) &&
    /CloseEngHandle\(\)/.test(helper);
  // 2026-10-25 LIVE TEST (third round) - the provisional invalidation must run on
  // its OWN thread: the heartbeat blocks for hundreds of ms inside the MSAA walk
  // and cannot poll for cursor movement (user log: real [12,4,1] at 43.652, the
  // next fast write at 44.372, seven 750s in between). Pins:
  //  (a) ProvisionalWatcher exists and Main starts it as a thread;
  //  (b) it does NO MSAA / classification / tab walk and never looks at
  //      servingRequest;
  //  (c) it writes the provisional set through WriteZoneFlagsFast, with the
  //      cachePt re-read under engLock;
  //  (d) Heartbeat no longer writes a provisional table (the watcher owns it).
  const hWatcherExists = /private static void ProvisionalWatcher\(\)/.test(helper) &&
    /new System\.Threading\.Thread\(ProvisionalWatcher\)/.test(helper) &&
    /pw\.Start\(\)/.test(helper);
  const hWatcherNoMsaa = (() => {
    const i0 = helper.indexOf('private static void ProvisionalWatcher()');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    return !/ZonesForPoint\(|AccessibleObjectFromPoint\(|TabUnderCursorJson\(|ClassifyAndCache\(|servingRequest|CacheStore\(/.test(fn);
  })();
  const hWatcherWrites = (() => {
    const i0 = helper.indexOf('private static void ProvisionalWatcher()');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const iRead = fn.indexOf('lock (zoneLock) { built2 = cachePt; builtOk2 = cacheOk; builtHasTab2 = cacheHasTab; }');
    const iWrite = fn.indexOf('WriteZoneFlagsFast(prov)');
    return /int\[\] prov = ProvisionalZones\(pt\);/.test(fn) &&
      /StaleFor\(built2, pt, builtHasTab2\)/.test(fn) && /MovedFrom\(provPt, pt, 3\)/.test(fn) &&
      iRead > 0 && iWrite > iRead;
  })();
  const hHeartbeatNoProv = (() => {
    const i0 = helper.indexOf('private static void Heartbeat()');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    return !/WriteZoneFlagsFast/.test(fn) && !/ProvisionalZones/.test(fn) && /ClassifyAndCache\(pt\)/.test(fn);
  })();
  // 2026-10-25 LIVE TEST (fourth round) - the invalidation is ZONE-AWARE. A
  // TAB-related classification (12/15/17) must survive a HORIZONTAL move along
  // the strip: the 3 px rule cleared the table to [1] and the next notch missed
  // zone 12 ("tab switching with the wheel sometimes does not fire"), while a
  // move to the page (~100 px in Y) still has to invalidate. Pins:
  //  (a) cacheHasTab is set from zones 12/15/17 by the REAL classification
  //      (CacheStore), and a provisional write never touches it;
  //  (b) StaleFor uses the Y-only 24 px rule when the flag is set, MovedFrom
  //      otherwise;
  //  (c) the watcher and both write paths use StaleFor (not MovedFrom).
  const hCacheHasTab = (() => {
    const i0 = helper.indexOf('private static bool HasTabZone(int[] z)');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const tab = helper.slice(i0, i1);
    return /private static bool cacheHasTab = false;/.test(helper) &&
      /Array\.IndexOf\(z, Z_TAB\) >= 0/.test(tab) &&
      /Array\.IndexOf\(z, Z_CLOSE\) >= 0/.test(tab) &&
      /Array\.IndexOf\(z, Z_SPEAKER\) >= 0/.test(tab) &&
      /cacheHasTab = hasTab;/.test(helper) &&
      /CacheStore\(pt, JsonOfZones\(z\), hasTab\);/.test(helper) &&
      /CacheStore\(pt, JsonOfZones\(zones\), HasTabZone\(zones\)\);/.test(helper);
  })();
  const hTabStripStale = (() => {
    const i0 = helper.indexOf('private static bool StaleFor(');
    const j0 = helper.indexOf('private static void ProvisionalWatcher()');
    if (i0 < 0 || j0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    const j1 = helper.indexOf('\n  }\n', j0);
    if (i1 < 0 || j1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const watcher = helper.slice(j0, j1);
    const fast = helper.slice(helper.indexOf('private static bool TryFastRealWriteLocked('));
    const pub = helper.slice(helper.indexOf('private static bool PublishBindLocked('));
    return /private const int TAB_STRIP_Y_PX = 24;/.test(helper) &&
      /Math\.Abs\(now\.Y - sampled\.Y\) > TAB_STRIP_Y_PX/.test(fn) &&
      /MovedFrom\(sampled, now, 3\)/.test(fn) &&
      /StaleFor\(builtPt, pt, builtHasTab\)/.test(watcher) &&
      /StaleFor\(built2, pt, builtHasTab2\)/.test(watcher) &&
      /StaleFor\(expected, now, HasTabZone\(zones\)\)/.test(fast) &&
      /StaleFor\(expected, now, HasTabZone\(zones\)\)/.test(pub) &&
      !/MovedFrom\(builtPt, pt, 3\)/.test(watcher);
  })();
  // 2026-10-25 REVIEW - the provisional write must be SERIALISED with a real
  // classification. Without the lock this interleaving shipped: the heartbeat
  // reads the OLD cachePt, the request path writes the REAL set + resets provOk
  // + stores the new cachePt, and THEN the heartbeat writes its provisional [1]
  // over the real set - its `stale` check then sees the fresh cachePt, skips the
  // classification and zone triggers over the current point are dead until the
  // next move / the 1.2 s tree refresh. Pins:
  //  (a) the REAL table write + `provOk = false` + CacheStore form ONE engLock
  //      section (PublishReal -> CommitClassificationLocked), and no zoneLock is
  //      taken before that section;
  //  (b) Heartbeat: the provisional block re-reads cachePt/cacheOk INSIDE
  //      `lock (engLock)` and writes after that read.
  const hPublishSection = (() => {
    const i0 = helper.indexOf('private static bool PublishReal(');
    const j0 = helper.indexOf('private static bool SlowRealWrite(');
    const k0 = helper.indexOf('private static void CommitClassificationLocked(');
    if (i0 < 0 || j0 < 0 || k0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    const j1 = helper.indexOf('\n  }\n', j0);
    const k1 = helper.indexOf('\n  }\n', k0);
    if (i1 < 0 || j1 < 0 || k1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const slowFn = helper.slice(j0, j1);
    const commit = helper.slice(k0, k1);
    const iFast = fn.indexOf('lock (engLock) {');
    if (iFast < 0) return false;
    const fast = fn.slice(iFast);
    // slow path: discovery + publish under bindLock, publish + commit in ONE
    // engLock section
    const iBindLock = slowFn.indexOf('lock (bindLock) {');
    const iSlowLock = slowFn.indexOf('lock (engLock) {');
    const iPublish = slowFn.indexOf('PublishBindLocked(');
    const iCommit = slowFn.indexOf('CommitClassificationLocked(pt, zones)');
    return /TryFastRealWriteLocked\(/.test(fast) && /CommitClassificationLocked\(pt, zones\)/.test(fast) &&
      iBindLock > 0 && iSlowLock > iBindLock && iPublish > iSlowLock && iCommit > iPublish &&
      /provOk = false;/.test(commit) && /CacheStore\(pt, JsonOfZones\(zones\), HasTabZone\(zones\)\)/.test(commit);
  })();
  // 2026-10-25 LIVE TEST - a classification that outlived the point it was
  // sampled at must be DISCARDED. The user log showed a real `[12,4,1]` write
  // landing AFTER the provisional `[1]` (42.007 / 42.024), so the engine fired
  // the scoped "Browser tab" combo while the cursor was over the page. Pins:
  //  (a) ClassifyAndCache re-samples the cursor after the MSAA walk, and both
  //      write paths (fast + publish) re-sample again INSIDE engLock;
  //  (b) the stale branch publishes a provisional table for the CURRENT point
  //      and does NOT CacheStore for the stale point;
  //  (c) GetZoneJson answers from the RETURNED set (cacheBody still belongs to
  //      the older point), while the CacheFresh fast path keeps cacheBody;
  //  (d) the publish re-samples the cursor immediately before WriteTablePage
  //      and skips the write;
  //  (e) the steady-state real write does not run the process/module scan.
  const hStaleResample = (() => {
    const i0 = helper.indexOf('private static int[] ClassifyAndCache(POINT pt)');
    const j0 = helper.indexOf('private static bool TryFastRealWriteLocked(');
    const k0 = helper.indexOf('private static bool PublishBindLocked(');
    if (i0 < 0 || j0 < 0 || k0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    const j1 = helper.indexOf('\n  }\n', j0);
    const k1 = helper.indexOf('\n  }\n', k0);
    if (i1 < 0 || j1 < 0 || k1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const iWalk = fn.indexOf('ZonesForPoint(pt)');
    const iOuter = fn.indexOf('GetCursorPos(out now) && StaleFor(pt, now, hasTab)');
    const iPublish = fn.indexOf('PublishReal(');
    const inner = /StaleFor\(expected, now, HasTabZone\(zones\)\)/;
    return iWalk > 0 && iOuter > iWalk && iPublish > iOuter &&
      inner.test(helper.slice(j0, j1)) && inner.test(helper.slice(k0, k1));
  })();
  const hStalePath = (() => {
    const i0 = helper.indexOf('private static int[] ClassifyAndCache(POINT pt)');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const iStale = fn.indexOf('if (stale) {');
    const iRet = iStale < 0 ? -1 : fn.indexOf('return PublishProvisional(cur);', iStale);
    if (iStale < 0 || iRet < 0) return false;
    const branch = fn.slice(iStale, iRet);
    return !/CacheStore/.test(branch) && /classify stale: sampled=/.test(branch);
  })();
  const hGetZoneJson = (() => {
    const i0 = helper.indexOf('private static string GetZoneJson(POINT? at)');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    return /return JsonOfZones\(ClassifyAndCache\(pt\)\);/.test(fn) &&
      /if \(CacheFresh\(pt\)\) \{ lock \(zoneLock\) \{ return cacheBody; \} \}/.test(fn) &&
      !/ClassifyAndCache\(pt\);\s*lock \(zoneLock\) \{ return cacheBody; \}/.test(fn);
  })();
  const hWritePreCheck = (() => {
    const i0 = helper.indexOf('private static bool PublishBindLocked(');
    if (i0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    if (i1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const iCheck = fn.indexOf('haveExpected && GetCursorPos(out now) && StaleFor(expected, now, HasTabZone(zones))');
    const iWrite = fn.indexOf('WriteTablePage(engHandle, zones, "table write")');
    return iCheck > 0 && iWrite > iCheck && /stale = true;/.test(fn) &&
      /table write skipped: sampled=/.test(fn);
  })();
  const hFastReal = /REBIND_MS = 1000/.test(helper) &&
    /\(Environment\.TickCount - lastBindAt\) >= REBIND_MS/.test(helper) &&
    /private static bool TryFastRealWriteLocked\(int\[\] zones, bool haveExpected, POINT expected, ref bool stale\)/.test(helper) &&
    /if \(EnsureEngHandle\(\)\) \{[\s\S]{0,260}WriteTablePage\(engHandle, zones, "table write"\)[\s\S]{0,400}?CloseEngHandle\(\);\n    \}/.test(helper) &&
    /WriteTablePage\(engHandle, zones, "table write \(fast\)"\)/.test(helper);
  // 2026-10-25 REVIEW: `lastBindAt` may be moved ONLY by a successful SLOW
  // bind/refresh. Resetting it in the fast branch made
  // `(TickCount - lastBindAt) < REBIND_MS` always true, so the periodic re-bind
  // never ran - a cached handle could keep writing into an OLD engine process
  // while a new engine instance is the one the browser actually uses.
  const hRebindWindow = (() => {
    const i0 = helper.indexOf('private static bool TryFastRealWriteLocked(');
    const j0 = helper.indexOf('private static bool PublishBindLocked(');
    if (i0 < 0 || j0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    const j1 = helper.indexOf('\n  }\n', j0);
    if (i1 < 0 || j1 < 0) return false;
    const fast = helper.slice(i0, i1);
    const pub = helper.slice(j0, j1);
    const iAssign = pub.indexOf('lastBindAt = Environment.TickCount;');
    return !/lastBindAt\s*=/.test(fast) && iAssign > 0 &&
      /return true;/.test(pub.slice(iAssign, iAssign + 80));
  })();
  // 2026-10-25 LIVE TEST (second round) - the slow DISCOVERY must NOT hold
  // engLock: FindEnginePids / EngineIsMine / ModuleBaseOf / the cave claim took
  // ~928 ms under load and blocked the heartbeat's provisional invalidation for
  // that long (user log: real [12,4,1] at 42.343, provisional [1] at 43.271).
  // Pins: the discovery takes engLock ONCE, for the short read BEFORE the scans;
  // it is serialised by bindLock; and the publish that installs the binding runs
  // under engLock (see hPublishSection).
  const hDiscoveryUnlocked = (() => {
    const i0 = helper.indexOf('private static EngineBind DiscoverBindLocked()');
    const j0 = helper.indexOf('private static bool SlowRealWrite(');
    if (i0 < 0 || j0 < 0) return false;
    const i1 = helper.indexOf('\n  }\n', i0);
    const j1 = helper.indexOf('\n  }\n', j0);
    if (i1 < 0 || j1 < 0) return false;
    const fn = helper.slice(i0, i1);
    const slowFn = helper.slice(j0, j1);
    const iEng = fn.indexOf('lock (engLock) {');
    const iFind = fn.indexOf('FindEnginePids()');
    const iMine = fn.indexOf('EngineIsMine(');
    const iMod = fn.indexOf('ModuleBaseOf(pid)');
    const iAlloc = fn.indexOf('VirtualAllocEx(');
    const nEng = (fn.match(/lock \(engLock\)/g) || []).length;
    // discovery: ONE engLock, the short read BEFORE the scans, and no bindLock
    // (the caller holds it); the slow write holds bindLock across discovery +
    // publish so two discoveries cannot claim the cave for different pages.
    const iBindLock = slowFn.indexOf('lock (bindLock) {');
    const iDisc = slowFn.indexOf('DiscoverBindLocked(');
    const iPub = slowFn.indexOf('PublishBindLocked(');
    return nEng === 1 && iEng > 0 && iFind > iEng && iMine > iFind && iMod > iMine && iAlloc > iMod &&
      !/lock \(bindLock\)/.test(fn) &&
      iBindLock > 0 && iDisc > iBindLock && iPub > iDisc;
  })();
  // the tab-zone rule must require a PAGETAB (37) and exclude the tab's own
  // BUTTONS (a 43-button under a PAGETAB is not "the tab"). The engine's own
  // region-12 check (FUN_00415570) matched ONLY a PAGETAB or an element whose
  // direct parent is a PAGETAB — so the EMPTY strip area (60 alone) must NOT
  // answer 12 (user report 2026-09-20: the empty strip right of the "+"
  // answered "Browser tab"); the old "60 at d0/d1 -> 12" clause is gone.
  const hSpeakerNoTab = /tbZone == 0 && tabDepth >= 0 && roles\[0\] != 43/.test(helper) &&
    !/roles\[0\] == 60 \|\| roles\[1\] == 60/.test(helper);
  // 2026-09-20 (sixth fix, Opera e2e): Opera/Vivaldi expose a tab's close
  // button as a plain PANE (role 16) in the RIGHT part of the tab - the
  // 43-based TabButtonZone finds nothing there, so the zone-15 trigger never
  // fired in those forks. The PANE rule must require the square shape AND the
  // right-half position (Chrome's favicon PANE is square but on the LEFT).
  const hPaneClose = /IsPaneCloseButton/.test(helper) &&
    /roles\[0\] == 16 && roles\[1\] == 37 &&/.test(helper) &&
    /Math\.Abs\(w - h\) > 12/.test(helper) &&
    /tabW \* 6 \/ 10/.test(helper);
  // 2026-09-20 (seventh fix): a browser UI POPUP (the Opera main menu is a
  // layered WS_POPUP + WS_EX_TOOLWINDOW window covering the tab strip) must
  // NOT be classified as browser chrome — while it was open the tab-strip
  // points answered "title area" (4) and a zone-15 trigger was skipped with a
  // confusing [4,1] in the log. Only the browser-window zone (1) stays.
  const hPopupGate = /OverBrowserPopup/.test(helper) &&
    /WS_POPUP/.test(helper) &&
    /WS_EX_TOOLWINDOW/.test(helper) &&
    /GetWindowLong\(root, -16/.test(helper) &&
    /if \(OverBrowserPopup\(pt\)\)/.test(helper);

  const patchFile = path.join(__dirname, '..', 'AutoControl_native', 'patches', 'patch_zones_v19.js');
  const patchExists = fs.existsSync(patchFile);
  const patchSrc = patchExists ? fs.readFileSync(patchFile, 'utf8') : '';
  // v19 (2026-09-12, deployed): the always-match cave of v18 also broke page
  // scrolling (the mouseOver matcher's return value IS the input-consumption
  // decision), so the engine now reads `table[region]` out of a page the zone
  // helper writes: alive flag + 64 dwords. Regions >= 0x28 keep the engine's
  // own logic (menu items 60-71). Layout pinned here because an off-by-one in
  // the cave prefix is silent: the first build wrote the `ret` one byte early,
  // which clobbered the table address (0xC3950010) and skipped the read —
  // zones looked dead while everything else seemed fine.
  const ORIG_OFF = /const ORIG_BLOCK = 0x1[cC];/.test(patchSrc);
  const caveSig = /83 fa 28/i.test(patchSrc) && /0x4156f0/i.test(patchSrc) && /0x4156f5/i.test(patchSrc);
  const helperTable = helper.includes('WriteZoneTable') && helper.includes('ORIG_BLOCK = 0x1C') &&
    helper.includes('npre[21] = 0xC3') && helper.includes('npre[23] = 1') && helper.includes('npre[27] = 0xC3') &&
    /CAVE_RVA = 0x7F7A3/.test(helper);
  // The helper must ALWAYS allocate its own page and claim the cave: an older
  // build reused whatever address it found in the cave and wrote its table
  // into a page it did not own (the engine then read stale memory).
  const helperClaims = helper.includes('VirtualAllocEx') && helper.includes('cave written');
  // The SW keepalive that starts the helper at SW boot: without it the helper
  // only ran after the first 750 — and since the engine drops the 750s it
  // cannot classify, that first 750 never came (chicken-and-egg).
  // 2026-10-11: the interval now carries a `!connected` guard + an explanatory
  // comment (no helper connects while the main native is down), so the gap
  // between `setInterval(() => {` and the ask grew — keep the window generous
  // and pin the guard itself as well.
  const keepaliveOk = /setInterval\(\(\) => \{[\s\S]{0,700}__acZoneAsk\(300, true\)/.test(sw) &&
    keepaliveNoShareOk;

  const bad = [];
  if (!knownOk) bad.push('known=' + JSON.stringify(known));
  if (!noMenuRegions) bad.push('menu region in known set');
  if (!passThroughOk) bad.push('no menu pass-through');
  if (!intersectOk) bad.push('no set intersection');
  if (!noTtlCache) bad.push('a time-only zone cache is back (__AC_ZONE_CACHE_MS/__acZoneCacheZones)');
  if (!burstMsOk) bad.push('burstMs=' + (burstMs && burstMs[1]));
  if (!burstStartOk) bad.push('sw.js burst share is not bounded by the request START time');
  if (!burstGenOk) bad.push('sw.js burst share has no generation guard (an older .then could clear a newer promise)');
  if (!noShareSigOk) bad.push('sw.js __acZoneAsk lost its noShare argument');
  if (!keepaliveNoShareOk) bad.push('sw.js keepalive does not bypass the burst share (noShare)');
  if (!hPlus) bad.push('helper: + rule');
  if (!hRightEdge) bad.push('helper: right-edge (menu pill) rule — Chromium only + never the Extensions button');
  if (!hDpi) bad.push('helper: DPI awareness');
  if (!hTabButtons) bad.push('helper: tab-button (speaker/close) rule');
  if (!hTitleBand) bad.push('helper: title-area = tab strip only (not the toolbar)');
  if (!hTopBarRow) bad.push('helper: Opera title row (20-band without toolbar)');
  if (!hGroupBelowToolbar) bad.push('helper: omnibox group must sit below the toolbar (33 rule)');
  if (!hBookmarkByName) bad.push('helper: Opera bookmark button by name (33 fallback)');
  if (!hPageSafe) bad.push('helper: page-safety gate');
  if (!hOwnWindow) bad.push('helper: own-browser gate');
  if (!hHeartbeat) bad.push('helper: a11y heartbeat');
  if (!hFastTable) bad.push('helper: fast zone-table write (10 ms poll + settle detection)');
  if (!hFastWrite) bad.push('helper: fast table writer (cached engine handle, no process scan)');
  if (!hWatcherExists) bad.push('helper: the provisional watcher thread is missing / not started in Main');
  if (!hWatcherNoMsaa) bad.push('helper: the provisional watcher does MSAA / classification / a tab walk / waits for servingRequest');
  if (!hWatcherWrites) bad.push('helper: the provisional watcher does not write the provisional set (with cachePt re-read under engLock)');
  if (!hHeartbeatNoProv) bad.push('helper: Heartbeat still writes provisional tables (the watcher must own the invalidation)');
  if (!hCacheHasTab) bad.push('helper: no cacheHasTab flag set from zones 12/15/17 by the real classification');
  if (!hTabStripStale) bad.push('helper: the stale/invalidation rule is not zone-aware (tab strip allows horizontal movement, 24 px in Y)');
  if (!hPublishSection) bad.push('helper: PublishReal does not keep the real table write + provOk reset + cache store in one engLock section (or publishes outside it)');
  if (!hStaleResample) bad.push('helper: a classification is not discarded when the cursor left the sampled point (re-sample after the walk + inside engLock)');
  if (!hStalePath) bad.push('helper: the stale path does not publish a provisional set / caches the stale point');
  if (!hGetZoneJson) bad.push('helper: GetZoneJson still answers from cacheBody instead of the classification result');
  if (!hWritePreCheck) bad.push('helper: the slow table write has no pre-WriteMem cursor check');
  if (!hFastReal) bad.push('helper: the steady-state real write still runs the slow process scan');
  if (!hRebindWindow) bad.push('helper: the fast branch moves lastBindAt (the periodic re-bind never runs) or the slow path does not');
  if (!hDiscoveryUnlocked) bad.push('helper: the slow discovery holds engLock across the process/module scan');
  if (!hSpeakerNoTab) bad.push('helper: speaker excludes zone 12');
  if (!hPaneClose) bad.push('helper: Opera/Vivaldi tab close button (square PANE, right part)');
  if (!hPopupGate) bad.push('helper: browser popup gate (menu/dropdown is not browser chrome)');
  if (!ORIG_OFF) bad.push('v19: ORIG_BLOCK (must be 0x1C)');
  if (!caveSig) bad.push('v19 patch builder (cave trampoline)');
  // 2026-09-20: native type 485 (the tab under the mouse) lost its tab
  // identity on Chrome 148+ ({hWnd,x,y} only), so _ys() resolved nothing and
  // every "hoveredTabs" action fell back to the ACTIVE tab (benchmark: 12
  // wheels over 4 tabs -> 12 reloads of one tab). The SW answers 485 from the
  // zone helper and refreshes the bundle's hovered-tab cache (_kg) before
  // every dispatch - the cache otherwise survives until the tab list changes
  // ("it sticks on the tab where I scrolled").
  const hoveredFix = /__acVyWrapped/.test(sw) && /a !== 485/.test(sw) &&
    /__acZoneTabAsk/.test(sw) && /__acSetHoveredTab/.test(sw) &&
    /_kg = t \? \[t\.id\] : null/.test(sw) &&
    // 2026-09-21: the resolution point itself is wrapped — `_ys()` returns the
    // bundle's own `_kg`, which is only dropped on a tab-list change, so a fast
    // cursor move made the PREVIOUS tab reload (and when _wd() did clear it
    // mid-action, _ys() returned [] and the action fell back to the ACTIVE tab).
    /__acYsWrapped/.test(sw) && /_ys = function/.test(sw) &&
    // 2026-10-04: the tab answer may take ~200-300 ms (a fresh MSAA walk), and the
    // old 300 ms wait expired in the same millisecond the helper answered - the
    // action then fell back to the ACTIVE tab ("reloads the active tab" on a
    // burst of wheels). 900 ms leaves room for a queued walk.
    /__acZoneTabAsk\(900\)/.test(sw) &&
    // 2026-10-05: the refresh is CONDITIONAL — only the triggers whose actions can
    // ask for the tab under the cursor pay for the accessibility walk; paying it
    // for "switch to the next tab" made a wheel over the tab strip feel delayed.
    /__acHoverNeeded/.test(sw) && /needHover \? __acSetHoveredTab\(\) : Promise\.resolve\(\)/.test(sw) &&
    /doDispatch = \(\) => \(needHover/.test(sw);
  const helperTabInfo = /TabIndexOf/.test(helper) && /TabUnderCursorJson/.test(helper) &&
    /wantsTab/.test(helper) && /\\"tab\\":1/.test(helper) &&
    // 2026-10-04 (Chrome 148): the tab index came out 0 for EVERY tab because the
    // strip was located as "the first role-60 ancestor" and ITS direct children
    // counted - in 148 the tabs sit one level deeper (PAGETABLIST -> PANE ->
    // PAGETAB), so the count found no tabs. The strip is now the level where the
    // tabs really ARE siblings (>= 2 PAGETAB children), counted in ONE pass, and
    // the heartbeat pauses while a request is served (two MSAA walks competing
    // made the answer arrive after the SW's timeout -> the ACTIVE tab was reloaded).
    /n37 >= 2/.test(helper) && /servingRequest/.test(helper);
  if (!hoveredFix) bad.push('sw.js native-485 answer + hovered-tab cache refresh');
  if (!helperTabInfo) bad.push('helper tab-under-cursor (tab:1)');
  if (!helperTable) bad.push('v19 helper table writer layout');
  if (!helperClaims) bad.push('helper claims the cave page');
  if (!keepaliveOk) bad.push('sw.js zone keepalive');
  check('zone gate: 11 known regions (no menu), menu pass-through, set intersection, 15ms burst share (start-time bounded, keepalive noShare), helper rules (band/speaker/own-window/heartbeat/provisional invalidation + stale discard/table cave), v19 patch + keepalive (2026-09-12, burst + stale 2026-10-25)',
    bad.length === 0, bad.length ? 'missing: ' + bad.join('; ') : 'all ok');

  // B53b. The patch builder must actually RUN and be deterministic, and its
  // `v16` flag must be parsed as a FLAG, not as an input path (regression
  // 2026-09-13: `patch_zones_v19.js out.exe v16` was read as "input file v16"
  // -> ENOENT). Two child runs: default (must equal the deployed build) and
  // v16 (the legacy variant - must build, must differ).
  try {
    const os = require('os');
    const { execFileSync } = require('child_process');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac_patchcli_'));
    const outA = path.join(tmp, 'a.exe');
    const outB = path.join(tmp, 'b.exe');
    execFileSync(process.execPath, [patchFile, outA], { stdio: 'pipe' });
    execFileSync(process.execPath, [patchFile, outB, 'v16'], { stdio: 'pipe' });
    const sha = (p) => require('crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
    const DEFAULT_SHA = '1A10EDD191B80A806DF66558B2B1E78BE8D6AD81E93EEAC772D13F222E212C3E';
    const okDefault = sha(outA) === DEFAULT_SHA;
    const okV16 = sha(outB) !== DEFAULT_SHA;          // legacy variant builds and differs
    const okNoV16Arg = fs.readFileSync(patchFile, 'utf8').includes("ARGS.filter(a => a !== 'v16')");
    fs.rmSync(tmp, { recursive: true, force: true });
    check('patch builder CLI: default == deployed build, `v16` parsed as a flag (2026-09-13)',
      okDefault && okV16 && okNoV16Arg,
      'default=' + (okDefault ? 'OK' : 'MISMATCH') + ' v16=' + (okV16 ? 'differs' : 'same?!') +
      ' flagParse=' + okNoV16Arg);
  } catch(e) {
    check('patch builder CLI: default == deployed build, `v16` parsed as a flag (2026-09-13)',
      false, e.message.split('\n')[0]);
  }

  // B53c. The DOCS must match the BINARY. The injected code is described in
  // prose (patches/README.md - instruction-by-instruction) and quoted verbatim
  // (BUILD-NATIVE.md - compact hex); both are load-bearing for anyone
  // re-deriving the patch, so a drift here is a real bug. Rebuild once and
  // compare against the documented bytes.
  try {
    const os = require('os');
    const { execFileSync } = require('child_process');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac_patchdoc_'));
    const out = path.join(tmp, 'p.exe');
    execFileSync(process.execPath, [patchFile, out], { stdio: 'pipe' });
    const b = fs.readFileSync(out);
    const entryHex = b.slice(0x14AF0, 0x14AF0 + 5).toString('hex');          // e9aea00600
    const caveHex = b.slice(0x7EBA3, 0x7EBA3 + 38).toString('hex');          // fallback variant
    const bnd = fs.readFileSync(path.join(__dirname, '..', 'Docs', 'BUILD-NATIVE.md'), 'utf8');
    const pdoc = fs.readFileSync(path.join(__dirname, '..', 'AutoControl_native', 'patches', 'README.md'), 'utf8');
    fs.rmSync(tmp, { recursive: true, force: true });

    const CAVE_HEX = '83fa287317b801000000c3909090909090909090909090909090909083ec205355e92c5ff9ff';
    const caveOk = caveHex === CAVE_HEX;
    // verbatim quotes in the build doc (compact hex form)
    const quotesOk = bnd.includes(caveHex) && bnd.includes(entryHex);
    // the annotated listing in patches/README.md (instruction + comment pairs)
    const annotOk = /83 FA 28\s+cmp\s+edx, 28h/.test(pdoc) &&
      /B8 01 00 00 00\s+mov\s+eax, 1/.test(pdoc) &&
      /8B 04 95 <TABLE>\s+mov\s+eax, \[edx\*4 \+ TABLE\]/.test(pdoc) &&
      /83 EC 20 53 55\s+ORIG/.test(pdoc);
    const bad2 = [];
    if (!caveOk) bad2.push('built cave != documented constant: ' + caveHex);
    if (!quotesOk) bad2.push('BUILD-NATIVE.md does not quote the built bytes');
    if (!annotOk) bad2.push('patches/README.md annotated listing incomplete');
    check('patch docs == built bytes: entry+cave quoted verbatim + annotated listing (2026-09-13)',
      bad2.length === 0, bad2.length ? bad2.join('; ') : 'entry=' + entryHex + ' cave ok');
  } catch(e) {
    check('patch docs == built bytes: entry+cave quoted verbatim + annotated listing (2026-09-13)',
      false, e.message.split('\n')[0]);
  }

  // B53d. PROOF OF SAFETY: decode the injected bytes with an independent
  // decoder (Test/patch_bytes_verify.js) and require it to confirm that
  //   * the 5 entry bytes are a jmp to the cave,
  //   * the file prefix is byte-identical to the documented fallback,
  //   * the runtime prefix decodes to the documented instruction sequence,
  //   * jae/je/the tail jmp land EXACTLY on their labels,
  //   * no byte outside the 3 documented ranges differs from the original.
  // Run against the repo copy of the current build (always present).
  try {
    const { execFileSync } = require('child_process');
    const verify = path.join(__dirname, '..', 'Test', 'patch_bytes_verify.js');
    const engine = path.join(__dirname, '..', 'AutoControl_native', 'patched', 'AutoCtrl_2025.4.22.0.v19.exe');
    const res = execFileSync(process.execPath, [verify, engine], { stdio: 'pipe' }).toString();
    const ok = res.includes('PROOF HOLDS') && !res.includes('PROOF FAILED');
    check('patch bytes proof: decode == documented asm, exact branch targets, no other byte changed (2026-09-13)',
      ok, ok ? 'proof holds' : res.split('\n').filter(l => l.startsWith('  *')).join(' | '));
  } catch(e) {
    const tail = (e.stdout ? e.stdout.toString() : '').split('\n').filter(l => l.startsWith('  *')).join(' | ');
    check('patch bytes proof: decode == documented asm, exact branch targets, no other byte changed (2026-09-13)',
      false, tail || e.message.split('\n')[0]);
  }

  // B53e. The proof must have TEETH. Mutate the bytes and require the verifier
  // to reject every mutation - otherwise B53d could pass vacuously (which it
  // did once: an argument-parsing bug made it check the DEPLOYED engine while
  // the mutated file was passed in, and only this mutation test revealed it).
  try {
    const os = require('os');
    const { execFileSync } = require('child_process');
    const verify = path.join(__dirname, '..', 'Test', 'patch_bytes_verify.js');
    const engine = path.join(__dirname, '..', 'AutoControl_native', 'patched', 'AutoCtrl_2025.4.22.0.v19.exe');
    const base = fs.readFileSync(engine);
    const cases = [
      ['jae offset', 0x7EBA7, 0x18],        // branch target would land mid-instruction
      ['fallback value', 0x7EBA9, 0x02],    // helper-absent path returns 2, not 1
      ['outside the ranges', 0x1000, 0x77], // a byte that the docs do not allow
      ['entry not a jump', 0x14AF0, 0x90],  // the trampoline is gone
    ];
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac_mut_'));
    const bad = [];
    for (const [name, off, val] of cases) {
      const m = Buffer.from(base); m[off] = val;
      const p = path.join(tmp, name.replace(/\W+/g, '_') + '.exe');
      fs.writeFileSync(p, m);
      let rejected = false;
      try { execFileSync(process.execPath, [verify, p], { stdio: 'pipe' }); }
      catch (e) { rejected = (e.stdout ? e.stdout.toString() : '').includes('PROOF FAILED'); }
      if (!rejected) bad.push(name);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    check('patch bytes proof has teeth: 4 mutated copies all rejected (2026-09-13)', bad.length === 0,
      bad.length ? 'NOT detected: ' + bad.join(', ') : 'all 4 mutations rejected');
  } catch(e) {
    check('patch bytes proof has teeth: 4 mutated copies all rejected (2026-09-13)',
      false, e.message.split('\n')[0]);
  }

  // B53f. The RUNTIME variant of the cave (the code that actually EXECUTES while
  // the helper runs) is a SIMULATION inside the verifier: the helper writes
  // those bytes from its own C# copy of the layout. A drift between the two
  // would keep the proof green while the engine executes something else, so
  // rebuild the helper's `npre[]` FROM ITS SOURCE and require byte equality
  // with the verifier's runtimePrefix() (the bytes B53d/B53g reason about).
  try {
    const ver = require(path.join(TESTDIR, 'patch_bytes_verify.js'));
    const hsrc = fs.readFileSync(path.join(TESTDIR, 'ac_zone_helper.cs'), 'utf8');
    const fn = hsrc.slice(hsrc.indexOf('private static void WriteZoneTable'));
    const mOrig = hsrc.match(/ORIG_BLOCK\s*=\s*(0x[0-9a-fA-F]+|\d+)/);
    const ORIG = mOrig ? Number(mOrig[1]) : NaN;
    // The helper names the VirtualAllocEx page base `tab` and puts the alive
    // flag at +0 and the table at +16 (see runtimePrefix). Substitute the page
    // BASE (RT_ALIVE), not RT_TABLE: otherwise the simulated bytes - and the hex
    // printed in the PASS message - are shifted by 0x10 and no longer match what
    // the engine executes or what `patches/ghidra-disasm.txt` shows (B53g).
    const BASE = ver.RT_ALIVE;
    const num = (expr) => {
      const e = String(expr).replace(/\(byte\)/g, '').replace(/ORIG_BLOCK/g, String(ORIG))
        .replace(/\btab\b/g, String(BASE)).trim();
      if (!/^[0-9a-fx\s()+\-*/]+$/i.test(e)) return NaN;   // only the arithmetic forms the layout uses
      try { return Number(eval(e)); } catch (err) { return NaN; }
    };
    const bad4 = [];
    if (!Number.isInteger(ORIG) || ORIG !== 0x1C) bad4.push('helper ORIG_BLOCK = ' + mOrig + ' (expected 0x1C)');
    const npre = Buffer.alloc(Number.isInteger(ORIG) ? ORIG : 0x1C);
    let m;
    const reSet = /npre\[(\d+)\]\s*=\s*([^;]+);/g;
    while ((m = reSet.exec(fn))) {
      const v = num(m[2]);
      if (!Number.isInteger(v)) { bad4.push('cannot evaluate npre[' + m[1] + '] = ' + m[2]); continue; }
      npre[Number(m[1])] = v & 0xFF;
    }
    // the two absolute addresses: the alive flag (page +0) and the table
    // (page +0x10) - the same page VirtualAllocEx returns
    const reCp = /GetBytes\(\(int\)(\([^)]*\)|\w+)\)\.CopyTo\(\s*npre\s*,\s*(\d+)\s*\)/g;
    let cp = 0;
    while ((m = reCp.exec(fn))) {
      const v = num(m[1]);
      if (!Number.isInteger(v)) { bad4.push('cannot evaluate the CopyTo source ' + m[1]); continue; }
      npre.writeInt32LE(v, Number(m[2]));
      cp++;
    }
    if (cp !== 2) bad4.push('expected 2 address writes into npre (alive + table), found ' + cp);
    // the documented page layout: alive at +0, table at +16 (BUILD-NATIVE §B.5)
    if (ver.RT_TABLE - ver.RT_ALIVE !== 16) {
      bad4.push('RT_TABLE is not RT_ALIVE + 16 (0x' + ver.RT_ALIVE.toString(16) + ' / 0x' +
        ver.RT_TABLE.toString(16) + ') - the documented page layout changed');
    }
    const sim = ver.runtimePrefix(ver.RT_ALIVE, ver.RT_TABLE);
    if (!npre.equals(sim)) {
      bad4.push('helper writer != verifier simulation: helper=' + npre.toString('hex') + ' verifier=' + sim.toString('hex'));
    }
    check('patch proof: the helper writer == the verifier simulation, byte for byte (2026-09-13)',
      bad4.length === 0, bad4.length ? bad4.join('; ') : npre.toString('hex'));
  } catch(e) {
    check('patch proof: the helper writer == the verifier simulation, byte for byte (2026-09-13)',
      false, e.message.split('\n')[0]);
  }

  // B53g. The Ghidra listing (`patches/ghidra-disasm.txt`) is the INDEPENDENT
  // disassembler's evidence, but it is a FROZEN artifact - nothing regenerated
  // or parsed it, so it could rot silently after a patch change (and the docs
  // quote it: "both tools agree on all 34 instructions"). Parse its three
  // listings and require their BYTES to be the bytes of the current build
  // (entry + FILE cave) and of the verifier's runtime variant, plus the
  // documented instruction count 1 + 25 + 8 = 34.
  try {
    const ver = require(path.join(TESTDIR, 'patch_bytes_verify.js'));
    const gl = fs.readFileSync(path.join(__dirname, '..', 'AutoControl_native', 'patches', 'ghidra-disasm.txt'), 'utf8');
    const secs = [];
    let cur = null;
    for (const line of gl.split(/\r?\n/)) {
      const t = line.match(/^(PATCH .*?)\(VA 0x([0-9a-f]+), (\d+) bytes\)/i);
      if (t) { cur = { title: t[1].trim(), va: parseInt(t[2], 16), len: parseInt(t[3], 10), hex: '', lines: 0 }; secs.push(cur); continue; }
      if (!cur) continue;
      const h = line.match(/^([0-9a-f]{8})\s+((?:[0-9a-f]{2} )+?)\s{2,}\S/i);
      if (h) { cur.hex += h[2].replace(/\s+/g, ''); cur.lines++; }
    }
    const eSec = secs.find(s => /PATCH 1/.test(s.title));
    const fSec = secs.find(s => /PATCH 2/.test(s.title) && /FILE/.test(s.title));
    const rSec = secs.find(s => /PATCH 2/.test(s.title) && /RUNTIME/.test(s.title));
    const eng = fs.readFileSync(path.join(__dirname, '..', 'AutoControl_native', 'patched', 'AutoCtrl_2025.4.22.0.v19.exe'));
    const bad5 = [];
    if (!eSec || !fSec || !rSec) bad5.push('listings not found - section titles changed?');
    else {
      const fEntry = eng.slice(0x14AF0, 0x14AF0 + 5).toString('hex');
      const fCave = eng.slice(0x7EBA3, 0x7EBA3 + 38).toString('hex');
      const sim = ver.runtimePrefix(ver.RT_ALIVE, ver.RT_TABLE).toString('hex');
      if (eSec.hex !== fEntry) bad5.push('entry listing ' + eSec.hex + ' != the build (' + fEntry + ')');
      if (fSec.hex !== fCave) bad5.push('FILE cave listing != the build (' + fSec.hex + ')');
      if (rSec.hex !== sim) bad5.push('RUNTIME listing ' + rSec.hex + ' != runtimePrefix (' + sim + ')');
      const n = eSec.lines + fSec.lines + rSec.lines;
      if (n !== 34) bad5.push('the listing has ' + n + ' instructions, the docs claim 34');
    }
    check('patch proof: the Ghidra listing == the current build, byte for byte (2026-09-13)',
      bad5.length === 0, bad5.length ? bad5.join('; ') : 'entry + FILE + RUNTIME match, 34 instructions');
  } catch(e) {
    check('patch proof: the Ghidra listing == the current build, byte for byte (2026-09-13)',
      false, e.message.split('\n')[0]);
  }
}

// ---------- B53h. Zone answers are NOT reused across a cursor move (2026-10-25) ----------
// USER REPORT: a wheel action bound to "Browser tab" (region 12) fired while the
// cursor was already over the page. Two causes:
//  (1) the HELPER's engine zone table still said "zone 12" for a point the
//      cursor had left (the classification is throttled during a move) - fixed
//      in the helper by the provisional table write, pinned in B53;
//  (2) the SW's `__acZoneAsk` cached ONE helper answer for 120 ms by TIME ONLY
//      (`__AC_ZONE_CACHE_MS`), and the cache was seeded by the previous wheel
//      and by the 2.5 s keepalive - so the gate could judge a new wheel by the
//      zone of a point the cursor had already left.
// The replacement: a SHORT burst share (one physical wheel = several 750s)
// bounded by the REQUEST START time, and a `noShare` bypass for pings.
// This runs the REAL `__acZoneAsk` (sliced out of sw.js) against a fake port and
// a controllable clock - a regex would not notice the share spanning a move.
{
  const swSrc = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const i0 = swSrc.indexOf('  function __acZoneAsk(timeoutMs, noShare) {');
  const i1 = swSrc.indexOf('  // --- native type 485', i0);
  const burstMs = Number((swSrc.match(/const __AC_ZONE_BURST_MS = (\d+)/) || [])[1]);
  const bad = [];
  if (i0 < 0 || i1 < 0) bad.push('__acZoneAsk not found in sw.js');
  if (!(burstMs > 0 && burstMs <= 50)) bad.push('__AC_ZONE_BURST_MS=' + burstMs + ' (expected 1..50)');
  if (/__AC_ZONE_CACHE_MS|__acZoneCacheZones|__acZoneCacheAt/.test(swSrc)) {
    bad.push('the time-only zone TTL cache is back');
  }
  if (!/if \(!connected\) return;\s*try \{ __acZoneAsk\(300, true\); \} catch \(e\) \{\}/.test(swSrc)) {
    bad.push('the keepalive does not pass noShare');
  }
  if (bad.length) {
    check('zone gate: a zone answer is NOT reused across a cursor move (burst share, keepalive noShare) (2026-10-25)',
      false, bad.join('; '));
  } else {
    const src = swSrc.slice(i0, i1);
    const mk = () => {
      const listeners = [];
      const clock = { now: 1000, timers: [] };
      const port = {
        sent: [],
        postMessage(m) { port.sent.push(m); },
        onMessage: { addListener: f => listeners.push(f) },
        onDisconnect: { addListener: () => {} },
        reply(m) { for (const f of listeners.slice()) f(m); }
      };
      const api = new Function('chrome', 'ZONE_HOST', '__AC_ZONE_BURST_MS', 'Date', 'setTimeout', `
        let __acZoneReleasedUntil = 0;
        let __acZoneShared = null;
        let __acZoneSharedAt = 0;
        let __acZoneSharedGen = 0;
        let __acZonePort = null;
        let __acZonePend = {};
        let __acZoneTabPend = {};
        let __acZoneSeq = 0;
        ${src}
        return { ask: __acZoneAsk, port: () => __acZonePort,
                 shared: () => ({ on: !!__acZoneShared, at: __acZoneSharedAt, gen: __acZoneSharedGen }) };
      `)({ runtime: { connectNative: () => port } }, 'com.autocontrol.zonehelper', burstMs,
        { now: () => clock.now }, (fn, ms) => clock.timers.push({ fn, ms }));
      return { clock, port, api };
    };
    Promise.resolve().then(async () => {
      const bad2 = [];
      // (1) one physical wheel: two 750s a few ms apart share ONE helper request
      {
        const t = mk();
        const p1 = t.api.ask(500);
        t.clock.now += 5;
        const p2 = t.api.ask(500);
        if (t.port.sent.length !== 1) bad2.push('two 750s of one wheel made ' + t.port.sent.length + ' helper requests');
        if (p1 !== p2) bad2.push('the burst did not share the SAME promise');
        t.port.reply({ __id: 1, zones: [12, 4, 1] });
        const z1 = await p1;
        if (JSON.stringify(z1) !== '[12,4,1]') bad2.push('burst answer=' + JSON.stringify(z1));
      }
      // (2) a NEW wheel notch (after the burst window) must ask again - this is
      //     the reported bug: the cursor moved to the page between the notches
      {
        const t = mk();
        const p1 = t.api.ask(500);
        t.clock.now += burstMs + 1;
        const p2 = t.api.ask(500);
        if (t.port.sent.length !== 2) bad2.push('a new wheel notch reused the old answer (' + t.port.sent.length + ' requests)');
        t.port.reply({ __id: 1, zones: [12, 4, 1] });       // the tab strip
        t.port.reply({ __id: 2, zones: [3, 1] });           // the page
        const [a, b] = await Promise.all([p1, p2]);
        if (JSON.stringify(a) === JSON.stringify(b)) bad2.push('the second notch still saw the OLD zone ' + JSON.stringify(b));
        if (JSON.stringify(b) !== '[3,1]') bad2.push('page answer=' + JSON.stringify(b));
      }
      // (3) the keepalive (noShare) neither reuses nor seeds the dispatch answer
      {
        const t = mk();
        const pk = t.api.ask(300, true);
        if (t.api.shared().on) bad2.push('the keepalive seeded the burst share');
        t.clock.now += 1;
        const pd = t.api.ask(500);
        if (t.port.sent.length !== 2) bad2.push('the dispatch reused the keepalive request');
        if (!t.api.shared().on) bad2.push('the dispatch did not open its own burst share');
        if (pk === pd) bad2.push('the dispatch promise IS the keepalive promise');
      }
      // (4) an older promise's .then must not clear a NEWER share
      {
        const t = mk();
        const pA = t.api.ask(500);
        t.clock.now += burstMs + 1;
        const pB = t.api.ask(500);
        t.port.reply({ __id: 1, zones: [3, 1] });
        await pA;
        if (!t.api.shared().on) bad2.push('the older answer cleared the newer burst share');
        t.port.reply({ __id: 2, zones: [12, 4, 1] });
        const zb = await pB;
        if (JSON.stringify(zb) !== '[12,4,1]') bad2.push('newer answer=' + JSON.stringify(zb));
        if (t.api.shared().on) bad2.push('the burst share was not cleared after its own answer');
      }
      check('zone gate: a zone answer is NOT reused across a cursor move (burst share, keepalive noShare) (2026-10-25)',
        bad2.length === 0, bad2.length ? bad2.join('; ') :
        'burst of one wheel shares, a new notch asks again, keepalive bypasses, generation guard holds');
    }).catch(e => check('zone gate: a zone answer is NOT reused across a cursor move (burst share, keepalive noShare) (2026-10-25)',
      false, e.message.split('\n')[0]));
  }
}

// ---------- B54. Donation / rate-us UI removed (2026-09-13) ----------
// The upstream project is abandoned, so the port neither asks for money nor
// for Web Store ratings (user request 2026-09-13). Removed from the settings
// UI:
//  (a) the "Support the project" button in the tab bar — `<contribBtn>`,
//      created by file2.js `n()`, which ALSO opened the panel below and
//      bounce-animated itself every 60s (`q()` + `setInterval(q,6E4)`);
//  (b) the donation panel that button opened — `<template id=contribPanel>`
//      (PayPal + BuyMeACoffee links);
//  (c) the Help tab's "Did you like AutoControl?" box — the `${#rateUs}`
//      include plus `<template id=rateUs>`;
//  (d) their now-dead CSS: file46.css `contribBtn*`, `@keyframes
//      contribBounce`, `[contribPanel] *`, `donateBtns`, `[paypal]*`,
//      `[coffee]*` and the four `rateUs*` rules; file40.css the `contribBtn`
//      entry of the help-panel font group.
// The MV2 originals (`ext-mv2/`, the untouched reference) still carry all of
// it — this check fails if a future merge/copy brings the UI back.
{
  const f2 = fs.readFileSync(path.join(MV3, 'file2.js'), 'utf8');
  const mainHtml = fs.readFileSync(path.join(MV3, 'main.html'), 'utf8');
  const css46 = fs.readFileSync(path.join(MV3, 'file46.css'), 'utf8');
  const css40 = fs.readFileSync(path.join(MV3, 'file40.css'), 'utf8');
  const DEAD = /contribBtn|contribPanel|donateBtns|contribBounce|rateUs/i;
  const bad = [];
  if (DEAD.test(f2)) bad.push('file2.js still builds the donation button');
  if (DEAD.test(mainHtml) || /paypal|buymeacoffee/i.test(mainHtml)) bad.push('main.html still carries the donation/rating markup');
  if (DEAD.test(css46) || DEAD.test(css40)) bad.push('the dead donation CSS is back');
  // guards against an over-eager deletion — these MUST survive
  if (!/<template id=helpPanel>/.test(mainHtml)) bad.push('main.html lost the helpPanel template');
  if (!/<template id=installPane>/.test(mainHtml)) bad.push('main.html lost the installPane template');
  if (!mainHtml.includes('${#uninstall}') || !mainHtml.includes('${#busySign}')) bad.push('main.html lost a template include');
  check('donation + rate-us UI removed from the settings and Help tabs (2026-09-13)',
    bad.length === 0, bad.length ? bad.join('; ') : 'file2.js / main.html / file40.css / file46.css are clean');
}

// ---------- B55. Zone gate vs. multi-combo actions (2026-09-13) ----------
// USER REPORT: "Left Alt + Vert. Wheel" (an action that ALSO has a sibling
// combo "Vert. Wheel over Browser tab") stopped firing; adding "mouse over
// Browser window" to it made it work again. ROOT CAUSE: the native's 750 names
// the ACTION, not the combo that matched (Docs/NATIVE_PROTOCOL.md §5:
// `{id, trigInstId, mouseGest?, extEvtData?}`), so the regions collected from
// ALL combos of an action were applied to every one of its 750s — the un-scoped
// Alt combo was judged by its sibling's "Browser tab" zone and skipped. Adding
// "Browser window" (region 1, always in the helper's set over the browser)
// "fixed" it because the zones are UNIONed. Regression from the zone gate
// (2026-09-03/12 — nothing was gated before it). The fix: a combo WITHOUT a
// mouse-over condition exempts the whole action from the zone check, and
// `disabled` groups (which _mh never compiles) no longer gate anything.
//
// The two functions are EVAL'D from the real sw.js source (a source-pattern
// check would not notice a wrong decision), with the real helper answers.
{
  const swSrc = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const silent = { warn() {}, log() {} };
  const build = (() => {
    const i0 = swSrc.indexOf('  function __acBuildZoneMap()');
    const src = i0 < 0 ? '' : swSrc.slice(i0, swSrc.indexOf('\n  }\n', i0) + 5);
    return (list) => new Function('chrome', 'console', `
      let __acZoneMap = null; let __acZoneFree = {};
      let __acHoverNeeded = {}; let __acHoverNeededReady = false;
      ${src}
      __acBuildZoneMap();
      return { map: __acZoneMap, free: __acZoneFree,
               hover: __acHoverNeeded, hoverReady: __acHoverNeededReady };
    `)({ storage: { local: { get: (k, cb) => cb({ trigActList: list }) } } }, silent);
  })();
  const bad = [];
  try {
    if (!build) bad.push('__acBuildZoneMap not found in sw.js');
    // the screenshot's "SWITCH TO RIGHT TAB": Alt+wheel (no condition) + wheel over a Browser tab
    const r1 = build([['5', { title: 'SWITCH TO RIGHT TAB', triggers: [
      { combins: [{ eventId: 512, preconds: [{ keyEvt: 164 }] }] },
      { combins: [{ eventId: 512, preconds: [] }], preconds: { mouseOver: [{ region: 12 }] } },
    ] }]]);
    if (JSON.stringify(r1.map) !== '{"5":[12]}') bad.push('map=' + JSON.stringify(r1.map));
    if (r1.free['5'] !== true) bad.push('the un-scoped Alt combo did not mark the action as free');
    const r2 = build([
      ['7', { title: 'scoped', triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 12 }] } }] }],
      ['9', { disabled: true, triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 15 }] } }] }],
      ['10', { title: 'plain', triggers: [{ combins: [{ eventId: 9 }] }] }],
    ]);
    if (JSON.stringify(r2.map) !== '{"7":[12]}') bad.push('scoped/disabled map=' + JSON.stringify(r2.map));
    if (r2.free['7']) bad.push('a fully zone-scoped action was marked free');
    if (r2.free['10'] !== true) bad.push('a plain action without any mouse-over was not marked free');
    if (r2.map['9']) bad.push('a disabled group still gates (id 9 is in the map)');
    // 2026-10-05: only the triggers whose ACTIONS can ask for the tab under the
    // cursor may pay for the pre-dispatch refresh (an accessibility walk). The
    // real case: wheel over a tab switches tabs (`currentTab`) and must stay
    // instant, while "reload the hovered tab" must still refresh.
    const r3 = build([
      ['6', { title: 'switch', actions: [{ sequence: [{ action: 'switchLeft', params: {} }], targets: 'currentTab' }],
              triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 12 }] } }] }],
      ['12', { title: 'reload hovered', actions: [{ sequence: [{ action: 'reloadTabs', params: {} }], targets: 'hoveredTabs' }],
               triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 15 }] } }] }],
      ['13', { title: 'event tab', actions: [{ sequence: [{ action: 'reloadTabs', params: {} }], targets: 'eventTabs' }],
               triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 15 }] } }] }],
      ['14', { disabled: true, actions: [{ sequence: [{ action: 'reloadTabs', params: {} }], targets: 'hoveredTabs' }],
               triggers: [{ combins: [{ eventId: 512 }], preconds: { mouseOver: [{ region: 15 }] } }] }],
    ]);
    if (r3.hover['6']) bad.push('a currentTab action was marked as needing the hovered tab (the wheel delay is back)');
    if (r3.hover['12'] !== true) bad.push('a hoveredTabs action was NOT marked as needing the hovered tab');
    if (r3.hover['13'] !== true) bad.push('an eventTabs action was NOT marked as needing the hovered tab');
    if (r3.hover['14']) bad.push('a disabled group was marked as needing the hovered tab');
    if (r3.hoverReady !== true) bad.push('__acHoverNeededReady was not set after the map was built');
  } catch (e) { bad.push('map builder: ' + e.message); }
  check('zone map: skips disabled groups, exempts actions with an un-scoped combo, marks hovered-tab actions (2026-09-13/10-05)',
    bad.length === 0, bad.length ? bad.join('; ') : 'Alt+wheel next to "over Browser tab" → free; scoped stays gated');

  // the gate itself: the same three actions, with the helper's real answers
  try {
    const i0 = swSrc.indexOf('  function __acDispatchTrigger750(');
    const i1 = swSrc.indexOf('  __acBuildZoneMap();', i0);
    if (i0 < 0 || i1 < 0) throw new Error('__acDispatchTrigger750 not found');
    const KNOWN = [1, 3, 4, 12, 15, 16, 17, 20, 21, 30, 33];
    const run = (map, free, zoneSet, id) => {
      const calls = { dispatched: 0, asked: 0, hovered: 0 };
      const gate = new Function('__acDispatch', '__acZoneMap', '__acZoneFree', '__acZoneAsk',
        '__AC_ZONE_KNOWN', '_Sk', 'handshakeSk', 'console', '__acSetHoveredTab',
        '__acHoverNeeded', '__acHoverNeededReady',
        swSrc.slice(i0, i1) + '\nreturn __acDispatchTrigger750;')(
        () => { calls.dispatched++; }, map, free,
        () => { calls.asked++; return Promise.resolve(zoneSet); },
        KNOWN, 1000, 1000, silent,
        // the hovered-tab refresh runs before every dispatch (2026-09-20)
        () => { calls.hovered++; return Promise.resolve(); },
        // 2026-10-05: the refresh is conditional - see __acHoverNeeded. An EMPTY
        // map with ready=true means "no trigger needs it", which is the state a
        // real SW reaches once the config has been read.
        {}, true);
      gate({ id: 1000 + id }, 0);
      return calls;
    };
    // the reported case: un-scoped Alt combo, sibling "over Browser tab", cursor over the PAGE
    const a = run({ '5': [12] }, { '5': true }, [3, 1], 5);
    // a fully scoped action: over the page it must be skipped, over the tab strip it must fire
    const b = run({ '7': [12] }, {}, [3, 1], 7);
    const c = run({ '7': [12] }, {}, [12, 4, 1], 7);
    // not gated at all (plain action) → dispatch without even asking the helper
    const d = run(null, {}, [3, 1], 11);
    Promise.resolve().then(() => Promise.resolve()).then(() => {
      const bad2 = [];
      if (a.dispatched !== 1) bad2.push('un-scoped combo of a zone-scoped action NOT dispatched (=' + a.dispatched + ')');
      if (a.asked !== 0) bad2.push('the exempt action still asked the helper');
      if (b.dispatched !== 0) bad2.push('a zone-scoped action fired over the page');
      if (b.asked !== 1) bad2.push('the helper was not asked for a scoped action');
      if (c.dispatched !== 1) bad2.push('a zone-scoped action did NOT fire over its own zone');
      if (d.dispatched !== 1) bad2.push('a plain action was not dispatched');
      if (d.asked !== 0) bad2.push('a plain action asked the helper');
      // 2026-10-05: with __acHoverNeededReady = true and an EMPTY needHover map,
      // NO dispatch may pay for the hovered-tab refresh - that cost is what made
      // a wheel over the tab strip feel delayed.
      if (a.hovered || b.hovered || c.hovered || d.hovered) {
        bad2.push('an action that does not target the hovered tab still paid for the refresh (' +
          [a.hovered, b.hovered, c.hovered, d.hovered].join(',') + ')');
      }
      check('zone gate: un-scoped combos bypass the check, scoped ones are still verified, the hovered-tab refresh is skipped when unneeded (2026-09-13/10-05)',
        bad2.length === 0, bad2.length ? bad2.join('; ') : 'Alt+wheel (page) → dispatch; over-tab combo → hit/miss correct; refresh only for hovered-tab targets');
    });
  } catch (e) {
    check('zone gate: un-scoped combos bypass the check, scoped ones are still verified (2026-09-13)',
      false, e.message.split('\n')[0]);
  }
}

// B56. "Event tab" target fallback (2026-09-20, user report "something does
// not work"). The bundle's _Mg has NO fallback for `evtTabs`: it resolves the
// target to `_Eh(_zw)` - the tabs the ENGINE attached to the event - which is
// EMPTY on Chrome 148+ (the engine no longer reports the tab under the mouse),
// and `if (c)` is TRUE for an empty array, so the group is empty and an action
// like "Reload tabs" silently did nothing while reporting OK.
// Two reasons the fix lives in sw.js and not in the bundle call site:
//   1. wrapping window._Mg is a NO-OP - file59's filter table `_pp` captured
//      the function object at load time, so the TABLE must be patched;
//   2. the bundle's hovered-tab cache `_kg` is wiped by its own _wd() while the
//      action runs (_rf does `yield _Rf()` first), so the tab is remembered in
//      a SW-local variable that survives the action.
// This runs the REAL patch source (sliced out of sw.js) against a stub table.
try {
  const swSrc = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const i0 = swSrc.indexOf('const __acOrigFilter = _pp.filter;');
  const i1 = swSrc.indexOf('window.__acMgWrapped = true;', i0);
  if (i0 < 0 || i1 < 0) throw new Error('the _pp.filter patch was not found in sw.js');
  const slice = swSrc.slice(i0, i1 + 'window.__acMgWrapped = true;'.length);
  const origFilter = () => [[]];                       // the bundle's evtTabs result
  const pp = { filter: origFilter, posFilter: origFilter };
  const win = {};
  const mk = new Function('_pp', 'window', `
    var _kg = null, __acHoveredTabId = null;
    ${slice}
    return { set: (k, h) => { _kg = k; __acHoveredTabId = h; }, pp: _pp };
  `);
  const h = mk(pp, win);
  const ids = [11, 22, 33, 44];
  const bad3 = [];
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // the hovered tab is known (33) but the bundle wiped its own _kg mid-action
  h.set(null, 33);
  let r = h.pp.filter(ids, { evtTabs: true });
  if (!eq(r, [[33]])) bad3.push('evtTabs did not fall back to the hovered tab: ' + JSON.stringify(r));
  r = h.pp.filter(ids, { anyHvrd: true });
  if (!eq(r, [[33]])) bad3.push('anyHvrd did not fall back to the hovered tab: ' + JSON.stringify(r));
  // the bundle's own _kg is used when the SW-local value is unknown
  h.set([44], null);
  r = h.pp.filter(ids, { evtTabs: true });
  if (!eq(r, [[44]])) bad3.push('evtTabs did not fall back to _kg: ' + JSON.stringify(r));
  // cursor NOT over a tab (over the page) → the original empty result stays
  h.set(null, null);
  r = h.pp.filter(ids, { evtTabs: true });
  if (!eq(r, [[]])) bad3.push('an unknown hovered tab must keep the original result: ' + JSON.stringify(r));
  // a target that is neither hovered nor event based must never be touched
  h.set(null, 33);
  r = h.pp.filter(ids, { favList: 'x' });
  if (!eq(r, [[]])) bad3.push('an unrelated filter was modified: ' + JSON.stringify(r));
  // a NON-empty result must never be overridden (the bundle already resolved it)
  pp.filter = () => [[11]];
  const h2 = mk(pp, {});
  h2.set(null, 33);
  r = h2.pp.filter(ids, { evtTabs: true });
  if (!eq(r, [[11]])) bad3.push('a resolved target was overridden: ' + JSON.stringify(r));
  // the table has TWO entries and both must be patched
  if (h2.pp.posFilter !== h2.pp.filter) bad3.push('posFilter was not patched');
  if (!win.__acMgWrapped) bad3.push('the patch did not set its guard flag');
  check('"Event tab" target: falls back to the tab under the cursor; resolved/unrelated targets untouched (2026-09-20)',
    bad3.length === 0, bad3.length ? bad3.join('; ') : 'evtTabs/anyHvrd → hovered tab; page → unchanged; other targets untouched');
} catch (e) {
  check('"Event tab" target: falls back to the tab under the cursor; resolved/unrelated targets untouched (2026-09-20)',
    false, e.message.split('\n')[0]);
}

// B57. DOC <-> BUILD consistency for the helper hash (2026-10-04). The helper is
// rebuilt often (8 builds in one day on 2026-10-04) and its hash is quoted in many
// docs; the day ended with FOUR stale hashes in Docs/GOTCHAS.md that only a manual
// sweep found. The requirement is now formalized: the hash claimed by the known
// "current build" sites must equal the one `Test/build_native.ps1` verifies, and no
// RETIRED helper hash may appear without a historical marker (B58).
// Source of truth: $EXPECT_HELPER in Test/build_native.ps1 (the build script that
// proves the binary) - not a doc, so the docs can only ever be wrong, never the
// reference.
// 2026-10-05 - two holes closed after a review found THREE stale claims that the
// pins had been one pattern away from catching all day: (1) B57 matched only
// 64-char hashes, so the abbreviated `XX…YY` form (the §C block) and the short
// first-16 form (the binary tables) were never checked - `10DA0BAF…13CA` and
// `169CBBE4169B8CBA | 20 480` both sat next to a `C8466CF7… / 22528` build;
// (2) B58 searched only for full hashes, so a stale SHORT value passed as current.
// Both forms are pinned now. Lesson: a consistency check is only as wide as its
// pattern - when a doc gains a new STYLE of hash quote, extend the pattern in the
// same change.
try {
  const repo = path.join(__dirname, '..');
  const buildPs1 = fs.readFileSync(path.join(__dirname, 'build_native.ps1'), 'utf8');
  const curHelper = (buildPs1.match(/\$EXPECT_HELPER\s*=\s*'([0-9A-F]{64})'/) || [])[1];
  const curEngine = (buildPs1.match(/\$EXPECT_ENGINE\s*=\s*'([0-9A-F]{64})'/) || [])[1];
  const curDat = (buildPs1.match(/\$EXPECT_DAT_MD5\s*=\s*'([0-9A-F]{32})'/) || [])[1];
  const helperBin = path.join(repo, 'AutoControl_native', 'ac_zone_helper.exe');
  const helperSize = fs.existsSync(helperBin) ? fs.statSync(helperBin).size : -1;
  if (!curHelper || !curEngine || !curDat) throw new Error('cannot read $EXPECT_HELPER/$EXPECT_ENGINE/$EXPECT_DAT_MD5 from build_native.ps1');

  const read = (p) => fs.readFileSync(path.join(repo, p), 'utf8');
  // file, regex, which capture group holds the HASH, what it claims - every site
  // that states the CURRENT build. The hash is not always the LAST group (the
  // "N bytes" ones put the size after it), so the group is explicit - getting this
  // wrong made the check compare a SIZE against a hash on the first run.
  // A site may quote the hash in FULL (64 chars) or as its first 16 - the tables
  // use the short form, so the compare is a PREFIX test (2026-10-05).
  const sites = [
    ['Docs/BUILD-NATIVE.md', /Zone helper[^\n]*?size \*\*(\d+)\*\*, sha256 `([0-9A-F]{64})`/, 2, 'the build table'],
    ['Docs/BUILD-NATIVE.md', /must print ([0-9A-F]{64})/, 1, 'the manual build recipe'],
    ['README.md', /HELPER \(our C# source\)[^\n]*?(\d+) bytes\s+([0-9A-F]{64})/, 2, 'the reproduce block'],
    ['README.md', /ac_zone_helper\.exe[^\n]*?ours, ([0-9A-F]{64})\)/, 1, 'the repository tree'],
    ['Test/zone-tests/README.md', /Helper build[^\n]*?is `([0-9A-F]{64})` \((\d+) bytes/, 1, 'the test-suite prerequisites'],
    ['AutoControl_native/README.md', /current build: ([0-9A-F]{64})/, 1, 'the native folder README'],
    // the binary table in the same file quotes the SHORT form and a size with a
    // thousands space ("22 528"); until 2026-10-05 it said 20 480 /
    // `169CBBE4169B8CBA` for a 22528-byte `C8466CF7…` binary.
    ['AutoControl_native/README.md', /\| `ac_zone_helper\.exe` \| ([\d\s\u00A0]+) \| `([0-9A-F]{16})`/, 2, 'the native folder binary table'],
    ['AGENTS.md', /helper `([0-9A-F]{64})`/, 1, 'the AGENTS.md rules'],
    ['Docs/GOTCHAS.md', /helper `([0-9A-F]{64})`/, 1, 'the gotchas'],
  ];
  const bad4 = [];
  for (const [file, re, hashGroup, what] of sites) {
    const m = read(file).match(re);
    if (!m) { bad4.push(`${what} (${file}): the claim was not found - did the wording change?`); continue; }
    const hex = m[hashGroup];
    if (!curHelper.startsWith(hex)) bad4.push(`${what} (${file}): says ${hex.slice(0, 16)}…, build is ${curHelper.slice(0, 16)}…`);
    // size claims, where the pattern captured one (any group that is not the hash);
    // commas are stripped so the README's "695,296 B" form is comparable too.
    for (let g = 1; g < m.length; g++) {
      if (g === hashGroup) continue;
      const digits = String(m[g]).replace(/[\s\u00A0,]/g, '');
      if (/^\d+$/.test(digits) && Number(digits) !== helperSize) {
        bad4.push(`${what} (${file}): claims ${digits} bytes, the binary is ${helperSize}`);
      }
    }
  }

  // The bundled engine payload (mv3-build/file76.dat): its MD5 is quoted by the
  // README §4.0 table and recorded in mv3-build/mv3-build.md5; $EXPECT_DAT_MD5 in
  // build_native.ps1 is the source of truth. The decoded content is pinned by B61.
  const datBin = path.join(repo, 'mv3-build', 'file76.dat');
  const datSize = fs.existsSync(datBin) ? fs.statSync(datBin).size : -1;
  const datSites = [
    ['README.md', /\| `file76\.dat` \(([\d,]+) B\) \| `([0-9A-F]{32})`/, 2, 'the README §4.0 payload table'],
  ];
  for (const [file, re, hashGroup, what] of datSites) {
    const m = read(file).match(re);
    if (!m) { bad4.push(`${what} (${file}): the claim was not found - did the wording change?`); continue; }
    if (m[hashGroup] !== curDat) bad4.push(`${what} (${file}): says ${m[hashGroup]}, payload is ${curDat}`);
    for (let g = 1; g < m.length; g++) {
      if (g === hashGroup) continue;
      const digits = String(m[g]).replace(/[\s\u00A0,]/g, '');
      if (/^\d+$/.test(digits) && Number(digits) !== datSize) {
        bad4.push(`${what} (${file}): claims ${digits} bytes, the payload is ${datSize}`);
      }
    }
  }
  try {
    const md5man = fs.readFileSync(path.join(repo, 'mv3-build', 'mv3-build.md5'), 'utf8').toLowerCase();
    if (!md5man.includes(curDat.toLowerCase() + ' *file76.dat')) {
      bad4.push('mv3-build/mv3-build.md5 does not record the current file76.dat md5');
    }
  } catch (e) { bad4.push('mv3-build/mv3-build.md5: ' + e.message); }

  // Abbreviated claims (`C8466CF7…ABAF`) - the §C "source of truth" block in
  // Docs/BUILD-NATIVE.md shows the expected values in this form, and the 64-char
  // patterns above never looked at it: on 2026-10-05 it read `10DA0BAF…13CA` for a
  // helper that is `C8466CF7…ABAF`. First 8 + last 4, EXACT - a truncated tail is a
  // FAIL, not a style choice (the engine line was `…C3E` for a hash ending `2C3E`).
  const abbrevSites = [
    ['Docs/BUILD-NATIVE.md', /\$EXPECT_ENGINE\s*=\s*'([0-9A-F]{8})…([0-9A-F]{4})'/, 'the §C block (engine)', curEngine],
    ['Docs/BUILD-NATIVE.md', /\$EXPECT_HELPER\s*=\s*'([0-9A-F]{8})…([0-9A-F]{4})'/, 'the §C block (helper)', curHelper],
    ['Docs/BUILD-NATIVE.md', /\$EXPECT_DAT_MD5\s*=\s*'([0-9A-F]{8})…([0-9A-F]{4})'/, 'the §C block (payload)', curDat],
  ];
  for (const [file, re, what, cur] of abbrevSites) {
    const m = read(file).match(re);
    if (!m) { bad4.push(`${what} (${file}): the abbreviated claim was not found - did the wording change?`); continue; }
    if (m[1] !== cur.slice(0, 8) || m[2] !== cur.slice(-4)) {
      bad4.push(`${what} (${file}): says ${m[1]}…${m[2]}, build is ${cur.slice(0, 8)}…${cur.slice(-4)}`);
    }
  }

  // B58. A RETIRED helper hash may appear only as history (the line, or its
  // immediate neighbours, must say so). Retired = every hash this file has seen
  // become obsolete; the list is a test fixture, updated when a build is retired.
  const RETIRED = [
    // retired 2026-10-25 (zone-table invalidation; replaced by 199ABE4B…19F6)
    '2ADF3898A2DC2948FC4CD2AF0C04586B28FB2C23D250B198A1D2F56CED84FA4F',
    'C8466CF7CE1AC40C3A56AAD175B0F545B914E670679B495C2199E469A483ABAF',
    '091627630DA4DFD9C289126ED6620459287E2D44BC3080B35C045A9D6ECBF3E2',
    '393DA8791D441934F3912BF3AC50CC5D778ED3611E9509C5C780077801761AF0',
    'B338B6E704B4AB0C8D5D1FC67AF1B08D53DF7D2B1E354FADE1B11B9F4D62667E',
    '169CBBE4169B8CBA289BC8B8B1BB6896C1726222B150A642D78A452C8E847180',
    'F5B2A3200975FD7192EBB091A6F2302AD48F5257F7F0C91BFF6A2D9F1BD4D071',
    '493A7276FA87BEA324E6E25E4BD8E4576CEEE9FC4E1E517692A3597E91612DB7',
    '6988B49BCBEC162CE03EFDC94F789F17AFC28C98EC890E7B26FCF0E464F262E6',
  ];
  const MARKER = /2026-\d\d-\d\d|previous|legacy|was |first build|Status 20|now `|bak-|superseded|retired|non-reproducible/i;
  const mdFiles = [];
  (function walk(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.name === 'node_modules' || d.name === '.git' || d.name === 'archive') continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (d.name !== 'ext-mv2') walk(p); }
      else if (/\.md$/i.test(d.name)) mdFiles.push(p);
    }
  })(repo);
  for (const p of mdFiles) {
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const h of RETIRED) {
        // the FULL hash, or - when only the short form is present - its first 16:
        // tables quote the short form and a stale row hid behind that until
        // 2026-10-05 (AutoControl_native/README.md said `169CBBE4169B8CBA` for a
        // `C8466CF7…` binary). Full form wins when both appear on the line.
        const form = lines[i].includes(h) ? h : (lines[i].includes(h.slice(0, 16)) ? h.slice(0, 16) : null);
        if (!form) continue;
        const ctx = [lines[i - 1] || '', lines[i], lines[i + 1] || ''].join('\n');
        if (!MARKER.test(ctx)) {
          bad4.push(`${path.relative(repo, p)}:${i + 1} quotes the RETIRED helper hash ${form.slice(0, 16)}… as if it were current (no historical marker nearby)`);
        }
      }
    }
  }

  // Retired .dat payload MD5s (32 chars) - the same rule as the helper hashes:
  // an old value may appear only with a historical marker. 6BF791F5… is the
  // distro blob that used to sit in mv3-build/file76.dat before the patched v19
  // payload was embedded (2026-10-10); the README §4.0 keeps it as history.
  const RETIRED_MD5 = ['6BF791F5B2D267834A52A47E8CC3C2F4'];
  for (const p of mdFiles) {
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      for (const h of RETIRED_MD5) {
        const form = lines[i].toUpperCase().includes(h) ? h : null;
        if (!form) continue;
        const ctx = [lines[i - 1] || '', lines[i], lines[i + 1] || ''].join('\n');
        if (!MARKER.test(ctx)) {
          bad4.push(`${path.relative(repo, p)}:${i + 1} quotes the RETIRED payload md5 ${form} as if it were current (no historical marker nearby)`);
        }
      }
    }
  }
  check('docs vs build: the claimed helper hash/size == build_native.ps1, no retired hash claimed as current (2026-10-04)',
    bad4.length === 0, bad4.length ? bad4.join('; ') : `helper ${curHelper.slice(0, 16)}… @ ${helperSize} bytes + payload md5 ${curDat}, ${sites.length}+${datSites.length} claim sites, ${abbrevSites.length} abbreviated, ${mdFiles.length} docs scanned`);
} catch (e) {
  check('docs vs build: the claimed helper hash/size == build_native.ps1, no retired hash claimed as current (2026-10-04)',
    false, e.message.split('\n')[0]);
}

// B59. The Test/ tool inventory must be fresh. 92 tools live in Test/ and only a
// handful are described by hand, so a tool could not be found without knowing its
// name; the inventory block in Test/README.md is GENERATED from the tools' own
// header comments (`node Test/_tools_index.js`). Adding a tool without refreshing
// it fails here - that is the formalized requirement, not a convention.
try {
  const idx = require('child_process').execFileSync(process.execPath,
    [path.join(__dirname, '_tools_index.js'), '--check'], { stdio: 'pipe' }).toString();
  check('Test/ tool inventory is generated and fresh (node Test/_tools_index.js) (2026-10-04)',
    /up to date/.test(idx), idx.trim().split('\n')[0]);
} catch (e) {
  const out = (e.stdout ? e.stdout.toString() : '') + (e.stderr ? e.stderr.toString() : '');
  check('Test/ tool inventory is generated and fresh (node Test/_tools_index.js) (2026-10-04)',
    false, (out.trim().split('\n')[0] || e.message.split('\n')[0]) + ' — run: node Test/_tools_index.js');
}

// ---------- B60. copyLinks DOM-free extraction (2026-10-09) ----------
// `_E` (file95, the copyLinks action) used to walk the selection-as-HTML with
// `_Uu(g).querySelectorAll(...)`. `_Uu` (file67) starts with
// `a instanceof DocumentFragment` and the SW has no DOM -> it threw
// `ReferenceError: DocumentFragment is not defined` (live Canary 156 repro,
// Docs/GOTCHAS.md "Actions (misc)"). `_E` now extracts the URLs from the HTML
// STRING via `_hB` (no DOM). This pins:
//  - link/img/video/audio/background-image kinds + document order;
//  - href > src > <source> > background priority (incl. the old path's quirk:
//    an element matched via imgRes still yields its href/src first);
//  - entity decoding (`&amp;` in URLs, `&quot;` in style) + script/comment skipping;
//  - the no-params default (lnk) and disabled kinds staying out;
//  - `_Uu` STILL throws in the SW (that is why _E must not call it);
//  - `_E`'s source in the bundle no longer mentions _Uu/querySelectorAll.
const FRAG = '<!-- <a href="https://ex.test/comment.png">c</a> -->'
  + '<p style="color:red">t</p>'
  + '<a href="https://ex.test/a?x=1&amp;y=2">A</a>'
  + '<img src="https://ex.test/i.png">'
  + '<img src="https://ex.test/src-wins.png" style="background-image: url(&quot;https://ex.test/bg.png&quot;)">'
  + '<span style="background: url(https://ex.test/bg2.png)">s</span>'
  + '<video src="https://ex.test/v.mp4"></video>'
  + '<video><source src="https://ex.test/v2.mp4"><source src="https://ex.test/v3.mp4"></video>'
  + '<audio><source src="https://ex.test/a2.mp3"></audio>'
  + '<script>var fake="https://ex.test/script.png"</script>';
const hb = (params) => vm.runInContext(`_hB(${JSON.stringify(FRAG)},${JSON.stringify(params)})`, ctx);
check('copyLinks _hB: links only (+ entity decode)', hb({ lnk: true }) === 'https://ex.test/a?x=1&y=2',
  JSON.stringify(hb({ lnk: true })));
check('copyLinks _hB: no params -> default lnk', hb({}) === 'https://ex.test/a?x=1&y=2', JSON.stringify(hb({})));
check('copyLinks _hB: img src (src wins over background-image)', hb({ img: true }) === 'https://ex.test/i.png\nhttps://ex.test/src-wins.png',
  JSON.stringify(hb({ img: true })));
check('copyLinks _hB: imgRes matches any element, href/src win, else the background URL',
  hb({ imgRes: true }) === 'https://ex.test/src-wins.png\nhttps://ex.test/bg2.png', JSON.stringify(hb({ imgRes: true })));
check('copyLinks _hB: video src + nested first <source>', hb({ vid: true }) === 'https://ex.test/v.mp4\nhttps://ex.test/v2.mp4',
  JSON.stringify(hb({ vid: true })));
check('copyLinks _hB: audio nested <source>', hb({ aud: true }) === 'https://ex.test/a2.mp3', JSON.stringify(hb({ aud: true })));
const all = hb({ lnk: true, img: true, imgRes: true, vid: true, aud: true });
check('copyLinks _hB: all kinds in document order, script/comment skipped',
  all === ['https://ex.test/a?x=1&y=2', 'https://ex.test/i.png', 'https://ex.test/src-wins.png', 'https://ex.test/bg2.png',
    'https://ex.test/v.mp4', 'https://ex.test/v2.mp4', 'https://ex.test/a2.mp3'].join('\n'),
  JSON.stringify(all));
check('copyLinks _hB: disabled kinds stay out (vid off -> no v.mp4)', !hb({ lnk: true }).includes('v.mp4'), '');
const uuThrow = vm.runInContext('(()=>{try{_Uu("<b>x</b>");return "NO THROW"}catch(e){return e.name+": "+e.message}})()', ctx);
check('copyLinks: _Uu still throws in the SW (DocumentFragment is not defined)',
  uuThrow === 'ReferenceError: DocumentFragment is not defined', uuThrow);
const eIdx = bundle.indexOf('_E=_cg(');
const eSrc = eIdx >= 0 ? bundle.slice(eIdx, eIdx + 400) : '';
check('copyLinks: _E uses DOM-free _hB (no _Uu / querySelectorAll in the action source)',
  eSrc.includes('_hB(') && !eSrc.includes('_Uu(') && !eSrc.includes('querySelectorAll'), eSrc.slice(0, 120));

// ---------- B61. bundled native payloads (file76.dat + ac_zone_helper.dat) ----------
// The extension deploys its own engine from file76.dat and the zone helper from
// ac_zone_helper.dat on a fresh install/repair. Since 2026-10-10 the engine
// payload IS the patched v19 build (not the distro original): the mouse-over zone
// gate + the zone helper only work with the patched engine, so a fresh install
// must not depend on a manual deploy step. Pins:
//  - decode(file76.dat) == AutoControl_native/patched/...v19.exe byte-for-byte;
//  - decoded engine sha256 == $EXPECT_ENGINE (source: Test/build_native.ps1);
//  - file76.dat md5 == $EXPECT_DAT_MD5;
//  - decode(ac_zone_helper.dat) == AutoControl_native/ac_zone_helper.exe
//    (sha256 == $EXPECT_HELPER);
//  - encode(decode(dat)) == dat for both (the codec is reversible - the property
//    the "replace the payload with any same-size build" claim depends on).
// The decoder is written out HERE (not imported from Test/dat_codec.js) so a typo
// in the tool cannot make this check agree with itself; the byte-equality against
// the reference exes is the independent anchor.
try {
  const repo = path.join(__dirname, '..');
  const buildPs1 = fs.readFileSync(path.join(__dirname, 'build_native.ps1'), 'utf8');
  const expectEngine = (buildPs1.match(/\$EXPECT_ENGINE\s*=\s*'([0-9A-F]{64})'/) || [])[1];
  const expectHelper = (buildPs1.match(/\$EXPECT_HELPER\s*=\s*'([0-9A-F]{64})'/) || [])[1];
  const expectDatMd5 = (buildPs1.match(/\$EXPECT_DAT_MD5\s*=\s*'([0-9A-F]{32})'/) || [])[1];
  const KEY = [94, 14, 77, 49, 13];
  const decode = (dat) => {
    const exe = Buffer.alloc(dat.length);
    for (let i = 0; i < dat.length; i++) {
      let b = (dat[dat.length - 1 - i] - KEY[i % 5] - i) % 256;
      if (b < 0) b += 256;
      exe[i] = b;
    }
    return exe;
  };
  const encode = (exe) => {
    const dat = Buffer.alloc(exe.length);
    for (let i = 0; i < exe.length; i++) {
      let b = (exe[i] + KEY[i % 5] + i) % 256;
      if (b < 0) b += 256;
      dat[exe.length - 1 - i] = b;
    }
    return dat;
  };
  const crypto = require('crypto');
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();

  const dat = fs.readFileSync(path.join(repo, 'mv3-build', 'file76.dat'));
  const exe = decode(dat);
  const ref = fs.readFileSync(path.join(repo, 'AutoControl_native', 'patched', 'AutoCtrl_2025.4.22.0.v19.exe'));
  const decodedSha = sha(exe);
  const datMd5 = crypto.createHash('md5').update(dat).digest('hex').toUpperCase();

  const hdat = fs.readFileSync(path.join(repo, 'mv3-build', 'ac_zone_helper.dat'));
  const hlp = decode(hdat);
  const href = fs.readFileSync(path.join(repo, 'AutoControl_native', 'ac_zone_helper.exe'));
  const hSha = sha(hlp);

  const bad5 = [];
  if (!expectEngine || !expectHelper || !expectDatMd5) bad5.push('cannot read $EXPECT_ENGINE/$EXPECT_HELPER/$EXPECT_DAT_MD5 from build_native.ps1');
  if (exe.length !== ref.length || !exe.equals(ref)) bad5.push('decode(file76.dat) != patched v19 build');
  if (decodedSha !== expectEngine) bad5.push('decoded engine sha256 ' + decodedSha.slice(0, 16) + '… != $EXPECT_ENGINE');
  if (datMd5 !== expectDatMd5) bad5.push('file76.dat md5 ' + datMd5 + ' != $EXPECT_DAT_MD5');
  if (!encode(exe).equals(dat)) bad5.push('encode(decode(file76.dat)) is not byte-identical');
  if (hlp.length !== href.length || !hlp.equals(href)) bad5.push('decode(ac_zone_helper.dat) != ac_zone_helper.exe');
  if (hSha !== expectHelper) bad5.push('decoded helper sha256 ' + hSha.slice(0, 16) + '… != $EXPECT_HELPER');
  if (!encode(hlp).equals(hdat)) bad5.push('encode(decode(ac_zone_helper.dat)) is not byte-identical');
  check('bundled payloads: file76.dat -> patched v19 engine, ac_zone_helper.dat -> helper (2026-10-10)',
    bad5.length === 0, bad5.length ? bad5.join('; ') : 'engine md5 ' + datMd5 + ' (sha ' + decodedSha.slice(0, 16) + '…), helper sha ' + hSha.slice(0, 16) + '…');
} catch (e) {
  check('bundled payloads: file76.dat -> patched v19 engine, ac_zone_helper.dat -> helper (2026-10-10)',
    false, e.message.split('\n')[0]);
}

// ---------- B62. SW native bundle sync: patched engine + helper auto-deploy ----------
// The extension must deploy the patched engine (file76.dat) and the zone helper
// (ac_zone_helper.dat) itself: fresh installs get them from the payloads, an
// existing/foreign engine is replaced (taskkill + type-250 write + reconnect),
// the helper host is registered via cmd (type 260, HKCU) and the helper port is
// disconnected before its exe is overwritten. The user is warned (file71 popup +
// chrome.notifications) only when a deploy fails. Payload CONTENT is pinned by
// B61; this check pins the sw.js wiring.
try {
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const bad6 = [];
  for (const needle of [
    "ac_zone_helper.dat",
    "__acEnsureNativeBundle",
    "taskkill /F /IM",
    "reg add ",
    "__acZonePort.disconnect()",
    "__acNativeWarn",
    "chrome.runtime.id"
  ]) {
    if (!sw.includes(needle)) bad6.push('missing: ' + needle);
  }
  // entry point called after a successful handshake + forced on update/repair
  if (!/setTimeout\(\(\) => \{ try \{ __acEnsureNativeBundle\(\); \}/.test(sw)) bad6.push('not called after the handshake');
  if (!/__acNativeCheckForce = true/.test(sw)) bad6.push('onInstalled does not force the check');
  // every known vendor branch must be registered
  for (const v of ['Google\\\\Chrome\\\\', 'Chrome SxS', 'Microsoft\\\\Edge', 'BraveSoftware',
                   'Opera Software', 'Vivaldi', 'Chromium', 'Yandex']) {
    if (!sw.includes(v)) bad6.push('registry branch missing: ' + v);
  }
  // the old manual-copy instruction must be gone from the user-facing message
  if (/copy AutoControl_native/.test(sw) && /patched\\\\AutoCtrl.*by hand|patched\\\\.*over it by hand/.test(sw)) {
    bad6.push('stale manual-copy instruction still present');
  }
  // 2026-10-10 (user live report): the warning must point to the WORKING recovery
  // path — "Uninstall native component" in the settings, reinstall, restart —
  // because the settings' "Reinstall native component" button is not shown while
  // the native is connected. The dead support forum must not come back anywhere.
  if (!sw.includes('Uninstall native component')) bad6.push('warning text does not mention the uninstall/reinstall path');
  if (/_4a\.support|URLS\.support|groups\.google\.com/.test(sw)) bad6.push('sw.js still references the dead support forum');
  const deadLink = [];
  (function walkExt(dir) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) { if (d.name !== 'res') walkExt(path.join(dir, d.name)); continue; }
      if (!/\.(js|html)$/i.test(d.name)) continue;
      const p = path.join(dir, d.name);
      if (/groups\.google\.com|_4a\.support|URLS\.support/.test(fs.readFileSync(p, 'utf8'))) {
        deadLink.push(path.relative(path.join(__dirname, '..'), p));
      }
    }
  })(MV3);
  if (deadLink.length) bad6.push('dead support-forum links in: ' + deadLink.join(', '));
  // Uninstall (2026-10-10 live report): the original installer removes only the
  // Chrome engine key and dies on a directory locked by another browser's
  // helper/engine. The extension now performs the WHOLE cleanup itself as ONE
  // cmd chain (sw.js __acUninstallNative): keys -> kill all helpers/engines/
  // Zeros -> wait -> delete helper files + the component directory. file30.js
  // asks the SW and no longer runs the installer.
  if (!/__acZoneReleasedUntil/.test(sw)) bad6.push('uninstall release window missing in sw.js');
  if (!/cmd === "acUninstallNative"/.test(sw)) bad6.push('uninstall message handler missing in sw.js');
  if (!/function __acUninstallNative\(\)/.test(sw)) bad6.push('__acUninstallNative missing in sw.js');
  for (const part of ['reg delete', 'taskkill /F /IM', 'rd /s /q', 'cd /d "%LOCALAPPDATA%"']) {
    if (!sw.includes(part)) bad6.push('uninstall chain part missing in sw.js: ' + part);
  }
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const relAt = f30.indexOf('acUninstallNative');
  if (relAt < 0) bad6.push('file30.js does not call acUninstallNative');
  if (f30.includes('noConfirm')) bad6.push('file30.js still runs the original installer');
  // the page must reload into the install view only AFTER the native is gone:
  // poll the SW (nativeState) instead of the old fixed 2.6 s reload that raced
  // with the SW re-setting natHostInstalled (user report 2026-10-10)
  const pollAt = f30.indexOf('nativeState');
  if (pollAt < 0 || pollAt < relAt) bad6.push('file30.js does not poll nativeState after the uninstall call');
  if (/},2600\)/.test(f30)) bad6.push('old fixed 2.6 s reload still present in file30.js');
  if (!/cmd === "nativeState"/.test(sw)) bad6.push('nativeState handler missing in sw.js');
  // a reinstall after the uninstall must FORCE the bundle sync: the 60 s check
  // throttle would otherwise skip it and the zone helper would stay missing
  // until an extension reload (user report 2026-10-10)
  if (!/__acUninstallDone/.test(sw)) bad6.push('reinstall-after-uninstall force missing in sw.js');
  // the helper half of the sync must NOT be behind the throttle: a missing
  // helper self-heals on the next connect (22 KB), only the engine is throttled
  if (!/skipEngine/.test(sw)) bad6.push('helper sync is not throttle-independent in sw.js');
  // second-browser install (2026-10-10): BOTH hosts are auto-registered for
  // every vendor branch (the installer only does Chrome), and a settings page
  // that opened before the SW connected transitions out of the install pane on
  // nativeConfigReady (mv3_native_shim.js, in the bundle)
  if (!/__AC_ENGINE_REG_KEYS/.test(sw)) bad6.push('engine host auto-registration missing in sw.js');
  if (!/AutoControl\.manifest/.test(sw)) bad6.push('engine manifest path missing in sw.js');
  if (!/__AC_HOST_REG_VERSION/.test(sw)) bad6.push('registration version marker missing in sw.js');
  const shim = fs.readFileSync(path.join(MV3, 'mv3_native_shim.js'), 'utf8');
  if (!/__acPaneTransitioned/.test(shim)) bad6.push('install-pane transition missing in mv3_native_shim.js');
  check('native bundle sync: helper payload + host registration + engine replace + warning UI (2026-10-10)',
    bad6.length === 0, bad6.length ? bad6.join('; ') : 'sw.js wiring ok');
} catch (e) {
  check('native bundle sync: helper payload + host registration + engine replace + warning UI (2026-10-10)',
    false, e.message.split('\n')[0]);
}

// ---------- B63. reconnect after the failure cap + dialog repair + install-pane race ----------
// Live report 2026-10-11 (logs from browser B after a reinstall in browser A):
//  (a) the "stop auto-retry after N failures" cap did NOT stop anything —
//      onConnError called scheduleRetry unconditionally, so B retried every
//      ~9 s forever (log: 90+ generations) instead of recovering quietly;
//      now the cap switches to a SLOW 60 s retry (auto-recovery when the
//      host returns, no endless fast loop).
//  (b) the error dialog's "Reload extension" called _co(2) = type 55 PLUS a
//      page-side chrome.runtime.reload() (double-reload race); it must use
//      the Emergency Repair path _co(1) (type 55 -> SW restarts itself).
//  (c) fresh install: the settings page opens before the SW connects, so the
//      nativeConfigReady transition event arrives before the install pane
//      registers its listener — the pane stayed until F5. mv3_shim.js now
//      watches the storage flag while the pane is shown.
try {
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const bad7 = [];
  // (a) slow retry after the cap
  if (!/setTimeout\(connect, 60000\)/.test(sw)) bad7.push('slow 60 s retry missing in scheduleRetry');
  if (!/slow 60 s retry/.test(sw)) bad7.push('slow-retry log message missing in onDisc');
  if (/stopping auto-retry/.test(sw)) bad7.push('old "stopping auto-retry" message still present');
  if (!/errors >= __acMaxNeverConnectedFailures/.test(sw)) bad7.push('failure cap check missing');
  // (b) dialog button = Emergency Repair path
  const f2 = fs.readFileSync(path.join(MV3, 'file2.js'), 'utf8');
  if (!/natHostNotFound/.test(f2)) bad7.push('natHostNotFound dialog missing in file2.js');
  if (!/_co\(1,!0\)/.test(f2)) bad7.push('dialog Reload button does not use the repair path (_co(1))');
  if (/_co\(2,!0\)/.test(f2)) bad7.push('dialog still uses the plain double-reload path (_co(2))');
  // (c) install-pane watcher (mv3_shim.js, page-only — NOT in the bundle)
  const shim = fs.readFileSync(path.join(MV3, 'mv3_shim.js'), 'utf8');
  if (!/install pane shown but the native is up/.test(shim)) bad7.push('install-pane watcher missing in mv3_shim.js');
  if (!/ac-install-done/.test(shim)) bad7.push('watcher does not dispatch ac-install-done');
  // (d) stale-UI self-heal (2026-10-11, user report): a page that booted
  //     without the native must leave the install/waiting UI on reconnect, and
  //     the two known stale windows must close themselves
  if (!/__acBootNoNative/.test(shim)) bad7.push('boot-state capture missing in mv3_shim.js');
  if (!/reconnect: page booted without the native/.test(shim)) bad7.push('reconnect transition missing in mv3_shim.js');
  if (!/closing a stale native-status window/.test(shim)) bad7.push('stale-dialog close missing in mv3_shim.js');
  if (!/Native Component not working/.test(shim) || !/Starting Native Component/.test(shim)) {
    bad7.push('stale-dialog text match incomplete in mv3_shim.js');
  }
  // the mid-uninstall reconnect must not re-open the settings UI: the marker is
  // set by __acUninstallNative and cleared on the reinstall connect
  if (!/__acUninstalling: 1/.test(sw)) bad7.push('__acUninstalling marker not set on uninstall');
  if (!/__acUninstalling: 0/.test(sw)) bad7.push('__acUninstalling marker not cleared on reinstall');
  if (!/__acUninstalling/.test(shim)) bad7.push('watcher does not honor the __acUninstalling marker');
  // (e) zone keepalive guard (2026-10-11): no helper connects while the main
  //     native is down (removes the 2.5 s failed connectNative + lastError noise)
  //     2026-10-25: the keepalive pings with `noShare` - its answer must never
  //     become the zone gate's answer for a wheel.
  if (!/if \(!connected\) return;\s*try \{ __acZoneAsk\(300, true\); \} catch \(e\) \{\}/.test(sw)) {
    bad7.push('zone keepalive connected-guard missing in sw.js');
  }
  check('reconnect cap -> slow retry + dialog repair path + install-pane race (2026-10-11)',
    bad7.length === 0, bad7.length ? bad7.join('; ') : 'sw.js + file2.js + mv3_shim.js wiring ok');
} catch (e) {
  check('reconnect cap -> slow retry + dialog repair path + install-pane race (2026-10-11)',
    false, e.message.split('\n')[0]);
}

// ---------- B64. Gesture display: type 90 re-pushed after the config chain (2026-10-15) ----------
// The first type-90 push of a session races the native port (the icon
// generation is async and can finish before the handshake), so the in-SW
// configLoaded handler — the end of the `_lr`/`_Gf` chain, when the native is
// up — must re-push the icons. The send also logs its icon count, so a live
// session can be diagnosed from the SW console alone
// (`[AC-MV3] _6t type 90 enabled=… icons=… size=…`).
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const repushOk = sw.includes("if (typeof __acPushGestureDisplay === 'function') { try { __acPushGestureDisplay(); } catch (e) {} }");
  const logOk = sw.includes('[AC-MV3] _6t type 90 enabled=');
  check('gesture display: type 90 re-pushed after the config chain + send logged (2026-10-15)',
    repushOk && logOk, 'repush=' + repushOk + ' log=' + logOk);
}

// ============================================================================
// B65..B71 - the 2026-12-28/29 scripting-bridge hardening. Every mechanism
// the change introduced gets (a) a static pin, in the shipped file AND in
// sw_core_bundle.js when that file is part of the bundle, and (b) where the
// mechanism is logic rather than a string, a BEHAVIOURAL test that extracts the
// real function from the shipped source and runs it in a vm — a grep can prove a
// line exists, only a run proves it decides the right way.
// Cases (the 2026-12-28/29 case notes): runInPageCtx channel, sender.id
// gate, execResult guards, web_accessible_resources + sandbox token, the
// hover-element probe capability, the "Allow user scripts" latch.
// ----------------------------------------------------------------------------
// Shared helper: return the text of the {...} block that STARTS at `marker`
// (marker must point at the `{`), skipping // and /* */ comments and string and
// template literals so a brace inside text cannot break the count. null if the
// braces never balance — a caller that gets null FAILS, it never tests nothing.
function acBraceBlock(src, marker) {
  const open = src.indexOf('{', marker);
  if (open < 0) return null;
  let depth = 0, i = open, quote = null, line = false, block = false;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (line) { if (c === '\n') line = false; continue; }
    if (block) { if (c === '*' && n === '/') { block = false; i++; } continue; }
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { line = true; i++; continue; }
    if (c === '/' && n === '*') { block = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return null;
}
// Remove // and /* */ comments (string/template aware) so a pin can test CODE and
// not the prose that explains it: the V4 comment literally quotes the pre-fix
// `p.tabId &&` spelling, which made a naive grep report a regression that was not
// in the code.
function acStripComments(src) {
  let out = '', i = 0, quote = null, line = false, block = false;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (line) { out += c === '\n' ? c : ' '; if (c === '\n') line = false; continue; }
    if (block) { if (c === '*' && n === '/') { block = false; i++; } out += ' '; continue; }
    if (quote) {
      out += c;
      if (c === '\\') { out += src[++i] || ''; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { line = true; out += ' '; continue; }
    if (c === '/' && n === '*') { block = true; out += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c;
  }
  return out;
}
// Slice from a marker to the next occurrence of `endAt` (inclusive of nothing
// after it). Used to pull out a contiguous run of top-level consts.
function acSlice(src, fromMarker, toMarker) {
  const a = src.indexOf(fromMarker);
  if (a < 0) return null;
  const b = src.indexOf(toMarker, a);
  if (b < 0) return null;
  return src.slice(a, b);
}
// Which files are inside sw_core_bundle.js? Verified empirically below, so a
// "must also be in the bundle" pin never silently compares against nothing.
// `.text` is the raw file, `.code` is the same bytes with comments blanked — every
// marker assertion uses `.code`, because the bundle carries the same explanatory
// comments as the standalone files (quoting the very strings the pins look for).
const AC_BUNDLED = (() => {
  try {
    const b = fs.readFileSync(path.join(MV3, 'sw_core_bundle.js'), 'utf8');
    return { bundled: true, text: b, code: acStripComments(b) };
  } catch (e) { return { bundled: false, text: '', code: '' }; }
})();

// ---------- B65. V3: extension→extension messaging is authenticated (2026-12-28) ----------
// The extension id is FIXED in manifest.json, so any installed extension can
// chrome.runtime.sendMessage(ourId, …) without a permission; the SW and the
// bundle's content-side listener therefore gate on the sender id. Live proof
// (second minimal extension sending postMsg/execUserFunc/acEvtToUserScript/
// funcCode): all four ignored, "foreign extension ignored" logged once each.
{
  const bad = [];
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const swC = acStripComments(sw);   // gate text must be found in CODE, not in its comment
  if (!/sender && typeof sender\.id === "string" && sender\.id !== chrome\.runtime\.id/.test(swC)) {
    bad.push('sw.js: no sender.id !== chrome.runtime.id gate');
  }
  if (!swC.includes('runtime message from foreign extension ignored')) {
    bad.push('sw.js: the gate logs nothing — a silent drop cannot be diagnosed live');
  }
  if (!/return false;/.test(swC.slice(swC.indexOf('runtime message from foreign extension ignored'),
    swC.indexOf('runtime message from foreign extension ignored') + 400))) {
    bad.push('sw.js: the gate must return false (other listeners still see the message)');
  }
  // file48 (bundled): the same rule, spelled with the bundle's own id variable.
  const f48 = fs.readFileSync(path.join(MV3, 'file48.js'), 'utf8');
  const idVar = (f48.match(/c\.id!==(_[A-Za-z0-9_$]+)/) || [])[1];
  if (!idVar) bad.push('file48.js: no `c.id!==<id var>` gate found (read the real name, do not guess)');
  if (idVar && !AC_BUNDLED.bundled) bad.push('sw_core_bundle.js unreadable — the file48 parity pin cannot run');
  if (idVar && AC_BUNDLED.bundled && !AC_BUNDLED.code.includes('c.id!==' + idVar)) {
    bad.push('sw_core_bundle.js: the file48 gate (c.id!==' + idVar + ') is MISSING from the bundle — stale bundle');
  }
  // file42 (content script, NOT bundled): the relay gate must compare against OUR id.
  // Requiring "some comparison" is not enough — `d.id!==d.id` is textually identical
  // and always false, i.e. the gate is gone while the grep still matches.
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const f42gate = (f42.match(/if\s*\(\s*d\s*&&\s*"string"==typeof d\.id\s*&&\s*d\.id!==([A-Za-z0-9_.$]+)\s*\)\s*return false/) || [])[1];
  if (!f42gate) bad.push('file42.js: no d.id!==<runtime.id> gate on the relay (read the real name from the source)');
  else if (!/runtime\.id$/.test(f42gate)) {
    bad.push('file42.js: the relay gate compares the sender id against ' + f42gate + ', not the extension id (runtime.id)');
  }
  check('V3 sender.id gate: sw.js + file48.js (+bundle) + file42.js (2026-12-28)',
    bad.length === 0, bad.length ? bad.join('; ')
      : 'sw gate + file48 c.id!==' + idVar + ' in bundle + file42 d.id!==' + f42gate);
}

// ---------- B66. V4: the execResult relay cannot be answered by another frame (2026-12-28) ----------
// Static half: presence must be Number.isInteger, not truthiness — `p.tabId &&`
// skipped the check when the id was 0/undefined. Behavioural half: extract the
// REAL branch from sw.js and drive it with forged senders (wrong tab, wrong
// frame, frameId missing, and the honest sender) and assert drop/accept.
{
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const marker = sw.indexOf('if (m.__acUs === "execResult")');
  const bad = [];
  if (marker < 0) { bad.push('sw.js: the __acUs==="execResult" branch is gone'); }
  else {
    if (!sw.includes('Number.isInteger(p.tabId)') || !sw.includes('Number.isInteger(p.frameId)')) {
      bad.push('the tab/frame presence test is not Number.isInteger');
    }
    // The pre-fix spelling was `if (p.tabId && sTab !== p.tabId)` — truthiness, which
    // skips the check when the value is 0/undefined. Checked on COMMENT-FREE code:
    // the comment above the guard QUOTES that old spelling, so grepping the raw text
    // reports a regression that is not in the code.
    if (/\bp\.tabId &&/.test(acStripComments(sw).slice(
      acStripComments(sw).indexOf('if (m.__acUs === "execResult")'),
      acStripComments(sw).indexOf('if (m.__acUs === "execResult")') + 2600))) {
      bad.push('truthiness `p.tabId &&` is back');
    }
    const body = acBraceBlock(sw, marker);
    if (!body) bad.push('could not extract the execResult branch to run it');
    else {
      // Run the shipped code. A pending entry always carries integers (the SW
      // registered it); the sender is whatever the caller hands us.
      const sent = [], dropped = [];
      const consoleStub = { warn: s => dropped.push(String(s)), log: () => {}, error: () => {} };
      const chromeStub = { tabs: { sendMessage: (tid, msg, opts, cb) => { sent.push({ tid, msg, opts }); if (cb) cb(); } }, runtime: {} };
      let runErr = null;
      try {
        // The branch ends with an unconditional `return;`, so the verdict is read from
        // SIDE EFFECTS (pending entry deleted / relay call made), never from a value
        // appended after that return — an appended `return {...}` is dead code and the
        // first version of this test "measured" undefined for every case.
        const handler = new Function('__acUsExecPending', 'console', 'chrome', 'clearTimeout', 'm', 'sender', body);
        const mkPending = () => {
          const p = new Map();
          p.set('id-1', { tabId: 11, frameId: 3, timer: 0, resolve: () => {} });
          return p;
        };
        const cases = [
          ['honest sender', { tab: { id: 11 }, frameId: 3 }, 'accept'],
          ['forged tab id', { tab: { id: 99 }, frameId: 3 }, 'drop'],
          ['forged frame id', { tab: { id: 11 }, frameId: 9 }, 'drop'],
          ['frameId missing', { tab: { id: 11 } }, 'drop'],
          ['tab missing', { frameId: 3 }, 'drop'],
          ['sender undefined', undefined, 'drop'],
        ];
        for (const [name, sender, want] of cases) {
          const pending = mkPending(); sent.length = 0; dropped.length = 0;
          handler(pending, consoleStub, chromeStub, () => {}, { __acUs: 'execResult', id: 'id-1', body: {} }, sender);
          const relayed = sent.length === 1 && sent[0].tid === 11 && !!sent[0].opts && sent[0].opts.frameId === 3;
          const accepted = relayed && !pending.has('id-1');
          const got = accepted ? 'accept' : 'drop';
          if (got !== want) bad.push(name + ': expected ' + want + ', got ' + got +
            ' (pendingLeft=' + pending.has('id-1') + ' sent=' + sent.length + ' drops=' + dropped.length + ')');
          if (want === 'drop' && dropped.length === 0) bad.push(name + ': dropped silently — no log line');
          if (want === 'accept' && dropped.length) bad.push(name + ': the honest sender was logged as a drop');
        }
      } catch (e) { runErr = e; bad.push('running the branch threw: ' + (e && e.message)); }
    }
  }
  check('V4 execResult tab/frame guards: static + forged-sender behaviour (2026-12-28)',
    bad.length === 0, bad.length ? bad.join('; ') : 'honest accepted, forged tab/frame/missing dropped and logged');
}

// ---------- B67. V5: the sandbox is closed by the manifest, not by the token (2026-12-28) ----------
// *.html is OUT of web_accessible_resources (that is the control); acTok is
// spam suppression on top, and each embedding side mints its OWN per-document
// token. A page that embeds its own file23.html chooses both sides of the token
// comparison, so the token must never be described — or pinned — as the boundary.
{
  const bad = [];
  const man = JSON.parse(fs.readFileSync(path.join(MV3, 'manifest.json'), 'utf8'));
  const war = man.web_accessible_resources || [];
  const res = war.flatMap ? war.flatMap(e => e.resources || []) : [].concat.apply([], war.map(e => e.resources || []));
  const want = ['AutoCtrl/*', 'res/*'];
  if (res.length !== want.length || !want.every(w => res.includes(w))) {
    bad.push('web_accessible_resources is ' + JSON.stringify(res) + ', expected exactly ' + JSON.stringify(want));
  }
  if (res.some(r => /\.html$/.test(r) || r === '*.html')) bad.push('a *.html entry is back in WAR — the page can iframe the sandbox again');
  if (!war.every(e => Array.isArray(e.matches) && e.matches.length)) bad.push('WAR entry without matches[] — it would be world-readable');
  // file42: the sandbox branch filters on the token, and the token comes from the URL.
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  if (!/__acSbTok\s*=\s*\(new URLSearchParams\(location\.search\)\)\.get\("acTok"\)/.test(f42.replace(/\s+/g, ' '))) {
    bad.push('file42.js: the sandbox token is not read from the ?acTok= query');
  }
  if (!/a\.data\.acTok===__acSbTok/.test(f42)) bad.push('file42.js: the sandbox listener does not require the token');
  // Behavioural half: run the REAL listener body with fake posts. The grep above is
  // satisfied by `a.data.acTok===__acSbTok||1`, which still "requires the token" as
  // text and accepts everything at runtime — only driving it catches that.
  const sbCond = f42.indexOf('a.data.acTok===__acSbTok');
  const sbReg = sbCond < 0 ? -1 : f42.lastIndexOf('window.addEventListener("message",a=>{', sbCond);
  if (sbReg < 0) bad.push('file42.js: the sandbox message listener was not found next to the token check');
  else {
    const sbBody = acBraceBlock(f42, sbReg + 'window.addEventListener("message",a=>'.length);
    if (!sbBody) bad.push('file42.js: the sandbox listener body could not be extracted');
    else {
      try {
        const runSb = new Function('a', 'u', 'parent', '__acSbTok', sbBody);
        const TOK = 'tok-7';
        const cases = [
          ['honest post (token matches)', { data: { acTok: TOK, pingId: 7 } }, 1],
          ['foreign post (other token)', { data: { acTok: 'other', pingId: 7 } }, 0],
          ['post without the token field', { data: { pingId: 7 } }, 0],
          ['token is undefined while a token is minted', { data: { acTok: undefined, pingId: 7 } }, 0],
          ['no data at all', {}, 0],
          ['data is not an object', { data: 'funcCode=…' }, 0],
        ];
        for (const [name, a, want] of cases) {
          const calls = [];
          const parentStub = { postMessage: p => calls.push(p) };
          runSb(a, d => calls.push({ relayed: d }), parentStub, TOK);
          const n = calls.filter(c => c && c.relayed !== undefined).length;
          if (n !== want) bad.push(name + ': expected ' + want + ' u() call(s), got ' + n);
        }
      } catch (e) { bad.push('running the sandbox listener threw: ' + (e && e.message)); }
    }
  }
  // offscreen + file48 are the two embedders; each must mint its OWN token and stamp it.
  const off = fs.readFileSync(path.join(MV3, 'offscreen.js'), 'utf8');
  // Tested on COMMENT-FREE source: the header comment of offscreen.js explains the
  // token and contains "(?acTok=…)", so a raw grep is satisfied by prose — that is how
  // the first version of this pin stayed green after the iframe URL lost its token.
  const offC = acStripComments(off);
  if (!/__acSbTok\s*=\s*['"]t['"]/.test(offC.replace(/\s+/g, ' '))) bad.push('offscreen.js: no per-document __acSbTok mint');
  if (!/bgIframe\.src\s*=\s*chrome\.runtime\.getURL\(\s*['"]file23\.html['"]\s*\)\s*\+\s*['"]\?acTok=['"]\s*\+\s*encodeURIComponent\(\s*__acSbTok\s*\)/.test(offC)) {
    bad.push('offscreen.js: the sandbox iframe URL does not carry the token (expected file23.html + "?acTok=" + encodeURIComponent(__acSbTok))');
  }
  if (!/\{\s*acTok:\s*__acSbTok\s*\}|\bacTok:\s*__acSbTok\b/.test(offC)) bad.push('offscreen.js: relayed messages are not stamped');
  const f48 = fs.readFileSync(path.join(MV3, 'file48.js'), 'utf8');
  if (!/const __acSbTok=/.test(f48)) bad.push('file48.js: no per-document __acSbTok mint');
  if (!/a\.acTok=__acSbTok/.test(f48)) bad.push('file48.js: forwarded posts are not stamped with the token');
  // Bundle parity for the two bundled files (file42/offscreen are NOT bundled).
  if (AC_BUNDLED.bundled) {
    if (!AC_BUNDLED.code.includes('const __acSbTok=')) bad.push('sw_core_bundle.js: file48 __acSbTok mint missing');
    if (!AC_BUNDLED.code.includes('a.acTok=__acSbTok')) bad.push('sw_core_bundle.js: file48 token stamp missing');
  } else bad.push('sw_core_bundle.js unreadable');
  check('V5 WAR narrowed to AutoCtrl/*+res/* with no *.html, per-document sandbox token in file42/offscreen/file48 (+bundle) (2026-12-28)',
    bad.length === 0, bad.length ? bad.join('; ') : 'WAR=' + JSON.stringify(res) + ', token minted+stamped on both embedders');
}

// ---------- B68. V6: the hover probe is answered over chrome.runtime and slotted by an SW-minted capability ----------
// REWRITTEN 2026-12-31, behavioural (the B46/B69 pattern). The old B68 was eight greps on the
// 2026-12-28 mitigation (`noTok`, the token on the up-relay, the tokenless down-relay) that
// b3c09ec plus the depth-trust fix deleted, so it was RED AT HEAD — red because the build is fine
// and the protocol it described is gone (the same failure mode as B69). A grep also cannot express
// what the closure actually is: the page's only channel into a child frame is the parent's
// contentWindow.postMessage, so the request half has to be MODELLED, not pattern-matched.
// WHAT RUNS: the SHIPPED bytes. mv3-build/file43.js is loaded verbatim once PER FRAME (each frame
// is its own vm context = its own ISOLATED world, which is precisely what makes __acProbeTok and
// the __acUsedCaps store invisible to the page), and the aggregation block plus the real `_3e` are
// sliced out of mv3-build/file70.js and run in a third context. Real listeners, real message flow,
// real timers on a controllable clock. Stand-ins are only chrome.* and the bundle globals file70
// expects: _Yk (runtime.onMessage / tabs.sendMessage), _Tj (our id), _Lk/_Vy (native 330 →
// {mouse, win}), _aj/_cd (the profile lookup), _wj (the file43 injection), _Jw, _Aw, and
// setTimeout/clearTimeout (the clock the settle window and the absolute cap run on). `_we`/`_us`
// are NOT stubbed: `_3e`'s generator is driven by runGen, which invokes every yielded value as the
// callback-style function the shipped `_us` would, so a mis-modelled yield makes the probe never
// resolve and the case goes RED instead of passing silently.
// THE HARNESS NEVER ASSUMES WHAT IT MUST PROVE (the three things an earlier driver faked):
//  · index 0 is asserted from the RESOLVED array, and the page-precedence cases race a real
//    postMessage against the extension's own relay (relays can be held and flushed), so "the page
//    wins the slot when it posts first / loses when it posts last" is measured, not queued by us;
//  · __acProbeListenerOk is only ever READ (through vm, never through a harness field) and the
//    false direction is produced by making the mock's addListener THROW, so the value comes from
//    the shipped try/catch, not from a mock default the harness wrote;
//  · `source` is a real window identity: a self-post (source === the frame's own window) is a
//    separate case from a parent post, and `a.source != parent` is what rejects it.
// THE DOM MODEL IS REAL ENOUGH TO MATTER: elementsFromPoint returns the frame's hit list, only the
// topmost hit is turned into an entry by the shipped walk (plus its ancestors, which is why the
// chain contains both IFRAME and A entries), contains() follows real ancestry (a stub that returns
// true reorders g and fakes the index-0 result), and the relay point is computed by the shipped
// arithmetic from getBoundingClientRect + computed border/padding.
// THE CASES (the names are what Test/ac_pin_mutation_test.js targets): deep-chain (deepest-first
// index 0 is what file95 _Ut/_ji matches; the 330-derived point; the frame-0 start; the token
// broadcast before the probe; the allFrames injection; the parent-transformed relay point; no throw
// anywhere; the per-tab map cleaned up) · race-page-wins / race-late (documented page influence and
// first-answer-wins, both on the real postMessage channel) · no-capability (an answer-shaped flood
// is inert) · self-post (a frame never accepts its own post) · capability (a consumed capability
// answers once, the documented drop reason) · probeSeq (the page cannot name a depth) · last (the
// chain-end flag is the consuming frame's DOM decision; no IFRAME hit → no deeper capability) ·
// contiguity (the early close needs 0..maxSeq filled) · gate (sender.id, sender.tab.id, top from
// frame 0 only, depth 0 once, probe-id, unknown capability, other message shapes keep the channel) ·
// payload (32/3/2048 validated before merging, a bad payload contributes nothing) · unable (a
// malformed point never throws and spends the capability; a missing point never starts anything) ·
// per-tab (two probes never resolve each other) · timers (silence resolves [] at the cap, a gap at
// the settle window) · lastError (drops are answered too, so no frame logs Unchecked
// runtime.lastError) · listenerOk (a refused registration is observable, never a silent []).
// ONE source-level assertion is kept deliberately: the merge must stay a DESCENDING sort by seq —
// index 0 is what _Ut/_ji(e,0,1)/_ji(e,0,2) matches in file95, and an insertion-order merge changes
// the matched element without crashing anything, so behaviour alone could miss it.
{
  const bad = [];
  const f43 = fs.readFileSync(path.join(MV3, 'file43.js'), 'utf8');
  const f70 = fs.readFileSync(path.join(MV3, 'file70.js'), 'utf8');
  const EXT = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';   // only the identity matters (the sender.id gate)
  const js = v => { try { return JSON.stringify(v); } catch (e) { return String(v); } };

  if (!/\.\s*slice\s*\(\s*\)\s*\.sort\(\s*\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>\s*\2\s*\.seq\s*-\s*\1\s*\.seq\s*\)/.test(f70)) {
    bad.push('file70.js: __acProbeList no longer merges by a DESCENDING sort on seq — index 0 is what file95 _Ut/_ji matches');
  }
  const AGG0 = f70.indexOf('const __acProbeSettleMs');
  const AGG1 = f70.indexOf('let _3e=_we(');
  let aggSrc = null, genSrc = null;
  if (AGG0 < 0 || AGG1 <= AGG0) bad.push('file70.js: the probe aggregation block could not be located — the design changed again, rewrite this pin');
  else aggSrc = f70.slice(AGG0, AGG1);
  {
    const head = f70.indexOf('function*(a,b=!1){', AGG0 < 0 ? 0 : AGG0);
    if (head < 0) bad.push('file70.js: the _3e generator could not be located — rewrite this pin');
    else {
      const body = acBraceBlock(f70, head + 'function*(a,b=!1)'.length);
      if (body === null) bad.push('file70.js: the _3e body never closes — extraction aborted');
      else genSrc = 'function*(a,b=!1){' + body + '}';
    }
  }
  if (AC_BUNDLED.bundled) {
    if (aggSrc && !AC_BUNDLED.code.includes(acStripComments(aggSrc))) bad.push('sw_core_bundle.js: the file70 probe aggregation is NOT the shipped bytes — stale bundle, rebuild per Docs/BUNDLE-BUILD.md');
    if (genSrc && !AC_BUNDLED.code.includes(acStripComments(genSrc))) bad.push('sw_core_bundle.js: the file70 _3e is NOT the shipped bytes — stale bundle');
  } else bad.push('sw_core_bundle.js unreadable');
  const BOUNDS = (() => {
    const num = n => { const mm = new RegExp(n + '\\s*=\\s*(\\d+)').exec(aggSrc || ''); return mm ? +mm[1] : null; };
    const c = { settleMs: num('__acProbeSettleMs'), maxMs: num('__acProbeMaxMs'), maxHops: num('__acProbeMaxHops'), maxEntries: num('__acProbeMaxEntries'), maxStr: num('__acProbeMaxStr'), maxUnable: num('__acProbeMaxUnable') };
    const mm43 = /const __acMaxRelayPosts\s*=\s*(\d+)/.exec(f43);
    c.maxRelayPosts = mm43 ? +mm43[1] : null;
    if (c.settleMs !== 250 || c.maxMs !== 1500 || c.maxHops !== 16 || c.maxEntries !== 32 || c.maxStr !== 2048 || c.maxUnable !== 2 || c.maxRelayPosts !== 4) {
      bad.push('file70.js/file43.js: the probe bounds moved off 250/1500/16/32/2048/2/4: ' + js(c) + ' — the cases below and Docs/GOTCHAS.md must both move in the same change');
    }
    return c;
  })();

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    check('V6 hover probe: answers over chrome.runtime, slotted by an SW-minted capability, deepest-first merge, page influence only where documented (2026-12-31)',
      bad.length === 0, bad.length ? bad.join('; ') : 'shipped file43 loaded per isolated world + shipped file70 aggregation/_3e run in-process (20 cases)');
  };
  if (!(aggSrc && genSrc)) { finish(); } else {
    const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
    const runGen = gen => new Promise((resolve, reject) => {
      const fail = x => { let t; try { t = gen.throw(x); } catch (e) { return reject(e); } if (t.done) return resolve(t.value); return fail(x); };
      const step = v => {
        let s;
        try { s = gen.next(v); } catch (e) { return reject(e); }
        if (s.done) return resolve(s.value);
        const y = s.value;
        if (typeof y !== 'function') return Promise.resolve(y).then(step, reject);
        let used = false;
        try {
          y(x => { if (!used) { used = true; Promise.resolve().then(() => step(x)); } },
            x => { if (!used) { used = true; Promise.resolve().then(() => fail(x)); } });
        } catch (e) { if (!used) { used = true; reject(e); } }
      };
      step(undefined);
    });
    const tick = () => new Promise(res => setImmediate(res));

    // ---------------------------------------------------------------- the model
    function makeModel(cfg) {
      cfg = cfg || {};
      const tabId = cfg.tabId == null ? 7 : cfg.tabId;
      const timers = [];
      let now = 0, tseq = 0;
      const clock = {
        setTimeout: (fn, ms) => { const t = { fn, due: now + (+ms || 0), id: ++tseq, cleared: false }; timers.push(t); return t.id; },
        clearTimeout: id => { const t = timers.find(x => x.id === id); if (t) t.cleared = true; },
        advance: ms => {
          const target = now + ms;
          for (;;) {
            const due = timers.filter(t => !t.cleared && t.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0];
            if (!due) break;
            now = due.due; due.cleared = true;
            try { due.fn(); } catch (e) { log.swThrew.push('timer threw ' + String((e && e.message) || e)); }
          }
          now = target;
        },
        pending: () => timers.filter(t => !t.cleared).map(t => t.due - now),
      };
      const log = { swThrew: [], consoleLines: [], tabs: [], inject: [], native: [] };
      const swListeners = [];
      const frames = [], byId = {};

      // real ancestry + real contains(): a contains() that always returns true makes the shipped
      // l() insert the IFRAME entry BELOW the A entry, i.e. it fabricates index 0
      const mkEl = spec => {
        // the element plus its ancestor chain (spec.parents[0] is the immediate parent); ancestors
        // are built TOP-DOWN so every element's ancestor list is complete before contains() can be
        // asked. A contains() that always returns true makes the shipped l() reorder g, i.e. it
        // fabricates index 0, so this part of the model is load-bearing.
        const specs = [];
        let s = spec;
        while (s) { specs.push(s); s = (s.parents && s.parents.length) ? s.parents[0] : null; }
        const els = new Array(specs.length).fill(null);
        for (let i = specs.length - 1; i >= 0; i--) {
          const spec2 = specs[i], anc = els.slice(i + 1);
          const e = {
            tagName: spec2.tag, currentSrc: '', src: spec2.src || '', href: spec2.href || '',
            naturalWidth: spec2.nw || 0, naturalHeight: spec2.nh || 0, parentElement: null, shadowRoot: null,
            __anc: anc.slice(),
          };
          e.contains = o => !!o && (o === e || (Array.isArray(o.__anc) && o.__anc.indexOf(e) >= 0));
          const l = spec2.rect ? spec2.rect[0] : 0, t = spec2.rect ? spec2.rect[1] : 0;
          e.getBoundingClientRect = () => ({ left: l, top: t, width: 100, height: 20, right: l + 100, bottom: t + 20 });
          e.getElementsByTagName = () => [];
          if (i + 1 < els.length) e.parentElement = els[i + 1];
          els[i] = e;
        }
        return els[0];
      };
      const deliverMain = (f, data, source) => {
        f.mainCount++;
        f.lastDeliver = {
          listeners: f.main.length, sourceIsParent: source === f.ctx.parent, sourceIsSelf: source === f.win,
          keys: Object.keys(data || {}), capType: typeof (data && data.acCap), vpType: typeof (data && data.viewportPoint),
        };
        f.main.forEach(fn => { try { fn({ data, source }); } catch (e) { f.errors.push('message listener threw ' + String((e && e.message) || e)); } });
      };
      const deliverRuntime = (f, msg) => {
        f.rt.forEach(fn => { try { fn(msg, undefined, r => { f.rtResp.push(r); }); } catch (e) { f.errors.push('runtime listener threw ' + String((e && e.message) || e)); } });
      };
      const deliverSW = (msg, sender, onReply) => {
        let answered = false, reply = null;
        swListeners.forEach(fn => {
          try { fn(msg, sender, r => { answered = true; reply = r; log.replies.push({ msg, reply: r }); if (onReply) onReply(r); }); }
          catch (e) { log.swThrew.push('probe listener threw ' + String((e && e.message) || e)); }
        });
        return { answered, reply };
      };
      log.replies = [];
      (cfg.frames || []).forEach(spec => {
        const main = [], rt = [], sends = [], errors = [], rtResp = [];
        const win = { devicePixelRatio: cfg.dpr || 1, addEventListener: (t2, fn) => { if (t2 === 'message') main.push(fn); } };
        const rec = { point: null, count: 0 };
        const hits = spec.hits.map(h => mkEl(h, []));
        const doc = { elementsFromPoint: (...p) => { if (spec.throwAt || cfg.throwAt === spec.id) throw new Error('detached document'); rec.point = p; rec.count++; return hits.slice(); } };
        const g = {
          window: win, document: doc, location: { href: spec.url }, console: quiet,
          getComputedStyle: () => ({ borderLeftWidth: '0px', borderTopWidth: '0px', paddingLeft: '0px', paddingTop: '0px', backgroundImage: 'none' }),
          HTMLCollection: function () {},
          chrome: {
            runtime: {
              onMessage: { addListener: fn => rt.push(fn) },
              sendMessage: (msg, cb) => { if (msg && msg.acProbeAns) sends.push(msg); else log.tabs.push({ tabId, msg, opts: null, from: 'frame' }); return deliverSW(msg, { id: EXT, tab: { id: tabId }, frameId: spec.id }, cb); },
            },
          },
          top: null, parent: null,
        };
        const f = { id: spec.id, url: spec.url, win, main, rt, sends, errors, rtResp, rec, hits, spec, mainCount: 0, held: [] };
        f.ctx = vm.createContext(g);
        vm.runInContext(f43, f.ctx);                 // the SHIPPED bytes, one isolated world per frame
        frames.push(f); byId[spec.id] = f;
      });
      const heldIds = cfg.holdInto == null ? [] : (Array.isArray(cfg.holdInto) ? cfg.holdInto : [cfg.holdInto]);
      // window identities: a browser is what makes `a.source != parent` and `window == top` decidable
      frames.forEach((f, i) => { f.ctx.top = frames[0].win; f.ctx.parent = (i === 0 ? f.win : frames[i - 1].win); });
      // each frame's FIRST IFRAME element is the edge to the next frame; a frame with no partner
      // never receives its relay, which is how the STALLED model keeps a probe pending on purpose
      frames.forEach((f, i) => {
        if (i === 0) return;
        const parent = frames[i - 1];
        const host = parent.hits.find(e => e.tagName === 'IFRAME');
        if (host) {
          host.contentWindow = {
            postMessage: data => {
              f.relayPosts.push(data);
              if (heldIds.indexOf(f.id) >= 0) f.held.push(data); else deliverMain(f, data, parent.win);
            },
          };
          host.__frame = f;
        }
      });
      frames.forEach(f => { f.relayPosts = []; });
      const _Lk = (type, content, cb) => {
        log.native.push({ type, content });
        if (type === 330) return cb(cfg.mouseWin || { mouse: { x: 620, y: 520 }, win: { x: 100, y: 100, w: 1800, h: 1000 } });
        cb(undefined);
      };
      const profileKey = 'prof';
      const swCtx = vm.createContext({
        console: { log() {}, error: m => log.consoleLines.push('error:' + String(m)), info() {}, warn: msg => log.consoleLines.push('warn:' + String(msg)) },
        setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
        _Yk: {
          runtime: {
            id: EXT, lastError: null,
            onMessage: { addListener: fn => { log.registrations++; swListeners.push(fn); } },
          },
          tabs: {
            sendMessage: (t2, msg, opts, cb) => {
              log.tabs.push({ tabId: t2, msg, opts });
              const targets = (opts && typeof opts.frameId === 'number') ? frames.filter(f => f.id === opts.frameId) : frames.slice();
              targets.forEach(f => deliverRuntime(f, msg));
              if (cb) cb(undefined);
            },
          },
        },
        _Tj: EXT,
        _Vy: (a, b, c) => gg => _Lk(a, b, gg, c), _Lk,
        _Ua: 330, _hs: 16, _Ae: 0, _Qi: 8,
        _cd: { [profileKey]: { type: 'normal', activeTab: { id: tabId } } },
        _aj: () => cb => cb(profileKey),
        _wj: (t2, o) => cb => { log.inject.push(o); cb([]); },
        _Jw: a => Array.isArray(a),
        _Aw: () => {},
      });
      log.registrations = 0;
      vm.runInContext(aggSrc + '\n;globalThis.__ac3eGen = ' + genSrc + ';\n', swCtx);
      const rd = expr => vm.runInContext(expr, swCtx);
      return {
        clock, log, swCtx, frames, byId, tabId,
        probe3e: smart => runGen(swCtx.__ac3eGen(smart === undefined ? false : smart, false)),
        begin: (t2, id, fin) => rd('__acProbeBegin')(t2, id, fin),
        probes: () => rd('__acProbes'),
        probeFor: t2 => rd('__acProbes')['' + t2],
        listenerOk: () => rd('__acProbeListenerOk'),
        post: (msg, sender) => deliverSW(msg, Object.assign({ id: EXT, tab: { id: tabId }, frameId: 0 }, sender || {}), null),
        // the page channel: a post into a frame's MAIN world. `from` is a REAL window identity, so
        // a self-post (source === that frame's own window) is rejected by the shipped `a.source != parent`.
        pagePost: (frameId, data, fromId) => {
          const f = byId[frameId];
          const from = fromId === 'self' ? f.win : (byId[fromId === undefined ? frameId - 1 : fromId] || f).win;
          deliverMain(f, data, from);
        },
        relayPostsSeen: frameId => (byId[frameId] ? byId[frameId].relayPosts.slice() : []),
        heldRelays: frameId => (byId[frameId] ? byId[frameId].held.slice() : []),
        flushRelays: frameId => {
          const f = byId[frameId];
          if (!f) return 0;
          const n = f.held.length, parent = frames[frames.indexOf(f) - 1];
          f.held.splice(0).forEach(d => deliverMain(f, d, parent ? parent.win : null));
          return n;
        },
        measuredAt: frameId => (byId[frameId] ? byId[frameId].rec.point : null),
        measuredCount: frameId => (byId[frameId] ? byId[frameId].rec.count : 0),
        answersSent: frameId => (byId[frameId] ? byId[frameId].sends.filter(x => x && x.acProbeAns === 1) : []),
        pagePostsInto: frameId => (byId[frameId] ? byId[frameId].mainCount : 0),
        frameErrors: frameId => (byId[frameId] ? byId[frameId].errors : []),
        debugInfo: frameId => {
          const f = byId[frameId];
          if (!f) return null;
          return {
            listeners: f.main.length, rt: f.rt.length, sends: f.sends.length, posts: f.mainCount,
            relayPosts: f.relayPosts.length, held: f.held.length, errs: f.errors.slice(),
            isTop: vm.runInContext('window===top', f.ctx),
            tokenType: vm.runInContext('typeof window.__acProbeTok', f.ctx),
            usedCaps: vm.runInContext('window.__acUsedCaps?Object.keys(window.__acUsedCaps).length:null', f.ctx),
            lastDeliver: f.lastDeliver || null,
            parentIsSandbox: f.ctx.parent === (frames[frames.indexOf(f) - 1] || {}).win,
          };
        },
        lastReplyFor: pred => { const r = log.replies.filter(x => pred(x.msg)).pop(); return r ? r.reply : null; },
      };
    }
    // the DOM of the three frames. The topmost hit of every frame is what the shipped walk turns
    // into an entry (plus its ancestors), and a relay only exists when that topmost hit is an IFRAME.
    const TOP_A = { tag: 'A', href: 'http://127.0.0.1:18791/__TOP_ALPHA__.png' };
    const TOP_IFRAME = { tag: 'IFRAME', src: 'http://127.0.0.1:18791/child.html', rect: [10, 20], parents: [TOP_A] };
    const CHILD_A = { tag: 'A', href: 'http://127.0.0.1:18791/__CHILD_BETA__.png' };
    const CHILD_IFRAME = { tag: 'IFRAME', src: 'http://127.0.0.1:18791/grand.html', rect: [3, 4], parents: [CHILD_A] };
    const GRAND_A = { tag: 'A', href: 'http://127.0.0.1:18791/__GRAND_GAMMA__.png' };
    const URLS = {
      topPage: 'http://127.0.0.1:18791/top.html', childPage: 'http://127.0.0.1:18791/child.html', grandPage: 'http://127.0.0.1:18791/grand.html',
    };
    const ENTRY = {
      topA: ['A', 'http://127.0.0.1:18791/__TOP_ALPHA__.png', URLS.topPage],
      topIframe: ['IFRAME', 'http://127.0.0.1:18791/child.html', URLS.topPage],
      childA: ['A', 'http://127.0.0.1:18791/__CHILD_BETA__.png', URLS.childPage],
      childIframe: ['IFRAME', 'http://127.0.0.1:18791/grand.html', URLS.childPage],
      grandA: ['A', 'http://127.0.0.1:18791/__GRAND_GAMMA__.png', URLS.grandPage],
    };
    const MOUSE_WIN = { mouse: { x: 620, y: 520 }, win: { x: 100, y: 100, w: 1800, h: 1000 } };
    const fullCfg = extra => Object.assign({ tabId: 7, dpr: 1, mouseWin: MOUSE_WIN, frames: [
      { id: 0, url: URLS.topPage, hits: [TOP_IFRAME] },
      { id: 1, url: URLS.childPage, hits: [CHILD_IFRAME] },
      { id: 2, url: URLS.grandPage, hits: [GRAND_A] },
    ] }, extra || {});
    // STALLED: the child hits an IFRAME whose frame does not exist in the model, so the probe stays
    // pending with one minted, unused deeper capability — the state the slotting cases must be in.
    const stalledCfg = extra => Object.assign({ tabId: 7, dpr: 1, mouseWin: MOUSE_WIN, frames: [
      { id: 0, url: URLS.topPage, hits: [TOP_IFRAME] },
      { id: 1, url: URLS.childPage, hits: [CHILD_IFRAME] },
    ] }, extra || {});
    const HUNG = { __hung: true };
    const awaitProbe = (p, what) => Promise.race([p, new Promise(res => setTimeout(() => res(HUNG), 60))]).then(v => {
      if (v === HUNG) { bad.push('CASE ' + what + ': the probe never resolved (the model stalled without its own timeout)'); return null; }
      return v;
    });
    const chainOf = l => (Array.isArray(l) ? l.map(e => js(e)) : null);
    // 1500 ms, not the original 400 (2026-12-31): this watchdog must stay a LAST resort
    // (the per-case awaitProbe above carries the real 60 ms stall signal). It was measured
    // to fire spuriously when the harness's late synchronous pins grew: the whole chain
    // runs only after the synchronous load drains the event loop, and a watchdog armed
    // mid-load with a 400 ms deadline then fires before the chain's own timers get a
    // slice — a stall must be reported by a case timeout, a busy machine is not one.
    setTimeout(() => { if (!finished) { bad.push('the nested-frame probe model never reached the end of its cases (a case stalled without its own timeout)'); finish(); } }, 1500);

    Promise.resolve().then(async () => {
      // ================= CASE deep-chain =====================================================
      let m = makeModel(fullCfg());
      let got = await awaitProbe(m.probe3e(false), 'deep-chain');
      if (got === null) return finish();
      const want = [ENTRY.grandA, ENTRY.childIframe, ENTRY.childA, ENTRY.topIframe, ENTRY.topA];
      const flat = chainOf(got);
      if (!flat) bad.push('CASE deep-chain: _3e resolved ' + js(got) + ', expected an array');
      else {
        if (flat.join('|') !== want.map(w => js(w)).join('|')) {
          bad.push('CASE deep-chain: the chain is not the documented deepest-first merge — got [' + flat.join(' | ') + '], expected [' + want.map(w => js(w)).join(' | ') + '] (index 0 is what file95 _Ut/_ji(e,0,1) matches)');
        }
        if (flat[0] !== js(ENTRY.grandA)) bad.push('CASE deep-chain: index 0 is ' + flat[0] + ', expected the DEEPEST frame ' + js(ENTRY.grandA));
      }
      if (m.listenerOk() !== true) bad.push('CASE deep-chain: __acProbeListenerOk is ' + js(m.listenerOk()) + ' after ' + m.log.registrations + ' registration attempt(s); the shipped block must report true');
      if (m.log.registrations !== 1) bad.push('CASE deep-chain: the probe listener registered ' + m.log.registrations + ' times, expected exactly 1');
      if (!m.log.native.some(n => n.type === 330)) bad.push('CASE deep-chain: the probe never asked native 330 for mouse+win');
      const start = m.log.tabs.find(t => t.msg && t.msg.acProbeStart);
      const bcast = m.log.tabs.find(t => t.msg && 'acProbeTok' in t.msg);
      if (!start) bad.push('CASE deep-chain: no {acProbeStart} was ever sent');
      else {
        if (!start.opts || start.opts.frameId !== 0) bad.push('CASE deep-chain: the start went to ' + js(start.opts) + ', expected {frameId:0}');
        if (js(start.msg.viewportPoint) !== js([520, 420])) bad.push('CASE deep-chain: the start carried viewportPoint ' + js(start.msg.viewportPoint) + ', expected [520,420] = mouse - win from 330');
        if (typeof start.msg.token !== 'string' || !start.msg.token) bad.push('CASE deep-chain: the start carried no per-probe token');
        if (start.msg.smartMode !== false) bad.push('CASE deep-chain: smartMode was ' + js(start.msg.smartMode));
      }
      if (!bcast) bad.push('CASE deep-chain: the {acProbeTok} broadcast was never sent');
      else if (start && m.log.tabs.indexOf(bcast) > m.log.tabs.indexOf(start)) bad.push('CASE deep-chain: the token broadcast must come BEFORE the probe');
      if (!m.log.inject.some(o => o && o.file === 'file43.js' && o.allFrames === true)) bad.push('CASE deep-chain: file43 was not injected into all frames: ' + js(m.log.inject));
      if (js(m.measuredAt(0)) !== js([520, 420])) bad.push('CASE deep-chain: the top frame measured at ' + js(m.measuredAt(0)) + ', expected [520,420]');
      if (js(m.measuredAt(1)) !== js([510, 400])) bad.push('CASE deep-chain: the child was measured at ' + js(m.measuredAt(1)) + ', expected the parent-transformed [510,400]');
      if (js(m.measuredAt(2)) !== js([507, 396])) bad.push('CASE deep-chain: the grandchild was measured at ' + js(m.measuredAt(2)) + ', expected [507,396]');
      if (m.log.swThrew.length) bad.push('CASE deep-chain: the SW probe listener threw: ' + js(m.log.swThrew));
      [0, 1, 2].forEach(id => { if (m.frameErrors(id).length) bad.push('CASE deep-chain: frame ' + id + ' threw: ' + js(m.frameErrors(id))); });
      if (Object.keys(m.probes()).length) bad.push('CASE deep-chain: a resolved probe stayed in the per-tab map: ' + js(Object.keys(m.probes())));
      const topAns = m.answersSent(0)[0];
      if (!topAns || topAns.top !== 1 || !Array.isArray(topAns.elemsFromPoint)) bad.push('CASE deep-chain: the top frame did not answer as the top of the chain: ' + js(m.answersSent(0)));
      if (topAns && topAns.last !== 0) bad.push('CASE deep-chain: the top frame claimed last=' + js(topAns.last) + ' although its own hit was an IFRAME');
      if (bcast && topAns && topAns.probeId !== bcast.msg.acProbeTok) bad.push('CASE deep-chain: the top answer carried probeId ' + js(topAns.probeId) + ' but the broadcast token was ' + js(bcast.msg.acProbeTok) + ' — the answer does not prove it belongs to THIS probe');
      const deepAns = m.answersSent(2)[0];
      if (deepAns && deepAns.last !== 1) bad.push('CASE deep-chain: the deepest frame did not set last:1 from its own DOM: ' + js(deepAns));

      // ================= CASE race-page-wins (documented page influence) =====================
      // relays are held, so the ONLY post that reaches frame 2 is the page's own re-post of the
      // capability it observed in the relay aimed at its child: the hop's point is then page-chosen
      // (the file43 header calls this out as raceable BY DESIGN) and the chain must still resolve.
      m = makeModel(fullCfg({ holdInto: 2 }));
      const pR = m.probe3e(false);
      await tick();
      const held12 = m.heldRelays(2).concat();
      if (!held12.length) bad.push('CASE race-page-wins: the child never relayed a capability to its own child, so the page had nothing to observe: ' + js(m.relayPostsSeen(2)));
      else {
        const cap = held12[0].acCap;
        if (typeof cap !== 'string') bad.push('CASE race-page-wins: the relay carried no string acCap: ' + js(held12[0]));
        const before = m.measuredCount(2);
        m.pagePost(2, { viewportPoint: [42, 43], acCap: cap, smartMode: false });   // the parent page re-posts with ITS OWN point
        if (m.measuredAt(2) && js(m.measuredAt(2)) !== js([42, 43])) bad.push('CASE race-page-wins: the page-posted point was not used for the hop: ' + js(m.measuredAt(2)));
        if (m.measuredCount(2) === before) bad.push('CASE race-page-wins: the page re-post never reached elementsFromPoint — the observer is blind, the verdict below would come from silence');
        const sentByPage = m.answersSent(2).filter(s => s.acCap === cap);
        if (sentByPage.length !== 1) bad.push('CASE race-page-wins: the re-posted capability produced ' + sentByPage.length + ' answers, expected 1 (canary: observer fired ' + m.pagePostsInto(2) + ' times)');
        const flushed = m.flushRelays(2);           // the extension's own relay arrives AFTER the page's
        if (flushed !== 1) bad.push('CASE race-page-wins: the held extension relay count is ' + flushed + ', expected 1');
        if (m.answersSent(2).filter(s => s.acCap === cap).length !== 1) bad.push('CASE race-page-wins: a late extension relay for a CONSUMED capability was answered as well (first answer must win)');
      }
      const gotR = await awaitProbe(pR, 'race-page-wins');
      if (gotR !== null) {
        const f = chainOf(gotR);
        if (f.indexOf(js(ENTRY.grandA)) < 0) bad.push('CASE race-page-wins: the page-posted hop lost the deepest entry: ' + f.join(' | '));
        if (f[0] !== js(ENTRY.grandA)) bad.push('CASE race-page-wins: index 0 is ' + f[0] + ', expected the deepest frame ' + js(ENTRY.grandA));
      }

      // ================= CASE race-late (first answer wins, the page loses) ==================
      // no holding: the extension's own relay is delivered first, so a page re-post of the same
      // capability afterwards must produce NO second answer and no second measurement
      m = makeModel(fullCfg());
      const pL = m.probe3e(false);
      await tick();
      const seen = m.relayPostsSeen(2);
      if (!seen.length || typeof seen[0].acCap !== 'string') bad.push('CASE race-late: the legitimate relay was never posted, so "the page loses" would be proved from silence: ' + js(m.relayPostsSeen(2)));
      else {
        const cap = seen[0].acCap;
        const before = m.answersSent(2).length, beforeMeas = m.measuredCount(2);
        m.pagePost(2, { viewportPoint: [11, 12], acCap: cap, elemsFromPoint: [['A', 'FORGED', 'x']], last: 1, probeSeq: 0 });
        if (m.answersSent(2).length !== before) bad.push('CASE race-late: a post of an already-consumed capability produced a second answer (the isolated-world used-cap store is not consulted)');
        if (m.measuredCount(2) !== beforeMeas) bad.push('CASE race-late: the consumed capability was still allowed to measure the frame');
      }
      const gotL = await awaitProbe(pL, 'race-late');
      if (gotL !== null && js(gotL).indexOf('FORGED') >= 0) bad.push('CASE race-late: page-authored entry strings reached the chain: ' + js(gotL));

      // ================= CASE flood-budget (S-4) =============================================
      // A page may keep posting at a child all day; what that can buy is bounded twice over: the
      // junk shapes are rejected inside the frame (no walk, no message) and the frame ACCEPTS at
      // most __acMaxRelayPosts relay posts per probe, the counter reset by the token broadcast and
      // by the top start. Both halves are measured here, and the resolved list must be unchanged.
      const baseM = makeModel(fullCfg());
      const baseChain = await awaitProbe(baseM.probe3e(false), 'flood-budget/baseline');
      m = makeModel(fullCfg());
      const pF = m.probe3e(false);
      await tick();
      {
        const legit = m.answersSent(2).length;
        if (legit !== 1) bad.push('CASE flood-budget: the extension relay itself produced ' + legit + ' answers in frame 2, expected 1 — the canary is broken, the ceiling below would be measured on silence');
        for (let i = 0; i < 300; i++) m.pagePost(2, { viewportPoint: ['x', i], acCap: 'junkcap' + i });           // junk shape → local reject
        for (let i = 0; i < 300; i++) m.pagePost(2, { viewportPoint: [7 + i, 8 + i], acCap: 'wcap' + i });         // well formed, unknown to the SW
        const sent = m.answersSent(2).length;
        if (sent > BOUNDS.maxRelayPosts) bad.push('CASE flood-budget: 600 page posts forced ' + sent + ' chrome.runtime.sendMessage calls out of frame 2, the ceiling is ' + BOUNDS.maxRelayPosts + ' per probe');
        if (sent < BOUNDS.maxRelayPosts) bad.push('CASE flood-budget: frame 2 sent only ' + sent + ' messages for 600 posts — the counter (or the counter check) is not being exercised, a build with NO budget and no accepted posts would pass the check above');
        if (m.measuredCount(2) > BOUNDS.maxRelayPosts) bad.push('CASE flood-budget: ' + m.measuredCount(2) + ' elementsFromPoint walks were forced out of 600 posts (the ceiling is ' + BOUNDS.maxRelayPosts + ')');
        const gotF = await awaitProbe(pF, 'flood-budget');
        if (gotF !== null) {
          if (baseChain === null) bad.push('CASE flood-budget: the baseline chain never resolved, the comparison below is meaningless');
          else if (js(gotF) !== js(baseChain)) bad.push('CASE flood-budget: the flood changed the resolved list — got ' + js(gotF) + ', baseline ' + js(baseChain));
          else if (chainOf(gotF)[0] !== js(ENTRY.grandA)) bad.push('CASE flood-budget: index 0 is not the deepest frame after a flood: ' + chainOf(gotF).join(' | '));
        }
        // the counter must RESET for the next probe (the broadcast and the start both zero it):
        // two probes back to back in the same frames must BOTH resolve the full chain
        const pF2 = m.probe3e(false);
        const gotF2 = await awaitProbe(pF2, 'flood-budget/second-probe');
        if (gotF2 !== null) {
          if (baseChain !== null && js(gotF2) !== js(baseChain)) bad.push('CASE flood-budget: the SECOND probe in the same frames resolved ' + js(gotF2) + ' — the relay budget was not reset, so every probe after a flood loses the deep hop');
          if (m.answersSent(2).length <= BOUNDS.maxRelayPosts) bad.push('CASE flood-budget: frame 2 never sent again after the first probe (' + m.answersSent(2).length + ' total) — the reset above is unproven, the second chain may have come from cache');
        }
      }

      // ================= CASE blanking (the S-2+S-4 pair, at the frame level) ================
      // The pre-fix picture: a parent that can OBSERVE the capability aimed at its own child could
      // blank that hop by posting a payload the child would try and fail to answer. Here every such
      // shape is posted into the child BEFORE the extension's own relay, and each sub-case carries
      // its own canary: the same post with a well-formed point must produce an answer in an
      // otherwise identical model, otherwise "the blanking post changed nothing" is silence.
      const blanking = [];
      [['a string point', 'x'],
        ['a NaN coordinate', [NaN, 1]],
        ['an undefined coordinate', [undefined, 2]],
        ['a wrong-length point', [1]],
        ['a three-field point', [1, 2, 3]],
        ['a zero point', 0],
        ['a false point', false],
        ['an object point', { 0: 1, 1: 2, length: 2 }],
        // the two shapes BELOW are the only members of this list that tell the shipped strict test
        // (`"number"!=typeof e[0]||!Number.isFinite(e[0])`) apart from the pre-S-4 COERCING one
        // (`!Number.isFinite(+e[0])`): both are numeric under `+` and not under `typeof`. Without
        // them every entry below is rejected by both implementations and this case cannot see the
        // difference (reviewer mutation "relay-shape-coerces-again", 2026-12-31).
        ['a numeric string point', ['10', '10']],
        ['an object with valueOf', [{ valueOf: () => 1 }, 1]],
        ['a point plus a forged last', 'x'],
        ['a point plus a forged probeSeq', 'x'],
      ].forEach(([what, pt], idx) => {
        const data = { viewportPoint: pt, acCap: null };
        if (/forged last/.test(what)) data.last = 1;
        if (/forged probeSeq/.test(what)) data.probeSeq = 0;
        // --- the blanking attempt -----------------------------------------------------------
        const m2 = makeModel(fullCfg({ holdInto: 2 }));
        const pB = m2.probe3e(false);
        const runBlank = async () => {
          await tick();
          const seen = m2.relayPostsSeen(2);
          const cap = seen.length && seen[0].acCap;
          if (!cap) { bad.push('CASE blanking: ' + what + ' — the child was never handed a capability, nothing below can be concluded'); return; }
          const payload = Object.assign({}, data, { acCap: cap });
          m2.pagePost(2, payload);
          const nAfter = vm.runInContext('window.__acRelayN||0', m2.byId[2].ctx);
          vm.runInContext('globalThis.__c=' + JSON.stringify(cap), m2.byId[2].ctx);
          const marked = vm.runInContext('!!(window.__acUsedCaps&&window.__acUsedCaps[globalThis.__c])', m2.byId[2].ctx);
          if (nAfter !== 0) bad.push('CASE blanking: ' + what + ' was ACCEPTED by the frame (relay counter=' + nAfter + ') — a failed attempt now costs the hop, which is the pre-fix picture: ' + js(m2.answersSent(2)));
          if (marked) bad.push('CASE blanking: ' + what + ' marked the capability used in the isolated world — the child can no longer answer its own relay: ' + js(m2.answersSent(2)));
          if (m2.answersSent(2).length !== 0) bad.push('CASE blanking: ' + what + ' produced ' + m2.answersSent(2).length + ' answer(s) from a payload that cannot be measured: ' + js(m2.answersSent(2)));
          if (m2.measuredCount(2) !== 0) bad.push('CASE blanking: ' + what + ' forced an elementsFromPoint walk: ' + m2.measuredCount(2));
          if (!m2.pagePostsInto(2)) bad.push('CASE blanking: ' + what + ' — the harness delivered 0 posts, the zero above is silence');
          const flushed = m2.flushRelays(2);
          if (flushed !== 1) bad.push('CASE blanking: ' + what + ' — no held relay to deliver (held=' + flushed + '), the answer below is unproven');
          const real = m2.answersSent(2).filter(x => x.acCap === cap);
          if (real.length !== 1 || real[0].unable) bad.push('CASE blanking: ' + what + ' blanked the hop — the legitimate relay got ' + real.length + ' real answer(s): ' + js(m2.answersSent(2)));
          const got = await awaitProbe(pB, 'blanking/' + what);
          if (got !== null) {
            const f = chainOf(got);
            if (f[0] !== js(ENTRY.grandA)) bad.push('CASE blanking: ' + what + ' — index 0 is ' + f[0] + ', expected the deepest frame: ' + f.join(' | '));
            if (f.indexOf(js(ENTRY.grandA)) < 0) bad.push('CASE blanking: ' + what + ' dropped the deepest frame from the chain: ' + f.join(' | '));
          }
        };
        // --- the canary: the SAME channel, a well-formed point, must produce an answer --------
        const m3 = makeModel(fullCfg({ holdInto: 2 }));
        const pC = m3.probe3e(false);
        const runCanary = async () => {
          await tick();
          const seen = m3.relayPostsSeen(2);
          const cap = seen.length && seen[0].acCap;
          if (!cap) return;
          m3.pagePost(2, { viewportPoint: [21, 22], acCap: cap });
          const a = m3.answersSent(2).filter(x => x.acCap === cap);
          if (a.length !== 1 || a[0].unable) bad.push('CASE blanking: ' + what + ' — the CANARY is blind: a well-formed page post produced ' + js(m3.answersSent(2)) + ', so the zero answers above prove nothing');
          if (!m3.frameErrors(2).length && !m3.measuredCount(2)) bad.push('CASE blanking: ' + what + ' — the canary never measured anything either, the isolated world is not wired');
          m3.clock.advance(BOUNDS.maxMs + 5);
          await awaitProbe(pC, 'blanking-canary/' + what);
        };
        // run them serially (both models are synchronous until the final await) and WAIT: a case
        // that is not awaited can push into `bad` after check() has run, which reads as a pass
        void idx;
        blanking.push(runBlank().then(runCanary).catch(e => bad.push('CASE blanking: ' + what + ' threw: ' + ((e && e.stack) || e))));
      });
      await Promise.all(blanking);

      // ================= CASE hops (the __acProbeMaxHops minting ceiling) ====================
      // A deeper chain is minted ONLY by an accepted answer carrying a real relay, so the ceiling is
      // measured by feeding exactly that: depths 1..maxHops must each get one capability and depth
      // maxHops+1 must get none, and the merge must stop at maxHops+1 frames.
      m = makeModel({ tabId: 15, frames: [] });
      let settledH = null;
      m.begin(15, 'probeH', l => { settledH = l; });
      {
        const p = m.probeFor(15);
        const first = m.post({ acProbeAns: 1, top: 1, probeId: 'probeH', elemsFromPoint: [ENTRY.topA], last: 0, relay: [1, 1] }, { frameId: 0 });
        let cap = first.reply && first.reply.acCap;
        if (!cap) bad.push('CASE hops: the top answer minted no capability, reply=' + js(first.reply));
        let seq = 0;
        while (cap && seq < BOUNDS.maxHops + 3) {
          const before = Object.keys(p.caps).length;
          const r = m.post({ acProbeAns: 1, acCap: cap, elemsFromPoint: [['A', 'http://127.0.0.1:18791/__H' + (seq + 1) + '__.png', URLS.childPage]], last: 0, relay: [seq + 2, seq + 3] }, { frameId: seq + 1 });
          if (!r.reply || r.reply.ok !== 1) bad.push('CASE hops: the depth-' + (seq + 1) + ' answer was rejected: ' + js(r.reply));
          const minted = r.reply && r.reply.acCap;
          const shouldMint = (seq + 1) < BOUNDS.maxHops;         // the answer at depth maxHops gets no child
          if (shouldMint && !minted) bad.push('CASE hops: depth ' + (seq + 1) + ' proved an IFRAME hit but minted no capability');
          if (!shouldMint && minted) bad.push('CASE hops: depth ' + (seq + 1) + ' minted ' + js(minted) + ' although __acProbeMaxHops=' + BOUNDS.maxHops + ' is reached — the chain can grow past the ceiling');
          if (Object.keys(p.caps).length !== before + (shouldMint ? 1 : 0)) bad.push('CASE hops: the capability table grew by ' + (Object.keys(p.caps).length - before) + ' at depth ' + (seq + 1) + ', expected ' + (shouldMint ? 1 : 0));
          if (!minted) break;
          cap = minted; seq++;
        }
        if (p.maxSeq !== BOUNDS.maxHops) bad.push('CASE hops: the accepted chain reached maxSeq=' + p.maxSeq + ', expected ' + BOUNDS.maxHops);
        if (Object.keys(p.caps).length !== BOUNDS.maxHops) bad.push('CASE hops: ' + Object.keys(p.caps).length + ' capabilities were minted, expected exactly ' + BOUNDS.maxHops);
        m.clock.advance(BOUNDS.maxMs + 5);
        if (settledH === null) bad.push('CASE hops: the deep probe never resolved');
        else if (!Array.isArray(settledH)) bad.push('CASE hops: the deep probe resolved ' + js(settledH));
        else {
          const depths = settledH.filter(e => Array.isArray(e) && typeof e[1] === 'string' && /__H\d+__/.test(e[1])).map(e => +/__H(\d+)__/.exec(e[1])[1]).sort((a, b) => a - b);
          if (depths.length !== BOUNDS.maxHops) bad.push('CASE hops: the resolved list carries ' + depths.length + ' deep entries, expected ' + BOUNDS.maxHops);
          if (depths[depths.length - 1] !== BOUNDS.maxHops) bad.push('CASE hops: the deepest accepted entry is ' + depths[depths.length - 1] + ', expected ' + BOUNDS.maxHops);
          if (chainOf(settledH)[0] !== js(['A', 'http://127.0.0.1:18791/__H' + BOUNDS.maxHops + '__.png', URLS.childPage])) bad.push('CASE hops: index 0 is ' + chainOf(settledH)[0] + ', expected the deepest accepted frame at depth ' + BOUNDS.maxHops);
        }
      }


      // ================= CASE no-capability + self-post =====================================
      m = makeModel(fullCfg());
      const p2 = m.probe3e(false);
      await tick();
      const before2 = { a0: m.answersSent(0).length, a1: m.answersSent(1).length, a2: m.answersSent(2).length };
      m.pagePost(1, { viewportPoint: [5, 5], probeSeq: 1, last: 1, elemsFromPoint: [['A', 'FORGED', 'f']] });
      m.pagePost(1, { viewportPoint: [6, 6] });
      m.pagePost(2, { viewportPoint: [8, 8], acCap: null, last: 1 });
      m.pagePost(1, { viewportPoint: [7, 7], token: 'whatever' });
      // the OLD shapes the page used to be able to drive (the pre-V6 protocol), now inert
      m.pagePost(0, { elemsFromPoint: [['A', 'FORGED-TOP', 'x']], token: 'whatever' });
      // a SELF-post (source === this frame's own window) must be ignored by `a.source != parent`
      m.pagePost(1, { viewportPoint: [9, 9], acCap: (m.relayPostsSeen(1)[0] || {}).acCap || 'x', elemsFromPoint: [['A', 'FORGED-SELF', 'x']] }, 'self');
      if (m.pagePostsInto(1) < 4) bad.push('CASE no-capability: the harness delivered only ' + m.pagePostsInto(1) + ' posts into frame 1 — the page channel is not wired, every "inert" below would be silence');
      const got2 = await awaitProbe(p2, 'no-capability');
      if (got2 !== null) {
        if (js(got2).indexOf('FORGED') >= 0) bad.push('CASE no-capability: a page post put data into the chain: ' + js(got2));
        if (m.answersSent(0).length !== before2.a0) bad.push('CASE no-capability: an answer-shaped {elemsFromPoint,token} post started a top probe (the deleted MV2 branch is reachable again)');
        if (m.answersSent(1).length !== before2.a1) bad.push('CASE no-capability: capability-less posts produced ' + (m.answersSent(1).length - before2.a1) + ' extra answers in frame 1');
        if (m.answersSent(2).length !== before2.a2) bad.push('CASE no-capability: a non-string acCap was accepted in frame 2');
        const f2 = chainOf(got2);
        [ENTRY.grandA, ENTRY.childIframe, ENTRY.topIframe].forEach(w => { if (f2.indexOf(js(w)) < 0) bad.push('CASE no-capability: the flood truncated the chain, ' + js(w) + ' is gone: ' + f2.join(' | ')); });
      }

      // ================= CASE self-post (isolated, real proof) ===============================
      // The relay aimed at frame 1 is held, so frame 1 still holds an UNUSED capability: the only
      // difference between the two posts below is WHOSE window is `event.source`.
      m = makeModel(stalledCfg({ holdInto: 1 }));
      const pS = m.probe3e(false);
      await tick();
      const seen1 = m.relayPostsSeen(1);
      if (!seen1.length || typeof seen1[0].acCap !== 'string') bad.push('CASE self-post: the extension never posted a capability into frame 1, so both posts below would be inert for the same (wrong) reason: ' + js(seen1));
      const prS = m.probeFor(7);
      const capS = prS && Object.keys(prS.caps).find(k => prS.caps[k] === 1 && !prS.used[k]);
      if (!capS) bad.push('CASE self-post: no unused depth-1 capability existed to hand to the frame itself (caps=' + js(prS && prS.caps) + ')');
      else if (capS !== seen1[0].acCap) bad.push('CASE self-post: the capability the page observed is not the one the SW minted: ' + js(seen1[0].acCap) + ' vs ' + js(capS));
      else {
        const before = m.answersSent(1).length, beforeMeas = m.measuredCount(1);
        m.pagePost(1, { viewportPoint: [3, 3], acCap: capS }, 'self');
        if (m.answersSent(1).length !== before) bad.push('CASE self-post: a frame accepted its OWN post (source === its own window) — the MV2 `a.source != parent` rule is gone');
        if (m.measuredCount(1) !== beforeMeas) bad.push('CASE self-post: the self-post still measured the frame (the source check is not the first gate)');
        m.pagePost(1, { viewportPoint: [3, 3], acCap: capS });                  // same data, from the parent: must work
        if (m.answersSent(1).length !== before + 1) bad.push('CASE self-post: the SAME post from the parent was also ignored (' + (m.answersSent(1).length - before) + ' answers) — the negative above proves nothing');
        if (m.measuredCount(1) !== beforeMeas + 1) bad.push('CASE self-post: the accepted parent post did not measure the frame — the canary is blind');
        if (js(m.measuredAt(1)) !== js([3, 3])) bad.push('CASE self-post: the accepted post measured at ' + js(m.measuredAt(1)) + ', expected the posted [3,3]');
        const rep = m.lastReplyFor(x => x.acCap === capS);
        if (!rep || rep.ok !== 1) bad.push('CASE self-post: the parent-posted answer was not accepted by the SW: ' + js(rep));
      }
      m.clock.advance(BOUNDS.maxMs + 5);
      await awaitProbe(pS, 'self-post');

      // ================= CASE re-parenting (the ACCEPTED residual, measured) =====================
      // A capability carries a DEPTH, never a frame: the SW redeems it for whichever frame presents it,
      // so a page that sees the capability aimed at ITSELF can hand it to its OWN child (a postMessage
      // whose `event.source` is that child's parent, which is exactly what the shipped `a.source !=
      // parent` gate needs) and the child's ISOLATED world redeems it. The result is the residual
      // Docs/GOTCHAS.md lists as accepted: the child's DOM lands at the PARENT's depth, and because the
      // merge sorts by descending seq it becomes index 0 — the entry file95's `_Ut`/`_ji(e,0,1)` matches
      // — while the SW still believes that depth belongs to the parent. This case is what makes the doc
      // claim MEASURED rather than argued (reviewer re-audit 2026-12-31).
      {
        // the canary / before-picture: on the same bytes and topology a LEGIT run puts every frame's own
        // list at its own depth and the deepest frame (2) at index 0, depth 2.
        const ok = makeModel(fullCfg());
        const pOk = ok.probe3e(false);
        await tick();
        const gotOk = await awaitProbe(pOk, 're-parenting/baseline');
        const okProbe = ok.probeFor(7);
        if (gotOk === null) bad.push('CASE re-parenting: the baseline (legit) probe never resolved, the comparison below is silence');
        else if (okProbe && okProbe.maxSeq !== 2) bad.push('CASE re-parenting: in the legit run the deepest slot is ' + okProbe.maxSeq + ', expected 2 — the baseline topology is not what this case assumes');
        if (ok.answersSent(1).length !== 1) bad.push('CASE re-parenting: the CANARY is blind — frame 1 did not answer its own capability in the legit run (' + js(ok.answersSent(1)) + '), so its silence below proves nothing');
        if (gotOk !== null && chainOf(gotOk)[0] !== js(ENTRY.grandA)) bad.push('CASE re-parenting: the legit chain does not start with the deepest frame: ' + chainOf(gotOk).join(' | '));

        // the hijack: the relay aimed at frame 1 is HELD by the harness, so frame 1's isolated world
        // never redeems cap1 and frame 2 is never handed anything. The only post frame 2 ever receives
        // is the parent page handing down the capability it observed.
        const mm = makeModel(fullCfg({ holdInto: 1 }));
        const pH = mm.probe3e(false);
        await tick();
        const seenHeld = mm.heldRelays(1);
        const cap1 = seenHeld.length && seenHeld[0].acCap;
        if (!cap1) bad.push('CASE re-parenting: the capability aimed at frame 1 was never minted/posted, nothing below can be concluded');
        else if (mm.relayPostsSeen(2).length !== 0) bad.push('CASE re-parenting: frame 2 was legitimately handed ' + mm.relayPostsSeen(2).length + ' post(s), so an answer from it is not proof of the hand-off');
        else if (mm.answersSent(1).length !== 0) bad.push('CASE re-parenting: frame 1 answered although its relay is held: ' + js(mm.answersSent(1)));
        else {
          // the accepted answer can close the probe and drop it from the map inside this same call, so
          // hold the object reference BEFORE the post and read the final state from it afterwards.
          const p = mm.probeFor(7);
          mm.pagePost(2, { viewportPoint: [7, 8], acCap: cap1 });   // source defaults to frame 1 = frame 2's parent
          const hijack = mm.answersSent(2).filter(x => x.acCap === cap1);
          if (hijack.length !== 1) bad.push('CASE re-parenting: the child did NOT redeem its parent\'s capability — ' + js(mm.answersSent(2)) + ' (canary: ' + mm.pagePostsInto(2) + ' post(s) delivered, frame=' + js(mm.debugInfo(2)) + ')');
          else {
            if (hijack[0].last !== 1) bad.push('CASE re-parenting: the child did not compute last from its own DOM: ' + js(hijack[0]));
            if (!hijack[0].elemsFromPoint || !hijack[0].elemsFromPoint.some(e => e[1] === 'http://127.0.0.1:18791/__GRAND_GAMMA__.png')) bad.push('CASE re-parenting: the answer is not the CHILD\'s document: ' + js(hijack[0].elemsFromPoint));
            if (mm.measuredCount(2) !== 1) bad.push('CASE re-parenting: the child did not walk (count=' + mm.measuredCount(2) + '), the answer is unproven');
            if (js(mm.measuredAt(2)) !== js([7, 8])) bad.push('CASE re-parenting: the walk did not use the page-chosen point: ' + js(mm.measuredAt(2)));
            const rep = mm.lastReplyFor(x => x.acCap === cap1);
            if (!rep || rep.ok !== 1) bad.push('CASE re-parenting: the SW rejected the child\'s use of the parent\'s capability: ' + js(rep) + ' — if this ever says drop:"cap"/"frame", the residual is CLOSED and Docs/GOTCHAS.md must be rewritten');
            if (!p) bad.push('CASE re-parenting: the probe was not in the map at the moment of the answer');
            else {
              if (p.maxSeq !== 1) bad.push('CASE re-parenting: the child\'s list was slotted at depth ' + p.maxSeq + ', expected the PARENT\'s depth 1 — the residual this case pins is gone');
              if (p.bySeq[1] !== 1) bad.push('CASE re-parenting: depth 1 is not marked filled: ' + js(p.bySeq));
              if (Object.keys(p.caps).length !== 1) bad.push('CASE re-parenting: ' + Object.keys(p.caps).length + ' capabilities were minted, expected exactly 1 (the child redeemed the parent\'s, no deeper mint)');
              if (p.parts.length !== 2 || p.parts.some(x => x.seq > 1)) bad.push('CASE re-parenting: the chain has slots outside the parent\'s depth: ' + js(p.parts.map(x => x.seq)));
              if (!p.used[cap1]) bad.push('CASE re-parenting: the SW did not mark the parent\'s capability used — a second redemption would be possible');
            }
            const got = await awaitProbe(pH, 're-parenting/hijack');
            if (got === null) bad.push('CASE re-parenting: the hijacked probe never resolved');
            else {
              const f = chainOf(got);
              if (f[0] !== js(ENTRY.grandA)) bad.push('CASE re-parenting: index 0 is ' + f[0] + ', expected the CHILD\'s entry — the accepted residual does not reproduce: ' + f.join(' | '));
              if (f.indexOf(js(ENTRY.childA)) >= 0 || f.indexOf(js(ENTRY.childIframe)) >= 0) bad.push('CASE re-parenting: the parent answered for its own depth, this is not the re-parented picture: ' + f.join(' | '));
              // exactly the child's list (1 entry) + the top's own list (2 entries): the parent's slot is
              // filled by a frame one level deeper, and nothing else is in the chain.
              if (f.length !== 3 || f[1] !== js(ENTRY.topIframe) || f[2] !== js(ENTRY.topA)) bad.push('CASE re-parenting: unexpected chain shape: ' + f.join(' | '));
              const fOk = gotOk === null ? null : chainOf(gotOk);
              if (!fOk) bad.push('CASE re-parenting: no legit baseline chain to compare against');
              else if (fOk.length !== 5) bad.push('CASE re-parenting: the legit baseline chain is ' + fOk.length + ' entries, expected 5 — this comparison is not what it claims: ' + fOk.join(' | '));
              else if (fOk.indexOf(js(ENTRY.childA)) < 0) bad.push('CASE re-parenting: the legit baseline is missing the parent\'s own entry, the difference below is not the residual: ' + fOk.join(' | '));
            }
          }
        }
        mm.clock.advance(BOUNDS.maxMs + 5);
        await awaitProbe(pH, 're-parenting/cleanup');
      }

      // ================= CASE capability =====================================================
      m = makeModel(stalledCfg());
      const p3 = m.probe3e(false);
      await tick();
      const probe3 = m.probeFor(7);
      if (!probe3) bad.push('CASE capability: the stalled probe is not in the map (the map or the model is wrong)');
      const childAns = m.answersSent(1)[0];
      if (!childAns || typeof childAns.acCap !== 'string') bad.push('CASE capability: frame 1 answered without a capability: ' + js(m.answersSent(1)));
      else {
        const dup = m.post({ acProbeAns: 1, acCap: childAns.acCap, elemsFromPoint: [ENTRY.grandA] }, { frameId: 1 });
        if (!dup.answered || !dup.reply || dup.reply.ok !== 0 || dup.reply.drop !== 'cap-used') bad.push('CASE capability: a CONSUMED capability was accepted again, reply=' + js(dup.reply));
        const second = m.post({ acProbeAns: 1, acCap: childAns.acCap, elemsFromPoint: [ENTRY.grandA] }, { frameId: 1 });
        if (!second.reply || second.reply.drop !== 'cap-used') bad.push('CASE capability: a second answer for one capability was not dropped with the documented "cap-used", reply=' + js(second.reply));
        const before = m.answersSent(1).length;
        m.pagePost(1, { viewportPoint: [3, 3], acCap: childAns.acCap, elemsFromPoint: [['A', 'FORGED2', 'x']] });
        if (m.answersSent(1).length !== before) bad.push('CASE capability: re-posting a consumed capability produced a second answer (the isolated-world used-cap store is not consulted)');
        void before;
      }
      if (probe3 && probe3.done) bad.push('CASE capability: the probe closed although the deepest frame never answered (done must only come from a last:1 or a timer)');
      if (probe3 && !m.clock.pending().length) bad.push('CASE capability: a pending probe armed no timer — a frame that dies would hang the hover chain forever');
      m.clock.advance(BOUNDS.maxMs + 5);
      const got3 = await awaitProbe(p3, 'capability');
      if (got3 !== null) {
        if (js(got3).indexOf('FORGED2') >= 0) bad.push('CASE capability: the page supplied entry strings: ' + js(got3));
        const f3 = chainOf(got3);
        if (f3.indexOf(js(ENTRY.childIframe)) < 0) bad.push('CASE capability: a probe that never got the deepest answer lost the accepted depth-1 entry: ' + f3.join(' | '));
      }

      // ================= CASE probeSeq =======================================================
      m = makeModel(stalledCfg());
      const p4 = m.probe3e(false);
      await tick();
      const probe4 = m.probeFor(7);
      if (!probe4) bad.push('CASE probeSeq: the stalled probe is not in the map');
      else {
        const fresh = Object.keys(probe4.caps).find(k => probe4.caps[k] === 2 && !probe4.used[k]);
        if (!fresh) bad.push('CASE probeSeq: no unused depth-2 capability existed to test with (caps=' + js(probe4.caps) + ')');
        else {
          const rep = m.post({ acProbeAns: 1, acCap: fresh, probeSeq: 0, elemsFromPoint: [ENTRY.grandA], last: 1 }, { frameId: 2 });
          if (!rep.reply || rep.reply.ok !== 1) bad.push('CASE probeSeq: a valid depth-2 answer was rejected: ' + js(rep.reply));
          if (probe4.maxSeq !== 2) bad.push('CASE probeSeq: a page-named probeSeq:0 moved the slot (maxSeq=' + probe4.maxSeq + ', expected 2 — the depth must come from the SW mint table)');
          const ok3 = m.lastReplyFor(x => x.acCap === fresh);
          if (ok3 && ok3.acCap) bad.push('CASE probeSeq: the last frame of the chain minted a deeper capability ' + js(ok3.acCap) + ' despite last:1');
          const after = m.post({ acProbeAns: 1, acCap: fresh, probeSeq: 0, elemsFromPoint: [ENTRY.grandA], last: 1 }, { frameId: 2 });
          // the slot cannot be re-opened: either the capability is spent (probe still open) or the
          // last:1 answer already closed the probe and this is a stale post into a dead probe
          if (!after.reply || after.reply.ok !== 0 || (after.reply.drop !== 'cap-used' && after.reply.drop !== 'sender')) bad.push('CASE probeSeq: the page re-tried a filled slot and it was accepted, reply=' + js(after.reply));
          if (probe4.maxSeq !== 2) bad.push('CASE probeSeq: the retry moved the slot (maxSeq=' + probe4.maxSeq + ')');
        }
      }
      m.clock.advance(BOUNDS.maxMs + 5);
      await awaitProbe(p4, 'probeSeq');

      // ================= CASE last ===========================================================
      m = makeModel(fullCfg());
      const p5 = m.probe3e(false);
      await tick();
      const deep = m.answersSent(2)[0];
      if (!deep || deep.last !== 1) bad.push('CASE last: the deepest frame did not compute last:1 from its own DOM: ' + js(m.answersSent(2)));
      const mid = m.answersSent(1)[0];
      if (!mid || mid.last !== 0) bad.push('CASE last: a frame whose own hit was an IFRAME claimed last=' + js(mid && mid.last) + ' (its own DOM says the chain continues)');
      if (mid && !Array.isArray(mid.relay)) bad.push('CASE last: an IFRAME hit carried no relay point: ' + js(mid));
      if (mid && !mid.elemsFromPoint.some(e => e[1] === 'http://127.0.0.1:18791/grand.html')) bad.push('CASE last: the frame did not answer with its OWN DOM entries: ' + js(mid.elemsFromPoint));
      const got5 = await awaitProbe(p5, 'last');
      if (got5 !== null && chainOf(got5).indexOf(js(ENTRY.grandA)) < 0) bad.push('CASE last: the chain was truncated: ' + js(got5));
      // a page post cannot set the flag: forged last/probeSeq/elemsFromPoint stay inert. The relay
      // into frame 2 is held, so the ONLY thing that can make that frame speak is the page's post —
      // and what it answers is still its OWN document, never what the post carried.
      m = makeModel(fullCfg({ holdInto: 2 }));
      const p6 = m.probe3e(false);
      await tick();
      const seen6 = m.relayPostsSeen(2);
      const capFor = seen6.length && seen6[0].acCap;
      if (!capFor) bad.push('CASE last: the deepest frame was never handed a capability, so "the page cannot set last" would be proved from silence');
      else {
        m.pagePost(2, { viewportPoint: [9, 9], acCap: capFor, last: 1, probeSeq: 7, elemsFromPoint: [['A', 'FORGED-LAST', 'x']] });
        const sent = m.answersSent(2).filter(x => x.acCap === capFor);
        if (sent.length !== 1) bad.push('CASE last: the re-posted capability produced ' + sent.length + ' answers, expected 1 (canary: ' + m.pagePostsInto(2) + ' post(s) delivered)');
        else {
          if (sent[0].last !== 1) bad.push('CASE last: the deepest frame did not answer last:1 from its own DOM: ' + js(sent[0]));
          if (!Array.isArray(sent[0].elemsFromPoint) || !sent[0].elemsFromPoint.some(e => e[1] === 'http://127.0.0.1:18791/__GRAND_GAMMA__.png')) bad.push('CASE last: the frame did not answer with its OWN DOM entries: ' + js(sent[0].elemsFromPoint));
          if (sent[0].elemsFromPoint.some(e => e[1] === 'FORGED-LAST')) bad.push('CASE last: the page-authored entry string was sent: ' + js(sent[0].elemsFromPoint));
          const rep = m.lastReplyFor(x => x.acCap === capFor);
          if (rep && rep.acCap) bad.push('CASE last: an answer whose frame reported last:1 minted ' + js(rep.acCap) + ' — the SW must not mint beyond a last answer');
        }
        const before6 = m.answersSent(2).length;
        m.flushRelays(2);
        if (m.answersSent(2).length !== before6) bad.push('CASE last: the late extension relay for the consumed capability produced a second answer');
      }
      await awaitProbe(p6, 'last');
      // a frame whose topmost hit is NOT an iframe mints no capability (the chain ends there)
      m = makeModel({ tabId: 8, dpr: 1, mouseWin: MOUSE_WIN, frames: [{ id: 0, url: URLS.topPage, hits: [GRAND_A] }] });
      const p8 = m.probe3e(false);
      await tick();
      const only = m.answersSent(0)[0];
      if (!only || only.last !== 1) bad.push('CASE last: a top frame whose hit was not an IFRAME did not answer last:1: ' + js(m.answersSent(0)));
      if (only && only.relay !== undefined) bad.push('CASE last: a non-IFRAME top hit carried a relay point: ' + js(only.relay));
      const pr8 = m.probeFor(8);
      if (pr8 && Object.keys(pr8.caps).length) bad.push('CASE last: a non-IFRAME answer minted a deeper capability: ' + js(Object.keys(pr8.caps)));
      await awaitProbe(p8, 'last');

      // ================= CASE contiguity =====================================================
      // The early close must fire on a complete chain, and the depth must stay the SW's: now that
      // the page cannot name a depth, `__acProbeContiguous` is a DEFENCE-IN-DEPTH guard that a page
      // can no longer reach by itself (the only way into it is a slot that never filled, which the
      // timers handle). So this case asserts both halves: the guard does not close a chain across a
      // hole (the hole is forced on the internal state, the one way left to reach it), and a
      // page-named seq cannot manufacture one.
      m = makeModel({ tabId: 9, frames: [] });
      let settledA = null;
      const pa = m.begin(9, 'probeA', l => { settledA = l; });
      if (!pa) bad.push('CASE contiguity: __acProbeBegin returned nothing');
      else {
        const d0 = m.post({ acProbeAns: 1, top: 1, probeId: 'probeA', elemsFromPoint: [ENTRY.topA], last: 0, relay: [1, 1] }, { frameId: 0 });
        const cap1 = d0.reply && d0.reply.acCap;
        if (!cap1) bad.push('CASE contiguity: a top answer carrying a relay minted no capability, reply=' + js(d0.reply));
        const d1 = m.post({ acProbeAns: 1, acCap: cap1, elemsFromPoint: [ENTRY.childA], last: 0, relay: [2, 2] }, { frameId: 1 });
        const cap2 = d1.reply && d1.reply.acCap;
        if (!cap2) bad.push('CASE contiguity: the depth-1 answer minted no capability, reply=' + js(d1.reply));
        m.post({ acProbeAns: 1, acCap: cap2, elemsFromPoint: [ENTRY.grandA], last: 1 }, { frameId: 2 });
        if (settledA === null) bad.push('CASE contiguity: a contiguous 0..maxSeq chain with last:1 did not close at once (it must not wait for the settle window)');
        else {
          const f = chainOf(settledA);
          if (f[0] !== js(ENTRY.grandA)) bad.push('CASE contiguity: index 0 is ' + f[0] + ', expected the deepest frame: ' + f.join(' | '));
          [ENTRY.grandA, ENTRY.childA, ENTRY.topA].forEach(w => { if (f.indexOf(js(w)) < 0) bad.push('CASE contiguity: the resolved chain lost ' + js(w) + ': ' + f.join(' | ')); });
        }
        if (!pa.done) bad.push('CASE contiguity: a closed probe is not marked done (its timers would still fire)');
        if (Object.keys(m.probes()).length) bad.push('CASE contiguity: a closed probe stayed in the per-tab map');
      }
      // a page-named depth cannot open a hole: seq/probeSeq/maxSeq in the message are ignored
      m = makeModel({ tabId: 10, frames: [] });
      let settledB = null;
      const pb = m.begin(10, 'probeB', l => { settledB = l; });
      if (!pb) bad.push('CASE contiguity: __acProbeBegin returned nothing for the seq case');
      else {
        const e0 = m.post({ acProbeAns: 1, top: 1, probeId: 'probeB', elemsFromPoint: [ENTRY.topA], last: 0, relay: [1, 1] }, { frameId: 0 });
        const cb1 = e0.reply && e0.reply.acCap;
        if (!cb1) bad.push('CASE contiguity: no capability for the seq test, reply=' + js(e0.reply));
        else {
          m.post({ acProbeAns: 1, acCap: cb1, elemsFromPoint: [ENTRY.childA], last: 0, relay: [2, 2], seq: 7, probeSeq: 7, maxSeq: 7 }, { frameId: 1 });
          if (pb.maxSeq !== 1) bad.push('CASE contiguity: a page-claimed seq:7 moved the slot (maxSeq=' + pb.maxSeq + ', expected 1 — the depth is minted by the SW, not named by the post)');
          if (settledB !== null) bad.push('CASE contiguity: the probe closed while its own depth table was not contiguous');
          if (pb.done) bad.push('CASE contiguity: done was set across a hole');
          // force the hole the guard exists for (the page cannot reach it any more) and show the
          // early close refuses to fire across it
          const cb2 = (() => { const r = m.lastReplyFor(x => x.acCap === cb1); return r && r.acCap; })();
          if (!cb2) bad.push('CASE contiguity: the depth-1 answer minted no capability for the hole test');
          else {
            delete pb.bySeq[1];
            m.post({ acProbeAns: 1, acCap: cb2, elemsFromPoint: [ENTRY.grandA], last: 1 }, { frameId: 2 });
            if (settledB !== null) bad.push('CASE contiguity: the early close fired across a hole in 0..maxSeq (the guard is not consulted)');
            m.clock.advance(BOUNDS.maxMs + 5);
            if (settledB === null) bad.push('CASE contiguity: a chain with a hole never resolved (the timers must end the probe, not the guard)');
            else if (chainOf(settledB).indexOf(js(ENTRY.grandA)) < 0) bad.push('CASE contiguity: a hole made the accepted deepest entries disappear: ' + chainOf(settledB).join(' | '));
          }
        }
      }

      // ================= CASE gate ===========================================================
      m = makeModel({ tabId: 11, frames: [] });
      m.begin(11, 'probeG', () => {});
      [
        ['a top claim from frame 1', { acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA] }, { frameId: 1 }, { ok: 0, drop: 'frame' }],
        ['a top claim with no sender tab', { acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA] }, { tab: undefined, frameId: 0 }, { ok: 0, drop: 'sender' }],
        ['a child answer from frame 0', { acProbeAns: 1, acCap: 'nope', elemsFromPoint: [ENTRY.topA] }, { frameId: 0 }, { ok: 0, drop: 'frame' }],
        ['an unknown capability', { acProbeAns: 1, acCap: 'nope', elemsFromPoint: [ENTRY.topA] }, { frameId: 3 }, { ok: 0, drop: 'cap' }],
        ['an answer of another probe', { acProbeAns: 1, top: 1, probeId: 'OTHER', elemsFromPoint: [ENTRY.topA] }, { frameId: 0 }, { ok: 0, drop: 'probe-id' }],
        ['a foreign extension sender', { acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA] }, { id: 'foreign', frameId: 0 }, { ok: 0, drop: 'sender' }],
        ['a foreign tab id', { acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA] }, { tab: { id: 12 }, frameId: 0 }, { ok: 0, drop: 'sender' }],
        ['no probe for that tab', { acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA] }, { tab: { id: 999 }, frameId: 0 }, { ok: 0, drop: 'sender' }],
      ].forEach(([what, msg, sender, want]) => {
        const r = m.post(msg, sender);
        if (!r.answered || !r.reply || r.reply.ok !== want.ok || r.reply.drop !== want.drop) bad.push('CASE gate: ' + what + ' → ' + js(r.reply) + ', expected ' + js(want));
      });
      const one = m.post({ acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA], last: 0, relay: [1, 1] }, { frameId: 0 });
      if (!one.reply || one.reply.ok !== 1 || !one.reply.acCap) bad.push('CASE gate: the first top answer was rejected or minted nothing: ' + js(one.reply));
      const twice = m.post({ acProbeAns: 1, top: 1, probeId: 'probeG', elemsFromPoint: [ENTRY.topA], last: 0 }, { frameId: 0 });
      if (!twice.reply || twice.reply.ok !== 0 || twice.reply.drop !== 'seq') bad.push('CASE gate: depth 0 was filled twice, reply=' + js(twice.reply));
      // S-3: `relay` is the ONLY gate in front of minting a deeper hop, so junk must not pass.
      // +null / +"" / +[] all coerce to 0, so a Number.isFinite(+x) test alone buys a free hop.
      [['string coordinates', ['1', '2']],
        ['null coordinates', [null, null]],
        ['null and empty string', [null, '']],
        ['empty-string coordinates', ['', '']],
        ['array coordinates', [[], []]],
        ['an empty relay', []],
        ['a bare string relay', ''],
        ['an array-like object', { 0: 1, 1: 2, length: 2 }],
        ['a one-field relay', [1]],
        ['a three-field relay', [1, 2, 3]],
        ['a NaN coordinate', [NaN, 1]],
      ].forEach(([what, relay], i) => {
        const id = 'probeJ' + i;
        m.begin(11, id, () => {});
        const p = m.probeFor(11);
        const before = p ? Object.keys(p.caps).length : -1;
        const r = m.post({ acProbeAns: 1, top: 1, probeId: id, elemsFromPoint: [ENTRY.topA], last: 0, relay }, { frameId: 0 });
        if (!r.reply || r.reply.ok !== 1) bad.push('CASE gate: a top answer with ' + what + ' was rejected: ' + js(r.reply));
        if (r.reply && r.reply.acCap) bad.push('CASE gate: ' + what + ' bought a deeper capability anyway: ' + js(r.reply.acCap));
        const now = m.probeFor(11);
        if (now && Object.keys(now.caps).length !== before) bad.push('CASE gate: ' + what + ' minted a hop without a real point (' + js(relay) + ')');
      });
      m.begin(11, 'probeG2', () => {});
      const rpG2 = m.probeFor(11);
      const beforeG2 = rpG2 ? Object.keys(rpG2.caps).length : -1;
      const realRelay = m.post({ acProbeAns: 1, top: 1, probeId: 'probeG2', elemsFromPoint: [ENTRY.topA], last: 0, relay: [3, 4] }, { frameId: 0 });
      if (!realRelay.reply || !realRelay.reply.acCap) bad.push('CASE gate: a REAL relay [3,4] minted no capability (the S-3 checks above would pass on a build that never mints): ' + js(realRelay.reply));
      const rpG2b = m.probeFor(11);
      if (rpG2b && Object.keys(rpG2b.caps).length !== beforeG2 + 1) bad.push('CASE gate: [3,4] minted ' + (Object.keys(rpG2b.caps).length - beforeG2) + ' capabilities, expected exactly 1');
      const liveCap = realRelay.reply && realRelay.reply.acCap;
      if (!liveCap) bad.push('CASE gate: no live capability to test the redeem rules with');
      else {
        const wrongProbe = m.post({ acProbeAns: 1, acCap: liveCap, probeId: 'OTHER', elemsFromPoint: [ENTRY.childA] }, { frameId: 1 });
        if (!wrongProbe.reply || wrongProbe.reply.ok !== 0 || wrongProbe.reply.drop !== 'probe-id') bad.push('CASE gate: a live capability was redeemed for ANOTHER probe, reply=' + js(wrongProbe.reply));
        const otherFrame = m.post({ acProbeAns: 1, acCap: liveCap, elemsFromPoint: [ENTRY.childA] }, { frameId: 7 });
        // DOCUMENTED (not a hole): the capability is bound to the probe and to a NON-ZERO frame, not
        // to one specific frameId — a sibling can redeem it only by being that frame's own page, and
        // the depth it lands in is still the SW's. Asserted as shipped so a change is a decision.
        if (!otherFrame.reply || otherFrame.reply.ok !== 1) bad.push('CASE gate: a non-zero frameId could not redeem a capability at all: ' + js(otherFrame.reply));
        const topRedeem = m.post({ acProbeAns: 1, acCap: liveCap, elemsFromPoint: [ENTRY.childA] }, { frameId: 0 });
        if (!topRedeem.reply || topRedeem.reply.ok !== 0 || topRedeem.reply.drop !== 'frame') bad.push('CASE gate: frame 0 redeemed a child capability, reply=' + js(topRedeem.reply));
        const redeem = m.post({ acProbeAns: 1, acCap: liveCap, elemsFromPoint: [ENTRY.childA], last: 1 }, { frameId: 1 });
        if (!redeem.reply || redeem.reply.ok !== 0 || (redeem.reply.drop !== 'cap-used' && redeem.reply.drop !== 'sender')) bad.push('CASE gate: a redeemed capability was spent twice, reply=' + js(redeem.reply));
      }
      const otherShape = m.post({ type: 'execUserFuncResult', id: 1 }, { frameId: 0 });
      if (otherShape.answered || otherShape.reply !== null) bad.push('CASE gate: a non-probe message was answered (' + js(otherShape.reply) + ') — the other listeners of this extension lose the channel');

      // ================= CASE payload ========================================================
      m = makeModel({ tabId: 12, frames: [] });
      m.begin(12, 'probeP', () => {});
      const over = [];
      for (let i = 0; i < 33; i++) over.push(['A', 'http://127.0.0.1:18791/' + i + '.png', URLS.topPage]);
      const longBad = new Array(2050).join('x');           // 2049 chars, one over the cap
      const longOk = new Array(2049).join('x');            // exactly 2048
      if (longOk.length !== BOUNDS.maxStr || longBad.length !== BOUNDS.maxStr + 1) bad.push('CASE payload: the length fixtures are wrong (' + longOk.length + '/' + longBad.length + ' vs the shipped ' + BOUNDS.maxStr + '), the two checks below would be meaningless');
      [
        ['33 entries', over],
        ['4 fields in one entry', [['A', 'http://h/a.png', 'http://h/p', 'extra']]],
        ['a 2049-char field', [['A', longBad, 'http://h/p']]],
        ['an empty entry', [[]]],
        ['a non-array payload', 'not-an-array'],
        ['a non-string field', [['A', 42, 'http://h/p']]],
        ['no payload at all', undefined],
      ].forEach(([what, payload]) => {
        const r = m.post({ acProbeAns: 1, top: 1, probeId: 'probeP', elemsFromPoint: payload, last: 0 }, { frameId: 0 });
        if (!r.reply || r.reply.ok !== 0 || r.reply.drop !== 'payload') bad.push('CASE payload: ' + what + ' → ' + js(r.reply) + ', expected {ok:0,drop:"payload"} (a bad payload must contribute nothing, not be merged)');
        const p = m.probeFor(12);
        if (p && p.parts.some(x => x.seq === 0)) bad.push('CASE payload: ' + what + ' still contributed a part');
      });
      m.begin(12, 'probeP32', () => {});
      const ok32 = m.post({ acProbeAns: 1, top: 1, probeId: 'probeP32', elemsFromPoint: over.slice(0, 32), last: 0 }, { frameId: 0 });
      if (!ok32.reply || ok32.reply.ok !== 1) bad.push('CASE payload: 32 entries × 3 fields were rejected: ' + js(ok32.reply));
      m.begin(12, 'probePStr', () => {});
      const okStr = m.post({ acProbeAns: 1, top: 1, probeId: 'probePStr', elemsFromPoint: [['A', longOk, 'http://h/p']], last: 0 }, { frameId: 0 });
      if (!okStr.reply || okStr.reply.ok !== 1) bad.push('CASE payload: a 2048-char field was rejected: ' + js(okStr.reply));
      const p32 = m.probeFor(12);
      if (p32 && p32.parts.filter(x => x.seq === 0).length > 1) bad.push('CASE payload: depth 0 was filled by more than one accepted answer (a rejected payload contributed): ' + js(p32.parts));

      // ================= CASE unable =========================================================
      // (A1) S-4: a junk point is rejected BY THE FRAME, before any walk or SW round trip, so a flood
      // of malformed posts must cost nothing and answer nothing. The well-formed relay afterwards
      // still gets a real answer (the attempt was free, not spent).
      // The last two entries are the only ones here that the shipped strict shape test rejects while
      // the pre-S-4 COERCING one (`!Number.isFinite(+e[0])`) accepts — they are what makes this case
      // bite on mutation "relay-shape-coerces-again"; the rest are rejected by both.
      for (const [what, pt] of [['a string point', 'x'], ['a NaN coordinate', [NaN, 1]], ['a one-field point', [1]], ['a too-long point', [1, 2, 3]], ['an object point', {}], ['a null point', null], ['a numeric point', 7], ['a numeric string point', ['10', '10']], ['an object with valueOf', [{ valueOf: () => 1 }, 1]]]) {
        const mm = makeModel(fullCfg({ holdInto: 2 }));
        const pp = mm.probe3e(false);
        await tick();
        {
          const seen = mm.relayPostsSeen(2);
          const cap = seen.length && seen[0].acCap;
          if (!cap) bad.push('CASE unable: ' + what + ' — frame 2 was never handed a capability, so the silence below proves nothing');
          else {
            mm.pagePost(2, { viewportPoint: pt, acCap: cap });
            if (mm.frameErrors(2).length) bad.push('CASE unable: ' + what + ' threw in the isolated world: ' + js(mm.frameErrors(2)));
            if (mm.measuredCount(2) !== 0) bad.push('CASE unable: ' + what + ' reached elementsFromPoint — the S-4 local reject is gone and a junk flood now costs a walk: ' + js(mm.debugInfo(2)));
            if (mm.answersSent(2).length !== 0) bad.push('CASE unable: ' + what + ' produced an answer ' + js(mm.answersSent(2)) + ', expected none (canary: ' + mm.pagePostsInto(2) + ' post(s) delivered, frame=' + js(mm.debugInfo(2)) + ')');
            const flushed = mm.flushRelays(2);
            if (flushed !== 1) bad.push('CASE unable: ' + what + ' — no held relay to flush, the following verdict is silence');
            const real = mm.answersSent(2).filter(x => x.acCap === cap);
            if (real.length !== 1 || real[0].unable) bad.push('CASE unable: ' + what + ' — after a junk post the legitimate relay got no real answer: ' + js(mm.answersSent(2)));
          }
          const resa = await awaitProbe(pp, 'unable/' + what);
          if (resa !== null) {
            const fa = chainOf(resa);
            if (fa[0] !== js(ENTRY.grandA)) bad.push('CASE unable: ' + what + ' — index 0 is ' + fa[0] + ', expected the deepest frame: ' + fa.join(' | '));
          }
        }
      }
      // (A2) a frame that genuinely cannot answer (the walk throws, e.g. a detached document) reports
      // "could not answer": no data, no deeper capability, the chain is not closed by it, and per S-2
      // the capability is NOT spent — the same hop can still produce a real answer later.
      {
        const mm = makeModel(Object.assign(fullCfg({ holdInto: 2 }), { throwAt: 2 }));
        const pp = mm.probe3e(false);
        await tick();
        const seen = mm.relayPostsSeen(2);
        const cap = seen.length && seen[0].acCap;
        if (!cap) bad.push('CASE unable: no capability for the dead-frame case');
        else {
          mm.pagePost(2, { viewportPoint: [5, 6], acCap: cap });
          if (mm.frameErrors(2).length) bad.push('CASE unable: the dead-frame path threw out of the isolated world: ' + js(mm.frameErrors(2)));
          const sent = mm.answersSent(2).filter(x => x.acCap === cap);
          if (sent.length !== 1 || sent[0].unable !== 1) bad.push('CASE unable: a frame whose walk throws produced ' + js(mm.answersSent(2)) + ', expected one unable:1 answer (canary: ' + mm.pagePostsInto(2) + ' post(s) delivered)');
          if (sent.length && sent[0].elemsFromPoint !== undefined) bad.push('CASE unable: a failed attempt carried data: ' + js(sent[0]));
          const rep = mm.lastReplyFor(x => x.acCap === cap);
          if (!rep || rep.ok !== 1 || !rep.unable) bad.push('CASE unable: the SW reply to a dead frame was ' + js(rep) + ', expected {ok:1,unable:1}');
          if (rep && rep.acCap) bad.push('CASE unable: a failed attempt minted a deeper capability: ' + js(rep.acCap));
          if (mm.probeFor(7) && mm.probeFor(7).done) bad.push('CASE unable: a failed attempt closed the probe — a dead frame must leave the slot empty and let the timers end the probe');
          const after = mm.post({ acProbeAns: 1, acCap: cap, elemsFromPoint: [ENTRY.grandA], last: 1 }, { frameId: 2 });
          if (!after.reply || after.reply.ok !== 1) bad.push('CASE unable: a failed attempt SPENT the capability (a page can blank the hop by making one attempt fail), reply=' + js(after.reply));
          mm.clock.advance(BOUNDS.maxMs + 5);
        }
        const resa = await awaitProbe(pp, 'unable/dead-frame');
        if (resa !== null && chainOf(resa).indexOf(js(ENTRY.grandA)) < 0) bad.push('CASE unable: the recovered deepest entry is missing from the chain: ' + chainOf(resa).join(' | '));
      }
      // (A2b) S-2 RE-ARM: an accepted "could not answer" must re-arm the settle window. The clock is
      // advanced to just before the deadline of the timer armed BEFORE the attempt (the top answer's),
      // the failed attempt happens there, and the probe must still be open AFTER that old deadline —
      // deleting `__acProbeArm(p)` from the accepted-unable path resolves it at the old deadline and
      // this case goes RED (reviewer mutation "unable-no-longer-re-arms", 2026-12-31) — and must then
      // resolve when the re-armed window elapses (a dead frame must not hang the chain either).
      {
        const mm = makeModel(Object.assign(fullCfg({ holdInto: 2 }), { throwAt: 2 }));
        const pp = mm.probe3e(false);
        let reArmSettled = null;
        pp.then(v => { if (reArmSettled === null) reArmSettled = { value: v }; },
          e => { if (reArmSettled === null) reArmSettled = { error: String((e && e.message) || e) }; });
        await tick();
        const seen = mm.relayPostsSeen(2);
        const cap = seen.length && seen[0].acCap;
        if (!cap) bad.push('CASE unable: no capability for the re-arm case — the check below would be silence');
        else {
          if (reArmSettled !== null) bad.push('CASE unable: the probe resolved before the attempt was even made: ' + js(reArmSettled));
          mm.clock.advance(BOUNDS.settleMs - 50);   // the top answer's settle timer is still pending
          await tick();
          if (reArmSettled !== null) bad.push('CASE unable: the probe resolved before the failed attempt — no window left to re-arm, the verdict below is silence: ' + js(reArmSettled));
          mm.pagePost(2, { viewportPoint: [5, 6], acCap: cap });
          const sent = mm.answersSent(2).filter(x => x.acCap === cap);
          const rep = mm.lastReplyFor(x => x.acCap === cap);
          if (sent.length !== 1 || sent[0].unable !== 1) bad.push('CASE unable: the re-arm case produced ' + js(mm.answersSent(2)) + ', expected one unable:1 answer (canary: ' + mm.pagePostsInto(2) + ' post(s) delivered, frame=' + js(mm.debugInfo(2)) + ')');
          if (!rep || rep.ok !== 1 || !rep.unable) bad.push('CASE unable: the SW reply in the re-arm case was ' + js(rep) + ', expected {ok:1,unable:1} — without an ACCEPTED attempt there is nothing to re-arm on');
          if (reArmSettled !== null) bad.push('CASE unable: the accepted "unable" resolved the probe on the spot: ' + js(reArmSettled));
          mm.clock.advance(BOUNDS.settleMs - 1);     // past the old deadline, inside the re-armed window
          await tick();
          if (reArmSettled !== null) bad.push('CASE unable: the probe ended on the settle timer armed BEFORE the failed attempt — the accepted "unable" did not re-arm the window, so one frame that cannot answer truncates the probe: ' + js(reArmSettled));
          mm.clock.advance(BOUNDS.settleMs + 5);     // past the re-armed deadline
          await tick();
          if (reArmSettled === null) bad.push('CASE unable: the probe never resolved after the settle window re-armed by the accepted "unable" elapsed — a dead frame now hangs it past the timers');
        }
        await awaitProbe(pp, 'unable/re-arm');
      }
      // (A3) a top start whose point is not two numbers must not hang the chain: the top frame answers
      // "could not answer", depth 0 is filled once, and the probe resolves.
      {
        const mm = makeModel(Object.assign(fullCfg(), { mouseWin: { mouse: { x: 'a', y: null }, win: { x: 0, y: 0, w: 100, h: 100 } } }));
        const pp = mm.probe3e(false);
        await tick();
        const top = mm.answersSent(0)[0];
        if (!top || top.unable !== 1) bad.push('CASE unable: a top frame with an unusable point did not answer unable:1: ' + js(mm.answersSent(0)));
        mm.clock.advance(BOUNDS.maxMs + 5);
        const resa = await awaitProbe(pp, 'unable/top');
        if (resa === null) bad.push('CASE unable: the top unable path never resolved');
        else if (!Array.isArray(resa)) bad.push('CASE unable: the top unable path resolved ' + js(resa) + ', expected an array');
        else if (resa.length && resa.some(e => !Array.isArray(e))) bad.push('CASE unable: the top unable path resolved junk: ' + js(resa));
      }
      // (B) SW level (S-2): a failed attempt must not blank a hop for free — the capability stays
      // UNREDEEMED and only the attempt counter burns, bounded by __acProbeMaxUnable.
      m = makeModel({ tabId: 13, frames: [] });
      m.begin(13, 'probeU', () => {});
      const uCapAns = m.post({ acProbeAns: 1, top: 1, probeId: 'probeU', elemsFromPoint: [ENTRY.topA], last: 0, relay: [1, 1] }, { frameId: 0 });
      const uCap = uCapAns.reply && uCapAns.reply.acCap;
      if (!uCap) bad.push('CASE unable: no capability to test S-2 with, reply=' + js(uCapAns.reply));
      else {
        const a1 = m.post({ acProbeAns: 1, acCap: uCap, unable: 1 }, { frameId: 1 });
        if (!a1.reply || a1.reply.ok !== 1 || !a1.reply.unable) bad.push('CASE unable: the first failed attempt was not accepted: ' + js(a1.reply));
        const a2 = m.post({ acProbeAns: 1, acCap: uCap, unable: 1 }, { frameId: 1 });
        if (!a2.reply || a2.reply.ok !== 1 || !a2.reply.unable) bad.push('CASE unable: the second failed attempt was not accepted (the counter must bound attempts, not the first failure): ' + js(a2.reply));
        const a3 = m.post({ acProbeAns: 1, acCap: uCap, unable: 1 }, { frameId: 1 });
        if (!a3.reply || a3.reply.ok !== 0 || a3.reply.drop !== 'unable') bad.push('CASE unable: attempts beyond __acProbeMaxUnable=' + BOUNDS.maxUnable + ' were not dropped with "unable": ' + js(a3.reply) + ' — a page that can observe the hop could otherwise burn it without limit');
        const real = m.post({ acProbeAns: 1, acCap: uCap, elemsFromPoint: [ENTRY.childA], last: 1 }, { frameId: 1 });
        if (!real.reply || real.reply.ok !== 1) bad.push('CASE unable: a failed attempt SPENT the capability (the hop is blankable for free), reply=' + js(real.reply));
        m.clock.advance(BOUNDS.maxMs + 5);
      }
      // (C) a missing point never starts anything
      m = makeModel(stalledCfg());
      const p7 = m.probe3e(false);
      await tick();
      const before7 = m.answersSent(1).length;
      m.pagePost(1, { acCap: 'anything' });
      m.pagePost(1, { viewportPoint: null, acCap: 'anything' });
      if (m.pagePostsInto(1) < 2) bad.push('CASE unable: the harness delivered ' + m.pagePostsInto(1) + ' posts into frame 1, expected 2 — the negative below would be silence');
      if (m.answersSent(1).length !== before7) bad.push('CASE unable: a post with no usable viewportPoint started a probe (it must be ignored, not answered unable)');
      if (m.measuredCount(1) === 0) bad.push('CASE unable: frame 1 was never measured in this model, the harness is blind here');
      m.clock.advance(BOUNDS.maxMs + 5);
      await awaitProbe(p7, 'unable/missing-point');
      // and a top "cannot answer" fills depth 0 exactly once (depth 0 must never stay empty waiting
      // on a document that cannot answer), without ever being filled twice
      m = makeModel({ tabId: 14, frames: [] });
      m.begin(14, 'probeT14', () => {});
      const un = m.post({ acProbeAns: 1, top: 1, probeId: 'probeT14', unable: 1 }, { frameId: 0 });
      if (!un.reply || un.reply.ok !== 1 || !un.reply.unable) bad.push('CASE unable: the top unable answer was ' + js(un.reply) + ', expected {ok:1,unable:1}');
      const un2 = m.post({ acProbeAns: 1, top: 1, probeId: 'probeT14', unable: 1 }, { frameId: 0 });
      if (!un2.reply || un2.reply.ok !== 0 || un2.reply.drop !== 'seq') bad.push('CASE unable: depth 0 was filled twice by failed attempts, reply=' + js(un2.reply));
      const late = m.post({ acProbeAns: 1, top: 1, probeId: 'probeT14', elemsFromPoint: [ENTRY.topA], last: 1 }, { frameId: 0 });
      if (!late.reply || late.reply.ok !== 0 || late.reply.drop !== 'seq') bad.push('CASE unable: a real top answer replaced the failed one (depth 0 must stay filled once), reply=' + js(late.reply));
      m.clock.advance(BOUNDS.maxMs + 5);
      if (Object.keys(m.probes()).length) bad.push('CASE unable: the probe never resolved after an unable top answer');

      // ================= CASE per-tab ========================================================
      m = makeModel({ tabId: 21, frames: [] });
      let resA = null, resB = null;
      m.begin(21, 'probeA21', l => { resA = l; });
      m.begin(22, 'probeB22', l => { resB = l; });
      if (!m.probes()[21] || !m.probes()[22]) bad.push('CASE per-tab: the probe map is not keyed by tab: ' + js(Object.keys(m.probes())));
      const cross = m.post({ acProbeAns: 1, top: 1, probeId: 'probeA21', elemsFromPoint: [ENTRY.topA], last: 1 }, { tab: { id: 22 }, frameId: 0 });
      if (!cross.reply || cross.reply.ok !== 0 || cross.reply.drop !== 'probe-id') bad.push('CASE per-tab: tab 22 accepted tab 21 probe answer: ' + js(cross.reply));
      const ra = m.post({ acProbeAns: 1, top: 1, probeId: 'probeA21', elemsFromPoint: [ENTRY.topA], last: 1 }, { tab: { id: 21 }, frameId: 0 });
      if (!ra.reply || ra.reply.ok !== 1) bad.push('CASE per-tab: tab 21 answer rejected: ' + js(ra.reply));
      const rb = m.post({ acProbeAns: 1, top: 1, probeId: 'probeB22', elemsFromPoint: [ENTRY.childA], last: 1 }, { tab: { id: 22 }, frameId: 0 });
      if (!rb.reply || rb.reply.ok !== 1) bad.push('CASE per-tab: tab 22 answer rejected: ' + js(rb.reply));
      if (!resA || js(resA) !== js([ENTRY.topA])) bad.push('CASE per-tab: tab 21 resolved ' + js(resA) + ', expected only its own chain');
      if (!resB || js(resB) !== js([ENTRY.childA])) bad.push('CASE per-tab: tab 22 resolved ' + js(resB) + ', expected only its own chain');
      if (Object.keys(m.probes()).length) bad.push('CASE per-tab: resolved probes stayed in the map: ' + js(Object.keys(m.probes())));
      // a second probe in the SAME tab must not leave the first one able to resolve
      let resOld = null, resNew = null;
      m.begin(21, 'probeOld', l => { resOld = l; });
      m.begin(21, 'probeNew', l => { resNew = l; });
      if (resOld === null) bad.push('CASE per-tab: replacing a probe in the same tab left the old fin pending (a stale resolve could reach the old hover action)');
      const stale = m.post({ acProbeAns: 1, top: 1, probeId: 'probeOld', elemsFromPoint: [ENTRY.topA], last: 1 }, { tab: { id: 21 }, frameId: 0 });
      if (!stale.reply || stale.reply.ok !== 0 || stale.reply.drop !== 'probe-id') bad.push('CASE per-tab: the superseded probe still accepted answers: ' + js(stale.reply));
      m.post({ acProbeAns: 1, top: 1, probeId: 'probeNew', elemsFromPoint: [ENTRY.topA], last: 1 }, { tab: { id: 21 }, frameId: 0 });
      if (resNew === null) bad.push('CASE per-tab: the current probe did not resolve on a contiguous last:1 answer');

      // ================= CASE timers =========================================================
      m = makeModel({ tabId: 31, frames: [] });
      let res31 = null;
      m.begin(31, 'probeS', l => { res31 = l; });
      m.clock.advance(BOUNDS.maxMs - 1);
      if (res31 !== null) bad.push('CASE timers: total silence resolved before the absolute cap');
      m.clock.advance(1);
      if (js(res31) !== '[]') bad.push('CASE timers: total silence resolved ' + js(res31) + ', expected [] at the __acProbeMaxMs cap');
      m = makeModel({ tabId: 32, frames: [] });
      let res32 = null;
      m.begin(32, 'probeT', l => { res32 = l; });
      const tAns = m.post({ acProbeAns: 1, top: 1, probeId: 'probeT', elemsFromPoint: [ENTRY.topA], last: 0 }, { frameId: 0 });
      if (!tAns.reply || tAns.reply.ok !== 1) bad.push('CASE timers: the top answer was rejected: ' + js(tAns.reply));
      m.clock.advance(BOUNDS.settleMs - 1);
      if (res32 !== null) bad.push('CASE timers: the collection closed before the settle window expired');
      m.clock.advance(1);
      if (js(res32) !== js([ENTRY.topA])) bad.push('CASE timers: after the settle window the probe resolved ' + js(res32) + ', expected the one delivered entry');

      // ================= CASE lastError ======================================================
      m = makeModel({ tabId: 41, frames: [] });
      m.begin(41, 'probeR', () => {});
      [
        { acProbeAns: 1, top: 1, probeId: 'probeR', elemsFromPoint: [ENTRY.topA], last: 1 },
        { acProbeAns: 1, top: 1, probeId: 'WRONG', elemsFromPoint: [ENTRY.topA] },
        { acProbeAns: 1, acCap: 'unknown', elemsFromPoint: [ENTRY.topA] },
        { acProbeAns: 1, top: 1, probeId: 'probeR', elemsFromPoint: 'nope' },
        { acProbeAns: 1, acCap: 'unknown', unable: 1 },
        { acProbeAns: 1, top: 1, probeId: 'probeR' },
      ].forEach(msg => {
        const r = m.post(msg, { frameId: 0 });
        if (!r.answered) bad.push('CASE lastError: ' + js(msg) + ' was never answered — the frame logs Unchecked runtime.lastError for every probe');
      });
      if (m.log.swThrew.length) bad.push('CASE lastError: answering a message threw: ' + js(m.log.swThrew));

      // ================= CASE listenerOk =====================================================
      m = makeModel({ tabId: 51, frames: [] });
      if (m.listenerOk() !== true) bad.push('CASE listenerOk: a working registration did not report true: ' + js(m.listenerOk()) + ' (registrations=' + m.log.registrations + ')');
      if (m.log.registrations !== 1) bad.push('CASE listenerOk: the shipped block registered ' + m.log.registrations + ' listeners');
      const broken = runBrokenRegistration(aggSrc);
      if (broken.ok !== false) bad.push('CASE listenerOk: a refusing addListener left __acProbeListenerOk=' + js(broken.ok) + ' — a silent registration failure would resolve every probe [] and read as an empty chain');
      if (!broken.lines.some(l => l.indexOf('error:') === 0 && l.indexOf('probe answer listener NOT registered') >= 0)) bad.push('CASE listenerOk: the failure is not reported through console.error (sw.js stubs log/warn when advOpts.logSw is off, so a warn would be invisible exactly when it matters): ' + js(broken.lines));
      if (broken.lines.some(l => l.indexOf('warn:') === 0 && l.indexOf('probe answer listener NOT registered') >= 0)) bad.push('CASE listenerOk: the failure is reported on console.warn, which sw.js stubs out whenever advOpts.logSw is off — the line would never be seen: ' + js(broken.lines));
      if (broken.lines.some(l => l.indexOf('log:') === 0 && l.indexOf('probe answer listener NOT registered') >= 0)) bad.push('CASE listenerOk: the failure is reported on console.log (also stubbed by sw.js): ' + js(broken.lines));
      if (broken.threw) bad.push('CASE listenerOk: the failure path itself threw: ' + broken.threw);
      finish();
    }).catch(e => { bad.push('the in-process run threw: ' + ((e && e.stack) || e)); finish(); });

    function runBrokenRegistration(src) {
      const lines = [];
      try {
        const ctx = vm.createContext({
          console: { log: x => lines.push('log:' + String(x)), error: x => lines.push('error:' + String(x)), info: x => lines.push('info:' + String(x)), warn: x => lines.push('warn:' + String(x)) },
          setTimeout: (fn, ms) => { void fn; void ms; return 0; }, clearTimeout: () => {},
          _Yk: { runtime: { get onMessage() { return { addListener: () => { throw new Error('registration refused'); } }; }, id: EXT }, tabs: { sendMessage: () => {} } },
          _Tj: EXT, _Vy: () => cb => cb({}), _Lk: (a, b, cb) => cb && cb({}), _Ua: 330, _hs: 16, _Ae: 0, _Qi: 8,
          _cd: {}, _aj: () => cb => cb('p'), _wj: () => cb => cb([]), _Jw: a => Array.isArray(a), _Aw: () => {},
        });
        vm.runInContext(src + '\nglobalThis.__ok = __acProbeListenerOk;\n', ctx);
        return { ok: vm.runInContext('__ok', ctx), lines, threw: null };
      } catch (e) { return { ok: null, lines, threw: String((e && e.message) || e) }; }
    }
  }
}

// ---------- B69. V2 closure: runInPageCtx(func) answers from the injection (rewritten 2026-12-31) ----------
// WHY REWRITTEN: the old B69 was five greps on the design that 9dd589f DELETED (a
// {funcName,args} invoke post plus an answer gated by w.data.acN===__acN), so it was RED AT
// HEAD — red because the build is fine and the design it described is gone. A grep also
// cannot express the one distinction the closure rests on: a COLLAPSED null (nobody answered)
// versus a TAGGED undefined (the function answered). Same reason B46 was rewritten.
// WHAT SHIPPED (9dd589f, confirmed by an independent review): the FUNC branch of W() in
// mv3-build/file77.js injects a body that RUNS the user function and returns a TAGGED
// ENVELOPE — {ok:1,v:<encoded>} or {ok:0,error:<message>} — as the COMPLETION VALUE of
// chrome.userScripts.execute. Args and result go through the repo codec (__acEnc/__acDec,
// the same functions sw.js injects into that world); a guard fails the call loudly when the
// codec is missing in that world. runInPageCtx("funcExecLstnr",…) survives only as the
// installer sw.js no-ops (asserted below: without that no-op the listener would be LIVE in
// the page again); the MAIN-world proxy in sw.js stays for other callers and must stay silent.
// WHAT RUNS: the SHIPPED bytes — the callback runner `(f,l)=>q=>{…}` and the no-answer tail
// from file77.js, __acEncVal/__acDecVal from sw.js — compiled in a vm. Only the browser is
// stood in for, and only with measured facts (Test/LIVE-BASELINE.md §7 C/D/E/G/I/J/L/O,
// re-measured live 2026-12-30; the two reviewer facts — a DOM node arrives as {} and a
// function/Symbol as undefined, both SILENTLY — are asserted as behaviour in scenarios 10/11):
//   • userScripts.execute AWAITs a thenable completion value and FULFILS;
//   • a sync throw, an async throw and a rejected promise all collapse to result null;
//   • undefined / a function / a Symbol collapse to null; only own ENUMERABLE props survive,
//     so a DOM node (its props live on the prototype) arrives as {};
//   • the transport delivers (resp && resp.result) || {}, so a collapsed null arrives as {}
//     and is the ONLY thing that can read as "no answer" (the file48 give-up / dedup no-op).
// A page that hooks window.postMessage cannot break or feed the call: scenario 1b runs with
// the page's postMessage/addEventListener throwing on use, and the value still arrives.
{
  const bad = [];
  const f77 = fs.readFileSync(path.join(MV3, 'file77.js'), 'utf8');
  const f77C = acStripComments(f77);
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');

  // ---- extraction: a missing piece is a FAIL, never a silent skip ------------------------
  const RUNNER_HEAD = '(f,l)=>q=>';
  let runnerSrc = null, tailSrc = null;
  const rAt = f77.indexOf(RUNNER_HEAD);
  if (rAt < 0) bad.push('file77.js: the FUNC-branch callback runner "' + RUNNER_HEAD + '{" is gone — the design changed again, rewrite this pin');
  else {
    const inside = acBraceBlock(f77, rAt + RUNNER_HEAD.length);
    if (inside === null) bad.push('file77.js: the runner body never closes — extraction aborted');
    else runnerSrc = RUNNER_HEAD + '{' + inside + '}';
  }
  const acFnSource = (src, name) => {
    const i = src.indexOf('function ' + name + '(');
    if (i < 0) return null;
    const brace = src.indexOf('{', i);
    const inside = acBraceBlock(src, brace);
    return inside === null ? null : src.slice(i, brace + 1) + inside + '}';
  };
  const encSrc = acFnSource(sw, '__acEncVal');
  const decSrc = acFnSource(sw, '__acDecVal');
  if (!encSrc || !decSrc) bad.push('sw.js: __acEncVal/__acDecVal could not be extracted — the run would not use the shipped codec');
  const tailM = /if\(null==c\)throw"[^"]*";if\(c\.error\)throw c\.error;return c\.result/.exec(f77);
  if (tailM) tailSrc = tailM[0];
  else bad.push('file77.js: the FUNC branch has no no-answer tail (if(null==c)throw…;if(c.error)throw…;return c.result)');

  // ---- static: the round trip through the page stays deleted, the load-bearing bytes stay ----
  const nGuard = f77C.split('no answer from the page context (timeout)').length - 1;
  if (nGuard < 2) bad.push('file77.js: BOTH runInPageCtx branches must keep the no-answer guard, found ' + nGuard);
  if (f77C.includes('window.postMessage({funcName:')) bad.push('file77.js: a {funcName,…} invoke post is back — a MAIN-world listener could run the user function with page-chosen args (the measured residual, LIVE-BASELINE §8)');
  if (!/if \(g === "funcExecLstnr"\) \{\s*c\(\{\}\);\s*return;\s*\}/.test(sw)) bad.push('sw.js: runInPageCtx("funcExecLstnr") is no longer a no-op — the message listener the shipped runner passes would be installed in the page');
  const pIdx = sw.indexOf('var acProxy');
  if (pIdx < 0) bad.push('sw.js: the MAIN-world proxy literal is gone');
  else {
    const pEnd = sw.indexOf('run(acProxy', pIdx);
    const proxySrc = sw.slice(pIdx, pEnd > pIdx ? pEnd : pIdx + 3000);
    if (!/R\.acN=K/.test(proxySrc)) bad.push('sw.js: the proxy no longer stamps the secret into the ANSWER');
    if (/console\.(warn|log|error|info)\(/.test(proxySrc)) bad.push('sw.js: the proxy logs — the page can read the secret out of its own console');
  }
  if (AC_BUNDLED.bundled) {
    if (runnerSrc && !AC_BUNDLED.code.includes(acStripComments(runnerSrc))) bad.push('sw_core_bundle.js: the file77 runner is NOT the shipped bytes — stale bundle, rebuild per Docs/BUNDLE-BUILD.md');
    if (!AC_BUNDLED.code.includes('if(null==c)throw"no answer from the page context (timeout)"')) bad.push('sw_core_bundle.js: the file77 no-answer tail is missing — stale bundle');
    // the codec guard must be in the SHIPPED bundle too: a bundle built from older bytes would keep
    // calling __acEnc/__acDec with no type check and the whole tag-only rule would be dead in the
    // browser while this pin stayed green on the loose file
    if (!/if\("string"!=typeof f\|\|"function"!=typeof __acEnc\|\|"function"!=typeof __acDec\)throw"runInPageCtx: the user-script codec is unavailable in this world"/.test(AC_BUNDLED.code)) bad.push('sw_core_bundle.js: the file77 codec guard (typeof f + typeof __acEnc/__acDec + the "codec is unavailable" message) is not in the shipped bundle — the bundle is older than the guard, rebuild per Docs/BUNDLE-BUILD.md');
    if (AC_BUNDLED.code.includes('window.postMessage({funcName:')) bad.push('sw_core_bundle.js: a {funcName,…} invoke post is in the bundle');
  } else bad.push('sw_core_bundle.js unreadable');

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    check('V2 closure: runInPageCtx(func) answers from the injection — tagged envelope, codec guard, collapse-only no answer, no page round trip (2026-12-31)',
      bad.length === 0, bad.length ? bad.join('; ') : 'shipped runner+codec+tail run in-process (13 scenarios) + bundle parity');
  };

  if (!(runnerSrc && tailSrc && encSrc && decSrc)) { finish(); } else {
    // ---- the stand-in browser (rules above are measured, not assumed) -------------------
    // NOTE on what is and is not shipped here: the runner, the codec and the no-answer tail are the
    // SHIPPED bytes (extracted above and compiled verbatim). The `runInPageCtx` below is a STAND-IN,
    // not the sw.js MAIN-world proxy: it exists only to hand the injected code to a fake
    // chrome.userScripts.execute and to record what the runner asked for. The real proxy is asserted
    // separately, as bytes, above (the `var acProxy` / R.acN=K / no-console checks), so nothing in
    // this block can pass by modelling the proxy the way we would like it to behave.
    const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
    const deepEq = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; } };
    // a DOM node: own props NON-enumerable (they live on the prototype), so the codec —
    // which walks own enumerable props — encodes it as {} and nothing is reported.
    const mkNode = tag => {
      const o = {};
      Object.defineProperty(o, 'nodeType', { value: 1, enumerable: false });
      Object.defineProperty(o, 'nodeName', { value: String(tag).toUpperCase(), enumerable: false });
      return o;
    };
    const collapseCompletion = cv => {
      if (cv === undefined || cv === null) return null;
      if (typeof cv === 'function' || typeof cv === 'symbol') return null;
      try { return JSON.parse(JSON.stringify(cv)); } catch (e) { return null; }
    };
    const scenario = (userFn, args, opts) => {
      opts = opts || {};
      const seen = { forms: [], injections: [], productPosts: 0, productListeners: 0, qCalls: 0, first: undefined, hung: false, threw: '' };
      const sandbox = {
        console: quiet,
        window: {},
        runInPageCtx: function (g, e) {
          // the shipped sw.js normalisation comes first: runInPageCtx({code}) is a ONE-argument
          // call (g holds the object); runInPageCtx("name", fn) is the installer form.
          if (e === undefined) { e = g; g = undefined; }
          if (typeof g === 'string') { seen.forms.push('install:' + g); return cb => { if (cb) cb({}); }; }
          seen.forms.push('code');
          const code = (e && typeof e.code === 'string') ? e.code : null;
          seen.injections.push(code);
          return async function (cb) {
            let collapsed = null;
            if (opts.completionOverride !== undefined) collapsed = opts.completionOverride;
            else if (code !== null) {
              const win = {};
              win.postMessage = function (data) { seen.productPosts++; if (opts.pageHooksThrow) throw new Error('the page hooked postMessage'); };
              win.addEventListener = function (t) { seen.productListeners++; if (opts.pageHooksThrow) throw new Error('the page hooked addEventListener'); };
              win.removeEventListener = function () {};
              const mctx = vm.createContext({ window: win, document: { createElement: mkNode }, console: quiet });
              let cv;
              try { cv = vm.runInContext(code, mctx, { timeout: 1000 }); } catch (err) { cv = null; }
              if (cv && typeof cv.then === 'function') cv = await cv.then(x => x, () => null);
              collapsed = collapseCompletion(cv);
            }
            if (cb) cb(collapsed === null || collapsed === undefined ? {} : collapsed);
          };
        },
      };
      const ctx = vm.createContext(sandbox);
      // …and the codec is exposed under the names the shipped code calls, exactly as sw.js's
      // jsCode does it: var __acEnc = ${__acEncVal.toString()}; var __acDec = ${…};
      if (!opts.noCodec) vm.runInContext(encSrc + '\n' + decSrc + '\nvar __acEnc = __acEncVal; var __acDec = __acDecVal;\n', ctx);
      const mk = vm.runInContext('(' + runnerSrc + ')', ctx);
      let timer, syncErr = null;
      const p = new Promise(res => {
        try { mk(userFn, args)(v => { seen.qCalls++; if (seen.qCalls === 1) seen.first = v; res(v); }); }
        catch (e) { syncErr = String((e && e.message) || e); res(undefined); }
      });
      return Promise.race([p, new Promise(res => { timer = setTimeout(() => res({ __hang: 1 }), 150); })]).then(out => {
        clearTimeout(timer);
        seen.hung = !!(out && out.__hang) && seen.qCalls === 0;
        seen.threw = syncErr;
        return { resolved: seen.first, seen };
      });
    };

    Promise.resolve().then(async () => {
      const decCtx = vm.createContext({});
      vm.runInContext(decSrc + '\nvar __acDec = __acDecVal;\nglobalThis.__decode = function (x) { return __acDec(x); };\n', decCtx);
      const decode = v => vm.runInContext('__decode', decCtx)(v);
      const isErr = r => !!r && typeof r.error === 'string';
      let r = await scenario('function(x,y){return [x*2,y]}', [21, 'ok'], {});
      // (1) the value comes back from the injection
      if (r.seen.hung || r.seen.threw) bad.push('scenario VALUE hung/threw: ' + JSON.stringify(r.seen));
      else if (!r.resolved || isErr(r.resolved)) bad.push('scenario VALUE resolved=' + JSON.stringify(r.resolved));
      else if (!deepEq(decode(r.resolved.result), [42, 'ok'])) bad.push('scenario VALUE decoded=' + JSON.stringify(decode(r.resolved.result)));
      else if (r.seen.qCalls !== 1) bad.push('scenario VALUE resolved the call ' + r.seen.qCalls + ' times — a page answer must not be able to answer twice');
      else {
        if (r.seen.productPosts !== 0) bad.push('scenario VALUE: the product posted ' + r.seen.productPosts + ' message(s) to the page - the round trip through the page is back');
        if (r.seen.productListeners !== 0) bad.push('scenario VALUE: the product installed ' + r.seen.productListeners + ' page message listener(s)');
        if (r.seen.forms.join(',') !== 'install:funcExecLstnr,code') bad.push('scenario VALUE: runInPageCtx calls were ' + JSON.stringify(r.seen.forms) + ' (expected the no-oped installer, then ONE code injection)');
        const body = r.seen.injections[0] || '';
        if (!body) bad.push('scenario VALUE: no injection body was captured');
        else {
          if (/window\.postMessage\s*\(/.test(body)) bad.push('the injection body posts to the page (' + body.slice(0, 60) + '…)');
          if (/addEventListener/.test(body)) bad.push('the injection body installs a page listener');
          if (/funcName/.test(body)) bad.push('the injection body still speaks the {funcName,args} protocol');
        }
        // (1b) a page hook cannot break or feed the call
        const h = await scenario('function(){return 5}', [], { pageHooksThrow: true });
        if (!h.resolved || isErr(h.resolved) || decode(h.resolved.result) !== 5) bad.push('a page hook on postMessage/addEventListener broke the call: ' + JSON.stringify(h.resolved));
      }
      // (2) a function returning undefined ANSWERS; it is not "no answer"
      r = await scenario('function(){}', [], {});
      if (!r.resolved || isErr(r.resolved)) bad.push('a function returning undefined must resolve, not error: ' + JSON.stringify(r.resolved));
      else if (!('result' in r.resolved)) bad.push('a function returning undefined delivered no result slot: ' + JSON.stringify(r.resolved));
      else if (decode(r.resolved.result) !== undefined) bad.push('a function returning undefined decoded to ' + String(decode(r.resolved.result)));
      else if (r.resolved.result === null || r.resolved.result === undefined) bad.push('undefined travelled as a collapse, not as the codec tag: ' + JSON.stringify(r.resolved));
      // (3) the collapsed completion is the ONLY representation of "no answer"
      const c3 = await scenario('function(){return 1}', [], { completionOverride: null });
      if (!isErr(c3.resolved) || !/no answer from the page context \(injection\)/.test(c3.resolved.error)) bad.push('a collapsed (null) completion must read as the injection no-answer, got ' + JSON.stringify(c3.resolved));
      else if ('result' in c3.resolved) bad.push('the no-answer path also delivered a result slot');
      // (4)(5)(6) a throw is never a missing answer
      for (const th of [
        ['a sync throw', 'function(){throw new Error("AC-SYNC-7")}'],
        ['an async throw', 'async function(){throw new Error("AC-ASYNC-7")}'],
        ['a rejected promise', 'function(){return Promise.reject(new Error("AC-REJ-7"))}'],
      ]) {
        const t = await scenario(th[1], [], {});
        const msg = t.resolved && t.resolved.error;
        const marker = th[1].match(/AC-[A-Z]+-7/)[0];
        if (typeof msg !== 'string') bad.push(th[0] + ' produced no error: ' + JSON.stringify(t.resolved));
        else if (msg.indexOf(marker) < 0) bad.push(th[0] + ' lost the thrown message ("' + marker + '"), got "' + msg + '"');
        else if (/no answer/.test(msg)) bad.push(th[0] + ' was reported as "' + msg + '" — a throw must never read as a missing answer');
        else if (msg.indexOf('runInPageCtx: ') !== 0) bad.push(th[0] + ' error is not attributed to runInPageCtx: "' + msg + '"');
      }
      // (7) a non-function source reports the documented message
      r = await scenario('42', [], {});
      if (!isErr(r.resolved) || r.resolved.error.indexOf('the function source is not a function') < 0) bad.push('a non-function source did not produce the documented message: ' + JSON.stringify(r.resolved));
      r = await scenario(42, [], {});
      if (!isErr(r.resolved) || /no answer/.test(r.resolved.error)) bad.push('a non-string source did not fail cleanly: ' + JSON.stringify(r.resolved));
      // (8) the codec guard fails loudly when the codec is missing in that world
      r = await scenario('function(){return 7}', [], { noCodec: true });
      if (!isErr(r.resolved) || r.resolved.error.indexOf('the user-script codec is unavailable in this world') < 0) bad.push('a missing codec did not fail loudly: ' + JSON.stringify(r.resolved));
      // (9) a circular result is reported, not swallowed
      r = await scenario('function(){var o={};o.self=o;return o}', [], {});
      if (!isErr(r.resolved) || r.resolved.error.indexOf('the result is not serializable: circular value') < 0) bad.push('a circular result was not reported as such: ' + JSON.stringify(r.resolved));
      // (10) a DOM node arrives as {} — silently (reviewer fact)
      r = await scenario('function(){return document.createElement("a")}', [], {});
      if (!r.resolved || isErr(r.resolved)) bad.push('a DOM node result raised an error: ' + JSON.stringify(r.resolved));
      else if (!deepEq(decode(r.resolved.result), {})) bad.push('a DOM node must arrive as {} (own enumerable props only), got ' + JSON.stringify(decode(r.resolved.result)));
      // (11) a function/Symbol arrives as undefined — silently (reviewer fact)
      for (const src of ['function(){return function(){}}', 'function(){return Symbol("s")}']) {
        const t = await scenario(src, [], {});
        if (!t.resolved || isErr(t.resolved)) bad.push('a non-serialisable result (' + src + ') raised an error: ' + JSON.stringify(t.resolved));
        else if (decode(t.resolved.result) !== undefined) bad.push('a function/Symbol result must arrive as undefined, got ' + JSON.stringify(decode(t.resolved.result)));
      }
      // (12) args travel through the codec, undefined included
      r = await scenario('function(a,b){return [a===undefined,b]}', [undefined, 4], {});
      if (!r.resolved || isErr(r.resolved)) bad.push('a call with an undefined argument errored: ' + JSON.stringify(r.resolved));
      else if (!deepEq(decode(r.resolved.result), [true, 4])) bad.push('args did not survive the codec: ' + JSON.stringify(decode(r.resolved.result)));
      // (13) the shipped no-answer tail: null is "no answer", a delivered error rethrows, a
      //      delivered undefined result is a real answer
      const tail = vm.runInNewContext('(async function (c) {' + tailSrc + '})');
      const asRejection = pr => pr.then(() => null, e => String((e && e.message) || e));
      const t1 = await asRejection(tail(null));
      if (!/no answer from the page context \(timeout\)/.test(t1 || '')) bad.push('the tail does not report a missing answer as a timeout, got ' + JSON.stringify(t1));
      const t2 = await asRejection(tail({ error: 'X-7' }));
      if (t2 !== 'X-7') bad.push('the tail must rethrow the delivered error, got ' + JSON.stringify(t2));
      if (await tail({ result: 42 }) !== 42) bad.push('the tail lost a delivered result');
      if (await tail({ result: undefined }) !== undefined) bad.push('the tail turned a delivered undefined result into something else');
      finish();
    }).catch(e => { bad.push('the in-process run threw: ' + ((e && e.stack) || e)); finish(); });
  }
}

// ---------- B70. V7 behavioural: only a real toggle-off report may latch (2026-12-28) ----------
// Extracted and RUN, not grepped: sw.js __acUsToggleOffMsg and file42's
// __acUsToggleOff/__acUsNoteFail/__acUsBlocked/__acUsNoteOk. Pins: a
// configureWorld rejection never latches; a genuine toggle-off text needs TWO in
// a row; a success clears the counter; and a latch expires after the TTL so a
// retry is possible (the pre-fix bug was a permanent latch set by a loose regex).
{
  const bad = [];
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  // The comment above the latch NAMES __acExecUsFailStreak / __acExecUsFailTtlMs, so
  // these presence tests must run on comment-free code or they can never go red.
  const swC = acStripComments(sw);
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const swIdx = swC.indexOf('function __acUsToggleOffMsg');
  if (swIdx < 0) bad.push('sw.js: __acUsToggleOffMsg is gone');
  if (!/if \(\+\+__acExecUsFailStreak\[/.test(swC)) bad.push('sw.js: the two-strikes streak is no longer per-context (no ++__acExecUsFailStreak[ck])');
  if (!/__acExecUsFailStreak\s*=\s*\{\}/.test(swC)) bad.push('sw.js: the streak map reset (= {}) is gone');
  if (!/__acExecUsFailTtlMs/.test(swC)) bad.push('sw.js: the latch has no TTL');
  const f42Region = acSlice(f42, 'const __AC_US_LATCH_MS=', 'Object.defineProperty(window,"FN"');
  if (!f42Region) bad.push('file42.js: the V7 latch block could not be located');
  else if (!/__acUsNoteFail|__acUsBlocked|__acUsNoteOk/.test(f42Region)) bad.push('file42.js: the latch helpers are gone');
  if (!/window\.__acUsBad\+\+|__acUsBad\s*=\s*\(window\.__acUsBad\|\|0\)\+1/.test(f42Region || '')) {
    bad.push('file42.js: no two-strikes counter in __acUsNoteFail');
  }
  if (bad.length === 0) {
    try {
      const swBody = acBraceBlock(swC, swIdx);
      const mkSw = new Function('return ' + '(' + 'function(m){' + swBody + '}' + ')');
      const swMatcher = mkSw();
      const ctx = { window: {}, console: { warn: () => {}, log: () => {}, error: () => {} } };
      const mkF42 = new Function('window', 'console', 'Date',
        f42Region + '\nreturn {__acUsToggleOff, __acUsNoteFail, __acUsBlocked, __acUsNoteOk, LATCH_MS: __AC_US_LATCH_MS};');
      // Controllable clock: the latch is a timestamp test, so with the real Date the
      // "expiry" case can only be faked by moving __acUsOkAt, which scales away any
      // change to __AC_US_LATCH_MS (a permanent latch passed that test). Injecting the
      // clock lets the test advance by exactly LATCH_MS − 1 and then + 1.
      let now = 1700000000000;
      const clock = { now: () => now };
      const api = mkF42(ctx.window, ctx.console, clock);
      if (!(Number.isFinite(api.LATCH_MS) && api.LATCH_MS >= 1000 && api.LATCH_MS <= 60000)) {
        bad.push('__AC_US_LATCH_MS is ' + api.LATCH_MS + ' — a gate outside 1 s…60 s is either useless or effectively permanent (the pre-fix bug)');
      }

      // ---- the REAL browser wording, captured live 2026-12-29 (Chrome Dev
      // 162.0.8222.0, "Allow user scripts" turned OFF with
      // chrome.developerPrivate.updateExtensionConfiguration({extensionId,
      // userScriptsAccess:false})): chrome.userScripts.execute rejects with
      //     "'userScripts.execute' is not available in this context."
      // V7.1 (2026-12-29, supervisor decision): this string IS accepted as proof
      // the toggle is off — as an EXACT literal in BOTH matchers (sw.js
      // __acUsToggleOffMsg, file42 __acUsToggleOff). Pinned as a behavioural
      // assertion with teeth: the acceptance must stay EXACT. Chrome reuses the
      // phrase "is not available in this context" for contexts where user scripts
      // cannot run even with the toggle ON, so a loose regex (includes/test) would
      // let unrelated wording latch the fail-fast. If a later change loosens the
      // compare, the NEAR list below goes non-false and this check FAILS.
      const REAL = "'userScripts.execute' is not available in this context.";
      // Wording a loose "not available in this context" matcher would swallow but
      // the toggle-off proof must not: none may classify as toggle-off.
      const NEAR = [
        "'userScripts.execute' is not available in this context for chrome:// pages.",
        'is not available in this context',
        'userScripts.execute is not available',
        'chrome.userScripts.execute is not available in this context on chrome-extension pages',
      ];
      const wordBad = [];
      if (swMatcher(REAL) !== true) wordBad.push('sw.js __acUsToggleOffMsg rejects the real Chrome wording (' + swMatcher(REAL) + ')');
      if (api.__acUsToggleOff(REAL) !== true) wordBad.push('file42 __acUsToggleOff rejects the real Chrome wording (' + api.__acUsToggleOff(REAL) + ')');
      for (const s of NEAR) {
        if (swMatcher(s) !== false) wordBad.push('sw matcher ACCEPTS near-miss wording (unanchored compare): ' + JSON.stringify(s));
        if (api.__acUsToggleOff(s) !== false) wordBad.push('file42 matcher ACCEPTS near-miss wording (unanchored compare): ' + JSON.stringify(s));
      }
      // The acceptance must be a literal === compare in the shipped code, not a
      // regex that merely matches today (comment-blind so the explanatory prose,
      // which quotes the same sentence, cannot satisfy this).
      if (!/s\s*===\s*"'userScripts\.execute' is not available in this context\."/.test(swC)) {
        wordBad.push('sw.js: the real-wording rule is not an exact === literal compare');
      }
      if (!/s\s*===\s*"'userScripts\.execute' is not available in this context\."/.test(acStripComments(f42))) {
        wordBad.push('file42.js: the real-wording rule is not an exact === literal compare');
      }
      check('V7.1 matcher wording discipline: exact real-Chrome string accepted, near-miss "not available in this context" wording rejected (2026-12-29)',
        wordBad.length === 0, wordBad.length ? wordBad.join('; ') :
        'both matchers: REAL=true, ' + NEAR.length + ' near-miss wordings=false, exact-literal compare in both files');
      note('V7 live wording', 'the latch markers ("userScripts reported disabled twice", ' +
        '"userScripts toggle confirmed off (2x)") are REACHABLE with this Chrome wording since V7.1; ' +
        'verified live by Test/cdp_v7_toggle_test.js (it prints the captured string, both matcher ' +
        'verdicts and the markers); Test/LIVE-BASELINE.md §9 carries the verbatim log lines');

      // ---- what the matcher DOES accept, and what must never latch ----------
      // The configureWorld entries below are chosen so they WOULD satisfy the generic
      // "user scripts + not granted/permission" rule: they are rejected only by the
      // configureWorld exclusion. (An earlier version used texts no rule matched, so
      // deleting the exclusion — the pre-fix bug — did not fail anything.)
      const never = [
        'Error: Cannot assign to read only property of world: configureWorld failed',
        'TypeError: worldProperties not allowed',
        'chrome.userScripts.configureWorld: world property rejected',
        'chrome.userScripts.configureWorld: user scripts permission has not been granted',
        'worldProperties rejected: user scripts not enabled',
        'configureWorld: user scripts access denied',
        '', null, undefined, 0,
      ];
      for (const s of never) {
        if (swMatcher(s) !== false) bad.push('sw matcher latched on a configureWorld/empty text: ' + JSON.stringify(s));
        if (api.__acUsToggleOff(s) !== false) bad.push('file42 matcher latched on a configureWorld/empty text: ' + JSON.stringify(s));
      }
      const off = [
        "User scripts for extension are not enabled — enable 'Allow user scripts' on chrome://extensions",
        'chrome.userScripts: permission has not been granted',
        'User scripts access denied',
      ];
      for (const s of off) {
        if (swMatcher(s) !== true) bad.push('sw matcher rejected a genuine toggle-off text: ' + JSON.stringify(s));
        if (api.__acUsToggleOff(s) !== true) bad.push('file42 matcher rejected a genuine toggle-off text: ' + JSON.stringify(s));
      }
      // ---- file42 latch: two in a row, cleared by success, expires by TTL ----
      api.__acUsNoteFail(off[0]);                      // one is not enough
      if (api.__acUsBlocked() === true) bad.push('a single report latched the page-side gate');
      api.__acUsNoteFail('some unrelated script error'); // breaks the streak
      api.__acUsNoteFail(off[0]);
      if (api.__acUsBlocked() === true) bad.push('a broken streak still latched');
      api.__acUsNoteFail(off[0]); api.__acUsNoteFail(off[1]);   // two in a row
      if (api.__acUsBlocked() !== true) bad.push('two genuine toggle-off reports did not latch');
      api.__acUsNoteOk();
      if (api.__acUsBlocked() !== false) bad.push('a success did not clear the latch');
      api.__acUsNoteFail(off[0]); api.__acUsNoteFail(off[1]);
      if (api.__acUsBlocked() !== true) bad.push('re-latch after success failed');
      // The latch must expire: advance the clock to LATCH_MS − 1 (still gated) and one
      // ms past it (retry allowed).
      if (api.LATCH_MS > 0) {
        now += api.LATCH_MS - 1;
        if (api.__acUsBlocked() !== true) bad.push('the gate released ' + (api.LATCH_MS - 1) + 'ms after latching — earlier than __AC_US_LATCH_MS');
        now += 1;
        if (api.__acUsBlocked() !== false) bad.push('the latch outlived __AC_US_LATCH_MS — a retry is impossible (the pre-fix bug)');
      }
    } catch (e) { bad.push('running the extracted matchers threw: ' + (e && e.message)); }
  }
  check('V7 userScripts latch behaviour: configureWorld never latches, two real reports do, success clears, TTL expires (2026-12-28)',
    bad.length === 0, bad.length ? bad.join('; ') : 'extracted from sw.js + file42.js and driven in-process');
}

// ---------- B71. V7.1 per-context strike keying (2026-12-29) ----------
// The V7.1 decision widens the matcher, which widens what the matcher accepts: Chrome
// emits "'userScripts.execute' is not available in this context." on pages where
// user scripts simply cannot run WITH THE TOGGLE ON. The defence is that strikes
// are keyed "tabId:frameId" and TWO strikes from the SAME context are required —
// one report from tab A plus one from tab B must never fast-fail anything. Grep
// cannot show that; this check extracts the strike block from sw.js and RUNS it
// in-process against a fake console, exactly the way the B70 latch test does.
// A regression to a global counter (or dropping frameId from the key) latches the
// cross-context scenario and goes RED here.
{
  const bad = [];
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const swC = acStripComments(sw);
  const swIdx = swC.indexOf('function __acUsToggleOffMsg');
  const anchor = 'if (__acUsToggleOffMsg(m))';
  const aIdx = swC.indexOf(anchor);
  if (swIdx < 0) bad.push('sw.js: __acUsToggleOffMsg is gone');
  else if (aIdx < 0) bad.push('sw.js: the strike block "' + anchor + '" is gone — the latch no longer runs the matcher before counting');
  else {
    const blockBody = acBraceBlock(swC, aIdx);
    if (!blockBody) bad.push('sw.js: the strike block braces never balance');
    else {
      if (!/__acExecUsFailStreak\[/.test(blockBody)) bad.push('the strike block no longer indexes __acExecUsFailStreak per context');
      if (!/tabId/.test(blockBody) || !/frameId/.test(blockBody)) bad.push('the strike key no longer combines BOTH tabId and frameId');
      try {
        const swBody = acBraceBlock(swC, swIdx);
        const swMatcher = new Function('return (function(m){' + swBody + '})')();
        const mkStreak = new Function('__acUsToggleOffMsg', 'console', 'Date',
          'let __acExecUsFailed = false, __acExecUsFailStreak = {}, __acExecUsFailedAt = 0; const __acExecUsFailTtlMs = 60000;' +
          'return function (m, tabId, frameId) {' + anchor + ' {' + blockBody + '}' +
          ' return { failed: __acExecUsFailed, at: __acExecUsFailedAt, streak: Object.assign({}, __acExecUsFailStreak) }; };');
        const REAL = "'userScripts.execute' is not available in this context.";
        const LATCH_LINE = '[AC-MV3] userScripts reported disabled twice — execUserFunc fails fast for 60000ms: ' + REAL;
        let now = 1700000000000;
        const inst = () => {
          const warns = [];
          return {
            warns,
            f: mkStreak(swMatcher, { warn: (...a) => warns.push(a.join(' ')), log: () => {}, error: () => {} }, { now: () => now }),
          };
        };
        // (1) two strikes from the SAME context latch, with the exact marker text.
        const s1 = inst();
        if (s1.f(REAL, 5, 0).failed !== false) bad.push('one strike from one context already latched');
        const r2 = s1.f(REAL, 5, 0);
        if (r2.failed !== true) bad.push('two strikes from the SAME tabId:frameId did not latch');
        if (r2.streak && Object.keys(r2.streak).length !== 0) bad.push('the latch did not consume the streak evidence (map not reset)');
        if (!s1.warns.includes(LATCH_LINE)) bad.push('the latch marker is not the pinned line — got ' + JSON.stringify(s1.warns.join(' | ')));
        // (2) one strike from tab A + one from tab B must NOT latch; the second
        //     strike then completes only its own context's streak.
        const s2 = inst();
        s2.f(REAL, 7, 0);
        if (s2.f(REAL, 8, 0).failed !== false) bad.push('one strike from tab 7 + one from tab 8 latched — the counter is GLOBAL, not per-context');
        if (s2.f(REAL, 8, 0).failed !== true) bad.push('two strikes from tab 8 did not latch after the cross-tab strike');
        // (3) same tab, different frames, must NOT complete each other's streak.
        const s3 = inst();
        s3.f(REAL, 9, 0);
        if (s3.f(REAL, 9, 1).failed !== false) bad.push('frameId is not part of the key — strikes from two frames of one tab latched');
        // (4) a plain error (not toggle-off wording) never counts as a strike.
        const OTHER = 'TypeError: cannot read properties of undefined (reading "execute")';
        const s4 = inst();
        s4.f(OTHER, 5, 0);
        if (s4.f(OTHER, 5, 0).failed !== false) bad.push('two non-toggle-off rejections latched the SW gate');
      } catch (e) { bad.push('running the extracted strike block threw: ' + (e && e.message)); }
      // Success must be able to disprove the whole thing: the .then() path clears
      // the flag AND the map (comment-blind).
      if (!/__acExecUsFailed\s*=\s*false\s*;\s*__acExecUsFailStreak\s*=\s*\{\}/.test(swC)) {
        bad.push('sw.js: no success path that clears BOTH __acExecUsFailed and the strike map (a stale strike would survive one successful execute)');
      }
    }
  }
  check('V7.1 per-context strike keying: two strikes from one tabId:frameId latch, one from tab A plus one from tab B do not, frames do not cross, plain errors never count (2026-12-29)',
    bad.length === 0, bad.length ? bad.join('; ') : 'strike block extracted from sw.js and driven in-process (4 scenarios)');
}

// ---------- B72. LIVE-BASELINE's CURRENT byte claims are checked, not trusted (2026-12-31) ----------
// Same family as B57/B58 (doc claims about the build vs. the build itself). Test/LIVE-BASELINE.md
// quotes sha256/size for the bytes a measurement was taken on. When those sentences say CURRENT and
// the tree moves underneath them, the doc silently starts describing bytes nobody runs — which is
// exactly what happened on 2026-12-31: the banner in §14 named `8D816715…`/10833 as the current
// working tree, a comment-only edit to file43.js landed, and only a human re-audit noticed. Here the
// CURRENT block is parsed out of the document and compared with mv3-build/, so the doc cannot drift.
// Hashes that are deliberately historical (the pre-closure `4D802DEB…`, the retired `8D816715…`) live
// outside a CURRENT-marked block and are exempt by design — they are allowed to disagree with the
// tree, that is what makes them history. A block labelled CURRENT that loses its file43.js/file70.js
// claim is a FAIL too: a guard that stopped reading anything must not read as a pass.
// Skipped under Test/ac_pin_mutation_test.js (AC_MUT_MV3): that tool runs this harness against a
// MUTATED copy of mv3-build/ and forbids any FAIL outside the pin under test, so a doc byte-claim
// check would report collateral damage on every case that touches file43/file70. The check exists to
// catch doc drift against the REAL tree, so that is the only tree it compares with.
{
  const mutated = !!process.env.AC_MUT_MV3;
  const bad = [];
  const DOC = path.join(__dirname, 'LIVE-BASELINE.md');
  if (!fs.existsSync(DOC)) bad.push('Test/LIVE-BASELINE.md is gone — the case that checks its byte claims has nothing to check');
  else {
    const lines = fs.readFileSync(DOC, 'utf8').split(/\r?\n/);
    const shaOf = p => require('crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
    const CLAIM = /`?(?:mv3-build\/)?([\w.-]+\.js)`?\s+sha256\s+`([0-9A-F]{64})`[,\s]+(\d+)\s+bytes/g;
    let currentClaims = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!/\bCURRENT\b/.test(lines[i])) continue;                  // only a block that CLAIMS to be current
      const block = [];
      for (let j = i; j < lines.length && (j === i || /^\s*>/.test(lines[j])); j++) block.push(lines[j].replace(/^\s*>\s?/, ''));
      const text = block.join(' ');
      let m;
      CLAIM.lastIndex = 0;
      while ((m = CLAIM.exec(text)) !== null) {
        const [, file, want, wantLen] = m;
        currentClaims++;
        const p = path.join(MV3, file);
        if (!fs.existsSync(p)) { bad.push('LIVE-BASELINE marks ' + file + ' sha256=' + want.slice(0, 16) + '… as CURRENT but mv3-build/' + file + ' does not exist'); continue; }
        const buf = fs.readFileSync(p);
        const have = shaOf(p);
        if (have !== want) bad.push('LIVE-BASELINE: ' + file + ' is claimed as CURRENT with sha256=' + want.slice(0, 24) + '… but mv3-build/ has ' + have.slice(0, 24) +
          '… (line ' + (i + 1) + ') — either the doc is stale or the tree moved: update the CURRENT sentence in the same change, and move the retired hash into a dated historical sentence');
        if (String(buf.length) !== String(wantLen)) bad.push('LIVE-BASELINE: ' + file + ' is claimed as CURRENT at ' + wantLen + ' bytes but mv3-build/ has ' + buf.length + ' (line ' + (i + 1) + ')');
      }
    }
    ['file43.js', 'file70.js'].forEach(f => {
      if (!currentClaims) bad.push('LIVE-BASELINE has no CURRENT-marked sha256 claim at all — the ' + f + ' guard is blind, restore the CURRENT sentence naming the bytes §19 was measured against');
    });
    if (currentClaims && currentClaims < 2) bad.push('LIVE-BASELINE: only ' + currentClaims + ' CURRENT sha256 claim(s) parsed, expected the pair (file43.js + file70.js) — the block was edited down to blindness');
  }
  if (mutated) note('B72 skipped under AC_MUT_MV3 (mutated copy) — LIVE-BASELINE byte claims describe the real tree',
    'the doc-vs-tree comparison runs only in a normal harness run, so it never reports collateral damage in the mutation proof');
  else check('LIVE-BASELINE CURRENT byte claims match mv3-build/ (2026-12-31) — historical hashes exempt, a stale "current" is a FAIL',
    bad.length === 0, bad.length ? bad.join('; ') : 'CURRENT block(s) parsed from Test/LIVE-BASELINE.md and compared with the tree');
}

// ---------- B73. advOpts.noJsApi: with "Disable page scripting (JS API)" ON, file42 touches the page NOTHING (2026-12-31, live run) ----------
// WHY THIS PIN WAS REWRITTEN. The 2026-12-31 LIVE run (Chrome Dev 162.0.8222.0, the extension
// loaded from this repo's mv3-build/, values read in the ISOLATED content-script world —
// Runtime.executionContextCreated reports the world "AutoControl: Keyboard shortcuts, Mouse
// gestures", origin chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd) measured:
//     option OFF: window.FN="function",  window.runInPageCtx="function",
//                 document.__acF42="boolean", document.__acF42I="number", document.__acF42T="number"
//     option ON : window.FN="undefined", window.runInPageCtx="undefined",
//                 document.__acF42="boolean", document.__acF42I="number", document.__acF42T="number"
// So with the option ON the script STILL wrote page globals and STILL armed its heartbeat interval,
// while the old B73 was GREEN: it grepped for the __acF42Boot wrapper, counted listeners and READ
// document.__acF42 — and the whole top level of file42 (the re-injection guard and its heartbeat)
// ran BEFORE the gate, which only wrapped __acF42Boot(). Two consequences: the documented "installs
// nothing" was false, and there is a FUNCTIONAL bug — the guard said "already booted", so turning
// the option back OFF without a tab reload could never install the bridge in that document.
//
// WHAT RUNS HERE (not grepped): the SHIPPED file42 bytes, loaded into a fresh vm context per world
// (the B73 pattern of 2026-12-31), and the counters of that world:
//   window   — every addEventListener call and every OWN property (a real boot installs FN +
//              runInPageCtx, so "no own properties" is what "no page bridge" means);
//   document — a Proxy: every property ASSIGNMENT is recorded as it happens. Reading the final
//              value is exactly what hid the defect, so an ON run must have ZERO recorded writes,
//              __acF42 / __acF42I / __acF42T included; addEventListener / createElement /
//              head.appendChild are counted too;
//   chrome   — runtime.onMessage.addListener, storage.local.get (which key), storage.onChanged.addListener;
//   timers   — setInterval calls (an ON run must arm nothing).
// The claims are split into GROUPS so the mutation proof below can say WHICH property died:
//   pageTouch  ON installs nothing at all; OFF (negative control) installs ALL FIVE — window.FN,
//              window.runInPageCtx, document.__acF42, document.__acF42I, document.__acF42T — and
//              arms exactly one heartbeat timer. Plus re-injection parity (an ON run must leave
//              the document claimable: the next injection in the SAME document installs), a live
//              holder still blocks a duplicate boot, a 30s-dead holder is taken over, and the
//              heartbeat callback refreshes document.__acF42T;
//   failOpen   the file23.html SANDBOX world (chrome stubbed to runtime+tabs, NO storage) and a
//              storage.get that THROWS both fail open; __acF42Boot must stay a hoisted FUNCTION
//              DECLARATION (the synchronous catch calls it before its source position);
//   bootGuard  source-only: the guard and the heartbeat are the FIRST statements inside
//              __acF42Boot() and the install follows them — checked on code with comments blanked
//              and whitespace squeezed, because the prose quotes the very code;
//   readGate   source-only: exactly ONE chrome.storage.local.get, it reads "advOpts", and it sits
//              OUTSIDE __acF42Boot() — it is the only thing that decides whether to boot at all.
// TEETH: every mutation below is applied to an IN-MEMORY copy of the shipped bytes and this pin is
// run again; the mutated copy must compile and must turn RED exactly the group(s) that document the
// property. Two of them are visible to two groups BY CONSTRUCTION and say so: moving the guard back
// to the top level kills the placement pin and the page-touch parity together, and un-hoisting
// __acF42Boot kills everything that boots. The shipped file is re-read and re-hashed afterwards —
// the proof never writes to mv3-build (AGENTS.md: that folder is the shipped artifact).
{
  const F42 = path.join(MV3, 'file42.js');
  const GROUPS = ['bootGuard', 'readGate', 'pageTouch', 'failOpen'];
  const SHA = (s) => require('crypto').createHash('sha256').update(s).digest('hex').toUpperCase();
  const cnt = (h, n) => h.split(n).length - 1;
  const dense = (s) => acStripComments(s).replace(/\s+/g, '');
  const GUARD = 'if(!document.__acF42||2E4<Date.now()-(document.__acF42T||0)){document.__acF42=!0;document.__acF42T=Date.now();';
  const HEART = 'try{clearInterval(document.__acF42I);document.__acF42I=setInterval(function(){document.__acF42T=Date.now()},1E4)}catch(e){}';
  const ANCHOR_AFTER_READ = '}catch(e){__acF42Boot()}try{chrome.storage.onChanged';
  const CATCH_TAIL = '}catch(e){__acF42Boot()}';
  const ON_TRY = 'try{chrome.storage.onChanged';
  // inject ONE statement between the advOpts read and the storage.onChanged listener — every
  // "the ON state must not do X" mutation uses this, so it lands in the shipped top-level try block
  const injectAfterRead = (code) => [ANCHOR_AFTER_READ, CATCH_TAIL + code + ON_TRY];
  const QUIET = { log() {}, warn() {}, error() {}, info() {}, debug() {} };

  const makeStubs = (seed) => {
    const box = { rec: null };
    const docTarget = Object.assign({
      head: { appendChild() { box.rec.appended++; }, removeChild() {} },
      documentElement: { style: {} },
      addEventListener(t) { box.rec.docAdds.push(String(t)); },
      createElement(t) { box.rec.created.push(String(t)); return { textContent: '', setAttribute() {}, remove() {}, style: {} }; },
    }, seed || {});
    const doc = new Proxy(docTarget, {
      set(t, k, v) { box.rec.docWrites.push(String(k)); t[k] = v; return true; },
      deleteProperty(t, k) { box.rec.docWrites.push('delete ' + String(k)); delete t[k]; return true; },
    });
    const win = { addEventListener(t) { box.rec.winAdds.push(String(t)); } };
    return { box, docTarget, doc, win };
  };

  // mode: 'page' = content script (runtime.onMessage + storage), 'sandbox' = file23.html (chrome
  // stubbed to runtime+tabs only, NO storage API), 'throwGet' = storage.local.get throws.
  const runWorld = (src, st, mode, adv) => {
    const rec = { threw: null, winAdds: [], docAdds: [], created: [], appended: 0, docWrites: [], timers: [], getSaw: [], chromeCalls: [], rtMsg: 0 };
    st.box.rec = rec;
    const chrome = { runtime: { id: 'lkaihdpfpifdlgoapbfocpmekbokmcfd', sendMessage() {}, lastError: null }, tabs: {} };
    if (mode !== 'sandbox') chrome.runtime.onMessage = { addListener() { rec.rtMsg++; } };
    if (mode !== 'sandbox') {
      const throwing = mode === 'throwGet';
      chrome.storage = {
        local: { get(k, cb) { rec.getSaw.push(String(k)); rec.chromeCalls.push('get'); if (throwing) throw new Error('storage unavailable'); cb && cb({ advOpts: adv }); } },
        onChanged: { addListener() { rec.chromeCalls.push('onChanged'); } },
      };
    }
    const ctx = vm.createContext({
      window: st.win, document: st.doc, chrome, console: QUIET,
      location: { href: 'https://example.org/', search: '', pathname: '/', ancestorOrigins: [] },
      setInterval(fn, ms) { rec.timers.push({ fn, ms }); return rec.timers.length; },
      clearInterval() {}, setTimeout() { return 0; }, clearTimeout() {},
    });
    try { vm.runInContext(src, ctx, { filename: 'B73-file42-' + mode }); }
    catch (e) { rec.threw = String((e && e.message) || e); }
    return rec;
  };
  const windowGlobals = (win) => Object.keys(win).filter((k) => k !== 'addEventListener');

  const assess = (src) => {
    const g = { bootGuard: [], readGate: [], pageTouch: [], failOpen: [] };
    const d = dense(src);

    const readAt = d.indexOf('chrome.storage.local.get(');
    const bootAt = d.indexOf('function__acF42Boot(){');

    // ---- bootGuard (source only): guard + heartbeat are the first thing inside the named boot ----
    // The marker is FORM-AGNOSTIC on purpose ("__acF42Boot(){" or "__acF42Boot=function(){"): which
    // form it is, belongs to failOpen (the hoisted declaration is what the synchronous catch needs).
    const MARK = GUARD + HEART + 'window.FN||(()=>{';
    const mk = d.indexOf(MARK);
    if (cnt(d, MARK) !== 1) {
      g.bootGuard.push('the re-injection guard and the heartbeat are not, in this order and immediately followed by the "window.FN||" install, ONE contiguous run — they are document writes, so a run that advOpts.noJsApi switched off must not perform them (measured live 2026-12-31)');
    } else {
      const head = d.slice(0, mk);
      if (!/__acF42Boot\(\)\{$/.test(head) && !/__acF42Boot=function\(\)\{$/.test(head)) {
        g.bootGuard.push('the guard + heartbeat run, but not as the FIRST statements of the __acF42Boot() body — the install must be behind them, and nothing above them may touch the page (measured live 2026-12-31)');
      }
      if (readAt >= 0 && mk < readAt) g.bootGuard.push('the guard + heartbeat run BEFORE the advOpts read — then the option cannot decide anything');
    }

    // ---- readGate (source only): the single advOpts read, outside the boot ----
    const reads = cnt(d, 'chrome.storage.local.get(');
    if (reads !== 1) g.readGate.push(reads + ' chrome.storage.local.get( call(s) — the option must REUSE the one advOpts read the "Log page scripts" switch already performs');
    if (cnt(d, 'chrome.storage.local.get("advOpts"') !== 1) g.readGate.push('the single read is not the "advOpts" read');
    if (bootAt >= 0 && readAt >= 0 && readAt > bootAt) g.readGate.push('the advOpts read sits INSIDE __acF42Boot() — then nothing outside decides whether to boot at all');

    // ---- pageTouch: the option is ON → the page must not be touched at all ----
    const st1 = makeStubs();
    const on = runWorld(src, st1, 'page', { noJsApi: true });
    if (on.threw) g.pageTouch.push('ON world: the shipped file42 threw while loading: ' + on.threw);
    if (on.getSaw[0] !== 'advOpts') g.pageTouch.push('ON world: the decision was not taken from an advOpts storage read (saw ' + JSON.stringify(on.getSaw) + ')');
    if (on.chromeCalls.indexOf('onChanged') < 0) g.pageTouch.push('ON world: the chrome-only storage.onChanged listener is gone — it touches no page object and stays outside the gate by design');
    if (on.winAdds.length) g.pageTouch.push('ON world: window.addEventListener(' + JSON.stringify(on.winAdds) + ') — the page can still be bridged');
    if (on.docAdds.length) g.pageTouch.push('ON world: document.addEventListener(' + JSON.stringify(on.docAdds) + ') — the page can still be bridged');
    if (on.rtMsg) g.pageTouch.push('ON world: ' + on.rtMsg + ' chrome.runtime.onMessage listener(s) — the SW can still drive the page');
    if (on.created.length) g.pageTouch.push('ON world: <' + on.created.join(',') + '> element(s) created by the content script');
    if (on.appended) g.pageTouch.push('ON world: ' + on.appended + ' node(s) appended to document.head');
    const wg = windowGlobals(st1.win);
    if (wg.length) g.pageTouch.push('ON world: window global(s) installed: ' + JSON.stringify(wg) + ' — with the option on the bridge installs NOTHING');
    if (st1.win.FN !== undefined || st1.win.runInPageCtx !== undefined) g.pageTouch.push('ON world: window.FN / window.runInPageCtx are defined although the option is on');
    if (on.docWrites.length) g.pageTouch.push('ON world: document assignment(s) ' + JSON.stringify(on.docWrites) + ' — document.__acF42 / __acF42I / __acF42T must NEVER be assigned by a run that did not boot');
    if (on.timers.length) g.pageTouch.push('ON world: setInterval was called ' + on.timers.length + ' time(s) — the __acF42T heartbeat must not run when the option is on');

    // Re-injection parity (the FUNCTIONAL half of the live defect): an ON run must leave the
    // document claimable, so the next injection — option back OFF, SAME document, no reload — installs.
    const st2 = makeStubs();
    runWorld(src, st2, 'page', { noJsApi: true });
    const back = runWorld(src, st2, 'page', {});
    if (back.threw) g.pageTouch.push('ON-then-OFF world: the shipped file42 threw while loading: ' + back.threw);
    if (back.rtMsg !== 1) g.pageTouch.push('ON then OFF in the SAME document: ' + back.rtMsg + ' runtime.onMessage listener(s) — the ON run left document.__acF42 claimed, the guard answered "already booted" and the bridge can never install (live-measured 2026-12-31)');
    if (typeof st2.win.FN !== 'function' || typeof st2.win.runInPageCtx !== 'function') g.pageTouch.push('ON then OFF in the SAME document: window.FN / window.runInPageCtx never installed');

    // Negative control: a fresh document with the option OFF installs ALL FIVE + one heartbeat.
    const st3 = makeStubs();
    const off = runWorld(src, st3, 'page', {});
    if (off.threw) g.pageTouch.push('OFF world: the shipped file42 threw while loading: ' + off.threw);
    if (off.rtMsg !== 1) g.pageTouch.push('OFF world: expected exactly 1 chrome.runtime.onMessage listener, got ' + off.rtMsg + ' — the bridge is not installing even with the option off');
    if (typeof st3.win.FN !== 'function') g.pageTouch.push('OFF world: window.FN is not a function');
    if (typeof st3.win.runInPageCtx !== 'function') g.pageTouch.push('OFF world: window.runInPageCtx is not a function');
    ['__acF42', '__acF42I', '__acF42T'].forEach((k) => {
      if (!off.docWrites.includes(k)) g.pageTouch.push('OFF world: document.' + k + ' was never ASSIGNED (recorded ' + JSON.stringify(off.docWrites) + ') — the re-injection guard / heartbeat broke');
    });
    if (off.timers.length !== 1) g.pageTouch.push('OFF world: expected exactly 1 setInterval (the __acF42T heartbeat), got ' + off.timers.length);

    // The guard keeps its own semantics in front of a REAL boot (B1 documents the rule).
    const st4 = makeStubs({ __acF42: !0, __acF42T: Date.now() });
    const dup = runWorld(src, st4, 'page', {});
    if (dup.rtMsg !== 0 || typeof st4.win.FN !== 'undefined') g.pageTouch.push('a LIVE holder (fresh document.__acF42T) did not block the duplicate injection (' + dup.rtMsg + ' listener(s), window.FN is ' + typeof st4.win.FN + ') — two live listeners again');
    const st5 = makeStubs({ __acF42: !0, __acF42T: Date.now() - 30000 });
    const take = runWorld(src, st5, 'page', {});
    if (take.rtMsg !== 1 || typeof st5.win.FN !== 'function') g.pageTouch.push('a DEAD holder (30s stale document.__acF42T) was not taken over (' + take.rtMsg + ' listener(s)) — delivery can never heal without a tab reload');
    const st6 = makeStubs();
    const hb = runWorld(src, st6, 'page', {});
    if (hb.timers.length !== 1 || typeof hb.timers[0].fn !== 'function') g.pageTouch.push('the OFF world did not arm a heartbeat callback (timers ' + hb.timers.length + ')');
    else {
      st6.docTarget.__acF42T = 1;
      try { hb.timers[0].fn(); } catch (e) { /* the shipped callback is wrapped in try/catch itself */ }
      const t = st6.docTarget.__acF42T;
      if (typeof t !== 'number' || t < Date.now() - 60000) g.pageTouch.push('the heartbeat callback did not refresh document.__acF42T (' + JSON.stringify(t) + ')');
    }

    // ---- failOpen: no storage API must mean "flag off" (the worker gate is the enforcement) ----
    const st7 = makeStubs();
    const sb = runWorld(src, st7, 'sandbox', {});
    if (sb.threw) g.failOpen.push('sandbox world (chrome = runtime+tabs, NO storage): the storage read is not guarded — file42 threw: ' + sb.threw);
    if (sb.winAdds.filter((t) => t === 'message').length < 1) g.failOpen.push('sandbox world: no fail-open window "message" listener — with no storage API the read must fail OPEN (flag off) or the file23.html bridge cannot work');
    if (typeof st7.win.FN !== 'function') g.failOpen.push('sandbox world: window.FN missing — the offscreen/background bridge cannot work');
    const st8 = makeStubs();
    const th = runWorld(src, st8, 'throwGet', { noJsApi: true });
    if (th.threw) g.failOpen.push('throwGet world: the failed read escaped the catch: ' + th.threw);
    if (th.rtMsg !== 1) g.failOpen.push('throwGet world: a failed storage read must fail OPEN (install) — runtime.onMessage listeners: ' + th.rtMsg);
    if (cnt(d, 'catch(e){__acF42Boot()}') !== 1) g.failOpen.push('the storage catch does not fail open — __acF42Boot() is missing from catch(e){…}');
    if (cnt(d, 'function__acF42Boot(){') !== 1 || /var__acF42Boot|let__acF42Boot|const__acF42Boot|__acF42Boot=function/.test(d)) {
      g.failOpen.push('__acF42Boot is not a top-level FUNCTION DECLARATION — the synchronous catch path calls it BEFORE its source position, so a var/let/const binding breaks every fail-open world');
    }
    return g;
  };

  const shipped = fs.readFileSync(F42, 'utf8');
  const before = SHA(shipped);
  const base = assess(shipped);
  const failing = (r) => GROUPS.filter((k) => r[k].length);

  // ---- the in-process mutation proof (reads mv3-build/file42.js, never writes to it) ----
  const mBad = [];
  const iBootRaw = shipped.indexOf('function __acF42Boot(){');
  const iGuardRaw = shipped.indexOf(GUARD);
  const iHeartRaw = shipped.indexOf(HEART);
  const RAW_CHUNK = (iBootRaw >= 0 && iGuardRaw > iBootRaw && iHeartRaw > iGuardRaw) ? shipped.slice(iGuardRaw, iHeartRaw + HEART.length) : '';
  const MUT = [
    // THE shipped defect: the guard + heartbeat back at the top level, before the read. It is a MOVE
    // (the guard must not stay in the boot either), so the tail loses the brace the top-level if used.
    { name: 'guard-and-heartbeat-moved-back-to-top-level', expect: ['bootGuard', 'pageTouch'],
      pairs: [[RAW_CHUNK, ''], injectAfterRead(RAW_CHUNK + '}'), ['})()}}', '})()}']] },
    // one regression per remaining case, each visible to exactly its own group
    { name: 'heartbeat-period-not-10s', expect: ['bootGuard'], pairs: [[HEART, HEART.replace('1E4', '2E4')]] },
    { name: 'staleness-window-not-20s', expect: ['bootGuard'], pairs: [[GUARD, GUARD.replace('2E4<', '2E3<')]] },
    { name: 'heartbeat-never-cleared', expect: ['bootGuard'], pairs: [['clearInterval(document.__acF42I)', 'clearInterval(0)']] },
    { name: 'second-storage-read-added', expect: ['readGate'], pairs: [injectAfterRead('try{chrome.storage.local.get("logPage",function(){})}catch(e){}')] },
    { name: 'flag-read-from-the-wrong-key', expect: ['pageTouch'], pairs: [['if(!(r&&r.advOpts&&r.advOpts.noJsApi))__acF42Boot()', 'if(!(r&&r.advOpts&&r.advOpts.noJsApiX))__acF42Boot()']] },
    { name: 'window-global-written-in-the-on-state', expect: ['pageTouch'], pairs: [injectAfterRead('window.__acF42Probe=1;')] },
    { name: 'element-created-in-the-on-state', expect: ['pageTouch'], pairs: [injectAfterRead('try{document.createElement("script")}catch(e){}')] },
    { name: 'interval-armed-in-the-on-state', expect: ['pageTouch'], pairs: [injectAfterRead('try{setInterval(function(){},1E4)}catch(e){}')] },
    { name: 'document-written-in-the-on-state', expect: ['pageTouch'], pairs: [injectAfterRead('try{document.__acF42Probe=1}catch(e){}')] },
    { name: 'window-message-listener-at-top-level', expect: ['pageTouch'], pairs: [injectAfterRead('try{window.addEventListener("message",function(){})}catch(e){}')] },
    { name: 'document-message-listener-at-top-level', expect: ['pageTouch'], pairs: [injectAfterRead('try{document.addEventListener("message",function(){})}catch(e){}')] },
    { name: 'fail-open-call-removed-from-the-catch', expect: ['failOpen'], pairs: [[ANCHOR_AFTER_READ, '}catch(e){}' + ON_TRY]] },
    // un-hoisting the boot is one regression that is visible twice: nothing installs at all
    // (pageTouch) and the no-storage fail-open dies with it (failOpen).
    { name: 'boot-is-no-longer-a-hoisted-declaration', expect: ['pageTouch', 'failOpen'], pairs: [['function __acF42Boot(){', 'var __acF42Boot=function(){']] },
  ];
  for (const m of MUT) {
    let s = shipped, fair = true;
    for (const [from, to] of m.pairs) {
      if (!from || cnt(s, from) !== 1) { mBad.push(m.name + ': anchor found ' + (from ? cnt(s, from) : '0 (empty anchor)') + ' time(s): ' + JSON.stringify(String(from).slice(0, 60))); fair = false; break; }
      if (from.indexOf('/*') < 0 && cnt(acStripComments(s), from) !== 1) { mBad.push(m.name + ': the anchor is prose, not code: ' + JSON.stringify(from.slice(0, 60))); fair = false; break; }
      s = s.split(from).join(to);
    }
    if (!fair) continue;
    if (s === shipped) { mBad.push(m.name + ': the mutation changed NOTHING (NO-OP)'); continue; }
    try { new vm.Script(s, { filename: 'B73-mut-' + m.name }); }
    catch (e) { mBad.push(m.name + ': not a fair mutation — the mutated copy does not compile (' + String((e && e.message) || e) + ')'); continue; }
    const got = failing(assess(s));
    const want = GROUPS.filter((k) => m.expect.includes(k));
    if (got.join(',') !== want.join(',')) mBad.push(m.name + ': expected exactly [' + want.join(',') + '] to go red, got [' + got.join(',') + ']');
  }
  let after = '';
  try { after = SHA(fs.readFileSync(F42, 'utf8')); } catch (e) { after = 'unreadable: ' + ((e && e.message) || e); }
  if (after !== before) mBad.push('the mutation proof WROTE to mv3-build: the re-read copy hashes ' + after + ', the run started from ' + before);

  const bad = failing(base).map((k) => k + ': ' + base[k].join('; '));
  check('advOpts.noJsApi (Disable page scripting): file42 writes NOTHING to the page when the option is on — no window/document listener, no global, no element, no document.__acF42/__acF42I/__acF42T assignment, no setInterval — and installs all five when it is off (2026-12-31, live run)',
    bad.length === 0,
    bad.length ? bad.join(' | ')
      : 'shipped file42 loaded in 8 vm worlds (ON, ON-then-OFF same document, OFF, live holder, dead holder, heartbeat, sandbox, throwGet); document assignments counted through a Proxy, listeners/globals/elements/timers counted per world');
  check('the B73 page-touch pin has teeth: ' + MUT.length + ' in-process mutations of the shipped file42, each caught by exactly the group that documents it, shipped bytes hash-identical afterwards (2026-12-31)',
    mBad.length === 0,
    mBad.length ? 'NOT detected: ' + mBad.join('; ') : 'all ' + MUT.length + ' mutations rejected; mv3-build/file42.js still hashes ' + before.slice(0, 16) + '…');
  note('B73 group split', 'bootGuard/readGate are the source-only half (placement + one read, checked on comment-blanked code) — pageTouch/failOpen are MEASURED by running the shipped bytes. A guard-placement regression is therefore visible to both by design, and the mutation table states it instead of hiding it.');
}

// ---------- B74. advOpts.noJsApi: the worker refuses every page-injection path (2026-12-31) ----------
// The SW is the real enforcement (file42 only avoids being bridged). With the option ON
// no user script may run (execUserFunc), no MAIN-world injection may happen
// (execMainWorld, and the USER_SCRIPT runInPageCtx channel __acHandleUserMainWorld), and
// the chrome.tabs.executeScript / chrome.tabs.insertCSS shim must not inject either —
// that is case "execScript" / case "insertCSS", the WORKER side of the mv3_shim.js
// polyfill (the plan calls it the "executeScript" handler; the case label is
// "execScript", the shim sends cmd:"execScript" from chrome.tabs.executeScript).
// Every refusal logs EXACTLY one line
//   [AC-MV3] JS API disabled by option — refused <path>
// and answers the caller with the error text "JS API disabled by option".
// WHAT RUNS (not grepped): the SHIPPED sw.js bytes — the gate block (cached flag, the
// marker/error constants, __acSetNoJsApi / __acFlushJsApiGate / __acJsApiGate /
// __acIsOwnExtensionTab), the onMessage listener and __acHandleUserMainWorld — sliced
// out of the file and executed in a vm against stub chrome.* (the B46/B68 pattern).
// The refusal DECISIONS, the marker text, the answer shape, the deferral and the replay
// are therefore MEASURED: a change that keeps the strings but flips the logic
// (`if (AC_NOJS_API)` → `if (true)`, drop refuse(), answer instead of defer, remove the
// queue cap) goes RED here.
// Three scenarios, all driven against the shipped code:
//   (A) flag ON  — every path refuses with its marker and injects nothing; the ONLY
//         thing still injected is the extension's own popup document (own-origin tab);
//   (B) flag OFF — nothing is refused (negative control: execUserFunc reaches the NEXT
//         guard, the shim injects, the userMainWorld channel answers a result);
//   (C) flag unknown — the call is deferred (no answer, no injection, no marker) and is
//         REPLAYED when the read resolves: released as OFF it runs, released as ON it is
//         refused. Nothing is dropped, which is what the plan requires of the buffer.
// The caching itself mirrors advOpts.logSw (same read, same onChanged listener, same
// 500 ms safety net) — pinned statically below, since a second or hanging read would
// only show up as a worker that never opens the gate.
{
  const bad = [];
  const js = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const swC = acStripComments(sw);                    // markers must be found in CODE, not in prose
  const ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';      // chrome.runtime.id in the harness sandbox
  const OTHER_ID = 'fffbfhabnlmdklncahofcbbdjljkdcjn';// some other extension (fixed ids in this repo)
  const MARK = '[AC-MV3] JS API disabled by option — refused ';
  const ERR = 'JS API disabled by option';
  const CHECK = 'advOpts.noJsApi (Disable page scripting): the worker refuses every page-injection path, defers and replays what arrives before the flag is known, and exempts only its own popup tab (2026-12-31)';
  const PATHS = {
    execUserFunc: 'if (msg.type === "execUserFunc") {',
    execMainWorld: 'if (msg.type === "execMainWorld") {',
    userMainWorld: 'function __acHandleUserMainWorld(m, sender, send) {',
    tabsExecuteScript: 'case "execScript": {',
    tabsInsertCSS: 'case "insertCSS": {',
  };
  // ---------- static: the cache mirrors the advOpts.logSw pattern ----------
  if (!/let AC_NOJS_API = false;/.test(swC)) bad.push('no cached flag in the worker (let AC_NOJS_API = false; is gone)');
  if (!/__acSetNoJsApi\(!!\(r && r\.advOpts && r\.advOpts\.noJsApi\)\)/.test(swC)) bad.push('the option is not cached by the existing advOpts read (the advOpts.logSw callback must fill it too)');
  if (!/__acSetNoJsApi\(!!\(\(changes\.advOpts\.newValue \|\| \{\}\)\.noJsApi\)\)/.test(swC)) bad.push('storage.onChanged no longer keeps the flag live (advOpts.newValue.noJsApi)');
  if (!/setTimeout\(\(\) => \{ if \(!__acLogApplied\)/.test(swC)) bad.push('the 500 ms safety net of the advOpts read is gone');
  if (!/__acSetNoJsApi\(AC_NOJS_API\); \}, 500\)/.test(swC)) bad.push('the 500 ms safety net does not release the gate — a never-resolving read would stall every injection path forever');
  if (!/self\.__acNoJsApi = AC_NOJS_API/.test(swC)) bad.push('the cached value is not published on the worker global (self.__acNoJsApi), where the bundle and any other worker code reads it');
  if (!/const AC_NOJS_API_ERR = "JS API disabled by option";/.test(swC)) bad.push('the refusal error text is not the pinned "JS API disabled by option"');
  if (!/const AC_NOJS_API_MARK = "\[AC-MV3\] JS API disabled by option — refused "/.test(swC)) bad.push('the refusal marker is not the pinned "[AC-MV3] JS API disabled by option — refused "');
  if (!/console\.warn\(AC_NOJS_API_MARK \+ path\)/.test(swC)) bad.push('the gate does not log exactly one marker line per refusal');
  if (!/if \(!__acNoJsApiApplied\)/.test(swC) || !/__acJsApiBuf\.push\(defer\)/.test(swC) || !/__acJsApiBuf\.splice\(0, __acJsApiBuf\.length\)/.test(swC)) bad.push('the gate no longer buffers and replays (queue push/splice missing) — a call that arrives before the read resolves would be dropped or run blind');
  if (!/const __AC_JSAPI_BUF_MAX = \d+/.test(swC) || !/__acJsApiBuf\.length < __AC_JSAPI_BUF_MAX/.test(swC)) bad.push('the deferred queue has no cap — a hung storage read would grow it without bound');
  // ---------- static: the five entry points are gated, each with its own path name ----------
  Object.keys(PATHS).forEach((name) => {
    const text = PATHS[name];
    const anchor = swC.indexOf(text);
    if (anchor < 0) { bad.push('entry point "' + text + '" is gone — rewrite this pin'); return; }
    const body = acBraceBlock(swC, anchor + text.length - 1);
    if (body === null) { bad.push('braces around ' + text + ' never balance — extraction point moved'); return; }
    if (!body.includes("__acJsApiGate('" + name + "'")) bad.push(text + ' has no __acJsApiGate("' + name + '") refusal');
    if (!body.includes('AC_NOJS_API_ERR')) bad.push(text + ' does not answer with the pinned error text');
    if (!body.includes('() => __acOnRuntimeMessage(msg, sender, sendRes)') &&
        !body.includes('() => __acHandleUserMainWorld(m, sender, send)')) {
      bad.push(text + ' defers without a replay closure — a deferred call would be DROPPED');
    }
  });
  if (!/if \(msg\.type === "execUserFunc"\)[\s\S]{0,7000}?__acJsApiGate\('execUserFunc'[\s\S]{0,7000}?userScripts API unavailable/.test(swC)) {
    bad.push('the execUserFunc refusal is not BEFORE the userScripts fast-fail block (and not at the top of the branch)');
  }
  if (!/__acUsWrap\(\{ error: AC_NOJS_API_ERR \}\)/.test(swC)) bad.push('__acHandleUserMainWorld does not answer the disabled error inside its channel envelope (__acUsWrap)');
  if (!/const doInject = \(\) => \{/.test(swC) || !/const doInsert = \(\) => \{/.test(swC)) bad.push('the two shim cases no longer keep their work in one closure, so the own-tab exemption and the gate cannot both decide it');
  if (!/__acIsOwnExtensionTab\(msg\.tabId, \(isOwn\) => \{/.test(swC)) bad.push('the shim cases do not consult the worker-side own-tab lookup before refusing');
  if (!/if \(isOwn\) \{ doInject\(\); return; \}/.test(swC) || !/if \(isOwn\) \{ doInsert\(\); return; \}/.test(swC)) bad.push('the own-origin exemption is gone (the extension popup would be refused too)');
  // ---------- static: the shipped default (option OFF) pays NOTHING for the option ----------
  // These two cases are a hot path (file15 actions, file70 _wj, the file43.js hover
  // probe). The own-tab question can only matter when the option is ON or the advOpts
  // read is still pending, so a read-only accessor has to exist and the cases have to
  // take it FIRST — the numbers themselves are measured in (B) below, this is the shape.
  const knownOffAt = swC.indexOf('function __acJsApiKnownOff(');
  const gateAt = swC.indexOf('function __acJsApiGate(');
  const ownAt = swC.indexOf('function __acIsOwnExtensionTab(');
  if (knownOffAt < 0) {
    bad.push('the gate exposes no read-only __acJsApiKnownOff() — the shim cases would have to read the cached flag themselves or ask chrome.tabs.get on every injection, option or no option');
  } else {
    if (!/return __acNoJsApiApplied && !AC_NOJS_API;/.test(swC.slice(knownOffAt, knownOffAt + 400))) {
      bad.push('__acJsApiKnownOff() does not answer "the advOpts read resolved AND the option is off" — an accessor that ignores __acNoJsApiApplied would let the fast path inject before the flag is known');
    }
    if (!(gateAt >= 0 && gateAt < knownOffAt && knownOffAt < ownAt)) {
      bad.push('__acJsApiKnownOff() does not live next to __acJsApiGate (the cached flag must stay private to the gate block)');
    }
  }
  // The cached flag stays PRIVATE to the gate block: what the decision paths may use is
  // the two accessors only. (The sanctioned bare reads are the writer __acSetNoJsApi, the
  // gate itself, __acJsApiKnownOff and the advOpts read / onChanged / 500 ms net that fill
  // it — all inside the option block of sw.js; checked just below, where the shipped
  // functions are sliced out.)
  [['case "execScript": {', 'doInject', 'execScript'], ['case "insertCSS": {', 'doInsert', 'insertCSS']].forEach((p) => {
    const at = swC.indexOf(p[0]);
    if (at < 0) { bad.push('sw.js: ' + p[0] + ' is gone — rewrite this pin'); return; }
    const body = acBraceBlock(swC, at + p[0].length - 1);
    if (body === null) { bad.push('sw.js: braces around ' + p[0] + ' never balance'); return; }
    const fast = body.indexOf('if (__acJsApiKnownOff()) { ' + p[1] + '(); return true; }');
    const ask = body.indexOf('__acIsOwnExtensionTab(msg.tabId');
    if (fast < 0) bad.push(p[0] + ' has no __acJsApiKnownOff() fast path in front of the work — with the option OFF (the shipped default) every chrome.tabs.' + p[2] + ' would pay a chrome.tabs.get round trip plus a guard timer');
    if (ask < 0) bad.push(p[0] + ' lost the own-origin lookup — the extension popup could not be exempted any more');
    else if (fast >= 0 && fast > ask) bad.push(p[0] + ' asks chrome.tabs.get BEFORE the fast path — the option would still cost a round trip when it is off');
    if (/\bAC_NOJS_API\b/.test(body)) bad.push(p[0] + ' reads the cached flag directly instead of the accessors of the gate block');
  });
  // ---------- static: the listener is named, and is the single replay entry ----------
  if (!/const __acOnRuntimeMessage = \(msg, sender, sendRes\) => \{/.test(swC)) bad.push('the onMessage listener is not the named __acOnRuntimeMessage — a deferred call cannot be replayed');
  if (!/chrome\.runtime\.onMessage\.addListener\(__acOnRuntimeMessage\)/.test(swC)) bad.push('__acOnRuntimeMessage is not registered on chrome.runtime.onMessage — the gate would defer into a listener nobody calls');
  if ((swC.match(/\(\) => __acOnRuntimeMessage\(msg, sender, sendRes\)/g) || []).length !== 4) {
    bad.push('expected 4 listener-side replay closures, found ' + (swC.match(/\(\) => __acOnRuntimeMessage\(msg, sender, sendRes\)/g) || []).length);
  }
  // ---------- behavioural: run the shipped gate + the shipped listener ----------
  const fnSrc = (src, name) => {
    const key = 'function ' + name + '(';
    const i = src.indexOf(key);
    if (i < 0) return null;
    const open = src.indexOf('{', i);
    if (open < 0) return null;
    const body = acBraceBlock(src, open);
    if (body === null) return null;
    return src.slice(i, open + 1 + body.length + 1);
  };
  const pre = fs.readFileSync(path.join(MV3, 'sw_prelude.js'), 'utf8');
  const gateStart = swC.indexOf('let AC_NOJS_API = false;');
  const ownIdx = swC.indexOf('function __acIsOwnExtensionTab(');
  const ownFn = fnSrc(swC, '__acIsOwnExtensionTab');   // sliced from the SAME (comment-blanked) text
  const listenerAnchor = 'const __acOnRuntimeMessage = (msg, sender, sendRes) =>';
  const li = swC.indexOf(listenerAnchor);
  const lb = li < 0 ? null : acBraceBlock(swC, li + listenerAnchor.length);
  // The decision paths use ONLY the accessors of the gate block (see the note above):
  // a listener that read the cached flag itself would split the deferral state.
  if (lb && /\bAC_NOJS_API\b/.test(lb)) bad.push('the onMessage listener reads the cached flag directly — every entry point must decide through __acJsApiGate / __acJsApiKnownOff so the deferral state stays in one place');
  if (ownFn && /\bAC_NOJS_API\b/.test(ownFn)) bad.push('__acIsOwnExtensionTab consults the cached flag itself — it is the tab lookup, not the decision (the two shim cases decide, through the accessors)');
  const usWrap = fnSrc(sw, '__acUsWrap');
  const humw = fnSrc(sw, '__acHandleUserMainWorld');
  const inject = fnSrc(pre, '__acInjectCode');
  const missing = [];
  if (gateStart < 0) missing.push('the gate block (let AC_NOJS_API = false;)');
  if (ownIdx < 0 || !ownFn) missing.push('__acIsOwnExtensionTab');
  if (!lb) missing.push('the __acOnRuntimeMessage listener body');
  if (!usWrap) missing.push('__acUsWrap');
  if (!humw) missing.push('__acHandleUserMainWorld');
  if (!inject) missing.push('__acInjectCode (sw_prelude)');
  if (missing.length) {
    bad.push('could not extract ' + missing.join(', ') + ' — the extraction anchors of this pin moved');
    check(CHECK, false, bad.join('; '));
  } else {
    // The gate region, verbatim from sw.js, plus the shipped listener and the shipped
    // userMainWorld channel. Stand-ins are ONLY chrome.*, the sw_prelude protected-page
    // helpers and the console (a recording console is what makes the markers assertable).
    const gateSrc = swC.slice(gateStart, ownIdx + ownFn.length);
    const mk = () => {
      const rec = { ctx: null, threw: null, log: [], ans: [], scriptCalls: [], cssCalls: [], usCalls: [], getCalls: [], timers: [], tabs: {}, self: {} };
      function sink() { rec.log.push(Array.prototype.slice.call(arguments).map(String).join(' ')); }
      const sb = {};
      sb.console = { log: sink, warn: sink, error: sink, info: sink, debug: sink };
      sb.self = rec.self;
      sb.setTimeout = (fn, ms) => { rec.timers.push(ms); return rec.timers.length; }; // recorded, never fired
      sb.clearTimeout = () => {};
      sb.__acIsProtectedPage = () => true;          // the flag-OFF control stops at the NEXT guard
      sb.__acNotifyProtected = () => { rec.log.push('notifyProtected'); };
      sb.__acProtectedMsg = 'AC-MV3-PROTECTED-PAGE';
      sb.__acUsFailed = false;
      sb.__acEncVal = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
      sb.rec = rec;
      sb.chrome = {};
      sb.chrome.runtime = { id: ID, lastError: null };
      sb.chrome.tabs = { get: (id, cb) => { rec.getCalls.push(id); cb(rec.tabs[id] || null); } };  // the WORKER's own tab lookup, COUNTED
      sb.chrome.scripting = {
        executeScript: (o) => { rec.scriptCalls.push(o); return Promise.resolve([{ result: { ok: 1 } }]); },
        insertCSS: (o) => { rec.cssCalls.push(o); return Promise.resolve([]); },
      };
      sb.chrome.userScripts = { execute: (o) => { rec.usCalls.push(o); return Promise.resolve([{ result: { ok: 1 } }]); } };
      const ctx = vm.createContext(sb);
      const src = [
        gateSrc,
        'var __acOnRuntimeMessage = (msg, sender, sendRes) => {' + lb + '};',
        usWrap, humw, inject,
        'var __dr = function (m, s, tag) { return __acOnRuntimeMessage(m, s, function (r) { rec.ans.push([tag, r]); }); };',
        'var __drU = function (m, s, tag) { __acHandleUserMainWorld(m, s, function (r) { rec.ans.push([tag, r]); }); };',
      ].join('\n;\n');
      try { vm.runInContext(src, ctx, { filename: 'B74-sw.js' }); }
      catch (e) { rec.threw = 'the extracted shipped code did not run: ' + ((e && e.message) || e); }
      rec.ctx = ctx;
      return rec;
    };
    const ansOf = (rec, tag) => { const hit = rec.ans.filter(a => a[0] === tag); return hit.length ? hit[0][1] : undefined; };
    const markers = (rec) => rec.log.filter(l => l.indexOf(MARK) === 0);
    const drive = (rec, code) => { try { return vm.runInContext(code, rec.ctx); } catch (e) { bad.push('drive threw (' + code.slice(0, 40) + '): ' + ((e && e.message) || e)); return undefined; } };
    const WEB = { tab: { id: 5, url: 'https://example.org/' }, frameId: 0 };

    // ---- (A) option ON: every path refuses with its marker, nothing reaches Chrome ----
    const on = mk();
    if (on.threw) bad.push(on.threw);
    else {
      drive(on, '__acSetNoJsApi(true);');
      if (on.self.__acNoJsApi !== true) bad.push('ON: self.__acNoJsApi was not published (got ' + js(on.self.__acNoJsApi) + ') — other worker code cannot read the flag');
      drive(on, '__dr({type:"execUserFunc",code:"1+1",id:"i1",args:[],ctx:{}},' + js(WEB) + ',1)');
      drive(on, '__dr({type:"execMainWorld",code:"1+1"},' + js(WEB) + ',2)');
      drive(on, '__drU({__acUs:"mainWorld",code:"1+1",tabId:5,frameId:0},{tab:{id:5},frameId:0},3)');
      drive(on, 'rec.tabs[5]={url:"https://example.org/"};__dr({cmd:"execScript",tabId:5,files:["file42.js"]},{},4)');
      drive(on, 'rec.tabs[5]={url:"https://example.org/"};__dr({cmd:"insertCSS",tabId:5,files:["a.css"]},{},5)');
      // the extension's OWN popup document (file71.html, _Fo) stays injectable…
      drive(on, 'rec.tabs[9]={url:"chrome-extension://' + ID + '/file71.html?runId=1"};__dr({cmd:"execScript",tabId:9,files:["file42.js"]},{},6)');
      drive(on, 'rec.tabs[9]={url:"chrome-extension://' + ID + '/file71.html?runId=1"};__dr({cmd:"insertCSS",tabId:9,files:["a.css"]},{},7)');
      // … and a message that CLAIMS an own-origin url does not buy itself the exemption…
      drive(on, 'rec.tabs[11]={url:"https://evil.example/"};__dr({cmd:"execScript",tabId:11,files:["f.js"],url:"chrome-extension://' + ID + '/file71.html",tabUrl:"chrome-extension://' + ID + '/file71.html",origin:"chrome-extension://' + ID + '"},{},8)');
      // … nor does another extension page count as own (the id is compared, not the scheme)
      drive(on, 'rec.tabs[13]={url:"chrome-extension://' + OTHER_ID + '/file71.html"};__dr({cmd:"execScript",tabId:13,files:["f.js"]},{},9)');
      drive(on, 'rec.tabs[15]={url:"chrome-extension://' + OTHER_ID + '/x.css"};__dr({cmd:"insertCSS",tabId:15,files:["a.css"]},{},10)');
    }
    // ---- (B) option OFF: nothing is refused (negative control, so (A) has teeth) ----
    const off = mk();
    if (off.threw) bad.push(off.threw);
    else {
      drive(off, '__acSetNoJsApi(false);');
      if (off.self.__acNoJsApi !== false) bad.push('OFF: self.__acNoJsApi is not false');
      drive(off, '__dr({type:"execUserFunc",code:"1+1",id:"i1",args:[],ctx:{}},' + js(WEB) + ',1)');
      drive(off, 'rec.tabs[5]={url:"https://example.org/"};__dr({cmd:"execScript",tabId:5,files:["file42.js"]},{},2)');
      drive(off, '__drU({__acUs:"mainWorld",code:"1+1",tabId:5,frameId:0},{tab:{id:5},frameId:0},3)');
      // BURST — the latency claim, measured and not asserted. These two cases are the hot
      // path (file15 actions, file70 _wj, the file43.js hover probe): with the option OFF
      // (the shipped default) a burst of 40 injections must reach chrome.scripting without
      // a SINGLE chrome.tabs.get. Any own-tab lookup here is a round trip + a guard timer
      // paid by every action for a switch that is off.
      drive(off, 'for (let i = 0; i < 20; i++) __dr({cmd:"execScript",tabId:5,files:["file42.js"]},{},1000+i);');
      drive(off, 'for (let i = 0; i < 20; i++) __dr({cmd:"insertCSS",tabId:5,files:["a.css"]},{},2000+i);');
    }
    // ---- (C) flag still unknown: defer (no answer, no injection), then replay ----
    const deferred = mk();
    let deferredRet;
    // What the call did BEFORE the flag was known has to be captured at that moment —
    // releasing the queue (the next line) is what makes the answer appear.
    const pre = { ans: 0, calls: 0, marks: 0 };
    if (deferred.threw) bad.push(deferred.threw);
    else {
      deferredRet = drive(deferred, '__dr({cmd:"execScript",tabId:5,files:["file42.js"]},{},1)');
      pre.ans = deferred.ans.length;
      pre.calls = deferred.scriptCalls.length;
      pre.marks = markers(deferred).length;
      drive(deferred, '__acSetNoJsApi(false);');                       // released as OFF → must RUN
    }
    const deferredOff = mk();
    if (!deferredOff.threw) {
      drive(deferredOff, '__dr({type:"execUserFunc",code:"1+1",id:"i1",args:[],ctx:{}},' + js(WEB) + ',1)');
      drive(deferredOff, '__acSetNoJsApi(true);');                     // released as ON → must be REFUSED
    }

    setTimeout(() => {
      // the deferral contract first (it is the "do not drop messages" requirement)
      if (!deferred.threw) {
        if (deferredRet !== true) bad.push('C: a deferred call returned ' + js(deferredRet) + ' — the listener must keep the channel open (return true)');
        if (pre.ans) bad.push('C: a deferred call answered before the flag was known: ' + js(deferred.ans));
        if (pre.calls) bad.push('C: a deferred call injected before the flag was known: ' + js(deferred.scriptCalls));
        if (pre.marks) bad.push('C: a deferred call logged a refusal before the flag was known: ' + js(markers(deferred)));
        const r = ansOf(deferred, 1);
        if (!Array.isArray(r) || !r.length) bad.push('C: the deferred call was DROPPED — the replay never answered (answer ' + js(r) + ')');
        if (!deferred.scriptCalls.some(c => c.target && c.target.tabId === 5)) bad.push('C: the replayed call never injected: ' + js(deferred.scriptCalls));
      }
      if (!deferredOff.threw) {
        const r2 = ansOf(deferredOff, 1);
        if (!r2 || r2.error !== ERR) bad.push('C: a call deferred while the flag was unknown was not refused when it resolved to ON (answer ' + js(r2) + ')');
        if (!markers(deferredOff).includes(MARK + 'execUserFunc')) bad.push('C: the deferred-then-refused call logged no marker');
      }
      if (!off.threw) {
        const a1 = ansOf(off, 1);
        if (!a1 || a1.error !== 'AC-MV3-PROTECTED-PAGE') bad.push('B: execUserFunc did not reach the next guard with the option off (answer ' + js(a1) + ')');
        if (a1 && a1.error === ERR) bad.push('B: execUserFunc answered the disabled error although the option is off');
        if (!off.scriptCalls.some(c => c.target && c.target.tabId === 5)) bad.push('B: case "execScript" did not inject with the option off: ' + js(off.scriptCalls));
        const a2 = ansOf(off, 2);
        if (!Array.isArray(a2) || !a2.length) bad.push('B: case "execScript" did not answer with the injection result: ' + js(a2));
        const a3 = ansOf(off, 3);
        if (!a3 || a3.__acUsRes !== 1 || !a3.v || !('result' in a3.v)) bad.push('B: the userMainWorld channel returned no result with the option off: ' + js(a3));
        if (markers(off).length) bad.push('B: a refusal marker was logged although the option is off: ' + js(markers(off)));
        // THE LATENCY CLAIM, MEASURED: with the option OFF (the shipped default) the
        // burst must reach chrome.scripting without a single chrome.tabs.get, and every
        // message must still be injected and answered.
        if (off.getCalls.length) bad.push('B: the option is OFF and the shim path still asked chrome.tabs.get ' + off.getCalls.length + ' time(s) (' + js(off.getCalls) + ') — every file15 action / file70 _wj / file43 hover-probe injection would pay a round trip plus a guard timer for a switch that is off');
        let execMiss = 0, cssMiss = 0;
        for (let i = 0; i < 20; i++) {
          const e = ansOf(off, 1000 + i); if (!Array.isArray(e) || !e.length) execMiss++;
          const c = ansOf(off, 2000 + i); if (!c || c.error) cssMiss++;
        }
        if (execMiss) bad.push('B: ' + execMiss + '/20 burst execScript messages got no injection result — the fast path drops messages');
        if (cssMiss) bad.push('B: ' + cssMiss + '/20 burst insertCSS messages got no answer — the fast path drops messages');
        if (off.scriptCalls.length !== 21) bad.push('B: expected 21 chrome.scripting.executeScript calls (1 + a 20-message burst) with the option off, got ' + off.scriptCalls.length);
        if (off.cssCalls.length !== 20) bad.push('B: expected 20 chrome.scripting.insertCSS calls with the option off, got ' + off.cssCalls.length);
      }
      if (!on.threw) {
        if (on.self.__acNoJsApi !== true) bad.push('A: self.__acNoJsApi is not published true');
        [['execUserFunc', 1], ['execMainWorld', 2]].forEach((p) => {
          const a = ansOf(on, p[1]);
          if (!a || a.error !== ERR) bad.push('A: ' + p[0] + ' answered ' + js(a) + ', expected ' + js({ error: ERR }));
          if (!markers(on).includes(MARK + p[0])) bad.push('A: ' + p[0] + ' logged no marker — expected ' + js(MARK + p[0]));
        });
        const umw = ansOf(on, 3);
        if (!umw || umw.__acUsRes !== 1 || !umw.v || umw.v.error !== ERR) bad.push('A: the userMainWorld channel answered ' + js(umw) + ', expected the disabled error inside the __acUsWrap envelope');
        if (!markers(on).includes(MARK + 'userMainWorld')) bad.push('A: the userMainWorld channel logged no marker');
        [4, 5, 8, 9, 10].forEach((tag) => {
          const a = ansOf(on, tag);
          if (!a || a.error !== ERR) bad.push('A: web-targeted shim case tag=' + tag + ' answered ' + js(a) + ', expected ' + js({ error: ERR }));
        });
        if (!markers(on).includes(MARK + 'tabsExecuteScript')) bad.push('A: case "execScript" logged no tabsExecuteScript marker');
        if (!markers(on).includes(MARK + 'tabsInsertCSS')) bad.push('A: case "insertCSS" logged no tabsInsertCSS marker');
        // With the option ON every shim message must be decided by exactly ONE
        // chrome.tabs.get (the own-origin question) — no guessing, no double lookup.
        const countLookups = (id) => on.getCalls.filter(x => x === id).length;
        [[5, 2], [9, 2], [11, 1], [13, 1], [15, 1]].forEach((p) => {
          const got = countLookups(p[0]);
          if (got !== p[1]) bad.push('A: tab ' + p[0] + ' asked chrome.tabs.get ' + got + ' time(s), expected exactly ' + p[1] + ' (one own-origin decision per shim message): ' + js(on.getCalls));
        });
        if (on.getCalls.length !== 7) bad.push('A: expected 7 own-tab lookups (exactly one per shim message) with the option ON, got ' + on.getCalls.length + ': ' + js(on.getCalls));
        if (markers(on).some(l => /undefined|null|\s$/.test(l.slice(MARK.length)))) bad.push('A: a refusal marker carries no clean path name: ' + js(markers(on)));
        const webTargets = [5, 11, 13, 15];
        if (on.scriptCalls.some(c => c.target && webTargets.indexOf(c.target.tabId) >= 0)) bad.push('A: chrome.scripting.executeScript ran for a web page: ' + js(on.scriptCalls));
        if (on.cssCalls.some(c => c.target && webTargets.indexOf(c.target.tabId) >= 0)) bad.push('A: chrome.scripting.insertCSS ran for a web page: ' + js(on.cssCalls));
        if (on.usCalls.length) bad.push('A: chrome.userScripts.execute ran although the option is on: ' + js(on.usCalls));
        if (on.scriptCalls.filter(c => c.target && c.target.tabId === 9).length !== 1) bad.push('A: the own-origin popup tab was not injected exactly once: ' + js(on.scriptCalls));
        if (on.cssCalls.filter(c => c.target && c.target.tabId === 9).length !== 1) bad.push('A: the own-origin popup tab did not get its insertCSS: ' + js(on.cssCalls));
        const a6 = ansOf(on, 6);
        if (!Array.isArray(a6) || !a6.length) bad.push('A: the popup execScript request was not answered with the injection result: ' + js(a6));
      }
      check(CHECK, bad.length === 0, bad.length ? bad.join('; ')
        : 'shipped gate + onMessage listener run in-process: 3 scenarios (ON / OFF / flag-unknown), 5 gated entry points, markers and answers asserted, own-tab exemption keyed on tabs.get + chrome.runtime.id');
    }, 150);
  }
}

// ---------- B75. advOpts.noJsApi: the popup exemption is keyed on the WORKER's tab lookup, and the refusal never reads like a toggle-off proof (2026-12-31) ----------
// Two properties B74 can only measure from the outside:
//  · the file71.html (_Fo) exemption must be decided by the worker's own
//    chrome.tabs.get + chrome.runtime.id. A caller-supplied field (msg.url,
//    msg.tabUrl, msg.origin) is worthless — a web page writes those — and a
//    scheme-only test would exempt EVERY extension's page. Asserted here
//    structurally (the message never enters the decision); B74 measures the
//    spoof case live.
//  · the refusal error text must NOT classify as proof that "Allow user scripts"
//    is off. file42's __acUsToggleOff (the B70 latch) reads the error string of
//    every execUserFunc answer, and two matching reports in a row gate every
//    FN() eval for __AC_US_LATCH_MS. A refusal wording such as
//    "user scripts disabled by option" would therefore switch the page bridge
//    off for 15 s on every refused call. The shipped matcher is extracted and
//    RUN against the shipped error text, so renaming the error into latch
//    wording goes RED.
{
  const bad = [];
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const swC = acStripComments(sw);
  const f42 = fs.readFileSync(path.join(MV3, 'file42.js'), 'utf8');
  const ownKey = 'function __acIsOwnExtensionTab(';
  const ownAt = swC.indexOf(ownKey);
  const ownBody = ownAt < 0 ? null : acBraceBlock(swC, ownAt + ownKey.length);
  if (!ownBody) bad.push('sw.js: __acIsOwnExtensionTab is gone — the popup exemption has no worker-side decision');
  else {
    if (!/chrome\.tabs\.get\(/.test(ownBody)) bad.push('sw.js: the own-tab decision does not ask chrome.tabs.get (the URL must come from the worker, never from the message)');
    if (!/'chrome-extension:\/\/' \+ chrome\.runtime\.id \+ '\/'/.test(ownBody)) bad.push('sw.js: the own-origin prefix is not built from chrome.runtime.id (a scheme-only test would exempt every extension page)');
    if (!/tab\.url/.test(ownBody)) bad.push('sw.js: the decision does not read tab.url');
    if (/\bmsg\b/.test(ownBody)) bad.push('sw.js: the own-tab decision reads the message — a web page controls it (the URL must come from tabs.get only)');
  }
  ['case "execScript": {', 'case "insertCSS": {'].forEach((label) => {
    const at = swC.indexOf(label);
    if (at < 0) { bad.push('sw.js: ' + label + ' is gone — rewrite this pin'); return; }
    const body = acBraceBlock(swC, at + label.length - 1);
    if (body === null) { bad.push('sw.js: braces around ' + label + ' never balance'); return; }
    if (/msg\.(url|tabUrl|origin|href)\b/.test(body)) bad.push('sw.js: ' + label + ' trusts a caller-supplied url field (msg.url/msg.tabUrl/msg.origin) for the popup exemption');
  });
  const ERR_SHIP = (swC.match(/const AC_NOJS_API_ERR = "([^"]*)";/) || [])[1];
  if (ERR_SHIP === undefined) bad.push('sw.js: the AC_NOJS_API_ERR constant is gone');
  else if (ERR_SHIP !== 'JS API disabled by option') bad.push('sw.js: the refusal error text is ' + JSON.stringify(ERR_SHIP) + ', expected "JS API disabled by option"');
  const latchRegion = acSlice(f42, 'const __AC_US_LATCH_MS=', 'Object.defineProperty(window,"FN"');
  if (!latchRegion || !/__acUsToggleOff/.test(latchRegion)) bad.push('file42.js: the toggle-off latch region could not be located — rewrite this pin');
  else if (ERR_SHIP !== undefined) {
    try {
      const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
      const api = new Function('window', 'console', 'Date', latchRegion + '\nreturn {__acUsToggleOff};')(
        { __acUsOk: undefined, __acUsBad: 0 }, quiet, Date);
      if (api.__acUsToggleOff(ERR_SHIP) !== false) {
        bad.push('the refusal wording ' + JSON.stringify(ERR_SHIP) + ' counts as proof the "Allow user scripts" toggle is off — two refusals would gate every FN() eval for __AC_US_LATCH_MS (file42 toggle-off latch)');
      }
      // sanity: the matcher is not simply blind (the same run must still accept a
      // genuine toggle-off report, otherwise the false above proves nothing)
      if (api.__acUsToggleOff("User scripts for extension are not enabled — enable 'Allow user scripts' on chrome://extensions") !== true) {
        bad.push('the extracted matcher accepted nothing — the assertion above is blind');
      }
    } catch (e) { bad.push('running the extracted file42 matcher threw: ' + ((e && e.message) || e)); }
  }
  check('advOpts.noJsApi: the popup exemption is decided by tabs.get + chrome.runtime.id (never by a message field), and the refusal wording does not latch the userScripts toggle (2026-12-31)',
    bad.length === 0, bad.length ? bad.join('; ') : 'own-tab lookup read structurally, both shim cases checked for msg.url, shipped error text run through the shipped file42 matcher');
}

// ---------- B76. advOpts.noJsApi: the site bridge (_Zr) stays shut while "Disable page scripting (JS API)" is on (2026-12-31) ----------
// _Zr (file62_mv3) is the ONLY injector of the webSettgs/ACtlExt site bridge and it calls
// _Yk.scripting.executeScript directly, so it never passes the worker page-shim gate B74
// measures: with the option on it would keep injecting into every site tab. Both of its
// triggers — the tabs.onUpdated "complete" call in file62_mv3 and sw.js
// __acReinjectSiteBridge() — run through the single decision at the top of _Zr, which reads
// self.__acNoJsApi (the value sw.js __acSetNoJsApi publishes on the shared worker global)
// AT CALL TIME: the bundle is importScripts'd into that same global and the flag changes
// through storage.onChanged, so a value captured at load time would be wrong forever.
// WHAT RUNS (not grepped): the shipped _Zr text, sliced out of file62_mv3.js and executed in
// a vm against a stub _Yk.scripting.executeScript. Five scenarios: flag ON (no injection,
// exactly one refusal line, no retry armed), flag OFF (the injection reaches Chrome — the
// negative control that gives ON its teeth), flag still unpublished (no injection and no
// refusal, one 250 ms retry armed; that retry injects when the value arrives as OFF and is
// refused when it arrives as ON), and a flag that is never published (the retry stops instead
// of keeping a tab on a timer forever). The bundled copy of _Zr is compared with the shipped
// file, so a stale sw_core_bundle.js cannot carry an ungated bridge injector.
{
  const bad = [];
  const CHECK = 'advOpts.noJsApi (Disable page scripting): the site bridge (_Zr) reads the shared worker flag before the scripting API, refuses with its marker when the option is on, injects when it is off, and waits (bounded) while the flag is unpublished (2026-12-31)';
  const js = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const msg = (e) => String((e && e.message) || e);
  const MARK = '[AC-MV3] JS API disabled by option — refused siteBridge';
  const fnText = (src, name) => {
    const key = 'function ' + name + '(';
    const i = src.indexOf(key);
    if (i < 0) return null;
    const open = src.indexOf('{', i);
    if (open < 0) return null;
    const body = acBraceBlock(src, open);
    if (body === null) return null;
    return src.slice(i, open + 1 + body.length + 1);
  };
  const f62 = fs.readFileSync(path.join(MV3, 'file62_mv3.js'), 'utf8');
  const f62C = acStripComments(f62);
  const sw = fs.readFileSync(path.join(MV3, 'sw.js'), 'utf8');
  const at = f62C.indexOf('function _Zr(');
  if (at < 0) {
    bad.push('file62_mv3.js: function _Zr is gone — rewrite this pin');
    check(CHECK, false, bad.join('; '));
  } else {
    const body = acBraceBlock(f62C, at + 'function _Zr'.length);
    if (body === null) bad.push('file62_mv3.js: the braces of _Zr never balance — its body cannot be read');
    else {
      const flag = body.indexOf('self.__acNoJsApi');
      const inj = body.lastIndexOf('_Yk.scripting.executeScript');
      if (flag < 0) bad.push('_Zr never reads self.__acNoJsApi — the site bridge ignores the option and injects regardless of it');
      else if (inj < 0) bad.push('_Zr no longer calls _Yk.scripting.executeScript — the injection path moved, rewrite this pin');
      else if (flag > inj) bad.push('_Zr reads self.__acNoJsApi AFTER the scripting call — the page is injected before the option is consulted');
      if (!f62C.includes('_Zr(c)')) bad.push('file62_mv3.js: the tabs.onUpdated "complete" trigger no longer calls _Zr — one of the two triggers this gate is responsible for is gone');
      if (!sw.includes('_Zr(t.id)')) bad.push('sw.js: __acReinjectSiteBridge no longer calls _Zr — the already-open-tab trigger is gone');
    }
    const zr = fnText(f62, '_Zr');
    if (!zr) {
      bad.push('could not extract _Zr from file62_mv3.js to run it — the extraction anchor moved');
      check(CHECK, false, bad.join('; '));
    } else {
      const zrB = fnText(AC_BUNDLED.text, '_Zr');
      if (!zrB) bad.push('sw_core_bundle.js: no _Zr in the bundle — the site bridge could never be injected');
      else if (acStripComments(zr).replace(/\s+/g, ' ') !== acStripComments(zrB).replace(/\s+/g, ' ')) {
        bad.push('sw_core_bundle.js: the bundled _Zr is NOT the shipped file62_mv3.js copy — stale bundle, rebuild per Docs/BUNDLE-BUILD.md');
      }
      const mk = (flag) => {
        const rec = { inj: [], lines: [], timers: [], made: 0, self: {}, threw: null, ctx: null };
        const sink = (...a) => rec.lines.push(a.map(String).join(' '));
        const sb = {};
        sb.console = { log: sink, warn: sink, error: sink, info: sink, debug: sink };
        sb.self = rec.self;
        if (flag !== 'unknown') rec.self.__acNoJsApi = flag;
        sb.setTimeout = (fn, ms) => { rec.timers.push({ fn, ms }); rec.made++; return rec.timers.length; };
        sb.clearTimeout = () => {};
        sb._Yk = { scripting: { executeScript: (o) => { rec.inj.push(o); return Promise.resolve([{ result: 1 }]); } } };
        const ctx = vm.createContext(sb);
        try { vm.runInContext(zr, ctx, { filename: 'B76-file62_mv3.js' }); }
        catch (e) { rec.threw = 'the extracted _Zr did not run: ' + msg(e); }
        rec.ctx = ctx;
        rec.call = (tabId) => { try { return vm.runInContext('_Zr(' + tabId + ')', ctx); } catch (e) { bad.push('_Zr(' + tabId + ') threw: ' + msg(e)); return undefined; } };
        rec.fire = () => {
          const t = rec.timers.shift();
          if (!t) return false;
          try { t.fn(); } catch (e) { bad.push('the retry timer threw: ' + msg(e)); }
          return true;
        };
        rec.marks = () => rec.lines.filter(l => l.indexOf(MARK) === 0);
        return rec;
      };
      const on = mk(true);
      const off = mk(false);
      const waitOff = mk('unknown');
      const waitOn = mk('unknown');
      const never = mk('unknown');
      [on, off, waitOff, waitOn, never].forEach((r, i) => { if (r.threw) bad.push('scenario ' + i + ': ' + r.threw); });
      if (!on.threw) {
        on.call(7);
        if (on.inj.length) bad.push('ON: chrome.scripting.executeScript ran ' + on.inj.length + ' time(s) although the option is on: ' + js(on.inj));
        const m = on.marks();
        if (m.length !== 1) bad.push('ON: expected exactly one refusal line, got ' + js(m));
        else if (m[0] !== MARK) bad.push('ON: the refusal line is ' + js(m[0]) + ', expected ' + js(MARK));
        if (on.timers.length) bad.push('ON: a refused call still armed a retry: ' + js(on.timers.map(t => t.ms)));
      }
      if (!off.threw) {
        off.call(7);
        if (off.inj.length !== 1) bad.push('OFF (negative control): expected exactly one injection, got ' + js(off.inj));
        else {
          const o = off.inj[0];
          if (!o.target || o.target.tabId !== 7) bad.push('OFF: the injection did not target the tab it was called for: ' + js(o.target));
          if (o.world !== 'ISOLATED') bad.push('OFF: world is ' + js(o.world) + ', expected ISOLATED (the bridge needs chrome.runtime, which MAIN world lacks)');
          if (o.injectImmediately !== true) bad.push('OFF: injectImmediately is not true — the bridge would arrive after the page already settled');
          if (!Array.isArray(o.args) || o.args[0] !== '2025.4.22') bad.push('OFF: the version argument is missing: ' + js(o.args));
          if (typeof o.func !== 'function') bad.push('OFF: no injected function — the bridge cannot work');
        }
        if (off.marks().length) bad.push('OFF: a refusal line was logged although the option is off: ' + js(off.marks()));
        if (off.timers.length) bad.push('OFF: an accepted call armed a retry: ' + js(off.timers.map(t => t.ms)));
      }
      if (!waitOff.threw) {
        waitOff.call(9);
        if (waitOff.inj.length) bad.push('UNKNOWN: the call injected before the flag was published: ' + js(waitOff.inj));
        if (waitOff.marks().length) bad.push('UNKNOWN: the call refused before the flag was published: ' + js(waitOff.marks()));
        if (waitOff.timers.length !== 1) bad.push('UNKNOWN: expected exactly one retry armed, got ' + js(waitOff.timers.map(t => t.ms)));
        else if (waitOff.timers[0].ms !== 250) bad.push('UNKNOWN: the retry is armed at ' + waitOff.timers[0].ms + ' ms, expected 250');
        waitOff.fire();                                        // retry while the flag is still unknown
        if (waitOff.inj.length) bad.push('UNKNOWN: a retry injected while the flag was still unknown');
        if (waitOff.timers.length !== 1) bad.push('UNKNOWN: the retry did not re-arm itself while the flag stayed unknown (count ' + waitOff.timers.length + ')');
        waitOff.self.__acNoJsApi = false;                      // published OFF → the pending retry must inject
        waitOff.fire();
        if (!waitOff.inj.some(o => o.target && o.target.tabId === 9)) bad.push('UNKNOWN→OFF: the pending retry never injected once the flag was published: ' + js(waitOff.inj));
      }
      if (!waitOn.threw) {
        waitOn.call(11);
        waitOn.self.__acNoJsApi = true;                        // published ON → the pending retry must refuse
        waitOn.fire();
        if (waitOn.inj.length) bad.push('UNKNOWN→ON: the retry injected although the flag was published ON: ' + js(waitOn.inj));
        if (waitOn.marks().length !== 1) bad.push('UNKNOWN→ON: the refused retry logged ' + waitOn.marks().length + ' refusal line(s), expected exactly 1');
      }
      if (!never.threw) {
        never.call(13);
        for (let i = 0; i < 20 && never.timers.length; i++) never.fire();
        if (never.inj.length) bad.push('NEVER: a tab was injected although the flag was never published: ' + js(never.inj));
        if (never.made !== 6) bad.push('NEVER: the retry is not bounded — ' + never.made + ' timer(s) armed for one call (expected 6 and then give up)');
      }
      setTimeout(() => {
        if (!off.threw && !off.lines.some(l => l.indexOf('[AC-SITE] bridge injected into tab 7') === 0)) {
          bad.push('OFF: the accepted injection never reported itself ([AC-SITE] bridge injected into tab 7). Lines: ' + js(off.lines));
        }
        if (!on.threw) {
          const site = on.lines.filter(l => l.indexOf('[AC-SITE]') === 0);
          if (site.length) bad.push('ON: an [AC-SITE] injection line appeared although the option is on: ' + js(site));
        }
        check(CHECK, bad.length === 0, bad.length ? bad.join('; ')
          : 'shipped _Zr run in a vm: ON / OFF / unknown→OFF / unknown→ON / never-published; bundle copy compared with the shipped file');
      }, 150);
    }
  }
}

// ---------- B77. advOpts.noJsApi: the Advanced Options row renders a real checkbox, ticked only what the stored value says (2026-12-31) ----------
// The switch is ONE row in Options → Advanced Options (file30 _Ls, the section _pa renders with
// helpCtx=advOpts). What is asserted is the PRODUCED HTML, not a grep: the shipped _Ls generator
// body is sliced out of file30.js and run in a vm with the shipped _re/_kf from file87.js and
// the shipped Object.prototype.add/Symbol.iterator block from file67.js, so the row is rendered
// exactly the way the settings page renders it. Three renders: advOpts.noJsApi true (ticked),
// advOpts.noJsApi absent (the shipped default → unticked) and advOpts.noJsApi false (unticked);
// the ticked and the unticked tag must DIFFER, otherwise the pin has no teeth. The label text
// is asserted verbatim and the <h h=noJsApi></h> bubble must sit in the row (its text is B78).
{
  const bad = [];
  const CHECK = 'advOpts.noJsApi (Disable page scripting): the Advanced Options row renders the checkbox and the exact label through the shipped _re, ticked only when advOpts.noJsApi says so, together with its help bubble (2026-12-31)';
  const js = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const msg = (e) => String((e && e.message) || e);
  const LABEL = 'Disable page scripting (JS API)';
  const fnText = (src, name) => {
    const key = 'function ' + name + '(';
    const i = src.indexOf(key);
    if (i < 0) return null;
    const open = src.indexOf('{', i);
    if (open < 0) return null;
    const body = acBraceBlock(src, open);
    if (body === null) return null;
    return src.slice(i, open + 1 + body.length + 1);
  };
  const f30 = fs.readFileSync(path.join(MV3, 'file30.js'), 'utf8');
  const f30C = acStripComments(f30);
  const f87 = fs.readFileSync(path.join(MV3, 'file87.js'), 'utf8');
  const f67 = fs.readFileSync(path.join(MV3, 'file67.js'), 'utf8');
  if (!f30C.includes('_re("noJsApi",a.noJsApi,"hard")')) bad.push('file30.js: the row is not rendered by the shipped _re(name, value, "hard") helper bound to advOpts.noJsApi');
  if (!f30C.includes('<h h=noJsApi></h>')) bad.push('file30.js: the row has no <h h=noJsApi></h> help bubble');
  if (!f30C.includes('helpCtx=advOpts')) bad.push('file30.js: the Advanced Options section lost helpCtx=advOpts — <h h=noJsApi> would resolve against the wrong help map');
  const at = f30.indexOf('_Ls=_we(');
  const genAt = at < 0 ? -1 : f30.indexOf('function*', at);
  const body = genAt < 0 ? null : acBraceBlock(f30, genAt);
  const reSrc = fnText(f87, '_re');
  const kfSrc = fnText(f87, '_kf');
  const proto = acBraceBlock(f67, f67.indexOf('Object.defineProperties(Object.prototype,'));
  const missing = [];
  if (at < 0) missing.push('the _Ls=_we( anchor (file30.js)');
  if (!body) missing.push('the _Ls generator body (file30.js)');
  if (!reSrc) missing.push('_re (file87.js)');
  if (!kfSrc) missing.push('_kf (file87.js)');
  if (!proto) missing.push('the Object.prototype block (file67.js)');
  if (missing.length) {
    bad.push('could not extract ' + missing.join(', ') + ' — the extraction anchors of this pin moved');
    check(CHECK, false, bad.join('; '));
  } else {
    // Renders the shipped _Ls for ONE advOpts value. The argument object is created INSIDE the
    // vm realm (Object.prototype.add / Symbol.iterator only exist there, and the shipped _Ls
    // merges its defaults with .add(), which iterates the argument).
    const render = (advExpr, incog) => {
      const rec = { threw: null, html: null, ctx: null };
      const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
      const sb = {
        console: quiet,
        _re: null, _kf: null, _Ds: 'no', _1o: 'other', _Ti: 'any', _id: false,
        _4a: { fileAcc: 'chrome://extensions', incogAcc: 'chrome://extensions' },
        _Yk: { extension: { isAllowedIncognitoAccess: (cb) => { try { cb(!!incog); } catch (e) { rec.threw = 'isAllowedIncognitoAccess callback threw: ' + msg(e); } } } },
      };
      const ctx = vm.createContext(sb);
      rec.ctx = ctx;
      try {
        vm.runInContext('Object.defineProperties(Object.prototype,{' + proto + '});', ctx);
        vm.runInContext(reSrc + '\n' + kfSrc, ctx);
      } catch (e) { rec.threw = 'the shipped helpers did not load: ' + msg(e); return rec; }
      let g;
      try { g = vm.runInContext('(function*(a){' + body + '})', ctx)(vm.runInContext(advExpr, ctx)); }
      catch (e) { rec.threw = 'the _Ls generator threw on start: ' + msg(e); return rec; }
      let it;
      try { it = g.next(); } catch (e) { rec.threw = 'the _Ls generator threw: ' + msg(e); return rec; }
      while (!it.done) {
        const y = it.value;
        if (typeof y !== 'function') { rec.threw = 'the _Ls generator yielded ' + js(y) + ' — this driver only understands callback yields'; return rec; }
        let settled = null;
        try { y((v) => { if (!settled) settled = { v: v }; }); }
        catch (e) { if (!settled) settled = { err: e }; }
        if (!settled) { rec.threw = 'a yield never called back — the row cannot be rendered'; return rec; }
        if (settled.err) { rec.threw = 'the yielded call threw: ' + msg(settled.err); return rec; }
        try { it = g.next(settled.v); } catch (e) { rec.threw = 'the _Ls generator threw after a yield: ' + msg(e); return rec; }
      }
      if (typeof it.value !== 'string') { rec.threw = '_Ls did not return HTML (got ' + js(it.value) + ')'; return rec; }
      rec.html = it.value;
      return rec;
    };
    const on = render('({"noJsApi":true})');
    const absent = render('({})');
    const off = render('({"noJsApi":false})');
    if (on.threw) bad.push('noJsApi=true render: ' + on.threw);
    if (absent.threw) bad.push('noJsApi absent (the shipped default) render: ' + absent.threw);
    if (off.threw) bad.push('noJsApi=false render: ' + off.threw);
    const tagOf = (html) => { const m = /<input type=checkbox name="noJsApi"[^>]*>/.exec(html || ''); return m ? m[0] : null; };
    const countOf = (html) => ((html || '').match(/<input type=checkbox name="noJsApi"/g) || []).length;
    const labelRe = new RegExp('<label><input type=checkbox name="noJsApi"[^>]*>' + LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</label>');
    if (!on.threw) {
      if (countOf(on.html) !== 1) bad.push('noJsApi=true render: expected exactly one name="noJsApi" checkbox in the produced HTML, found ' + countOf(on.html));
      if (!on.html.includes(LABEL)) bad.push('noJsApi=true render: the label ' + js(LABEL) + ' is missing from the section');
      const t = tagOf(on.html);
      if (!t) bad.push('noJsApi=true render: no <input type=checkbox name="noJsApi"> element — the row does not render at all');
      else {
        if (!/\bchecked\b/.test(t)) bad.push('noJsApi=true render: the checkbox is not ticked: ' + t);
        if (!labelRe.test(on.html)) bad.push('noJsApi=true render: the checkbox and the exact label text are not wrapped in one <label>…</label>: ' + t);
        const direct = vm.runInContext('_re("noJsApi", true, "hard")', on.ctx);
        if (direct !== t) bad.push('noJsApi=true render: the row is not produced by the shipped _re helper (the real helper renders ' + js(direct) + ', the row has ' + js(t) + ')');
      }
      if (!/<h h=noJsApi><\/h>/.test(on.html)) bad.push('noJsApi=true render: the <h h=noJsApi></h> help bubble is missing from the row');
    }
    [absent, off].forEach((rec, i) => {
      if (rec.threw) return;
      const what = i === 0 ? 'noJsApi absent (the shipped default)' : 'noJsApi=false';
      if (countOf(rec.html) !== 1) bad.push(what + ' render: expected exactly one name="noJsApi" checkbox, found ' + countOf(rec.html) + ' — the row must stay visible, unticked');
      if (!rec.html.includes(LABEL)) bad.push(what + ' render: the label text vanished together with the flag');
      if (!/<h h=noJsApi><\/h>/.test(rec.html)) bad.push(what + ' render: the help bubble is gone when the option is off');
      const t = tagOf(rec.html);
      if (t && /\bchecked\b/.test(t)) bad.push(what + ' render: the checkbox is ticked although advOpts.noJsApi is not on — the row ignores the stored value: ' + t);
    });
    if (!on.threw && !absent.threw && tagOf(on.html) === tagOf(absent.html)) bad.push('the ticked render and the unticked render produced an IDENTICAL checkbox tag — this pin cannot see the stored value at all');
    if (!on.threw && !off.threw && tagOf(on.html) === tagOf(off.html)) bad.push('the noJsApi=true and noJsApi=false renders produced an IDENTICAL checkbox tag — the value is not threaded to _re');
    check(CHECK, bad.length === 0, bad.length ? bad.join('; ')
      : 'shipped _Ls run in a vm (helpers _re/_kf and Object.prototype.add from the shipped files): 3 renders, tag + label + help bubble asserted');
  }
}

// ---------- B78. advOpts.noJsApi: the help bubble text exists and states the reload rule (2026-12-31) ----------
// The row is only usable if its <h h=noJsApi> bubble explains the switch, and the reload rule is
// the part nobody can guess: an already-open tab keeps whatever bridge it already has, so the
// option is documented as taking effect AFTER a reload — of the tab, not of the extension.
// This is a TEXT pin: a help string has no behaviour to run, so the entry is read out of the
// shipped file65 advOpts help map (the section the bubble resolves against, not anywhere in the
// file) and every claim the option makes must appear in it. Dead-domain wording is a FAIL too
// (AGENTS.md rule 7: only the mirror is citable).
{
  const bad = [];
  const js = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const f65 = fs.readFileSync(path.join(MV3, 'file65.js'), 'utf8');
  const at = f65.indexOf('advOpts:{');
  if (at < 0) bad.push('file65.js: the advOpts help map is gone — every <h h=…> bubble of Advanced Options would be empty');
  else {
    const map = acBraceBlock(f65, at + 'advOpts:'.length);
    if (map === null) bad.push('file65.js: the braces of the advOpts help map never balance — the map cannot be read');
    else {
      const m = /noJsApi\s*:\s*"((?:\\.|[^"\\])*)"/.exec(map);
      if (!m) bad.push('file65.js: the advOpts help map has no noJsApi entry — the <h h=noJsApi></h> bubble of the new row would render empty');
      else {
        const raw = m[1], txt = raw.replace(/<br\s*\/?>/gi, ' ').replace(/\\n/g, ' ').replace(/\s+/g, ' ').toLowerCase();
        if (raw.replace(/\\n|\s/g, '').length < 200) bad.push('file65.js: the noJsApi help entry is ' + raw.length + ' chars of prose — too short to explain the switch');
        [['what it turns off (no page code)', 'no code'],
         ['that it is about web pages', 'web'],
         ['the Run script action', 'run script'],
         ['ACtl.runInPageCtx', 'runinpagectx'],
         ['MAIN-world injection', 'main world'],
         ['the page-side bridge', 'page-side'],
         ['the site bridge', 'site bridge'],
         ['hotkeys keep working', 'hotkey'],
         ['mouse gestures keep working', 'gesture'],
         ['toolbar buttons keep working', 'toolbar button'],
         ['the native component keeps working', 'native component'],
         ['the settings page keeps working', 'settings page'],
         ['that already open tabs are not reloaded', 'not reloaded'],
         ['that every tab must be reloaded', 'reload every tab'],
         ['the same rule after turning it OFF', 'turning it off'],
        ].forEach((p) => { if (txt.indexOf(p[1]) < 0) bad.push('file65.js: the noJsApi help text does not state ' + p[0] + ' (no ' + js(p[1]) + ' in it)'); });
        if (/autocontrol\.app/.test(raw)) bad.push('file65.js: the noJsApi help text cites the dead original domain (AGENTS.md rule 7 — the mirror only)');
      }
    }
  }
  note('B78 is a TEXT pin (no behaviour to run): the help bubble is opened by the settings-page UI (file75 _Ak/_ff), so what a real click on the info bubble shows is verified in the live run only',
    'the entry is asserted to sit inside the shipped advOpts help map, which is what <h h=noJsApi> in the advOpts section resolves against');
  check('advOpts.noJsApi (Disable page scripting): the advOpts help map carries the noJsApi entry and it states what stops, what keeps working and that every tab must be reloaded (2026-12-31)',
    bad.length === 0, bad.length ? bad.join('; ') : 'entry read out of the file65 advOpts map and checked line by line');
}

// ---------- B79. advOpts.noJsApi: the prelude injection helpers decide through the worker gate (2026-12-31) ----------
// B74 gates the WORKER-side runtime-message cases. The three helpers of sw_prelude.js
// (the __acExecScriptFile / __acInjectCode pair and the chrome.tabs.insertCSS shim) call
// chrome.scripting directly and were measured (2026-12-31, Test/ac_asifunfixed_test.js
// arm W) to be the page-injection paths the option could not see: with the option ON a
// web page still received file43.js (file70 _wj → chrome.tabs.executeScript →
// __acExecScriptFile) and no refusal marker was printed. The fix: sw.js publishes the
// three read-only accessors of the gate block on the worker global BEFORE importScripts,
// and every one of the three helpers asks __acJsApiGuardInject (sw_prelude) BEFORE it
// touches chrome.scripting — known-OFF fast path (one boolean call), queued while the
// advOpts read is pending (replayed, never run blind), own-origin exemption only through
// the worker's own chrome.tabs.get, ONE marker line per refusal.
// WHAT RUNS (not grepped): the shipped gate functions sliced out of sw.js and the shipped
// guard/helpers extracted out of sw_prelude.js, executed in a vm against stub chrome.*
// (the B74 pattern). MEASURED: zero chrome calls for a web page with the option on,
// exactly one marker line and exactly one caller answer per refusal, the own popup tab
// still injectable, another extension's tab NOT exempt, correct files/code/args with the
// option off, zero chrome.tabs.get for a known-off burst, and no injection and no answer
// for a call that arrives before the flag is known (then replayed on release).
// The stubs answer through a synchronous thenable, so every scenario is fully synchronous.
// The sandbox publishes the accessors itself (harness-authored lines) — the behavioural
// groups are therefore about the gate and the helpers; WHETHER sw.js performs the publish
// and where (after __acIsOwnExtensionTab, before importScripts) is the wiring group.
{
  const GROUPS = ['refusal', 'ownExempt', 'negativeControl', 'unknown', 'fastPath', 'wiring'];
  const SHA = (s) => require('crypto').createHash('sha256').update(s).digest('hex').toUpperCase();
  const js = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };
  const dense = (s) => acStripComments(s).replace(/\s+/g, '');
  const cnt = (h, n) => h.split(n).length - 1;
  const ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';       // chrome.runtime.id in this sandbox
  const OTHER_ID = 'fffbfhabnlmdklncahofcbbdjljkdcjn'; // another extension — must NOT be exempt
  const MARK = '[AC-MV3] JS API disabled by option — refused ';
  const F_SW = path.join(MV3, 'sw.js');
  const F_PRE = path.join(MV3, 'sw_prelude.js');
  const swText0 = fs.readFileSync(F_SW, 'utf8');
  const pre0 = fs.readFileSync(F_PRE, 'utf8');
  const fnSrc = (src, name) => {
    const key = 'function ' + name + '(';
    const i = src.indexOf(key);
    if (i < 0) return null;
    const open = src.indexOf('{', i);
    if (open < 0) return null;
    const body = acBraceBlock(src, open);
    if (body === null) return null;
    return src.slice(i, open + 1 + body.length + 1);
  };
  // The three gated entry points, spelled exactly as shipped (the decline form is part of
  // the anchor: each refusal answers its caller through it, once, and nothing else).
  const GUARD_CALLS = [
    ['execScriptFile', '__acJsApiGuardInject(tabId, "execScriptFile", __acRunFile, () => { if (cb) cb(null); })'],
    ['injectCode', '__acJsApiGuardInject(tabId, "injectCode", __acRunInject, () => { cb && cb(null); })'],
    ['insertCSSFile', '__acJsApiGuardInject(tabId, "insertCSSFile", __acRunCss, () => { if (cb) cb(); })'],
  ];

  const assess = (swText, preText) => {
    const g = {};
    GROUPS.forEach((k) => { g[k] = []; });
    const swC2 = acStripComments(swText);
    const preC2 = acStripComments(preText);
    const dPre = dense(preText);
    const dSw = dense(swText);

    // ---------- wiring (static, shipped source) ----------
    const ownAt = swC2.indexOf('function __acIsOwnExtensionTab(');
    const ownFnSrc = ownAt < 0 ? null : fnSrc(swC2, '__acIsOwnExtensionTab');
    const pubAt = swC2.indexOf('self.__acJsApiKnownOff = __acJsApiKnownOff;');
    const impAt = swC2.indexOf('importScripts("sw_core_bundle.js")');
    const PUB_RUN = 'self.__acJsApiKnownOff=__acJsApiKnownOff;self.__acIsOwnExtensionTab=__acIsOwnExtensionTab;self.__acJsApiGate=__acJsApiGate;';
    if (cnt(dSw, PUB_RUN) !== 1) {
      g.wiring.push('sw.js does not publish the three read-only accessors of the gate block on the worker global (self.__acJsApiKnownOff / self.__acIsOwnExtensionTab / self.__acJsApiGate, in this order, as one block) — the prelude helpers would decide nothing and the option could be bypassed again (measured 2026-12-31, arm W)');
    } else {
      if (ownFnSrc && pubAt >= 0 && pubAt < ownAt + ownFnSrc.length) g.wiring.push('the publish lines sit BEFORE the definition of __acIsOwnExtensionTab they publish — the assignment would run on an undefined binding');
      if (impAt >= 0 && pubAt >= 0 && pubAt > impAt) g.wiring.push('the publish lines are AFTER importScripts("sw_core_bundle.js") — a helper could run before the accessors exist and the guard would fail open');
    }
    if (cnt(preC2, 'function __acJsApiGuardInject(') !== 1) {
      g.wiring.push('the prelude guard __acJsApiGuardInject is missing or duplicated — rewrite this pin');
    } else if (cnt(dPre, '!=="function")returnfalse;') !== 1) {
      g.wiring.push('the prelude guard lost its fail-open answer (accessors absent → inject as before) — the standalone harnesses that do not boot sw.js (B46/B74) could not inject any more');
    }
    GUARD_CALLS.forEach((p) => {
      if (cnt(preC2, p[1]) !== 1) g.wiring.push('the prelude lost the gated call of path "' + p[0] + '" (guard call with its decline form): ' + js(p[1]));
    });
    const eshAt = preC2.indexOf('if (!chrome.tabs.executeScript) {');
    const ishAt = preC2.indexOf('if (!chrome.tabs.insertCSS) {');
    if (eshAt < 0 || ishAt < 0) {
      g.wiring.push('one of the chrome.tabs shims of the prelude is gone (executeScript/insertCSS) — rewrite this pin');
    } else {
      const region = preC2.slice(eshAt, ishAt);
      if (!region.includes('__acExecScriptFile(') || !region.includes('__acInjectCode(')) {
        g.wiring.push('the chrome.tabs.executeScript shim no longer delegates to the two gated helpers — a shim that injects on its own would bypass the gate');
      }
    }

    // ---------- extraction: the shipped bytes that will actually run ----------
    const gateStart = swC2.indexOf('let AC_NOJS_API = false;');
    const guard = fnSrc(preText, '__acJsApiGuardInject');
    const efSrc = fnSrc(preText, '__acExecScriptFile');
    const icSrc = fnSrc(preText, '__acInjectCode');
    const cssAnchor = 'if (!chrome.tabs.insertCSS) {';
    const cssAt = preText.indexOf(cssAnchor);
    const cssBody = cssAt < 0 ? null : acBraceBlock(preText, cssAt + cssAnchor.length - 1);
    const missing = [];
    if (gateStart < 0 || ownAt < 0 || !ownFnSrc) missing.push('the gate block (sw.js)');
    if (!guard) missing.push('__acJsApiGuardInject');
    if (!efSrc) missing.push('__acExecScriptFile');
    if (!icSrc) missing.push('__acInjectCode');
    if (cssBody === null) missing.push('the chrome.tabs.insertCSS shim');
    if (missing.length) {
      g.wiring.push('could not extract ' + missing.join(', ') + ' — the extraction anchors of this pin moved');
      return g;
    }
    const gateSrc = swC2.slice(gateStart, ownAt + ownFnSrc.length);

    const mk = () => {
      const rec = { threw: null, log: [], ans: [], scriptCalls: [], cssCalls: [], usCalls: [], getCalls: [], timers: [], tabs: {}, self: {} };
      function sink() { rec.log.push(Array.prototype.slice.call(arguments).map(String).join(' ')); }
      // A thenable that invokes then() SYNCHRONOUSLY — the helper chains (.then/.catch)
      // complete inside the drive, so every scenario is checkable without timers.
      const ok = (v) => ({ then(f) { try { f(v); } catch (x) {} return this; }, catch() { return this; } });
      const sb = {};
      sb.console = { log: sink, warn: sink, error: sink, info: sink, debug: sink };
      sb.self = rec.self;
      sb.setTimeout = (fn, ms) => { rec.timers.push(ms); return rec.timers.length; }; // recorded, never fired
      sb.clearTimeout = () => {};
      sb.__acNotifyProtected = () => { rec.log.push('notifyProtected'); };
      sb.__acIsProtectedPage = () => false;
      sb.__acUsFailed = false;
      sb.rec = rec;
      sb.chrome = {};
      sb.chrome.runtime = { id: ID, lastError: null };
      sb.chrome.tabs = { get: (id, cb) => { rec.getCalls.push(id); cb(rec.tabs[id] || null); } }; // the WORKER's own lookup, COUNTED
      sb.chrome.scripting = {
        executeScript: (o) => { rec.scriptCalls.push(o); return ok([{ result: { ok: 1 } }]); },
        insertCSS: (o) => { rec.cssCalls.push(o); return ok([]); },
      };
      sb.chrome.userScripts = { execute: (o) => { rec.usCalls.push(o); return ok([{ result: { ok: 1 } }]); } };
      const ctx = vm.createContext(sb);
      const src = [
        gateSrc,
        // harness-authored publish (wiring pins the shipped one): the behavioural groups
        // must not collapse when the sw.js publish block is edited.
        'self.__acJsApiKnownOff = __acJsApiKnownOff;',
        'self.__acIsOwnExtensionTab = __acIsOwnExtensionTab;',
        'self.__acJsApiGate = __acJsApiGate;',
        guard, efSrc, icSrc,
        cssAnchor + cssBody + '}',
        'var __ef = function (t, d, tag) { return __acExecScriptFile(t, d, function (r) { rec.ans.push([tag, r === undefined ? "UNANSWERED" : r]); }); };',
        'var __ic = function (t, c, d, tag) { return __acInjectCode(t, c, d, function (r) { rec.ans.push([tag, r === undefined ? "UNANSWERED" : r]); }); };',
        'var __css = function (t, d, tag) { return chrome.tabs.insertCSS(t, d, function () { rec.ans.push([tag, "CSS-ANSWERED"]); }); };',
      ].join('\n;\n');
      try { vm.runInContext(src, ctx, { filename: 'B79-shipped' }); }
      catch (e) { rec.threw = 'the extracted shipped code did not run: ' + ((e && e.message) || e); }
      rec.ctx = ctx;
      return rec;
    };
    const drive = (rec, arr, code) => {
      try { return vm.runInContext(code, rec.ctx); }
      catch (e) { arr.push('drive threw (' + code.slice(0, 40) + '…): ' + ((e && e.message) || e)); return undefined; }
    };
    const markers = (rec) => rec.log.filter((l) => l.indexOf(MARK) === 0);
    const countMark = (rec, p) => markers(rec).filter((l) => l === MARK + p).length;
    const ansOf = (rec, tag) => { const hit = rec.ans.filter((a) => a[0] === tag); return hit.length ? hit[0][1] : undefined; };
    const ansCount = (rec, tag) => rec.ans.filter((a) => a[0] === tag).length;
    const webTab = (id) => 'rec.tabs[' + id + ']={url:"https://example.org/"};';

    // ---- (A) flag ON, WEB targets: nothing reaches chrome.*, one marker + one answer per refusal ----
    const A = mk();
    if (A.threw) g.refusal.push(A.threw);
    else {
      drive(A, g.refusal, '__acSetNoJsApi(true);');
      drive(A, g.refusal, webTab(5) + '__ef(5,{file:"file43.js"},1);__ef(5,{file:"file43.js"},2);');
      drive(A, g.refusal, webTab(6) + '__ic(6,"1+1",{},3);');
      drive(A, g.refusal, webTab(7) + '__css(7,{file:"a.css"},4);');
      const web = [5, 6, 7];
      if (A.scriptCalls.some((c) => c.target && web.indexOf(c.target.tabId) >= 0)) g.refusal.push('ON: chrome.scripting.executeScript ran for a web page: ' + js(A.scriptCalls));
      if (A.usCalls.some((c) => c.target && web.indexOf(c.target.tabId) >= 0)) g.refusal.push('ON: chrome.userScripts.execute ran for a web page: ' + js(A.usCalls));
      if (A.cssCalls.some((c) => c.target && web.indexOf(c.target.tabId) >= 0)) g.refusal.push('ON: chrome.scripting.insertCSS ran for a web page: ' + js(A.cssCalls));
      if (markers(A).length !== 4) g.refusal.push('ON: expected exactly 4 marker lines (2 execScriptFile + 1 injectCode + 1 insertCSSFile), got ' + js(markers(A)));
      [['execScriptFile', 2], ['injectCode', 1], ['insertCSSFile', 1]].forEach((p) => {
        if (countMark(A, p[0]) !== p[1]) g.refusal.push('ON: path ' + p[0] + ' logged ' + countMark(A, p[0]) + ' marker line(s), expected exactly ' + p[1]);
      });
      [[1, 'execScriptFile'], [2, 'execScriptFile'], [3, 'injectCode']].forEach((p) => {
        if (ansCount(A, p[0]) !== 1) g.refusal.push('ON: ' + p[1] + ' tag=' + p[0] + ' answered ' + ansCount(A, p[0]) + ' time(s), expected exactly ONE refusal answer');
        else if (ansOf(A, p[0]) !== null) g.refusal.push('ON: ' + p[1] + ' tag=' + p[0] + ' refused with ' + js(ansOf(A, p[0])) + ', expected the callback failure answer (null)');
      });
      if (ansCount(A, 4) !== 1 || ansOf(A, 4) !== 'CSS-ANSWERED') g.refusal.push('ON: the refused chrome.tabs.insertCSS did not answer its callback exactly once (count ' + ansCount(A, 4) + ', answer ' + js(ansOf(A, 4)) + ')');
      if (A.getCalls.join(',') !== '5,5,6,7') g.refusal.push('ON: expected exactly one own-origin chrome.tabs.get per guarded call ([5,5,6,7]), got ' + js(A.getCalls));
      if (markers(A).some((l) => /undefined|null|\s$/.test(l.slice(MARK.length)))) g.refusal.push('ON: a refusal marker carries no clean path name: ' + js(markers(A)));
    }

    // ---- (B) flag ON, OWN extension document: still injectable, no refusal ----
    const B = mk();
    if (B.threw) g.ownExempt.push(B.threw);
    else {
      drive(B, g.ownExempt, '__acSetNoJsApi(true);');
      drive(B, g.ownExempt, 'rec.tabs[9]={url:"chrome-extension://' + ID + '/file71.html?runId=1"};__ef(9,{file:"file43.js"},1);__ic(9,"1+1",{},2);__css(9,{file:"a.css"},3);');
      if (B.scriptCalls.filter((c) => c.target && c.target.tabId === 9).length !== 1) g.ownExempt.push('ON: the own popup document was not injected exactly once through chrome.scripting.executeScript: ' + js(B.scriptCalls));
      if (B.usCalls.filter((c) => c.target && c.target.tabId === 9).length !== 1) g.ownExempt.push('ON: the own popup document did not get its userScripts injection: ' + js(B.usCalls));
      if (B.cssCalls.filter((c) => c.target && c.target.tabId === 9).length !== 1) g.ownExempt.push('ON: the own popup document did not get its insertCSS: ' + js(B.cssCalls));
      if (markers(B).length) g.ownExempt.push('ON: an own-origin injection was refused (markers ' + js(markers(B)) + ') — the settings popup would stop working');
      if (!Array.isArray(ansOf(B, 1)) || !ansOf(B, 1).length) g.ownExempt.push('ON: the own-tab execScriptFile was not answered with the injection result: ' + js(ansOf(B, 1)));
      if (!Array.isArray(ansOf(B, 2)) || !ansOf(B, 2).length) g.ownExempt.push('ON: the own-tab injectCode was not answered with the injection result: ' + js(ansOf(B, 2)));
      if (ansOf(B, 3) !== 'CSS-ANSWERED') g.ownExempt.push('ON: the own-tab insertCSS was not answered: ' + js(ansOf(B, 3)));
      // (no chrome.tabs.get counting here: the one-question-per-call sequence is pinned in
      // the refusal group, where the guard itself is the subject of the mutations)
    }
    // another extension's page is NOT own (the id is compared, not the scheme). This is a
    // REFUSAL-path assertion: it goes through the very mechanism the refusals above test,
    // so it lives in the refusal group (ownExempt stays reserved for the own-tab case).
    const B2 = mk();
    if (B2.threw) g.refusal.push(B2.threw);
    else {
      drive(B2, g.refusal, '__acSetNoJsApi(true);');
      drive(B2, g.refusal, 'rec.tabs[13]={url:"chrome-extension://' + OTHER_ID + '/file71.html"};__ef(13,{file:"f.js"},1);');
      if (B2.scriptCalls.length) g.refusal.push('ON: a page of ANOTHER extension was injected: ' + js(B2.scriptCalls) + ' — own-origin exemption must compare chrome.runtime.id, not the scheme');
      if (countMark(B2, 'execScriptFile') !== 1) g.refusal.push('ON: the other-extension tab was not refused with its marker line');
      if (ansCount(B2, 1) !== 1 || ansOf(B2, 1) !== null) g.refusal.push('ON: the refused other-extension-tab call did not answer exactly once with null');
    }

    // ---- (C) flag OFF: injections run with the right files/code/args (negative control) ----
    const C = mk();
    if (C.threw) g.negativeControl.push(C.threw);
    else {
      drive(C, g.negativeControl, '__acSetNoJsApi(false);');
      drive(C, g.negativeControl, webTab(5) + '__ef(5,{file:"file43.js",allFrames:true,runAt:"document_start"},1);');
      drive(C, g.negativeControl, '__ef(5,{file:"f2.js"},2);');
      drive(C, g.negativeControl, '__ic(5,"1+1",{},3);');
      drive(C, g.negativeControl, 'chrome.userScripts=undefined;__ic(5,"2+2",{},4);');
      drive(C, g.negativeControl, '__css(5,{file:"a.css"},5);');
      if (C.scriptCalls.length !== 3) g.negativeControl.push('OFF: expected 3 chrome.scripting.executeScript calls (2 files + 1 eval fallback), got ' + C.scriptCalls.length + ': ' + js(C.scriptCalls));
      else {
        const c0 = C.scriptCalls[0];
        if (!c0.files || c0.files.join(',') !== 'file43.js') g.negativeControl.push('OFF: execScriptFile injected files ' + js(c0.files) + ', expected ["file43.js"]');
        if (!c0.target || c0.target.tabId !== 5 || c0.target.allFrames !== true) g.negativeControl.push('OFF: execScriptFile lost the target: ' + js(c0.target));
        if (c0.injectImmediately !== true) g.negativeControl.push('OFF: runAt "document_start" no longer maps to injectImmediately');
        const c1 = C.scriptCalls[1];
        if (!c1.files || c1.files.join(',') !== 'f2.js') g.negativeControl.push('OFF: the second execScriptFile injected files ' + js(c1.files));
        if (c1.injectImmediately !== false) g.negativeControl.push('OFF: injectImmediately is set without runAt document_start');
        const c2 = C.scriptCalls[2];
        if (!c2.args || c2.args.join('|') !== '2+2') g.negativeControl.push('OFF: the MAIN-world eval fallback lost the code (args ' + js(c2.args) + ')');
        if (c2.world !== 'MAIN') g.negativeControl.push('OFF: the eval fallback does not run in the MAIN world');
      }
      if (C.usCalls.length !== 1 || !C.usCalls[0].js || C.usCalls[0].js[0].code !== '1+1') g.negativeControl.push('OFF: the userScripts path lost the injected code: ' + js(C.usCalls));
      if (!C.cssCalls.length || !C.cssCalls[0].files || C.cssCalls[0].files.join(',') !== 'a.css') g.negativeControl.push('OFF: chrome.tabs.insertCSS did not forward the stylesheet: ' + js(C.cssCalls));
      if (ansCount(C, 1) !== 1 || !Array.isArray(ansOf(C, 1))) g.negativeControl.push('OFF: execScriptFile was not answered with the results array');
      if (ansCount(C, 2) !== 1 || !Array.isArray(ansOf(C, 2))) g.negativeControl.push('OFF: the second execScriptFile was not answered with the results array');
      if (ansCount(C, 3) !== 1 || !Array.isArray(ansOf(C, 3))) g.negativeControl.push('OFF: injectCode was not answered with the results array');
      if (ansCount(C, 4) !== 1 || !Array.isArray(ansOf(C, 4))) g.negativeControl.push('OFF: the eval-fallback injectCode was not answered');
      if (ansOf(C, 5) !== 'CSS-ANSWERED') g.negativeControl.push('OFF: the insertCSS callback was not answered');
      if (markers(C).length) g.negativeControl.push('OFF: a refusal marker was logged although the option is off: ' + js(markers(C)));
    }

    // ---- (D) flag OFF burst: the hot path pays NOTHING for the option ----
    const D = mk();
    if (D.threw) g.fastPath.push(D.threw);
    else {
      drive(D, g.fastPath, '__acSetNoJsApi(false);');
      drive(D, g.fastPath, webTab(5) + 'for (let i = 0; i < 10; i++) __ef(5,{file:"file43.js"},100+i);for (let i = 0; i < 8; i++) __ic(5,"1+1",{},200+i);for (let i = 0; i < 6; i++) __css(5,{file:"a.css"},300+i);');
      if (D.scriptCalls.length !== 10) g.fastPath.push('OFF burst: expected 10 executeScript calls, got ' + D.scriptCalls.length);
      if (D.usCalls.length !== 8) g.fastPath.push('OFF burst: expected 8 userScripts calls, got ' + D.usCalls.length);
      if (D.cssCalls.length !== 6) g.fastPath.push('OFF burst: expected 6 insertCSS calls, got ' + D.cssCalls.length);
      let miss = 0;
      for (let i = 0; i < 10; i++) { if (ansCount(D, 100 + i) !== 1 || !Array.isArray(ansOf(D, 100 + i))) miss++; }
      for (let i = 0; i < 8; i++) { if (ansCount(D, 200 + i) !== 1 || !Array.isArray(ansOf(D, 200 + i))) miss++; }
      for (let i = 0; i < 6; i++) { if (ansOf(D, 300 + i) !== 'CSS-ANSWERED') miss++; }
      if (miss) g.fastPath.push('OFF burst: ' + miss + ' of 24 calls were not answered correctly — the fast path drops injections');
      if (D.getCalls.length) g.fastPath.push('OFF burst: the option is OFF (shipped default) and the helpers still asked chrome.tabs.get ' + D.getCalls.length + ' time(s) (' + js(D.getCalls) + ') — every trigger action and the hover probe would pay a round trip for a switch that is off');
      if (markers(D).length) g.fastPath.push('OFF burst: a marker was logged with the option off: ' + js(markers(D)));
    }

    // ---- (E) flag still unknown: no blind inject, replay on release ----
    const E = mk();
    if (E.threw) g.unknown.push(E.threw);
    else {
      drive(E, g.unknown, webTab(5) + '__ef(5,{file:"f1.js"},1);__ef(5,{file:"f2.js"},2);');
      drive(E, g.unknown, webTab(6) + '__ic(6,"1+1",{},3);');
      drive(E, g.unknown, webTab(7) + '__css(7,{file:"a.css"},4);');
      if (E.scriptCalls.length || E.usCalls.length || E.cssCalls.length) g.unknown.push('flag UNKNOWN: ' + E.scriptCalls.length + ' executeScript + ' + E.usCalls.length + ' userScripts + ' + E.cssCalls.length + ' insertCSS ran BEFORE the advOpts read resolved — a page could get code while the option is still undecided');
      if (E.ans.length) g.unknown.push('flag UNKNOWN: a call answered before the flag was known: ' + js(E.ans));
      if (markers(E).length) g.unknown.push('flag UNKNOWN: a refusal was logged before the flag was known: ' + js(markers(E)));
      drive(E, g.unknown, '__acSetNoJsApi(false);'); // released as OFF → the queued calls must RUN
      if (E.scriptCalls.filter((c) => c.target && c.target.tabId === 5).length !== 2) g.unknown.push('flag UNKNOWN: the replay did not run the two queued execScriptFile calls: ' + js(E.scriptCalls));
      if (E.usCalls.filter((c) => c.target && c.target.tabId === 6).length !== 1) g.unknown.push('flag UNKNOWN: the queued injectCode was not replayed: ' + js(E.usCalls));
      if (E.cssCalls.filter((c) => c.target && c.target.tabId === 7).length !== 1) g.unknown.push('flag UNKNOWN: the queued insertCSS was not replayed: ' + js(E.cssCalls));
      [1, 2, 3].forEach((t) => { if (ansCount(E, t) !== 1 || !Array.isArray(ansOf(E, t))) g.unknown.push('flag UNKNOWN: the replayed call tag=' + t + ' never answered'); });
      if (ansOf(E, 4) !== 'CSS-ANSWERED') g.unknown.push('flag UNKNOWN: the replayed insertCSS never answered its callback');
      if (markers(E).length) g.unknown.push('flag UNKNOWN: the replay logged a refusal although the flag resolved to OFF: ' + js(markers(E)));
    }
    return g;
  };

  const before = { sw: SHA(swText0), pre: SHA(pre0) };
  const base = assess(swText0, pre0);
  const failing = (r) => GROUPS.filter((k) => r[k].length);

  // ---- the in-process mutation proof (reads mv3-build/sw.js + sw_prelude.js, never writes) ----
  const mBad = [];
  const MUT = [
    // THE shipped defect, per helper: the guard call removed from one entry point. It is
    // visible to refusal AND unknown by design — the guard is also what keeps an undecided
    // call from running — and the table says so instead of hiding it (the B73 precedent).
    { name: 'execScriptFile-guard-call-disabled', f: 'pre', expect: ['refusal', 'unknown'],
      pairs: [['__acJsApiGuardInject(tabId, "execScriptFile", __acRunFile, () => { if (cb) cb(null); })', 'false && __acJsApiGuardInject(tabId, "execScriptFile", __acRunFile, () => { if (cb) cb(null); })']] },
    { name: 'injectCode-guard-call-disabled', f: 'pre', expect: ['refusal', 'unknown'],
      pairs: [['__acJsApiGuardInject(tabId, "injectCode", __acRunInject, () => { cb && cb(null); })', 'false && __acJsApiGuardInject(tabId, "injectCode", __acRunInject, () => { cb && cb(null); })']] },
    { name: 'insertCSS-guard-call-disabled', f: 'pre', expect: ['refusal', 'unknown'],
      pairs: [['__acJsApiGuardInject(tabId, "insertCSSFile", __acRunCss, () => { if (cb) cb(); })', 'false && __acJsApiGuardInject(tabId, "insertCSSFile", __acRunCss, () => { if (cb) cb(); })']] },
    // one regression per remaining group, each visible to exactly its own group
    { name: 'gate-stops-refusing-when-on', f: 'sw', expect: ['refusal'],
      pairs: [['if (AC_NOJS_API) {', 'if (false && AC_NOJS_API) {']] },
    { name: 'refusal-marker-text-changed', f: 'sw', expect: ['refusal'],
      pairs: [['const AC_NOJS_API_MARK = "[AC-MV3] JS API disabled by option — refused ";', 'const AC_NOJS_API_MARK = "[AC-MV3] JS API switched off by setting ";']] },
    { name: 'execScriptFile-injects-no-file', f: 'pre', expect: ['negativeControl'],
      pairs: [['files: [details.file],', 'files: [],']] },
    { name: 'injectCode-eval-fallback-loses-the-code', f: 'pre', expect: ['negativeControl'],
      pairs: [['args: [code]', 'args: []']] },
    { name: 'injectCode-userScripts-loses-the-code', f: 'pre', expect: ['negativeControl'],
      pairs: [['js: [{ code }],', 'js: [{ code: "" }],']] },
    { name: 'own-tab-no-longer-exempt', f: 'pre', expect: ['ownExempt'],
      pairs: [['if (isOwn) { try { proceed(); } catch (e) {} return; }', 'if (false && isOwn) { try { proceed(); } catch (e) {} return; }']] },
    { name: 'unknown-state-injects-blind', f: 'sw', expect: ['unknown'],
      pairs: [['if (__acJsApiBuf.length < __AC_JSAPI_BUF_MAX) { __acJsApiBuf.push(defer); return true; }', 'if (__acJsApiBuf.length < __AC_JSAPI_BUF_MAX) { __acJsApiBuf.push(defer); return false; }']] },
    { name: 'replay-never-runs', f: 'sw', expect: ['unknown'],
      pairs: [['const buf = __acJsApiBuf.splice(0, __acJsApiBuf.length);', 'const buf = __acJsApiBuf.splice(0, 0);']] },
    // the fast path is a PAIR: removing only the helper-side check is invisible (the guard
    // short-circuits itself), removing only the guard check is invisible (the helpers
    // short-circuit) — both together is what makes a known-off burst pay a tabs.get.
    { name: 'known-off-fast-path-removed', f: 'pre', expect: ['fastPath'],
      pairs: [['if (g.__acJsApiKnownOff()) return false;', 'if (false && g.__acJsApiKnownOff()) return false;'],
              ['!gEF.__acJsApiKnownOff() &&', ''], ['!gIC.__acJsApiKnownOff() &&', ''], ['!gCSS.__acJsApiKnownOff() &&', '']] },
    { name: 'accessor-publish-renamed', f: 'sw', expect: ['wiring'],
      pairs: [['self.__acJsApiKnownOff = __acJsApiKnownOff;', 'self.__acJsApiKnownOffX = __acJsApiKnownOff;']] },
    { name: 'accessor-publish-reordered', f: 'sw', expect: ['wiring'],
      pairs: [['self.__acJsApiKnownOff = __acJsApiKnownOff;\n    self.__acIsOwnExtensionTab = __acIsOwnExtensionTab;\n    self.__acJsApiGate = __acJsApiGate;',
               'self.__acJsApiGate = __acJsApiGate;\n    self.__acIsOwnExtensionTab = __acIsOwnExtensionTab;\n    self.__acJsApiKnownOff = __acJsApiKnownOff;']] },
  ];
  for (const m of MUT) {
    let curSw = swText0, curPre = pre0, fair = true;
    for (const [from, to] of m.pairs) {
      const t = (m.f === 'sw' ? curSw : curPre);
      if (!from || cnt(t, from) !== 1) { mBad.push(m.name + ': anchor found ' + (from ? cnt(t, from) : '0 (empty anchor)') + ' time(s): ' + js(String(from).slice(0, 60))); fair = false; break; }
      if (from.indexOf('/*') < 0 && cnt(acStripComments(t), from) !== 1) { mBad.push(m.name + ': the anchor is prose, not code: ' + js(from.slice(0, 60))); fair = false; break; }
      if (m.f === 'sw') curSw = t.split(from).join(to); else curPre = t.split(from).join(to);
    }
    if (!fair) continue;
    if (curSw === swText0 && curPre === pre0) { mBad.push(m.name + ': the mutation changed NOTHING (NO-OP)'); continue; }
    try { new vm.Script(m.f === 'sw' ? curSw : curPre, { filename: 'B79-mut-' + m.name }); }
    catch (e) { mBad.push(m.name + ': not a fair mutation — the mutated copy does not compile (' + String((e && e.message) || e) + ')'); continue; }
    const got = failing(assess(curSw, curPre));
    const want = GROUPS.filter((k) => m.expect.includes(k));
    if (got.join(',') !== want.join(',')) mBad.push(m.name + ': expected exactly [' + want.join(',') + '] to go red, got [' + got.join(',') + ']');
  }
  let afterSw = '', afterPre = '';
  try { afterSw = SHA(fs.readFileSync(F_SW, 'utf8')); afterPre = SHA(fs.readFileSync(F_PRE, 'utf8')); }
  catch (e) { afterSw = afterPre = 'unreadable: ' + ((e && e.message) || e); }
  if (afterSw !== before.sw || afterPre !== before.pre) mBad.push('the mutation proof WROTE to mv3-build: sw.js hashes ' + afterSw.slice(0, 16) + '… / sw_prelude.js ' + afterPre.slice(0, 16) + '…, the run started from ' + before.sw.slice(0, 16) + '… / ' + before.pre.slice(0, 16) + '…');

  const bad = failing(base).map((k) => k + ': ' + base[k].join('; '));
  check('advOpts.noJsApi (Disable page scripting): the prelude injection helpers decide through the worker gate — web pages get NOTHING when the option is on (one marker line and one answer per refusal), the own popup document stays injectable and another extension page is not exempt, the option off injects the right file/code, a known-off burst pays no chrome.tabs.get, and a call that arrives before the flag is known is queued and replayed instead of injected (2026-12-31)',
    bad.length === 0,
    bad.length ? bad.join(' | ')
      : 'shipped sw.js gate functions + shipped sw_prelude guard/helpers run in 6 vm scenarios (ON web, ON own tab, ON other-extension tab, OFF correctness, OFF burst, flag-unknown); answers, markers and chrome.* calls counted through synchronous stubs');
  check('the B79 prelude-gate pin has teeth: ' + MUT.length + ' in-process mutations of the shipped sw.js/sw_prelude.js, each caught by exactly the group(s) that document it, shipped bytes hash-identical afterwards (2026-12-31)',
    mBad.length === 0,
    mBad.length ? 'NOT detected: ' + mBad.join('; ') : 'all ' + MUT.length + ' mutations rejected; mv3-build/sw.js and mv3-build/sw_prelude.js still hash ' + before.sw.slice(0, 16) + '… / ' + before.pre.slice(0, 16) + '…');
  note('B79 group split', 'the three per-helper guard-call removals are visible to refusal AND unknown by design (the guard is also what keeps an undecided call from running blind); the sandbox publishes the accessors itself, so editing the sw.js publish block goes red in wiring only — where the position (after __acIsOwnExtensionTab, before importScripts) is checked too. The known-off fast path is measured, not asserted: scenario D counts chrome.tabs.get on the shipped default.');
}

// ---------- summary ----------
setTimeout(() => {
  console.log('---');
  console.log('SUMMARY: ' + passes + ' pass, ' + gaps + ' known gaps, ' + failures + ' FAIL, ' + notes + ' notes');
  process.exitCode = failures ? 1 : 0;
  // 2000 ms (was 250, 2026-12-31): the summary must stay the LAST timer of the run — the
  // hover-probe model watchdog moved to 1500 ms, and every deferred check (the B74 pattern) is
  // scheduled far earlier, so it still reports before this line. A case that legitimately stalls is
  // caught by its own timeout, well inside both windows.
}, 2000);
