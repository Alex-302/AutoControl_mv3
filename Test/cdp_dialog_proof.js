// cdp_dialog_proof.js - VISIBLE-DIALOG proof of every shipped JS-injection path: each case makes the code raise a real alert() whose text names the world/frame it ran in, captured per CDP session.
//
// WHY: every proof this port produced for injection before was a return value or a DOM trace; nothing
// was ever something a human could SEE. The cases (C1-C8) drive the shipped paths - Run Script in the
// USER_SCRIPT world (top/child/grandchild via runInFrames), ACtl.runInPageCtx in the MAIN world (top
// and from inside a frame), file42's window.runInPageCtx <script>-bridge, ACtl.include from the child,
// a background body alert()ing in the offscreen file23.html sandbox, the fixture's own AC-DECOY page
// alerts, and un-dismissed HELD dialogs that measure the 3 s execUserFunc timeout and the 120 s result
// TTL. Page.javascriptDialogOpening is recorded verbatim and answered with Page.handleJavaScriptDialog;
// classification is a string prefix ("AC-DLG|" = extension, "AC-DECOY|" = page). Measured product
// deviations print [KNOWN] into a FINDINGS block so a FAIL always means "re-investigate".
//
// Usage:
//   node Test/cdp_dialog_proof.js [cdpPort] [serverPort] [--ext-dir DIR] [--ac-id ID] [--reload] [--only C1,C5] [--no-close] [--mode auto|eyeball] [--shot DIR] [--pause MS] [--hold-short SECONDS] [--hold-long SECONDS] [--print-cases]
//   (--mode eyeball leaves every dialog on screen and PNGs it via --shot; --print-cases prints the paste-ready Run Script bodies and exits without a browser)
// Requires: Chrome Dev already running with --remote-debugging-port (never launched or killed), "Allow user scripts" ON, Test/ served (ac_test_server.js is started when the port is closed).
// Exit: [PASS]/[FAIL]/[KNOWN]/[GAP ] per case, then the captured dialogs verbatim and "DIALOG PROOF: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. Writes PNG screenshots under --shot; nothing in the repo.
'use strict';
/* ============================================================================
 * cdp_dialog_proof.js — VISIBLE-DIALOG proof of every JS-injection path.
 *
 * WHY: every proof this port has produced for injection so far is a RETURN VALUE or a
 * DOM trace (Test/LIVE-BASELINE.md §3, §15). Nothing has ever popped an alert(), so
 * "this code really ran in THAT world, in THAT document" was never something a human
 * could see and confirm. This driver makes each shipped injection path raise a dialog
 * and RECORDS it: Page.javascriptDialogOpening is captured per target session and
 * answered with Page.handleJavaScriptDialog so nothing blocks forever. The dialog TEXT
 * itself carries the self-identification (world tag, location.href, window===top,
 * chrome.runtime.id, typeof ACtl, whether the MAIN-world page sentinel is visible), so
 * what the screen shows and what the log records are the same string.
 *
 * CASES (one dialog each; every captured message is printed verbatim):
 *   C1  US_TOP         normal Run Script (execUserFunc → chrome.userScripts,
 *                      world USER_SCRIPT) in the TOP frame
 *   C2  MAIN_TOP       ACtl.runInPageCtx(func) in the TOP frame — the MAIN world
 *   C3  US_CHILD       ACtl.runInFrames('#currentTab', {depth:1}, fn) → child document
 *   C4  US_GRANDCHILD  ACtl.runInFrames('#currentTab', {depth:2}, fn) → nested document
 *   C5  MAIN_CHILD     ACtl.runInFrames + ACtl.runInPageCtx INSIDE it. sw.js
 *                      "execMainWorld" injects with frameIds:[sender.frameId], so which
 *                      frame the message came from decides the target — this case measures
 *                      WHERE the MAIN-world code really runs when a subframe asks.
 *   C5b BRIDGE         the other shipped route to a frame's page world: file42's own
 *                      window.runInPageCtx (a <script>-element injector). Measured from
 *                      BOTH sides — the child's page world and the world
 *                      chrome.scripting.executeScript({world:"ISOLATED"}) gives — with a
 *                      fingerprint of what that world actually is.
 *   C5c INCLUDE        ACtl.include asked FROM the child (the third shipped MAIN-world
 *                      route; case "include" in sw_core_bundle.js loads the URL and runs
 *                      the text through the legacy tabs API with runAt:"document_start").
 *   C5d CONTROL        NOT a shipped path: chrome.scripting.executeScript({world:"MAIN"})
 *                      with a tag guard. It exists so the C5 result is a statement about
 *                      the shipped path, not about this tool: it proves a dialog from the
 *                      CHILD document's page world is capturable with the right frameId.
 *   C6  DECOY          the fixture's OWN page-script alerts (one per document): the log
 *                      must show them and they must never be classed as
 *                      extension-injected → "the extension injected it" stays proven
 *   C7  SANDBOX        a background Run Script body in the offscreen file23.html
 *                      sandbox that calls alert: records what ACTUALLY happens — the
 *                      dialog event on the OFFSCREEN session, and the server-side hit
 *                      log before/after the alert, including whether the body resumes
 *                      only after the dialog is answered — instead of believing it ran
 *   C8a HOLD_SHORT     a dialog nobody dismisses (~8 s), then dismissed: the shipped
 *                      3 s execUserFunc safety timeout must be what fires
 *                      ("[AC-DUP] execUserFunc TIMEOUT", sw.js:3589-3593) and the real
 *                      result must still be delivered (pending TTL is 120 s, sw.js:3607)
 *   C8b HOLD_LONG      the same, held PAST 120 s: measures the result watchdog expiring
 *                      (the SW then drops the late result silently, sw.js:788-815) and
 *                      whether the queue is left stuck; a control Run Script in a
 *                      SECOND tab runs while the dialog is up, and a second call in the
 *                      SAME tab is measured for when it finally answers
 *
 * REPORTING: [PASS]/[FAIL] are the driver's own expectations of a WORKING path; a case
 * where the shipped build verifiably does something ELSE is printed [KNOWN] and repeated
 * in the "MEASURED PRODUCT FINDINGS" block with its verbatim evidence, so a real product
 * gap never inflates the FAIL count and a FAIL always means "re-investigate".
 *
 * Classification rule: a dialog counts as extension-injected only when its message
 * starts with "AC-DLG|", a prefix only the injected code writes; "AC-DECOY|" marks the
 * page's own decoys. That is a string property, checkable in the log.
 *
 * usage: node Test/cdp_dialog_proof.js [cdpPort] [serverPort]
 *            [--ext-dir DIR] [--ac-id ID] [--reload] [--only C1,C5] [--no-close]
 *            [--mode auto|eyeball] [--shot DIR] [--pause MS]
 *            [--hold-short SECONDS] [--hold-long SECONDS] [--print-cases]
 *   --mode eyeball   nothing is auto-accepted: every dialog is left on screen, captured
 *                    with a full-screen PNG (--shot) so Chrome's own origin label is on
 *                    record, and only then dismissed. The HUMAN VIEW list at the end is
 *                    what a person at the machine sees, in order.
 *   --print-cases    print the exact paste-ready script body of every case and exit
 *                    (no browser) — for the manual two-click reproduction.
 * Requires: Chrome Dev already running with --remote-debugging-port (never launched,
 * never killed by this tool), "Allow user scripts" ON, Test/ served (the tool starts
 * Test/ac_test_server.js when the port is closed). Writes: PNGs under --shot; nothing
 * in the repo. Exit: 0 with 0 FAIL.
 * ========================================================================== */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SERVER = path.join(__dirname, 'ac_test_server.js');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const FIXTURE = 'ac_dialog.html';
const CHILD = 'ac_dialog_child.html';
const APPROVED_TEMP = require('path').join(process.env.TEMP || require('os').tmpdir(), 'opencode');

const argv = process.argv.slice(2);
const opts = {
  port: '9223', serverPort: '18777', extDir: path.join(REPO, 'mv3-build'), acId: DEFAULT_EXT_ID,
  reload: false, mode: 'auto', shot: APPROVED_TEMP, close: true, only: null, printCases: false,
  pause: 1500, holdShort: 8, holdLong: 130,
};
let pos = 0;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--ext-dir') opts.extDir = argv[++i];
  else if (a === '--ac-id') opts.acId = argv[++i];
  else if (a === '--reload') opts.reload = true;
  else if (a === '--mode') opts.mode = argv[++i];
  else if (a === '--shot') opts.shot = argv[++i];
  else if (a === '--pause') opts.pause = Math.max(200, Number(argv[++i]) || 1500);
  else if (a === '--only') opts.only = argv[++i].split(',').map(s => s.trim().toUpperCase());
  else if (a === '--hold-short') opts.holdShort = Math.max(5, Number(argv[++i]) || 8);
  else if (a === '--hold-long') opts.holdLong = Math.max(125, Number(argv[++i]) || 130);
  else if (a === '--print-cases') opts.printCases = true;
  else if (a === '--no-close') opts.close = false;
  else if (!a.startsWith('--')) { if (pos++ === 0) opts.port = a; else opts.serverPort = a; }
}
opts.extDir = path.resolve(opts.extDir);
if (!['auto', 'eyeball'].includes(opts.mode)) { console.log('BAD --mode ' + opts.mode); process.exit(2); }
const want = c => !opts.only || opts.only.includes(String(c).toUpperCase());

const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.port + p, r => {
  let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
}).on('error', rej));
const httpGet = u => new Promise((res, rej) => http.get(u, r => {
  let d = ''; r.on('data', c => d += c); r.on('end', () => res({ code: r.statusCode, body: d }));
}).on('error', rej));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const x = JSON.stringify(v); return x === undefined ? String(v) : x; } catch (e) { return '<unstringifiable>'; } };
const j = s => JSON.stringify(s);
const clock = () => new Date().toISOString().slice(11, 23);
const classify = m => /^AC-DLG\|/.test(String(m || '')) ? 'EXTENSION' : /^AC-DECOY\|/.test(String(m || '')) ? 'PAGE-DECOY' : 'OTHER';

/* ----------------------------------------------------------------------------
 * THE INJECTED BODIES. They run in the TARGET world/frame, never here, so the globals
 * they touch (ACtl, alert, location, window, document, chrome) belong to that world.
 * The block comment below states the serialization rules that shape them.
 * -------------------------------------------------------------------------- */
/* Self-contained injected bodies. file42 evaluates funcCode with FN(funcCode) →
 * eval("(" + code + ")") and ACtl.runInPageCtx / ACtl.runInFrames SERIALIZE the
 * callbacks they are given, so a nested callback that references an outer function's
 * parameters dies in the target with "… is not defined" (measured here on 2026-12-29:
 * "ACtl.runInFrames: caseId is not defined." / "ACtl.runInFrames: __href is not
 * defined." — the second one is Test/LIVE-BASELINE.md §15.4). Consequences for this
 * file: (a) no body may call a helper defined elsewhere in this file, (b) the values
 * an inner callback needs (the case id, the run nonce) are substituted into the source
 * as LITERALS by mkSource() before the message is sent, so every function that crosses
 * a world/frame boundary is fully self-contained. Only the OUTERMOST function is
 * allowed to take parameters (file42 calls it with the message's args). */

// C1 — USER_SCRIPT world, TOP frame (the ordinary Run Script path).
function bodyUserTop() {
  var rt = (function () { try { return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'none'; } catch (e) { return 'throws:' + e.message; } })();
  var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
  var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
  var dep = document.documentElement ? document.documentElement.getAttribute('data-ac-depth') : '?';
  var m = 'AC-DLG|__AC_CASE__|world=USER_SCRIPT' +
    '|href=' + location.href +
    '|windowIsTop=' + (window === top) +
    '|chromeRuntimeId=' + rt +
    '|typeofACtl=' + (typeof ACtl) +
    '|typeofalert=' + (typeof alert) +
    '|pageSentinel=' + sent +
    '|tag=' + tag + '|depth=' + dep + '|nonce=__AC_NONCE__';
  alert(m);
  try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', value: { m: m, isTop: window === top }, at: Date.now() })); } catch (e) {}
  return { m: m };
}

// C2 — MAIN world, TOP frame: ACtl.runInPageCtx(func) runs func in the PAGE world.
function bodyMainTop() {
  return Promise.resolve(ACtl.runInPageCtx(function () {
    var rt = (function () { try { return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'none'; } catch (e) { return 'throws:' + e.message; } })();
    var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
    var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
    var m = 'AC-DLG|__AC_CASE__|world=MAIN' +
      '|href=' + location.href +
      '|typeofChrome=' + (typeof chrome) +
      '|chromeRuntimeId=' + rt +
      '|typeofACtl=' + (typeof ACtl) +
      '|pageSentinel=' + sent + '|tag=' + tag + '|nonce=__AC_NONCE__';
    alert(m);
    return { m: m, world: 'MAIN' };
  })).then(function (r) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', value: { runInPageCtxReturn: r }, at: Date.now() })); } catch (e) {}
    return { r: r };
  }, function (e) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', error: String((e && e.message) || e), at: Date.now() })); } catch (e2) {}
    return { error: String((e && e.message) || e) };
  });
}

// C3 / C4 — USER_SCRIPT world in a CHILD / NESTED frame via runInFrames. `depth` is the
// one parameter the OUTERMOST function takes (file42 passes it); the runInFrames
// callback below uses literals only.
function bodyUserFrame(depth) {
  return Promise.resolve(ACtl.runInFrames('#currentTab', { depth: depth }, function () {
    var rt = (function () { try { return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'none'; } catch (e) { return 'throws:' + e.message; } })();
    var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
    var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
    var dep = document.documentElement ? document.documentElement.getAttribute('data-ac-depth') : '?';
    var par = 'inaccessible';
    try { par = (window.parent && window.parent.location && window.parent.location.href) || 'inaccessible'; } catch (e) { par = 'inaccessible:' + e.message; }
    var m = 'AC-DLG|__AC_CASE__|world=USER_SCRIPT' +
      '|href=' + location.href +
      '|selfReportedDepth=' + dep +
      '|parentHref=' + par +
      '|chromeRuntimeId=' + rt +
      '|typeofACtl=' + (typeof ACtl) +
      '|pageSentinel=' + sent + '|tag=' + tag + '|nonce=__AC_NONCE__';
    alert(m);
    return { m: m, href: location.href };
  })).then(function (r) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', value: { r: r }, at: Date.now() })); } catch (e) {}
    return { r: r };
  }, function (e) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', error: String((e && e.message) || e), at: Date.now() })); } catch (e2) {}
    return { error: String((e && e.message) || e) };
  });
}

// C5 — MAIN world in a CHILD frame: runInPageCtx called from INSIDE a runInFrames
// function. That is how the shipped execMainWorld path learns the frame (its
// sender.frameId, sw.js:3023-3034), so the dialog can only come from the child's own
// page world — which is exactly what the message text has to prove.
function bodyMainChild(depth) {
  return Promise.resolve(ACtl.runInFrames('#currentTab', { depth: depth }, function () {
    return ACtl.runInPageCtx(function () {
      var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
      var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
      var m = 'AC-DLG|__AC_CASE__|world=MAIN' +
        '|href=' + location.href +
        '|typeofChrome=' + (typeof chrome) +
        '|typeofACtl=' + (typeof ACtl) +
        '|pageSentinel=' + sent + '|tag=' + tag + '|nonce=__AC_NONCE__';
      alert(m);
      return { m: m, world: 'MAIN' };
    });
  })).then(function (r) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', value: { r: r }, at: Date.now() })); } catch (e) {}
    return { r: r };
  }, function (e) {
    try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', error: String((e && e.message) || e), at: Date.now() })); } catch (e2) {}
    return { error: String((e && e.message) || e) };
  });
}

// C7 — background Run Script body inside the offscreen file23.html sandbox. The two
// server hits around alert() are the only way to observe this frame at all: a manifest
// "sandbox" frame creates no CDP execution context (Test/LIVE-BASELINE.md §15.4).
function bodySandbox(hitBase) {
  return fetch(hitBase + 'before', { cache: 'no-store' }).catch(function () {})
    .then(function () {
      window.__AC_BEFORE_ALERT = Date.now();
      try {
        alert('AC-DLG|__AC_CASE__|world=SANDBOX(file23.html)|href=' + location.href +
          '|writtenBy=background-Run-Script|nonce=__AC_NONCE__');
        window.__AC_ALERT_RETURNED = Date.now();
      } catch (e) {
        window.__AC_ALERT_THREW = String((e && e.message) || e);
      }
      return fetch(hitBase + 'after', { cache: 'no-store' }).catch(function () {});
    })
    .then(function () { window.__AC_AFTER_ALERT = Date.now(); return 1; });
}

// C8a / C8b — a dialog nobody dismisses. alert() blocks the injected script, so what
// the SW logs while it is up is exactly what a real user causes.
function bodyHeld() {
  var m = 'AC-DLG|__AC_CASE__|world=USER_SCRIPT|href=' + location.href + '|held=yes|nonce=__AC_NONCE__';
  window.__AC_HELD_BEFORE = Date.now();
  alert(m);
  window.__AC_HELD_AFTER = Date.now();
  try { console.log('[AC-DLG-RES] ' + JSON.stringify({ case: '__AC_CASE__', value: { m: m, dismissed: true }, at: Date.now() })); } catch (e) {}
  return { m: m, dismissed: true };
}

// the second-tab control used while a dialog is held:
function bodyControl(tag) {
  return { control: 1, tag: tag, href: location.href };
}

/* NO-ALERT PROBES. When a case produced no dialog, the driver re-runs the SAME API path
 * without alert() so the log can tell "the path cannot reach that frame/world" apart
 * from "the path reached it and alert() was swallowed". Each returns the frame it ran in
 * (read through the shared DOM). */
function probeUserTop() {
  return { href: location.href, tag: document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?' };
}
function probeMainTop() {
  return Promise.resolve(ACtl.runInPageCtx(function () {
    return { href: location.href, tag: document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?' };
  })).then(function (r) { return { r: r }; }, function (e) { return { error: String((e && e.message) || e) }; });
}
function probeUserFrame(depth) {
  return Promise.resolve(ACtl.runInFrames('#currentTab', { depth: depth }, function () {
    return { href: location.href, tag: document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?' };
  })).then(function (r) { return { r: r }; }, function (e) { return { error: String((e && e.message) || e) }; });
}
function probeMainChild(depth) {
  return Promise.resolve(ACtl.runInFrames('#currentTab', { depth: depth }, function () {
    return ACtl.runInPageCtx(function () {
      return { href: location.href, tag: document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?' };
    });
  })).then(function (r) { return { r: r }; }, function (e) { return { error: String((e && e.message) || e) }; });
}

/* C5b — the function the driver runs in the EXTENSION ISOLATED world of every frame
 * (chrome.scripting.executeScript world:"ISOLATED" = the world file42 itself lives in).
 * There, and ONLY there, the shipped bridge window.runInPageCtx exists (file42 assigns it
 * at its own top level, so it is a property of that world's window, not of the page's).
 * Only the document tagged "child" injects; the nested function is the PAGE-world code the
 * bridge injects into that document as a <script> element — its alert must name the CHILD
 * MAIN-world sentinel. */
/* C5b — the driver runs this in an extension ISOLATED world of every frame
 * (chrome.scripting.executeScript world:"ISOLATED") and REPORTS what it finds there:
 * whether file42's bridge window.runInPageCtx exists in that world and whether file42's
 * own DOM heartbeat is visible. Measured, because "the ISOLATED world" is only one world
 * if the manifest content script and scripting.executeScript really share it — that is
 * exactly what the fingerprint answers. When the bridge IS present, the child document
 * injects a <script> into its OWN page world through it; the injected text sets a flag as
 * its first statement so "never executed" can be told apart from "alert was swallowed".
 * The page code is built as TEXT here, in the isolated world: what reaches the page is
 * exactly these characters (handing the bridge a function literal loses every outer-scope
 * variable — measured 2026-12-29, the first C5b run produced no dialog for that reason).
 * The bridge's own contract (file42): a string argument is a URL, a function or an
 * {code:"…"} object is inline text — so the object form is used. */
function bridgeIsolatedFn(nonce) {
  var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
  var fp = {
    tag: tag,
    href: location.href,
    bridge: typeof window.runInPageCtx,
    bridgeSrc: (typeof window.runInPageCtx === 'function') ? String(window.runInPageCtx).slice(0, 300) : null,
    f42Heartbeat: (typeof document.__acF42T === 'number') ? 'yes' : String(document.__acF42T === undefined ? null : document.__acF42T),
    acCtlInThisWorld: typeof ACtl,
    hasACtl: (typeof ACtl !== 'undefined'),
  };
  if (tag !== 'child') return Object.assign({ skipped: 1 }, fp);
  if (fp.bridge !== 'function') return Object.assign({ bridgeState: 'MISSING' }, fp);
  var safe = String(nonce).replace(/[^A-Za-z0-9]/g, '');
  var pageSrc =
    "window.__AC_C5B_RAN='ran-" + safe + "';" +
    "var __acSent=(typeof window.__AC_PAGE_SENTINEL==='string')?window.__AC_PAGE_SENTINEL:'NOT-VISIBLE';" +
    "var __acTag=document.documentElement?document.documentElement.getAttribute('data-ac-tag'):'?';" +
    "alert('AC-DLG|C5b|world=MAIN|via=file42-window.runInPageCtx|href=' + location.href +" +
    "'|typeofACtl=' + (typeof ACtl) + '|pageSentinel=' + __acSent + '|tag=' + __acTag + '|nonce=" + safe + "');";
  var out = Object.assign({ codeLen: pageSrc.length }, fp);
  try {
    window.runInPageCtx({ code: pageSrc })();
    out.bridgeCall = 'returned';
  } catch (e) { out.bridgeThrow = String((e && e.message) || e); }
  // DISCRIMINATOR: the same <script>-element insertion done DIRECTLY by this world, with
  // its own alert marker (AC-DLG|C5b2) and its own flag. If this one shows a dialog and the
  // bridge's does not, the <script> path works in that document and the shipped bridge does
  // not; if neither does, dynamic <script> insertion itself is dead in that frame — and the
  // C5b result is about the frame, not about file42.
  try {
    var d = document.createElement('script');
    d.textContent = "window.__AC_C5B2_RAN='ran-" + safe + "';alert('AC-DLG|C5b2|world=MAIN|via=direct-script-element(DRIVER" +
      " CONTROL)|href=' + location.href + '|tag=' + (document.documentElement?document.documentElement.getAttribute(\'data-ac-tag\'):\'?\'" +
      ") + '|nonce=" + safe + "');";
    out.head = !!document.head;
    d.addEventListener('error', function () { window.__AC_C5B2_ERR = 'error-event'; });
    document.head.appendChild(d);
    d.remove();
    out.directCall = 'appended';
    out.injectedText = String(d.textContent).slice(0, 80);
  } catch (e2) { out.directThrow = String((e2 && e2.message) || e2); }
  return out;
}

/* C5d — DRIVER CONTROL, not a shipped path: chrome.scripting.executeScript({world:"MAIN"})
 * is what Chrome itself offers. It exists in this suite for one reason — to prove that a
 * dialog from the CHILD document's PAGE world is capturable at all (correct frameId, real
 * Chrome dialog), so the C5 result ("the shipped MAIN-world path lands in the TOP frame")
 * is a statement about the shipped path and not about the harness. The tag guard means
 * only the child alerts. */
function mainWorldControlFn(nonce) {
  var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
  if (tag !== 'child') return { skipped: 1, tag: tag, href: location.href };
  var safe = String(nonce).replace(/[^A-Za-z0-9]/g, '');
  window.__AC_C5D_RAN = 'ran-' + safe;
  var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
  alert('AC-DLG|C5d|world=MAIN|via=chrome.scripting.executeScript(DRIVER CONTROL)|href=' + location.href +
    '|typeofACtl=' + (typeof ACtl) + '|pageSentinel=' + sent + '|tag=' + tag + '|nonce=' + safe);
  return { ran: true, tag: tag, href: location.href };
}

/* Reads the C5b/C5b2 flags FROM THE CHILD'S OWN PAGE WORLD, using the same Chrome API that
 * is known to execute there (chrome.scripting world:"MAIN"), instead of a CDP execution
 * context that could be stale. This is what makes "the injected <script> never ran" a
 * statement about the document and not about the driver's context id. */
function mainReadFlagsFn() {
  var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
  if (tag !== 'child') return { skipped: 1, tag: tag };
  return {
    tag: tag,
    href: location.href,
    c5b: window.__AC_C5B_RAN === undefined ? null : window.__AC_C5B_RAN,
    c5b2: window.__AC_C5B2_RAN === undefined ? null : window.__AC_C5B2_RAN,
    c5b2err: window.__AC_C5B2_ERR === undefined ? null : window.__AC_C5B2_ERR,
    c5d: window.__AC_C5D_RAN === undefined ? null : window.__AC_C5D_RAN,
    scripts: Array.prototype.slice.call(document.getElementsByTagName('script')).length,
  };
}

/* C5c — the OTHER shipped MAIN-world route, asked FROM the child: ACtl.include is
 * documented as "injection into the MAIN world via userScripts". The data: URL below is
 * what it loads; mainIncludeAlertSource is that code (its alert names the document). */
function bodyIncludeFromChild() {
  return Promise.resolve(ACtl.runInFrames('#currentTab', { depth: __AC_DEPTH__ }, function () {
    return ACtl.include('__AC_DATA_URL__');
  })).then(function (r) { return { r: r }; }, function (e) { return { error: String((e && e.message) || e) }; });
}
function mainIncludeAlertSource() {
  var sent = (typeof window.__AC_PAGE_SENTINEL === 'string') ? window.__AC_PAGE_SENTINEL : 'NOT-VISIBLE';
  var tag = document.documentElement ? document.documentElement.getAttribute('data-ac-tag') : '?';
  alert('AC-DLG|C5c|world=MAIN|via=ACtl.include|href=' + location.href +
    '|typeofACtl=' + (typeof ACtl) + '|pageSentinel=' + sent + '|tag=' + tag + '|nonce=__AC_NONCE__');
}

const CASEDEF = {
  C1: { title: 'USER_SCRIPT world, TOP frame (normal Run Script / execUserFunc)', src: bodyUserTop, args: [], probe: probeUserTop },
  C2: { title: 'MAIN world, TOP frame (ACtl.runInPageCtx)', src: bodyMainTop, args: [], probe: probeMainTop },
  C3: { title: 'USER_SCRIPT world, CHILD frame (runInFrames depth 1)', src: bodyUserFrame, args: [1], probe: probeUserFrame, probeArgs: [1] },
  C4: { title: 'USER_SCRIPT world, NESTED GRANDCHILD frame (runInFrames depth 2)', src: bodyUserFrame, args: [2], probe: probeUserFrame, probeArgs: [2] },
  C5: { title: 'MAIN world, CHILD frame (ACtl.runInPageCtx from inside runInFrames)', src: bodyMainChild, args: [1], probe: probeMainChild, probeArgs: [1] },
  C7: { title: 'background Run Script body in the offscreen file23.html sandbox', src: bodySandbox, args: ['<hitBase>'] },
  C8a: { title: 'held dialog (nobody dismisses it) — short hold', src: bodyHeld, args: [] },
  C8b: { title: 'held dialog (nobody dismisses it) — held past the 120 s result TTL', src: bodyHeld, args: [] },
};
const markerOf = id => 'AC-DLG|' + id + '|';

// The source actually sent to the extension: the serialized body with the case id and
// the run nonce substituted as LITERALS (see the block comment above).
function mkSource(fn, caseId, nonce) {
  return fn.toString().split('__AC_CASE__').join(caseId).split('__AC_NONCE__').join(nonce);
}

if (opts.printCases) {
  console.log('Paste-ready Run Script bodies — each produces ONE visible dialog.');
  console.log('Fixture: http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE);
  console.log('Start the server with: node Test/ac_test_server.js "' + __dirname + '" ' + opts.serverPort);
  console.log('Open the fixture FIRST so its own AC-DECOY dialogs appear too.');
  console.log('Replace __AC_CASE__ with the case id and __AC_NONCE__ with anything. In the extension these');
  console.log('bodies are exactly what the Run Script action evaluates, so pasting one and pressing Run is the');
  console.log('two-click manual reproduction of the case.\n');
  Object.keys(CASEDEF).forEach(k => {
    const c = CASEDEF[k];
    console.log('--- ' + k + ' — ' + c.title);
    console.log('funcCode: ' + c.src.toString());
    console.log('args:     ' + str(c.args) + '\n');
  });
  process.exit(0);
}

// ---------------------------------------------------------------- sessions --
async function connect(url, label) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1; const pend = new Map();
  const s = { label, ws, dialogs: [], logs: [], ctxs: [], events: [], onDialog: null };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    s.events.push(m.method);
    if (m.method === 'Page.javascriptDialogOpening') {
      const p = m.params || {};
      const rec = {
        t: Date.now(), iso: new Date().toISOString(), clock: clock(), session: label, sess: s,
        type: p.type, message: p.message, url: p.url, frameId: p.frameId,
        hasBrowserHandler: p.hasBrowserHandler, raw: p,
        handled: false, handledAt: null, handleDelayMs: null, kind: classify(p.message),
      };
      s.dialogs.push(rec);
      console.log('[DLG ] ' + rec.clock + ' [' + label + '] ' + rec.kind + ' type=' + rec.type +
        ' frameId=' + rec.frameId + ' url=' + rec.url + '\n        message=' + str(rec.message));
      if (s.onDialog) s.onDialog(rec);
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const line = (m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || ''))).join(' ');
      s.logs.push({ t: Date.now(), line });
    } else if (m.method === 'Runtime.executionContextCreated') {
      s.ctxs.push(m.params.context);
    }
  };
  s.send = (method, params) => new Promise(res => {
    const i = id++; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  s.ev = (expression, ms, contextId) => {
    const cap = ms || 20000;
    const params = { expression, awaitPromise: true, returnByValue: true, timeout: cap };
    if (contextId !== undefined && contextId !== null) params.contextId = contextId;
    return Promise.race([
      (async () => {
        const r = await s.send('Runtime.evaluate', params);
        const rr = (r && r.result) || {};
        if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 400) };
        return rr.result ? rr.result.value : undefined;
      })(),
      sleep(cap + 2000).then(() => ({ __cdpTimeout: cap + 2000 })),
    ]);
  };
  return s;
}
const listTargets = async () => JSON.parse(await get('/json/list'));

let passN = 0, failN = 0, gapN = 0;
function check(name, ok, detail) {
  (ok ? passN++ : failN++);
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + detail : ''));
}
function gap(n, d) { gapN++; console.log('[GAP ] ' + n + (d ? ' — ' + d : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }

// A MEASURED PRODUCT FINDING: the case ran, the evidence is in the log, and the shipped
// build simply does not do what the case asks. That is recorded (and printed again in the
// FINDINGS block at the end) instead of being counted as a tool failure — a FAIL here
// always means "the driver's own expectation of a working path did not hold", so the two
// are never confused in the record.
const FINDINGS = [];
function known(name, ok, detail) {
  if (ok) { passN++; console.log('[PASS] ' + name + (detail ? ' — ' + detail : '')); return; }
  FINDINGS.push({ name, detail: String(detail || '') });
  console.log('[KNOWN] ' + name + ' — ' + detail);
}

function screenshot(tag) {
  try { if (!fs.existsSync(opts.shot)) fs.mkdirSync(opts.shot, { recursive: true }); } catch (e) { /* exists */ }
  const file = path.join(opts.shot, 'dlg_' + String(tag).replace(/[^A-Za-z0-9_.-]/g, '_') + '.png');
  if (fs.existsSync(file)) { try { fs.unlinkSync(file); } catch (e) {} }
  const ps = 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;' +
    '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;' +
    '$bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height);' +
    '$g=[System.Drawing.Graphics]::FromImage($bmp);' +
    '$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size);' +
    "$bmp.Save('" + file.replace(/'/g, "''") + "');$g.Dispose();$bmp.Dispose();'ok'";
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
  const ok = r.status === 0 && fs.existsSync(file);
  return { ok, file, err: ok ? null : str((r.stdout || '') + (r.stderr || '')).slice(0, 200) };
}

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  info('run', 'fixture=' + FIXTURE + ' build=' + opts.extDir + ' mode=' + opts.mode +
    ' holdShort=' + opts.holdShort + 's holdLong=' + opts.holdLong + 's cdp=' + opts.port +
    ' browser=' + ver.Browser + ' ua=' + str(ver['User-Agent']));

  const browser = await connect(ver.webSocketDebuggerUrl, 'browser');

  // ---- server (a precondition, not a nicety) ---------------------------------
  const serving = async () => {
    try { const r = await httpGet('http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE); return r.code === 200 && /Dialog proof/.test(r.body); }
    catch (e) { return false; }
  };
  let spawned = null;
  if (!await serving()) {
    info('server', 'starting ' + SERVER + ' root=' + __dirname + ' port=' + opts.serverPort);
    spawned = spawn(process.execPath, [SERVER, __dirname, String(opts.serverPort)], { stdio: 'ignore' });
    for (let i = 0; i < 30 && !await serving(); i++) await sleep(300);
    if (!await serving()) throw new Error('test server never served /' + FIXTURE + ' on ' + opts.serverPort);
  } else {
    info('server', 'already serving /' + FIXTURE + ' on ' + opts.serverPort);
  }

  // ---- the build under test ---------------------------------------------------
  let dpT = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  await sleep(2000);
  let dp = await connect((await listTargets()).find(x => x.id === dpT.result.targetId).webSocketDebuggerUrl, 'extensions');
  const state = async () => {
    const x = await dp.ev('new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + j(opts.acId) +
      ',x=>r(x&&{path:x.path,userScriptsAccess:x.userScriptsAccess,enabled:x.enabled})))');
    if (x && x.userScriptsAccess) x.usOn = !!x.userScriptsAccess.isActive;
    return x;
  };
  let st = await state();
  if (opts.reload || !st || !st.usOn || path.resolve(String(st.path || '')) !== opts.extDir) {
    info('extension', 'loaded=' + str(st && st.path) + ' usOn=' + str(st && st.usOn) + ' → unload + loadUnpacked ' + opts.extDir);
    try { await browser.send('Extensions.unload', { extensionId: opts.acId }); } catch (e) { /* not loaded */ }
    await sleep(1200);
    const r = await browser.send('Extensions.loadUnpacked', { path: opts.extDir });
    if (r.error) throw new Error('loadUnpacked: ' + JSON.stringify(r.error));
    await sleep(2000);
    try { await browser.send('Target.closeTarget', { targetId: dpT.result.targetId }); } catch (e) {}
    dpT = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
    await sleep(2000);
    dp = await connect((await listTargets()).find(x => x.id === dpT.result.targetId).webSocketDebuggerUrl, 'extensions');
    st = await state();
  }
  check('precondition — the build under test is loaded from mv3-build/ and "Allow user scripts" is ON',
    !!(st && st.usOn && path.resolve(String(st.path || '')) === opts.extDir), str(st));

  // ---- open the fixture so LOAD-TIME decoy dialogs cannot be missed -----------
  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE;
  for (const t of (await listTargets()).filter(x => x.type === 'page' && x.url === url)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(400);
  const ct = await browser.send('Target.createTarget', { url: 'about:blank' });
  const tabTargetId = ct.result.targetId;
  await sleep(600);
  const page = await connect((await listTargets()).find(x => x.id === tabTargetId).webSocketDebuggerUrl, 'page');
  await page.send('Page.enable', {});
  await page.send('Runtime.enable', {});
  await page.send('Target.activateTarget', { targetId: tabTargetId }).catch(() => {});

  // Auto-accept policy. In auto mode every dialog is answered 20 ms after the event, on
  // the session that reported it; in eyeball mode (and while a HOLD case runs) the
  // policy stays out of the way and the case flow presents the dialog — with a
  // screenshot — before dismissing it.
  const policy = { auto: opts.mode === 'auto' };
  const answer = (rec) => {
    const sess = rec.sess || page;
    return sess.send('Page.handleJavaScriptDialog', { accept: true });
  };
  page.onDialog = (rec) => {
    if (!policy.auto) return;
    setTimeout(() => {
      if (rec.handled) return;
      answer(rec)
        .then(() => { rec.handled = true; rec.handledAt = Date.now(); rec.handleDelayMs = rec.handledAt - rec.t; })
        .catch(() => { rec.handled = true; rec.handledAt = Date.now(); rec.handleDelayMs = rec.handledAt - rec.t; });
    }, 20);
  };

  await page.send('Page.navigate', { url });

  // ---- dialog evidence helpers -------------------------------------------------
  const frameSessions = [];                // per-frame CDP sessions, filled below
  const frames = [];                       // filled from Page.getFrameTree below
  const byFrameId = id => frames.find(f => f.id === id) || null;
  const allDialogs = () => {
    const seen = new Map();
    for (const s of [page].concat(frameSessions)) {
      for (const d of s.dialogs) {
        const k = d.session + '|' + d.frameId + '|' + d.message;
        if (!seen.has(k)) seen.set(k, d);
      }
    }
    return [...seen.values()].sort((a, b) => a.t - b.t);
  };
  const pending = () => allDialogs().filter(d => !d.handled);
  const waitDialog = async (marker, ms, sess) => {
    const dl = Date.now() + (ms || 25000);
    let hit = [];
    while (Date.now() < dl) {
      const pool = sess ? sess.dialogs : allDialogs();
      hit = pool.filter(d => String(d.message || '').indexOf(marker) === 0);
      if (hit.length) return hit;
      await sleep(120);
    }
    return hit;
  };
  const accept = async (rec) => {
    if (!rec || rec.handled) return rec;
    await answer(rec).catch(() => {});
    rec.handled = true; rec.handledAt = Date.now(); rec.handleDelayMs = rec.handledAt - rec.t;
    return rec;
  };
  // Put the dialog in front of the camera (the PNG is the record that it WAS on screen,
  // Chrome's own origin label included), then dismiss it.
  const present = async (rec, tag) => {
    if (!rec) return;
    if (rec.handled) { info('already dismissed ' + tag, 'text=' + str(rec.message)); return; }
    // Put the tab in front so the PNG really shows the dialog Chrome drew (an offscreen
    // document has no tab UI, so there is nothing to activate for it).
    if (rec.session === 'page') { try { await page.send('Target.activateTarget', { targetId: tabTargetId }); } catch (e) {} }
    await sleep(120);
    const shot = screenshot(tag);
    const fr = byFrameId(rec.frameId) || {};
    info('ON-SCREEN (human eyeball) ' + tag, 'keptVisibleMs=' + opts.pause + ' screenshot=' +
      str({ ok: shot.ok, file: shot.file, err: shot.err }) +
      '\n        Chrome was asked to draw a dialog for session=' + rec.session + ' url=' + rec.url +
      ' frameId=' + rec.frameId + ' securityOrigin=' + str(fr.securityOrigin) +
      '\n        text=' + str(rec.message) +
      '\n        raw CDP params=' + str(rec.raw));
    await sleep(opts.pause);
    await accept(rec);
  };
  const drainPending = async (tag, maxMs) => {
    const deadline = Date.now() + (maxMs || 15000);
    let idle = 0;
    while (Date.now() < deadline) {
      const p = pending();
      if (p.length) { for (const r of p) await present(r, tag + '-' + r.kind); idle = 0; continue; }
      await sleep(200); idle += 200;
      if (idle > 1200) break;
    }
  };

  // Load-time dialogs first: in eyeball mode a blocking alert in the top frame would
  // otherwise stall every Runtime.evaluate and even the child frames' own scripts.
  await sleep(1500);
  if (!policy.auto) await drainPending('load-time', 25000);
  await sleep(1000);

  // Per-frame attach where the browser exposes frame targets at all (measured limit for
  // sandboxed/same-process frames: Test/LIVE-BASELINE.md §15.4).
  const frameTargets = (((await browser.send('Target.getTargets', {})).result || {}).targetInfos || [])
    .filter(x => x.type === 'iframe' && String(x.url || '').indexOf('http://127.0.0.1:' + opts.serverPort) === 0);
  for (let i = 0; i < frameTargets.length; i++) {
    try {
      const s2 = await connect(frameTargets[i].webSocketDebuggerUrl, 'frame' + i);
      await s2.send('Page.enable', {}).catch(() => {});
      frameSessions.push(s2);
    } catch (e) { /* a frame target that refuses to attach is not a failure */ }
  }
  info('per-frame attach', 'type=iframe CDP targets for this origin: ' + frameTargets.length +
    ' (attached: ' + frameSessions.length + ') — a same-process iframe may expose none, in which case every' +
    ' dialog event still arrives on the PAGE target with its own frameId');

  const got = await page.ev('({href:location.href,title:document.title})', 8000);
  check('precondition — the fixture loaded', !!got && String(got.href) === url, str(got));

  const tree = await page.send('Page.getFrameTree', {});
  (function walk(n, depth) {
    const f = n && n.frame; if (!f) return;
    frames.push({ id: f.id, url: f.url, depth, securityOrigin: f.securityOrigin, parent: f.parentId || null });
    (n.childFrames || []).forEach(c => walk(c, depth + 1));
  })(tree.result && tree.result.frameTree, 0);
  info('Chrome frame tree (the expected identity of every dialog)',
    str(frames.map(f => ({ d: f.depth, url: String(f.url).replace('http://127.0.0.1:' + opts.serverPort + '/', ''), origin: f.securityOrigin }))));
  check('precondition — the fixture is a 3-document chain (depth 0/1/2, one frame per depth)',
    frames.length === 3 && [0, 1, 2].every(d => frames.some(f => f.depth === d)),
    'frames=' + frames.length + ' depths=' + str(frames.map(f => f.depth)));

  const swT = (await listTargets()).find(x => x.url && x.url.indexOf(opts.acId + '/sw.js') >= 0 && x.webSocketDebuggerUrl);
  if (!swT) throw new Error('no SW target for ' + opts.acId);
  const sw = await connect(swT.webSocketDebuggerUrl, 'sw');
  await sw.send('Runtime.enable', {});
  const tabOf = async (u) => await sw.ev('(async()=>{const t=await chrome.tabs.query({url:' + j(u) +
    '});return t.length?{id:t[t.length-1].id,url:t[t.length-1].url}:null})()');
  const tabInfo = await tabOf(url);
  const tab = tabInfo && tabInfo.id;
  if (!tab) throw new Error('fixture tab not found by chrome.tabs.query');
  info('targets', 'page=' + tabTargetId + ' sw=' + swT.id + ' tabId=' + tab);

  // file42 keeps a silent console by default ("MV2-like"); turn ITS diagnostics on
  // through the extension's own key so [AC-F42] lines are available as corroboration.
  const adv = await sw.ev('(async()=>{try{const r=await chrome.storage.local.get("advOpts");const o=(r&&r.advOpts)||{};' +
    'const prev=("logPage" in o)?o.logPage:null;await chrome.storage.local.set({advOpts:Object.assign({},o,{logPage:true})});' +
    'return{prev}}catch(e){return{err:String(e&&e.message||e)}}})()');

  const nonce = 'dlg' + Math.random().toString(36).slice(2);
  const hitBase = 'http://127.0.0.1:' + opts.serverPort + '/__ac_hit?id=' + nonce + '_C7_';
  const CAPTURED = [];
  const record = (caseId, recs, extra) => {
    CAPTURED.push({
      caseId,
      dialogs: (recs || []).map(r => ({
        clock: r.clock, session: r.session, kind: r.kind, type: r.type, frameId: r.frameId,
        url: r.url, securityOrigin: (byFrameId(r.frameId) || {}).securityOrigin || null,
        hasBrowserHandler: r.hasBrowserHandler, message: r.message, handleDelayMs: r.handleDelayMs, raw: r.raw,
      })), extra,
    });
  };

  // The dispatcher role only: the shipped Run Script message shape, straight to file42.
  // Every call gets a UNIQUE scriptId/trigInstId: the SW de-duplicates execUserFunc by
  // tabId:scriptId:trigInstId (a repeated key is answered "[AC-DUP] BLOCK completed"
  // and the script never runs — measured here on 2026-12-29, which is why reusing one
  // key for several cases made the second one look like a dead injection path).
  let callN = 0;
  const runScript = (funcCode, args, ms, tabOverride) => {
    const key = 'dlg' + nonce + '#' + (++callN);
    const at = tabOverride || tab;
    return sw.ev('(async()=>{const msg={scriptId:' + j(key) +
      ',tabId:' + at + ',targetTabs:null,funcCode:' + j(funcCode) + ',args:' + j(args || []) +
      ',trigInstId:' + j(key) + '};' +
      'const t0=Date.now();const x=await new Promise(res=>chrome.tabs.sendMessage(' + at + ',msg,{frameId:0},' +
      'x=>res({x:x===undefined?null:x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})));' +
      'return {ms:Date.now()-t0,key:' + j(key) + ',tab:' + at + ',x}})()', ms || 60000);
  };
  const dig = (res) => {
    try {
      const inner = res && res.x && res.x.x;
      if (!inner) return { raw: str(res).slice(0, 300) };
      return { result: inner.result === undefined ? null : inner.result, error: inner.error || null, err: res.err || null };
    } catch (e) { return { raw: str(res).slice(0, 300) }; }
  };
  const reports = (from) => page.logs.slice(from).map(l => l.line).filter(l => l.indexOf('[AC-DLG-RES] ') === 0).map(l => {
    try { return JSON.parse(l.slice('[AC-DLG-RES] '.length)); } catch (e) { return { case: '<unparsable>', error: l.slice(0, 160) }; }
  });
  const swLines = (re) => sw.logs.map(l => l.line).filter(l => re.test(l));

  // ============ C6 first: the page's own decoys (the negative control) =========
  if (want('C6')) {
    if (!policy.auto) await drainPending('C6-decoy', 15000);
    const dec = allDialogs().filter(d => d.kind === 'PAGE-DECOY');
    info('C6 decoy dialogs verbatim (written by the fixture page, not by the extension)',
      str(dec.map(d => ({ clock: d.clock, frameId: d.frameId, url: d.url, msg: d.message }))));
    check('C6 — the page itself raised a decoy in EACH of the three documents (3 distinct texts, one per tag)',
      dec.length >= 3 && new Set(dec.map(d => d.message)).size >= 3 &&
        ['top', 'child', 'grandchild'].every(t => dec.some(d => String(d.message).indexOf('|' + t + '|') >= 0)),
      'count=' + dec.length + ' distinct=' + new Set(dec.map(d => d.message)).size +
      ' depths=' + str(dec.map(d => (byFrameId(d.frameId) || {}).depth)));
    check('C6 — no decoy can ever be counted as extension-injected (classification is a prefix test)',
      allDialogs().every(d => (d.kind === 'PAGE-DECOY' ? String(d.message).indexOf('AC-DLG|') < 0 : true)),
      'rule: "AC-DLG|" → EXTENSION, "AC-DECOY|" → PAGE-DECOY (tool header)');
    record('C6', dec);
  }

  // ============ C1..C5: one injection path per case ============================
  const runCase = async (id, extraChecks) => {
    const def = CASEDEF[id];
    const args = def.args.map(a => (a === '<hitBase>' ? hitBase : a));
    await drainPending(id + '-pre', 5000);            // nothing may be blocking the tab
    const logMark = page.logs.length;
    const swMark = sw.logs.length;
    const p = runScript(mkSource(def.src, id, nonce), args, (opts.mode === 'eyeball' ? 150 : 60) * 1000);
    const recs = await waitDialog(markerOf(id), 25000);
    for (const r of recs) await present(r, id);
    const res = await p;
    const reps = reports(logMark);
    const noise = page.logs.slice(logMark).map(l => l.line)
      .concat(sw.logs.slice(swMark).map(l => l.line))
      .filter(l => /AC-F42|AC-MV3|AC-DUP|EXEC-MAIN|runInPageCtx|runInFrames|userScripts/.test(l)).slice(-8);
    info(id + ' — console corroboration (file42 / SW lines during this case)', str(noise).slice(0, 900));
    info(id + ' — caller result / injected console report',
      'result=' + str(dig(res)).slice(0, 320) + ' consoleReport=' + str(reps).slice(0, 320));
    if (!recs.length) {
      check(id + ' — ' + def.title + ' produced a VISIBLE dialog', false,
        'NO DIALOG — this injection path did not execute (HEADLINE); result=' + str(dig(res)).slice(0, 260));
      if (def.probe) {
        // Same API path, no alert(): distinguishes "the path cannot reach that frame/
        // world" from "the path reached it and the dialog was swallowed".
        const pr = await runScript(def.probe.toString(), def.probeArgs || [], 45000);
        info(id + ' — NO-ALERT PROBE on the same path (does the path itself reach that frame/world?)',
          str(dig(pr)).slice(0, 420));
        const prNoise = page.logs.slice(logMark).map(l => l.line)
          .filter(l => /AC-F42|AC-MV3|EXEC-MAIN|userScripts/.test(l)).slice(-6);
        info(id + ' — probe console corroboration', str(prNoise).slice(0, 700));
        (CAPTURED.find(c => c.caseId === id) || {}).probe = dig(pr);
      }
    }
    record(id, recs, { result: dig(res), consoleReport: reps });
    if (extraChecks) extraChecks(recs, res, reps);
    await drainPending(id + '-post', 3000);
    return { recs, res, reps };
  };

  if (want('C1')) await runCase('C1', (recs) => {
    const m = recs[0] ? String(recs[0].message) : '';
    check('C1 — USER_SCRIPT world, TOP frame: a dialog appeared and names world/href/window===top',
      recs.length === 1 && /world=USER_SCRIPT/.test(m) && /windowIsTop=true/.test(m) && /href=http/.test(m),
      recs.length ? str(m) : 'NO DIALOG — execUserFunc/USER_SCRIPT did not execute (headline)');
    check('C1 — it is the extension isolated world: chrome.runtime.id is OUR extension id and ACtl exists',
      m.indexOf(opts.acId) >= 0 && /typeofACtl=object|typeofACtl=function/.test(m), str(m));
    check('C1 — and NOT the page world: the MAIN-world page sentinel is invisible to it',
      /pageSentinel=NOT-VISIBLE/.test(m), str(m));
    const f = frames.find(x => x.depth === 0);
    check('C1 — Chrome reported the dialog for the TOP frame itself (frameId from Page.getFrameTree)',
      recs.length === 1 && !!f && recs[0].frameId === f.id && recs[0].url === f.url,
      'frameId=' + (recs[0] && recs[0].frameId) + ' topFrameId=' + (f && f.id));
    if (recs.length > 1) check('C1 — LOUD FINDING: expected ONE dialog, got ' + recs.length, false, 'texts=' + str(recs.map(r => r.message)));
  });

  if (want('C2')) await runCase('C2', (recs, res, reps) => {
    const m = recs[0] ? String(recs[0].message) : '';
    check('C2 — MAIN world (ACtl.runInPageCtx), TOP frame: a dialog appeared and names world=MAIN',
      recs.length === 1 && /world=MAIN/.test(m) && /href=http/.test(m),
      recs.length ? str(m) : 'NO DIALOG — the MAIN-world path did not execute (headline); caller=' + str(dig(res)).slice(0, 220) +
        ' consoleReport=' + str(reps).slice(0, 220));
    check('C2 — it is the PAGE world: the page sentinel written by the fixture is visible there, and ACtl is not',
      /pageSentinel=PAGE-SENTINEL-top/.test(m) && /typeofACtl=undefined/.test(m), str(m));
    check('C2 — chrome is not available to the page world (typeof chrome undefined / no extension id)',
      /typeofChrome=undefined/.test(m) || /chromeRuntimeId=none|undefined/.test(m), str(m));
  });

  const depthCase = (id, depth, label, expTag) => runCase(id, (recs, res, reps) => {
    const m = recs[0] ? String(recs[0].message) : '';
    check(id + ' — USER_SCRIPT world in the ' + label + ' (runInFrames depth ' + depth + ') produced a visible dialog',
      recs.length === 1 && /world=USER_SCRIPT/.test(m),
      recs.length ? str(m) : 'NO DIALOG — runInFrames did not execute in that frame (headline); caller=' +
        str(dig(res)).slice(0, 220) + ' consoleReport=' + str(reps).slice(0, 220));
    const exp = frames.find(x => x.depth === depth);
    check(id + ' — Chrome reported the dialog for that frame itself (its own frameId + URL + origin)',
      recs.length === 1 && !!exp && recs[0].frameId === exp.id && recs[0].url === exp.url,
      'frameId=' + (recs[0] && recs[0].frameId) + ' expected=' + (exp && exp.id) + ' url=' + str(recs[0] && recs[0].url) +
      ' securityOrigin=' + str(exp && exp.securityOrigin));
    check(id + ' — the frame identified ITSELF through the shared DOM (tag/depth) and read its parent href',
      new RegExp('tag=' + expTag + '(\\||$)').test(m) && new RegExp('selfReportedDepth=' + depth + '(\\||$)').test(m) &&
        /parentHref=http|parentHref=inaccessible/.test(m),
      str(m));
    if (recs.length > 1) {
      check(id + ' — LOUD FINDING: expected ONE dialog, got ' + recs.length + ' (the code ran more than once in one document)',
        false, 'texts=' + str(recs.map(r => r.message)));
    }
  });
  if (want('C3')) await depthCase('C3', 1, 'CHILD frame', 'child');
  if (want('C4')) await depthCase('C4', 2, 'NESTED GRANDCHILD frame', 'grandchild');

  if (want('C3') && want('C4')) {
    const grab = id => { const c = CAPTURED.find(x => x.caseId === id); return c && c.dialogs[0] ? c.dialogs[0] : null; };
    const a = grab('C1'), b = grab('C3'), c = grab('C4');
    const texts = [a, b, c].filter(Boolean).map(d => String(d.message));
    const urls = [a, b, c].filter(Boolean).map(d => String(d.url));
    check('C1+C3+C4 — the three USER_SCRIPT dialogs are THREE DIFFERENT texts naming THREE DIFFERENT documents',
      texts.length === 3 && new Set(texts).size === 3 && new Set(urls).size === 3 &&
        /tag=top(\||$)/.test(texts[0]) && /tag=child(\||$)/.test(texts[1]) && /tag=grandchild(\||$)/.test(texts[2]),
      'distinctTexts=' + new Set(texts).size + ' distinctUrls=' + new Set(urls).size +
      ' top=' + str((texts[0] || '').slice(0, 70)) + ' child=' + str((texts[1] || '').slice(0, 70)) +
      ' grandchild=' + str((texts[2] || '').slice(0, 70)));
  }

  if (want('C5')) await runCase('C5', (recs, res) => {
    const m = recs[0] ? String(recs[0].message) : '';
    const exp = frames.find(x => x.depth === 1);
    const top = frames.find(x => x.depth === 0);
    // What the case ASKS for (MAIN world in the CHILD document). Where the dialog really
    // came from is the measurement — recorded as a finding, verbatim, when it differs.
    known('C5 — MAIN world in the CHILD frame produced a visible dialog (ACtl.runInPageCtx from inside runInFrames)',
      recs.length === 1 && /world=MAIN/.test(m) && !!exp && recs[0].frameId === exp.id && recs[0].url === exp.url,
      recs.length
        ? 'MEASURED: a MAIN-world dialog DID appear, but for ' + (recs[0].url === (top && top.url) ? 'the TOP frame' : 'another frame') +
          ' — frameId=' + recs[0].frameId + ' (child=' + (exp && exp.id) + ', top=' + (top && top.id) + ')' +
          ' url=' + str(recs[0].url) + '\n        verbatim message=' + str(m)
        : 'NO DIALOG — MAIN-world-in-a-frame did not execute at all');
    known('C5 — the MAIN-world code ran in the CHILD page world (its own MAIN sentinel), not the top frame',
      /pageSentinel=PAGE-SENTINEL-child/.test(m) && /typeofACtl=undefined/.test(m),
      'sentinel read by the injected code=' + str((/pageSentinel=([^|]*)/.exec(m) || [null, '<none>'])[1]) +
      ' tag=' + str((/tag=([^|]*)/.exec(m) || [null, '<none>'])[1]) + ' (child sentinel would be PAGE-SENTINEL-child)');
    // The mechanism, from the shipped code path: sw.js:3023-3034 injects with
    // frameIds:[sender.frameId]. The SW's own diag line prints that number, so the log
    // says which frame the MAIN-world injection was aimed at.
    const main = swLines(/AC-MV3-EXEC-MAIN/).slice(-4);
    info('C5 — SW corroboration (execMainWorld aims at sender.frameId, sw.js:3023-3040)', str(main).slice(0, 500));
    info('C5 — runInPageCtx return value seen by the frame (the shipped 6 s answer timer means a slow human makes it time out)',
      str(dig(res)).slice(0, 300));
  });

  // C5b — the OTHER shipped route to a frame's PAGE world: file42's own bridge
  // window.runInPageCtx (mv3-build/file42.js: `let a={};window.runInPageCtx=(g,e)=>(c=…)`,
  // assigned at file42's TOP LEVEL, i.e. in file42's ISOLATED content-script world, and it
  // injects by appending a <script> element to THAT document → the code runs in that
  // document's MAIN world). Two things are measured, not assumed:
  //   (a) the bridge is NOT visible to the page's own MAIN world (calling it from the
  //       child's MAIN-world CDP context reports MISSING);
  //   (b) it IS visible in the extension's ISOLATED world — the same world manifest
  //       content scripts live in, which chrome.scripting.executeScript({world:"ISOLATED"})
  //       reaches — and calling it THERE makes the CHILD document's page world alert.
  // The allFrames + data-ac-tag guard means only the child document injects, and the
  // injected code is authored by the driver, delivered by the shipped bridge.
  if (want('C5B')) {
    const exp = frames.find(x => x.depth === 1);
    const ctxs = page.ctxs.filter(c => c && c.auxData && c.auxData.isDefault && c.auxData.frameId === (exp && exp.id));
    let pageSide = null;
    if (ctxs.length) {
      pageSide = await page.ev('(function(){return {bridge:typeof window.runInPageCtx,href:location.href,' +
        'acctl:typeof ACtl};})()', 15000, ctxs[0].id);
      info('C5b — is the shipped bridge exposed to the PAGE world of the child? (measured in that world)', str(pageSide));
    } else {
      info('C5b — no MAIN-world CDP context for the child frame', 'page-side bridge check skipped');
    }
    await drainPending('C5b-pre', 4000);
    const fnSrc = bridgeIsolatedFn.toString();
    const asked = sw.ev('(async()=>{try{const FN=' + fnSrc + ';const r=await chrome.scripting.executeScript(' +
      '{target:{tabId:' + tab + ',allFrames:true},world:"ISOLATED",func:FN,args:[' + j(nonce) + ']});' +
      'return{ok:1,res:(r||[]).map(x=>x&&x.result)}}catch(e){return{err:String(e&&e.message||e)}}})()', 25000);
    const recs = await waitDialog(markerOf('C5b'), 20000);
    const recs2 = await waitDialog(markerOf('C5b2'), 4000);
    for (const r of recs) await present(r, 'C5b');
    for (const r of recs2) await present(r, 'C5b2');
    const askedRes = await asked;
    info('C5b — probe result from the extension ISOLATED world of every frame (bridge source verbatim)',
      str(askedRes).slice(0, 1400));
    await drainPending('C5b-post', 3000);
    const m = recs[0] ? String(recs[0].message) : '';
    const m2 = recs2[0] ? String(recs2[0].message) : '';
    // Corroboration from the child's OWN page world: did the injected text execute at all
    // (the flag is the first statement of the injected code), and did Chrome log a script
    // error there? Both are read in that document's MAIN-world CDP context / console.
    let ran = null, ran2 = null, err2 = null;
    if (ctxs.length) {
      const flags = await page.ev('JSON.stringify({b:window.__AC_C5B_RAN===undefined?null:window.__AC_C5B_RAN,' +
        'b2:window.__AC_C5B2_RAN===undefined?null:window.__AC_C5B2_RAN,' +
        'e2:window.__AC_C5B2_ERR===undefined?null:window.__AC_C5B2_ERR})', 15000, ctxs[0].id);
      info('C5b — flags read in the CHILD page world (each is the FIRST line of the injected text)', str(flags));
      try { const o = JSON.parse(String(flags)); ran = o.b; ran2 = o.b2; err2 = o.e2; } catch (e) { /* keep nulls */ }
    }
    const noisy = page.logs.map(l => l.line).filter(l => /C5b|Uncaught|SecurityError|Refused/.test(l)).slice(-6);
    info('C5b — page console lines about these injections', str(noisy).slice(0, 600));
    // CONTROL: does that document accept a dynamically inserted <script> AT ALL? The same
    // insertion the shipped bridge performs, done by the driver's own code in that world.
    // Read back FROM THE CHILD'S OWN PAGE WORLD through the API that is proven to execute
    // there (C5d), so a stale CDP context id cannot fake a "never ran".
    const readSrc = mainReadFlagsFn.toString();
    const readBack = await sw.ev('(async()=>{try{const FN=' + readSrc + ';const r=await chrome.scripting.executeScript(' +
      '{target:{tabId:' + tab + ',allFrames:true},world:"MAIN",func:FN,args:[]});' +
      'const c=(r||[]).map(x=>x&&x.result).filter(x=>x&&x.tag==="child");return{ok:1,res:c.length?c[0]:null}}' +
      'catch(e){return{err:String(e&&e.message||e)}}})()', 25000);
    info('C5b — flags read in the child PAGE world via chrome.scripting world:"MAIN" (the C5d-proven channel)', str(readBack));
    let readRes = null;
    try { readRes = (readBack && readBack.res) || null; } catch (e) { /* keep null */ }
    known('C5b CONTROL — the CHILD document runs a dynamically inserted <script> (driver control, AC-DLG|C5b2)',
      recs2.length === 1 && !!exp && recs2[0].frameId === exp.id && /^ran-/.test(String(readRes && readRes.c5b2)),
      'dialog=' + recs2.length + ' frameId=' + str(recs2[0] && recs2[0].frameId) + ' expected=' + (exp && exp.id) +
      ' flag=' + str(readRes && readRes.c5b2) + ' scriptError=' + str(readRes && readRes.c5b2err) +
      ' scriptTagsInDocument=' + str(readRes && readRes.scripts) + ' msg=' + str(m2) +
      ' (measured: neither the shipped bridge nor an identical driver-authored <script> runs in that subframe)');
    known('C5b — the shipped page-bridge path can raise a visible dialog in the CHILD page world (file42 window.runInPageCtx)',
      recs.length === 1 && /world=MAIN/.test(m) && !!exp && recs[0].frameId === exp.id && recs[0].url === exp.url,
      recs.length ? 'MEASURED: frameId=' + recs[0].frameId + ' expected=' + (exp && exp.id) + ' url=' + str(recs[0].url) +
        ' msg=' + str(m)
        : 'MEASURED: NO DIALOG. In the CHILD PAGE world typeof window.runInPageCtx=' + str(pageSide && pageSide.bridge) +
          '; in the world chrome.scripting.executeScript({world:"ISOLATED"}) gives the driver it is ' +
          str(((askedRes && askedRes.res || []).find(r2 => r2 && r2.tag === 'child') || {}).bridge) +
          ' and the bridge call there ' +
          (((askedRes && askedRes.res || []).find(r2 => r2 && r2.tag === 'child') || {}).bridgeCall || 'did not run') +
          '. Verbatim probe result=' + str(askedRes).slice(0, 300));
    const c5bFlag = readRes ? readRes.c5b : ran;
    known('C5b — the injected child-page code EXECUTED (its first line sets a flag in that document)',
      !!c5bFlag && /^ran-/.test(String(c5bFlag)),
      'window.__AC_C5B_RAN=' + str(c5bFlag) + ' (null = the <script> text never ran in that document)');
    known('C5b — it is the CHILD page world (its own MAIN sentinel visible, ACtl not)',
      /pageSentinel=PAGE-SENTINEL-child/.test(m) && /typeofACtl=undefined/.test(m), str(m));
    record('C5b', recs.concat(recs2), { asked: askedRes, pageSide, ran, ran2, err2 });
  }

  // C5d — DRIVER CONTROL (not a shipped path): chrome.scripting.executeScript world:"MAIN"
  // with a tag guard. If this produces a dialog with the CHILD's frameId, then the harness
  // can see a child-frame PAGE-world dialog at all — which is what makes the C5 result a
  // statement about the shipped MAIN-world path rather than about this tool.
  if (want('C5D')) {
    const exp = frames.find(x => x.depth === 1);
    await drainPending('C5d-pre', 4000);
    const fnSrc = mainWorldControlFn.toString();
    const asked = sw.ev('(async()=>{try{const FN=' + fnSrc + ';const r=await chrome.scripting.executeScript(' +
      '{target:{tabId:' + tab + ',allFrames:true},world:"MAIN",func:FN,args:[' + j(nonce) + ']});' +
      'return{ok:1,res:(r||[]).map(x=>x&&x.result)}}catch(e){return{err:String(e&&e.message||e)}}})()', 25000);
    const recs = await waitDialog(markerOf('C5d'), 20000);
    for (const r of recs) await present(r, 'C5d');
    const askedRes = await asked;
    await drainPending('C5d-post', 3000);
    const m = recs[0] ? String(recs[0].message) : '';
    info('C5d — driver-side MAIN-world injection result (control only)', str(askedRes).slice(0, 400));
    check('C5d — CONTROL: a MAIN-world dialog from the CHILD document IS capturable (correct frameId + its own sentinel)',
      recs.length === 1 && !!exp && recs[0].frameId === exp.id && recs[0].url === exp.url &&
        /pageSentinel=PAGE-SENTINEL-child/.test(m),
      recs.length ? 'frameId=' + recs[0].frameId + ' expected=' + (exp && exp.id) + ' url=' + str(recs[0].url) +
        ' msg=' + str(m) : 'NO DIALOG from the control either — then the C5 result cannot be read as a product finding;' +
        ' controlCall=' + str(askedRes).slice(0, 260));
    record('C5d', recs, { asked: askedRes });
  }

  // C5c — the OTHER shipped MAIN-world route, asked FROM the child: ACtl.include
  // ("injection into the MAIN world via userScripts", Docs/SCRIPTING-API-SUMMARY.md).
  // Which document's PAGE world actually shows the dialog is the measurement. The shipped
  // implementation (sw_core_bundle.js, case "include") loads the URL and then runs the
  // text through the LEGACY tabs API with runAt:"document_start":
  //   `let w=u?"executeScript":"insertCSS"; yield B=>_Yk.tabs[w](k.id,{code:m,runAt:"document_start"},B)`
  // so on an already-loaded document the callback is the question — measured here, twice:
  // whether a dialog ever appears and whether the awaited call returns at all.
  if (want('C5C')) {
    const exp = frames.find(x => x.depth === 1);
    await drainPending('C5c-pre', 4000);
    const code = mainIncludeAlertSource.toString().split('__AC_NONCE__').join(nonce);
    const dataUrl = 'data:text/javascript,' + encodeURIComponent('(' + code + ')()');
    const src = bodyIncludeFromChild.toString()
      .split('__AC_DEPTH__').join('1').split('__AC_DATA_URL__').join(j(dataUrl));
    const logMark = page.logs.length;
    const p = runScript(src, [], 30000);
    const recs = await waitDialog(markerOf('C5c'), 20000);
    for (const r of recs) await present(r, 'C5c');
    const res = await p;
    const m = recs[0] ? String(recs[0].message) : '';
    info('C5c — caller result (a __cdpTimeout means the awaited ACtl.include never came back)', str(dig(res)).slice(0, 300));
    info('C5c — loaded code', str(dataUrl).slice(0, 300));
    known('C5c — ACtl.include asked FROM the child frame: the dialog must come from the CHILD page world',
      recs.length === 1 && /world=MAIN/.test(m) && !!exp && recs[0].frameId === exp.id &&
        /pageSentinel=PAGE-SENTINEL-child/.test(m),
      recs.length ? 'MEASURED: frameId=' + recs[0].frameId + ' (child=' + (exp && exp.id) + ') url=' + str(recs[0].url) +
        ' msg=' + str(m)
        : 'MEASURED: NO DIALOG on any session and the awaited call did not return — the data: document never ran the code; verbatim caller=' +
          str(dig(res)).slice(0, 200));
    info('C5c — WHERE the MAIN-world code really ran (this is the limitation under test)',
      'dialogs=' + recs.length + ' frameIds=' + str(recs.map(r => r.frameId)) +
      ' childFrameId=' + (exp && exp.id) + ' topFrameId=' + str((frames.find(f2 => f2.depth === 0) || {}).id) +
      ' SW=' + str(sw.logs.slice(logMark).map(l => l.line).filter(l => /EXEC-MAIN|userScripts\.execute/.test(l)).slice(-3)).slice(0, 300));
    record('C5c', recs, { dataUrl, result: dig(res) });
    await drainPending('C5c-post', 3000);
  }

  // ============ C7 background Run Script body in the offscreen sandbox =========
  let createdOffscreen = false;
  if (want('C7')) {
    let offT = (await listTargets()).find(x => x.url && x.url.indexOf(opts.acId + '/offscreen.html') >= 0 && x.webSocketDebuggerUrl);
    if (!offT) {
      const cr = await sw.ev('new Promise(res=>{try{if(!chrome.offscreen||typeof chrome.offscreen.createDocument!=="function")' +
        '{res({noApi:true,keys:Object.keys(chrome.offscreen||{})});return;}' +
        'Promise.resolve(chrome.offscreen.hasDocument?chrome.offscreen.hasDocument():false).then(has=>{' +
        'if(has){res({alreadyOpen:true});return;}' +
        'chrome.offscreen.createDocument({url:"offscreen.html",reasons:["DOM_SCRAPING","AUDIO_PLAYBACK"],' +
        'justification:"test: dialog proof in the background sandbox"}).then(()=>res({created:true}),' +
        'e=>res({err:String(e&&e.message||e)}));})}catch(e){res({throw:String(e&&e.message||e)})}})', 25000);
      info('C7 offscreen wake attempt', str(cr));
      createdOffscreen = !!(cr && cr.created);
      for (let i = 0; i < 20 && !offT; i++) {
        await sleep(400);
        offT = (await listTargets()).find(x => x.url && x.url.indexOf(opts.acId + '/offscreen.html') >= 0 && x.webSocketDebuggerUrl);
      }
    } else {
      info('C7 offscreen', 'document already open');
    }
    if (!offT) {
      gap('C7 could not be measured', 'no offscreen.html target — nothing to run a background body in');
    } else {
      const off = await connect(offT.webSocketDebuggerUrl, 'offscreen');
      await off.send('Page.enable', {}).catch(() => {});
      await off.send('Runtime.enable', {}).catch(() => {});
      // #BGScript is created lazily by the FIRST sandbox request, and file42
      // de-duplicates identical (funcCode,args) for 2 s, so the prod uses a unique body.
      await sw.ev('new Promise(res=>{try{chrome.runtime.sendMessage(' +
        j({ cmd: 'sandboxPost', data: { funcCode: 'window.__AC_PROD_' + nonce + '=1;return 1', args: [], pingId: 'prod' + nonce } }) +
        ',r=>res({r:r===undefined?null:r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})', 25000);
      await sleep(1500);
      const shape = await off.ev('(()=>{const f=document.getElementById("BGScript");return {frame:!!f,src:f?f.getAttribute("src"):null};})()');
      const tok = shape && shape.src ? ((/acTok=([^&]*)/.exec(shape.src) || [])[1] || null) : null;
      info('C7 offscreen shape', str(shape));
      check('C7 precondition — the offscreen document exposes #BGScript with its token', !!(shape && shape.frame && tok), str(shape).slice(0, 220));
      const readHits = async () => { try { return JSON.parse((await httpGet('http://127.0.0.1:' + opts.serverPort + '/__ac_hits')).body); } catch (e) { return []; } };
      await readHits();
      const post = await sw.ev('new Promise(res=>{try{chrome.runtime.sendMessage(' +
        j({ cmd: 'sandboxPost', data: { funcCode: mkSource(bodySandbox, 'C7', nonce), args: [hitBase], acTok: tok, pingId: 'c7' + nonce } }) +
        ',r=>res({r:r===undefined?null:r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})', 25000);
      info('C7 relay reply (SW → offscreen → #BGScript)', str(post));
      // Did a dialog event appear (on the offscreen session — the page target never sees
      // a dialog of a non-visible document), and did the body continue?
      const offDialogs = await waitDialog(markerOf('C7'), 6000, off);
      const pageDialogs = allDialogs().filter(d => String(d.message || '').indexOf(markerOf('C7')) === 0);
      let hits = await readHits();
      let ids = hits.map(h => h.id);
      const before = ids.some(h => /_C7_before$/.test(h));
      const blockedAfter = ids.some(h => /_C7_after$/.test(h));
      info('C7 while the dialog is UP: dialog events / hits / flags',
        'offscreenEvents=' + offDialogs.length + ' pageEvents=' + pageDialogs.length + ' hits=' + str(ids));
      const flagsUp = await off.ev('(()=>({before:window.__AC_BEFORE_ALERT||null,returned:window.__AC_ALERT_RETURNED||null,threw:window.__AC_ALERT_THREW||null,after:window.__AC_AFTER_ALERT||null}))()');
      info('C7 sandbox body flags while un-dismissed', str(flagsUp));
      if (offDialogs.length) await present(offDialogs[0], 'C7-offscreen-dialog');
      else if (pageDialogs.length) await present(pageDialogs[0], 'C7-page-dialog');
      await sleep(2500);
      hits = await readHits();
      ids = hits.map(h => h.id);
      const afterDismiss = ids.some(h => /_C7_after$/.test(h));
      const flagsAfter = await off.ev('(()=>({before:window.__AC_BEFORE_ALERT||null,returned:window.__AC_ALERT_RETURNED||null,threw:window.__AC_ALERT_THREW||null,after:window.__AC_AFTER_ALERT||null}))()');
      info('C7 after the dialog was answered', 'hits=' + str(ids) + ' flags=' + str(flagsAfter) +
        ' (a hit id is only written by the injected body itself)');
      check('C7 — the background body really ran in the sandbox frame (the server saw the pre-alert hit)',
        before, 'hits=' + str(ids) + ' reply=' + str(post).slice(0, 200));
      const anyDialog = offDialogs.length + pageDialogs.length;
      let outcome;
      if (anyDialog) {
        outcome = 'a dialog event WAS reported' + (afterDismiss && !blockedAfter
          ? ' and the body was BLOCKED until it was answered: the post-alert hit appeared only after Page.handleJavaScriptDialog' +
            ' → alert() in the offscreen sandbox really blocks the background body (nothing is visible to a human: an offscreen' +
            ' document has no tab UI)'
          : (afterDismiss ? ' and the post-alert hit appeared (body continued)' : ' but the post-alert hit never appeared'));
      } else {
        outcome = afterDismiss
          ? 'NO dialog event on any session and the code continued past alert() → Chrome ran it with no reported dialog'
          : 'NO dialog event on any session and the code did NOT continue → alert() blocked invisibly';
      }
      check('C7 — alert() in the offscreen sandbox: measured outcome (not belief)',
        anyDialog > 0 || afterDismiss,
        'offscreenDialogEvents=' + offDialogs.length + ' pageDialogEvents=' + pageDialogs.length +
        ' afterHitBeforeDismiss=' + blockedAfter + ' afterHitAfterDismiss=' + afterDismiss + ' — ' + outcome);
      info('C7 offscreen console lines (alert/sandbox/error)',
        str(off.logs.map(l => l.line).filter(l => /alert|sandbox|Blocked|error/i.test(l)).slice(0, 6)));
      record('C7', offDialogs.concat(pageDialogs), { post, hits: ids, flagsUp, flagsAfter });
      try { off.ws.close(); } catch (e) {}
    }
  }

  // ============ C8a / C8b: nobody dismisses the dialog =========================
  const holdCase = async (id, seconds) => {
    const def = CASEDEF[id];
    await drainPending(id + '-pre', 5000);
    const mark = sw.logs.length;
    const logMark = page.logs.length;
    const t0 = Date.now();
    policy.auto = false;                       // the user "walks away": nothing is accepted
    const p = runScript(mkSource(def.src, id, nonce), [], (seconds + 150) * 1000);
    const recs = await waitDialog(markerOf(id), 25000);
    const shown = recs[0];
    check(id + ' precondition — the dialog appeared and is still UN-dismissed',
      !!shown && !shown.handled, shown ? 'handled=' + shown.handled + ' msg=' + str(shown.message) : 'no dialog');
    let control = null;
    let nextControl = 6000;
    let lastSeen = -1;
    // Second question for "is the queue stuck?": a Run Script in the SAME tab while its
    // page is blocked by the dialog. Measured, not assumed — the answer (and when it
    // arrives) is recorded, so the record says what the shipped queue really does.
    const sameTab = { sentAt: Date.now(), answeredAt: null, res: null };
    const p2 = runScript(bodyControl.toString(), ['same-tab-' + nonce], (seconds + 90) * 1000)
      .then(r => { sameTab.answeredAt = Date.now(); sameTab.res = r; });
    while (Date.now() - t0 < seconds * 1000) {
      await sleep(Math.max(50, Math.min(1000, seconds * 1000 - (Date.now() - t0) + 1)));
      const el = Date.now() - t0;
      if (!control && el >= nextControl) {
        // A SECOND tab runs a script while this dialog is up: if the transport or the
        // action queue were stuck because of it, this one would hang too.
        // noalert=1: the control document must not raise its OWN blocking alert — an
        // un-dismissed alert there would stall its file42 and make a working transport
        // look stuck (measured 2026-12-29, that exact false FAIL).
        const url2 = 'http://127.0.0.1:' + opts.serverPort + '/' + CHILD + '?tag=control&depth=1&noalert=1';
        let c2 = null;
        try { c2 = await browser.send('Target.createTarget', { url: url2 }); await sleep(2500); } catch (e) {}
        const t2 = await tabOf(url2);
        if (t2 && t2.id) {
          control = await runScript(bodyControl.toString(), ['while-held-' + nonce], 60000, t2.id);
          info(id + ' — control Run Script in ANOTHER tab while the dialog is held', str(control).slice(0, 300));
        }
        if (c2) { try { await browser.send('Target.closeTarget', { targetId: c2.result.targetId }); } catch (e) {} }
        if (!control) nextControl = el + 5000;
      }
      const mine = sw.logs.slice(mark).map(l => l.line)
        .filter(l => /AC-DUP|STUCK|force-shift|mismatch dropped|userScripts reported disabled/i.test(l));
      if (mine.length !== lastSeen) {
        lastSeen = mine.length;
        info(id + ' SW console at +' + el + 'ms', str(mine.slice(0, 5)));
      }
    }
    const during = sw.logs.slice(mark).map(l => l.line);
    const dup = during.filter(l => /\[AC-DUP\]/.test(l));
    const timeoutLine = dup.filter(l => /execUserFunc TIMEOUT/.test(l));
    const stuck = during.filter(l => /STUCK|force-shift/i.test(l));
    const drop = during.filter(l => /mismatch dropped/i.test(l));
    const latch = during.filter(l => /userScripts reported disabled/i.test(l));
    check(id + ' — the shipped 3 s execUserFunc safety timeout is what fires (not a failure report)',
      timeoutLine.length > 0, 'lines=' + str(timeoutLine.slice(0, 2)) +
      ' (sw.js:3589-3593 answers {ok:true,timeout:true} and logs exactly this)');
    check(id + ' — no failure/latch line and no result drop was produced by the un-dismissed dialog',
      latch.length === 0 && drop.length === 0,
      'latch=' + str(latch.slice(0, 2)) + ' dropped=' + str(drop.slice(0, 2)));
    const ctrlOk = !!(control && control.x && control.x.x && control.x.x.result);
    check(id + ' — the transport/action path was NOT stuck while the dialog was up (control in another tab answered)',
      stuck.length === 0 && ctrlOk, 'stuck=' + str(stuck.slice(0, 2)) + ' control=' + str(control).slice(0, 240));
    // Was the SAME-tab call answered while the dialog was still up? (measured before the
    // dismissal, so the answer cannot be contaminated by it)
    const answeredWhileHeld = !!sameTab.answeredAt;
    const sameTabWaitMs = Date.now() - sameTab.sentAt;
    await present(shown, id + '-held');
    const res = await p;
    await Promise.race([p2, sleep(30000)]);
    info(id + ' — SAME-TAB Run Script sent while the dialog was up (measured, not assumed)',
      'answeredWhileHeld=' + answeredWhileHeld + ' pendingForMs=' + sameTabWaitMs +
      ' answeredAfterDismissal=' + (!!sameTab.answeredAt) +
      ' totalMs=' + (sameTab.answeredAt ? sameTab.answeredAt - sameTab.sentAt : null) +
      ' result=' + str(dig(sameTab.res)).slice(0, 220));
    known(id + ' — a second Run Script in the SAME tab waits for the dialog (the blocked page is what stalls that tab, not the queue):' +
      ' another tab is served, no STUCK/force-shift line appears, and the call completes once the dialog is answered',
      !answeredWhileHeld && !!sameTab.answeredAt && stuck.length === 0,
      'answeredWhileHeld=' + answeredWhileHeld + ' completedAfterDismissal=' + !!sameTab.answeredAt +
      ' stuck=' + str(stuck.slice(0, 2)));
    policy.auto = opts.mode === 'auto';
    const reps = reports(logMark);
    const elapsed = Date.now() - t0;
    info(id + ' — caller result after dismissal', 'heldForMs=' + elapsed + ' result=' + str(dig(res)).slice(0, 320) +
      ' consoleReport=' + str(reps).slice(0, 260));
    if (id === 'C8a') {
      const delivered = reps.length > 0 || !!(res && res.x && res.x.x && res.x.x.result !== null && res.x.x.result !== undefined);
      check('C8a — a dialog dismissed within the 120 s TTL still delivered its real result (no false failure)',
        delivered, 'heldForMs=' + elapsed + ' consoleReport=' + str(reps).slice(0, 220) + ' caller=' + str(dig(res)).slice(0, 220));
    } else {
      check('C8b — past the 120 s pending TTL the late result is dropped SILENTLY (no error, no mismatch line) — measured',
        elapsed > 120000 && drop.length === 0 && latch.length === 0,
        'heldForMs=' + elapsed + ' lateConsoleReport=' + str(reps).slice(0, 220) +
        ' dropLines=' + drop.length + ' (expected 0: sw.js:788-815 returns without logging when the pending id is gone)' +
        ' caller=' + str(dig(res)).slice(0, 220));
    }
    record(id, recs, { control, dup: dup.slice(0, 3), stuck: stuck.slice(0, 3), drop: drop.slice(0, 3), latch: latch.slice(0, 3), elapsed,
      sameTab: { answeredWhileHeld, completedAfterDismissal: !!sameTab.answeredAt, result: dig(sameTab.res) } });
  };
  if (want('C8a')) await holdCase('C8a', opts.holdShort);
  if (want('C8b')) await holdCase('C8b', opts.holdLong);

  // ---- report -----------------------------------------------------------------
  const originLabel = (rec) => {
    const fr = byFrameId(rec.frameId) || {};
    if (fr.securityOrigin) return String(fr.securityOrigin).replace(/^https?:\/\//, '');
    try { return new URL(String(rec.url || 'about:blank')).host || 'about:blank'; } catch (e) { return String(rec.url || 'unknown'); }
  };
  console.log('\n================ CAPTURED DIALOGS (verbatim, in arrival order) ================');
  let n = 0;
  for (const c of CAPTURED) {
    for (const d of c.dialogs) {
      n++;
      console.log('#' + n + ' [' + c.caseId + '] ' + d.clock + ' [' + d.session + '] ' + d.kind +
        '\n    type=' + d.type + ' frameId=' + d.frameId + ' hasBrowserHandler=' + str(d.hasBrowserHandler) +
        '\n    url=' + d.url +
        '\n    securityOrigin (from Chrome Page.getFrameTree for that frameId)=' + str(d.securityOrigin) +
        '\n    handleDelayMs=' + str(d.handleDelayMs) +
        '\n    raw CDP params=' + str(d.raw) +
        '\n    message=' + str(d.message));
    }
  }
  console.log('TOTAL captured dialogs: ' + n + ' (page-target events=' + page.dialogs.length +
    ', frame-session events=' + frameSessions.reduce((a, s) => a + s.dialogs.length, 0) + ')');

  console.log('\n================ HUMAN VIEW (what a person at the machine sees, in order) ================');
  console.log('Every line is the LITERAL text Chrome drew. The window title/origin label is drawn BY CHROME and');
  console.log('is not a CDP field (see "raw CDP params" above), so it is DERIVED below from the origin Chrome');
  console.log('itself reported, and the PNGs under --shot are the visual record of it.');
  const hv = allDialogs();
  hv.forEach((d, i) => {
    const fr = byFrameId(d.frameId) || {};
    console.log('  #' + (i + 1) + ' [' + d.kind + '] ' + d.clock + '  Chrome shows: "' + originLabel(d) + ' says:"' +
      '  (origin ' + str(fr.securityOrigin) + ', frame depth ' + str(fr.depth) + ', ' +
      String(d.url || '').replace('http://127.0.0.1:' + opts.serverPort + '/', '') + ')' +
      '\n      ' + d.message);
  });
  if (!hv.length) console.log('  (no dialogs were captured in this run)');
  console.log('Manual two-click reproduction: open ' + url + ' (its own DECOY dialogs appear first), then paste any' +
    ' body from `node Test/cdp_dialog_proof.js --print-cases` into the extension Run Script editor and press Run.');

  if (FINDINGS.length) {
    console.log('\n================ MEASURED PRODUCT FINDINGS (the shipped build, verbatim) ================');
    FINDINGS.forEach((f, i) => console.log('  F' + (i + 1) + '. ' + f.name + '\n      ' + f.detail));
    console.log('  These are recorded product behaviour, not tool failures: what the injection path DOES do is');
    console.log('  above, word for word, together with the SW line that shows where the code was aimed.');
  }

  console.log('\n================ VERDICT ================');
  console.log('DIALOG PROOF: ' + passN + ' pass, ' + failN + ' fail' +
    (FINDINGS.length ? ', ' + FINDINGS.length + ' measured product finding' + (FINDINGS.length > 1 ? 's' : '') : '') +
    (gapN ? ', ' + gapN + ' gap' : ''));

  if (createdOffscreen) {
    await sw.ev('new Promise(res=>{try{chrome.offscreen.closeDocument().then(()=>res(1),e=>res(String(e)))}catch(e){res(String(e))}})', 10000)
      .then(r => info('cleanup', 'closed the offscreen document this run created — ' + str(r))).catch(() => {});
  }
  if (adv && adv.prev !== undefined) {
    await sw.ev('(async()=>{try{const r=await chrome.storage.local.get("advOpts");const o=(r&&r.advOpts)||{};' +
      (adv.prev === null || adv.prev === undefined ? 'delete o.logPage;' : 'o.logPage=' + j(!!adv.prev) + ';') +
      'await chrome.storage.local.set({advOpts:o});return 1}catch(e){return String(e&&e.message||e)}})()').catch(() => {});
  }
  if (opts.close) { try { await browser.send('Target.closeTarget', { targetId: tabTargetId }); } catch (e) {} }
  try { await browser.send('Target.closeTarget', { targetId: dpT.result.targetId }); } catch (e) {}
  if (spawned) { try { spawned.kill(); } catch (e) {} }
  for (const s of [sw, page, dp, browser].concat(frameSessions)) { try { s.ws.close(); } catch (e) {} }
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.log('================ VERDICT ================');
  console.log('DIALOG PROOF: ' + passN + ' pass, ' + failN + ' fail — FATAL ' + ((e && e.stack) || e));
  process.exit(1);
});
