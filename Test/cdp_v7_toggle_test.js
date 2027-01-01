// cdp_v7_toggle_test.js - live test of the case 7 / 7.1 "Allow user scripts" latch: Chrome's EXACT rejection text, the shipped matchers that must accept it, per-context strike keying, and TTL-bounded recovery with no reload.
//
// WHY: an invented matcher wording proves nothing, so the tool captures the REAL
// chrome.userScripts.execute rejection in the service worker (the context that owns the API), then
// EXTRACTS the shipped matchers from the tree under test (sw.js __acUsToggleOffMsg, file42.js
// __acUsToggleOff - no hand copies) and runs them on that captured text. It proves both latches fire
// only after TWO SAME-CONTEXT strikes (the printed fail-fast lines), that a single strike in tab A
// does not fast-fail tab B and an extension-page sender does not poison a tab bucket, and finally
// POLLS the real Run Script path after toggling back ON: the first post-ON call must answer with the
// cached fail-fast and success must arrive within the 60 s TTL, with no tab reload and no SW restart.
// The toggle is flipped with chrome.developerPrivate.updateExtensionConfiguration and read back with
// getExtensionInfo().userScriptsAccess.isActive.
//
// Usage:
//   node Test/cdp_v7_toggle_test.js [cdpPort] [serverPort] [--ext-dir DIR] [--ext-id ID] [--expect fixed|prefix] [--repeats N] [--reload] [--no-restore] [--keep]
// Requires: "Allow user scripts" ON at start (asserted) and Test/ served (ac_test_server.js is spawned when the port is closed). Flips the userScripts toggle and temporarily enables advOpts.logPage (restored after); a build loaded via --ext-dir is restored to the repo build on exit.
// Exit: [PASS]/[FAIL]/[GAP ] per claim plus "V7 TOGGLE: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measured non-reproduction is [GAP ], never a failure. The fatal path still restores the toggle to ON.
'use strict';
/* ============================================================================
 * cdp_v7_toggle_test.js - live test for case 7 ("Allow user scripts" OFF must be
 * latched with an EXPIRING gate, and must RECOVER when the toggle goes back ON
 * with no tab reload and no service-worker restart).
 *
 * What it measures and prints verbatim:
 *   1. Chrome's EXACT rejection text for chrome.userScripts.execute while the
 *      toggle is off, captured in the SERVICE WORKER (the context that owns the
 *      API and whose rejections the V7 matcher consumes). This is the string the
 *      matcher has to accept — invented wording in a pin proves nothing.
 *   2. Whether the shipped matcher accepts that exact string: the shipped code is
 *      EXTRACTED from the tree under test (sw.js __acUsToggleOffMsg, file42.js
 *      __acUsToggleOff — no hand copies since 2026-12-29, whose staleness once
 *      printed a misleading comparison) and applied to the captured text.
 *   3. Whether both latch markers appear while OFF — "[AC-MV3] userScripts
 *      reported disabled twice — execUserFunc fails fast for 60000ms: <string>"
 *      in the SW and "[AC-F42] userScripts toggle confirmed off (2x)" in the page
 *      console — plus the negative controls: a single strike from tab A must not
 *      fast-fail tab B, and an extension-page sender must not poison a tab bucket.
 *   4. The user-visible part: after toggling back ON, do ACtl.* / execUserFunc
 *      work again WITHOUT reloading the tab? --expect=prefix asserts the pre-fix
 *      behaviour (stays dead), --expect=fixed asserts recovery. Recovery is
 *      polled and timed: the V7.1 SW latch intentionally survives the toggle
 *      until its 60 s TTL, so the first post-ON call is expected to answer with
 *      the cached fail-fast and success must arrive after the TTL.
 *
 * Method: attaches to a RUNNING Chrome Dev over CDP (never launches, never kills
 * a process), loads --ext-dir with Extensions.loadUnpacked (and restores the repo
 * build on exit), drives the real Run Script path (chrome.tabs.sendMessage
 * {scriptId,funcCode} → file42 → USER_SCRIPT world) and flips the toggle with
 * chrome.developerPrivate.updateExtensionConfiguration({extensionId,
 * userScriptsAccess}) — the call the chrome://extensions UI itself uses (read out
 * of chrome://extensions/extensions.js via Debugger.getScriptSource); the state is
 * always read back with getExtensionInfo().userScriptsAccess.isActive, so a wrong
 * API shape can never masquerade as a successful toggle. SW and page console
 * output is captured with Runtime.consoleAPICalled and quoted.
 *
 * usage: node Test/cdp_v7_toggle_test.js [cdpPort] [serverPort]
 *            [--ext-dir <path to mv3-build>] [--ext-id ID] [--expect fixed|prefix]
 *            [--repeats N] [--reload] [--no-restore] [--keep]
 * Requires: "Allow user scripts" ON at start (the test asserts it), Test/ served.
 * The run temporarily enables the extension's own "Log page scripts" diagnostic
 * (advOpts.logPage) so the [AC-F42] warn can be captured at all, and restores it.
 * Exit: 0 with 0 FAIL. A measured non-reproduction is reported as [GAP ], never
 * as a failure.
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const REPO_EXT_DIR = path.resolve(ROOT, '..', 'mv3-build');
const SERVER = path.join(ROOT, 'ac_test_server.js');
const POC_PAGE = 'ac_page_probe.html';
const EXT_ID_DEFAULT = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';

const args = process.argv.slice(2);
const opts = {
  port: '9223', serverPort: '18788', extId: EXT_ID_DEFAULT,
  extDir: REPO_EXT_DIR, expect: 'fixed', repeats: 3, reload: false,
  restore: true, keep: false,
};
let pos = 0;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ext-id') opts.extId = args[++i];
  else if (a === '--ext-dir') opts.extDir = path.resolve(args[++i]);
  else if (a === '--expect') opts.expect = args[++i];
  else if (a === '--repeats') opts.repeats = Number(args[++i]);
  else if (a === '--reload') opts.reload = true;
  else if (a === '--no-restore') opts.restore = false;
  else if (a === '--keep') opts.keep = true;
  else if (!a.startsWith('--') && pos < 2) { if (pos++ === 0) opts.port = a; else opts.serverPort = a; }
}
if (!['fixed', 'prefix'].includes(opts.expect)) { console.log('BAD --expect ' + opts.expect); process.exit(2); }
const WANT_DEAD = opts.expect === 'prefix';   // pre-fix: stays dead after the toggle returns

const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.port + p, r => {
  let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
}).on('error', rej));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return '<unstringifiable>'; } };

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1; const pend = new Map(); const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push((m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || ''))).join(' '));
    }
  };
  const send = (method, params) => new Promise(res => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  return {
    ws, send, logs,
    async ev(expression, timeoutMs) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs || 30000 });
      const rr = r.result || {};
      if (rr.exceptionDetails) throw new Error('evaluate EXC ' + str(rr.exceptionDetails.exception || rr.exceptionDetails).slice(0, 300));
      return rr.result ? rr.result.value : undefined;
    },
  };
}

let passN = 0, failN = 0, gapN = 0;
const results = [];
function check(name, ok, detail) {
  (ok ? passN++ : failN++);
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + detail : ''));
  results.push({ name, ok });
}
function gap(name, detail) { gapN++; console.log('[GAP ] ' + name + (detail ? ' — ' + detail : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }

// ---- the shipped V7 matchers: EXTRACTED from the tree under test ------------
// 2026-12-29 (V7.1): hand-maintained verbatim copies lived here and the header
// admitted they printed a misleading comparison once the build changed. The tool
// now pulls the shipped source out of sw.js / file42.js and runs THAT. If the
// shape moves, extraction fails and the run FAILs loudly — a stale fallback copy
// would silently test an older revision, which is worse than no comparison.
function acStripComments(src) {
  let out = '', i = 0, quote = null, line = false, block = false;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (line) { if (c === '\n') line = false; out += c === '\n' ? c : ' '; continue; }
    if (block) { if (c === '*' && n === '/') { block = false; i++; } out += ' '; continue; }
    if (quote) { out += c; if (c === '\\') { out += src[++i] || ''; continue; } if (c === quote) quote = null; continue; }
    if (c === '/' && n === '/') { line = true; out += ' '; continue; }
    if (c === '/' && n === '*') { block = true; out += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c;
  }
  return out;
}
function acBraceBlock(src, markerIdx) {
  const open = src.indexOf('{', markerIdx);
  if (open < 0) return null;
  let depth = 0, i = open, quote = null, line = false, block = false;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (line) { if (c === '\n') line = false; continue; }
    if (block) { if (c === '*' && n === '/') { block = false; i++; } continue; }
    if (quote) { if (c === '\\') { i++; continue; } if (c === quote) quote = null; continue; }
    if (c === '/' && n === '/') { line = true; i++; continue; }
    if (c === '/' && n === '*') { block = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return null;
}
function loadShippedMatchers(dir) {
  const out = { sw: null, f42: null, swErr: null, f42Err: null };
  try {
    const swC = acStripComments(fs.readFileSync(path.join(dir, 'sw.js'), 'utf8'));
    const i = swC.indexOf('function __acUsToggleOffMsg');
    if (i < 0) throw new Error('function __acUsToggleOffMsg not found');
    const body = acBraceBlock(swC, i);
    if (!body) throw new Error('unbalanced braces');
    out.sw = new Function('return (function(m){' + body + '})')();
  } catch (e) { out.swErr = String(e && e.message || e); }
  try {
    const f42C = acStripComments(fs.readFileSync(path.join(dir, 'file42.js'), 'utf8'));
    const key = 'const __acUsToggleOff=';
    const j = f42C.indexOf(key);
    if (j < 0) throw new Error('const __acUsToggleOff= not found');
    const rest = f42C.slice(j + key.length);
    const end = rest.indexOf('};');
    if (end < 0) throw new Error('arrow body never closes');
    out.f42 = new Function('return (' + rest.slice(0, end + 1) + ')')();
  } catch (e) { out.f42Err = String(e && e.message || e); }
  return out;
}
const SHIPPED = loadShippedMatchers(opts.extDir);

// Does the CURRENT tree really contain the V7.1 rules? (Static sanity, printed.)
function matcherPresent() {
  const out = {};
  try {
    const sw = fs.readFileSync(path.join(opts.extDir, 'sw.js'), 'utf8');
    out.sw = sw.includes('__acUsToggleOffMsg') && sw.includes('userScripts reported disabled twice');
    out.swExactLiteral = sw.includes('if (s === "\'userScripts.execute\' is not available in this context.") return true;');
  } catch (e) { out.sw = 'unreadable: ' + e.message; }
  try {
    const f42 = fs.readFileSync(path.join(opts.extDir, 'file42.js'), 'utf8');
    out.f42 = f42.includes('__acUsNoteFail') && f42.includes('__acUsBlocked');
    out.f42ExactLiteral = f42.includes('if(s==="' + "'userScripts.execute' is not available in this context." + '")return!0;');
  } catch (e) { out.f42 = 'unreadable: ' + e.message; }
  out.extraction = { sw: SHIPPED.sw ? 'extracted' : 'FAILED: ' + SHIPPED.swErr, f42: SHIPPED.f42 ? 'extracted' : 'FAILED: ' + SHIPPED.f42Err };
  return out;
}

async function serverUp() {
  return new Promise(res => {
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/' + POC_PAGE, r => { res(r.statusCode === 200); r.resume(); });
    rq.on('error', () => res(false));
  });
}
async function listTargets() { return JSON.parse(await get('/json/list')); }

let loadedByUs = false;
async function dpTarget(browser) {
  const t = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  await sleep(2200);
  const tgt = (await listTargets()).find(x => x.id === t.result.targetId);
  if (!tgt) throw new Error('chrome://extensions target did not appear');
  return await connect(tgt.webSocketDebuggerUrl);
}
async function usState(dp) {
  const x = await dp.ev('new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + JSON.stringify(opts.extId) +
    ',x=>r(x&&{path:x.path,userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,enabled:x.enabled})))');
  if (!x) return x;
  // Only isActive is the switch; isEnabled only says "this build shows the control".
  // Reading the object (or isEnabled) makes every toggle a silent no-op.
  x.usOn = !!(x.userScriptsAccess && x.userScriptsAccess.isActive);
  return x;
}
async function setToggle(dp, want) {
  const before = await usState(dp);
  const wantOn = want === 'on';
  if (!!before.usOn === wantOn) return { changed: false, before, after: before, api: '(already set)' };
  // The call chrome://extensions itself makes for its "Allow user scripts" cr-toggle
  // (found in chrome://extensions/extensions.js: setItemAllowedUserScripts →
  // updateExtensionConfiguration_({extensionId, userScriptsAccess})).
  const expr = 'new Promise(res=>{try{chrome.developerPrivate.updateExtensionConfiguration(' +
    '{extensionId:' + JSON.stringify(opts.extId) + ',userScriptsAccess:' + (wantOn ? 'true' : 'false') +
    '},()=>res({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))' +
    '}catch(e){res({throw:String(e&&e.message||e)})}})';
  let call = null, err = null;
  try { call = await dp.ev(expr); } catch (e) { err = String(e && e.message || e); }
  let after = before;
  for (let i = 0; i < 40; i++) {
    after = await usState(dp);
    if (!!after.usOn === wantOn) break;
    await sleep(250);
  }
  return { changed: true, before, after, call, err,
           api: 'chrome.developerPrivate.updateExtensionConfiguration({extensionId,userScriptsAccess})' };
}

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  info('run', 'build=' + opts.extDir + ' expect=' + opts.expect + ' (recovery ' +
    (WANT_DEAD ? 'expected NOT to work — pre-fix' : 'expected to work') + ') trials=' + opts.repeats +
    ' cdp=' + opts.port + ' browser=' + ver.Browser);
  if (!fs.existsSync(opts.extDir)) throw new Error('no such --ext-dir: ' + opts.extDir);
  const browser = await connect(ver.webSocketDebuggerUrl);

  if (!await serverUp()) {
    info('server', 'starting ' + SERVER + ' on ' + opts.serverPort);
    spawn(process.execPath, [SERVER, ROOT, String(opts.serverPort)], { stdio: 'ignore' });
    for (let i = 0; i < 30 && !await serverUp(); i++) await sleep(300);
    // A probe tab that loads is a PRECONDITION: proceeding against chrome-error
    // pages produced nine meaningless FAILs on 2026-12-29 (the spawn silently
    // died when ac_test_server.js was missing). Fail loudly instead.
    if (!await serverUp()) throw new Error('test server never came up on ' + opts.serverPort + ' — refusing to run against error pages');
  }

  // ---- load the build under test (and remember to give the browser back) -----
  let dp = await dpTarget(browser);
  global.__acV7dp = dp;   // reachable from the fatal path, which must restore the toggle
  const pre = await usState(dp);
  if (!pre || !pre.usOn) throw new Error('"Allow user scripts" must be ON at start, got ' + str(pre));
  const needLoad = opts.reload || !pre.path || path.resolve(pre.path) !== opts.extDir;
  if (needLoad) {
    info('extension', 'loaded path=' + str(pre && pre.path) + ' → unloading and loading ' + opts.extDir);
    try { await browser.send('Extensions.unload', { extensionId: opts.extId }); } catch (e) { /* not loaded */ }
    await sleep(1200);
    const r = await browser.send('Extensions.loadUnpacked', { path: opts.extDir });
    if (r.error) throw new Error('loadUnpacked: ' + JSON.stringify(r.error));
    loadedByUs = true;
    await sleep(1800);
    dp = await dpTarget(browser);
  } else {
    info('extension', opts.extDir + ' already loaded — kept as is (pass --reload to force it)');
  }
  const start = await usState(dp);
  info('state@start', str(start));
  check('precondition — the build under test is loaded and "Allow user scripts" is ON',
    !!(start && start.usOn && path.resolve(String(start.path)) === opts.extDir), str(start));
  const present = matcherPresent();
  info('V7 matchers in this build', str(present));

  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + POC_PAGE;
  for (const t of (await listTargets()).filter(x => x.type === 'page' && x.url === url)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await browser.send('Target.createTarget', { url });
  await sleep(2500);
  const pageT = (await listTargets()).find(x => x.type === 'page' && x.url === url);
  const swT = (await listTargets()).find(x => x.url.includes(opts.extId + '/sw.js'));
  if (!pageT) throw new Error('probe tab did not open');
  if (!swT) throw new Error('no SW target for ' + opts.extId);
  const page = await connect(pageT.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  const pageUrl = await page.ev('location.href', 8000);
  if (String(pageUrl) !== url) {
    try { page.ws.close(); } catch (e) {}
    throw new Error('probe tab did not load the fixture (location=' + str(pageUrl) + ' expected ' + url + ') — server or profile state is broken; not a case 7 finding');
  }
  const sw = await connect(swT.webSocketDebuggerUrl);
  await sw.send('Runtime.enable', {});
  const tabInfo = await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(url) +
    '});return ts.length?{id:ts[ts.length-1].id}:null})()');
  const tab = tabInfo && tabInfo.id;
  if (!tab) throw new Error('could not resolve the probe tab id');
  info('targets', 'page=' + pageT.id + ' sw=' + swT.id + ' tabId=' + tab);

  // A second real tab (tab B) + its own console capture: the V7.1 per-context
  // strike keying must be measured, not assumed — tab B is an independent
  // "tabId:frameId" bucket for the negative controls below.
  const tB = await browser.send('Target.createTarget', { url });
  await sleep(2500);
  const pageBT = (await listTargets()).find(x => x.id === tB.result.targetId);
  if (!pageBT) throw new Error('tab B did not open');
  const pageB = await connect(pageBT.webSocketDebuggerUrl);
  await pageB.send('Runtime.enable', {});
  const pageBUrl = await pageB.ev('location.href', 8000);
  if (String(pageBUrl) !== url) {
    try { pageB.ws.close(); } catch (e) {}
    throw new Error('tab B did not load the fixture (location=' + str(pageBUrl) + ') — not a case 7 finding');
  }
  const tabBInfo = await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(url) +
    '});return{ids:ts.map(t=>t.id)}})()');
  const tabB = tabBInfo && (tabBInfo.ids || []).find(id => id !== tab);
  if (!tabB) throw new Error('could not resolve tab B id');
  info('tab B', 'target=' + pageBT.id + ' tabId=' + tabB);

  // Send a message AS AN EXTENSION PAGE (main.html): sender.tab is absent there,
  // which is exactly the context whose ability (in)ability to reach the strike
  // map the negative control measures.
  async function extSend(msg) {
    const t = await browser.send('Target.createTarget', { url: 'chrome-extension://' + opts.extId + '/main.html' });
    await sleep(2500);
    const tgt = (await listTargets()).find(x => x.id === t.result.targetId);
    if (!tgt) throw new Error('extension page did not open');
    const c = await connect(tgt.webSocketDebuggerUrl);
    await c.send('Runtime.enable', {});
    const r = await c.ev('new Promise(res=>{try{chrome.runtime.sendMessage(' + JSON.stringify(msg) +
      ',r=>res({r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})', 15000);
    try { c.ws.close(); } catch (e) {}
    try { await browser.send('Target.closeTarget', { targetId: tgt.id }); } catch (e) {}
    return r;
  }

  // The REAL Run Script path: SW → tabs.sendMessage {scriptId,funcCode} → file42.
  // Parameterised by tab (2026-12-29): the V7.1 negative controls need a second,
  // independent sender context (tab B) whose strikes the SW keys separately.
  const runScriptOn = (tabId, body, ms) => {
    const nonce = 'v7' + Math.random().toString(36).slice(2);
    const funcCode = 'async()=>{/*' + nonce + '*/\n' + body + '\n}';
    return sw.ev(`(async()=>{const msg={scriptId:'v7-${nonce}',tabId:${tabId},targetTabs:null,
      funcCode:${JSON.stringify(funcCode)},args:[],trigInstId:'v7-${nonce}'};
      return await new Promise(res=>chrome.tabs.sendMessage(${tabId},msg,{frameId:0},
        x=>res({x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})))})()`, ms || 45000);
  };
  const runScript = (body, ms) => runScriptOn(tab, body, ms);
  const resOf = o => (o && o.x && o.x.result) || null;
  const errOf = o => (o && o.x && o.x.error) || (o && o.err) || null;

  // SW-side probe: chrome.userScripts exists ONLY in the extension contexts, so the
  // real browser wording has to be captured here, not from funcCode (inside the
  // user-script world chrome.userScripts is simply undefined).
  const swProbe = () => sw.ev(`(async()=>{const t0=Date.now();
    try { const r = await chrome.userScripts.execute({target:{tabId:${tab},allFrames:false},js:[{code:'1+1'}]});
          return {ran:true, ms:Date.now()-t0, r}; }
    catch (e) { return {ms:Date.now()-t0, rejected:{name:String(e&&e.name), message:String(e&&e.message),
                 string:String(e), stack:String(e&&e.stack).slice(0,200)}}; } })()`, 30000);

  // file42 blanks console.log/info/warn/debug in its own (isolated) world by
  // default — "MV2-like silent console", console.error stays (measured
  // 2026-12-29: that is why "[AC-F42] userScripts toggle confirmed off (2x)"
  // was never capturable while the page gate that PROVES the latch was. The
  // marker is a console.warn and cannot be spoken unless Options → Advanced
  // Options → "Log page scripts" (chrome.storage.local advOpts.logPage) is on.
  // Enable it through the extension's own storage key for the run, restore after.
  const adv = await sw.ev('(async()=>{try{const r=await chrome.storage.local.get("advOpts");const o=(r&&r.advOpts)||{};' +
    'const prev=("logPage" in o)?o.logPage:null;const n=Object.assign({},o,{logPage:true});' +
    'await chrome.storage.local.set({advOpts:n});return{prev}}catch(e){return{err:String(e&&e.message||e)}}})()');
  const advPrev = adv && adv.prev;
  info('advOpts.logPage', 'enabled for this run (previous=' + str(advPrev) + ' err=' + str(adv && adv.err) +
    ') — the [AC-F42] warn is suppressed by design otherwise');

  const base = await runScript(`const ids=await ACtl.getTabIds('#currentTab');return {ok:true,ids};`);
  info('baseline Run Script (toggle ON)', str(base).slice(0, 200));
  check('baseline — the Run Script path works while the toggle is ON',
    !!(resOf(base) && resOf(base).ok), str(base).slice(0, 200));
  const baseSw = await swProbe();
  check('baseline — chrome.userScripts.execute runs while the toggle is ON',
    !!(baseSw && baseSw.ran), str(baseSw).slice(0, 200));

  // ---- OFF ------------------------------------------------------------------
  const off = await setToggle(dp, 'off');
  info('toggle OFF', 'api=' + str(off.api) + ' call=' + str(off.call) + ' after=' + str(off.after) +
    (off.err ? ' err=' + off.err : ''));
  check('toggle OFF applied (state read back from getExtensionInfo)',
    !!(off.after && off.after.usOn === false), str(off.after));

  sw.logs.length = 0; page.logs.length = 0; pageB.logs.length = 0;
  // Capture the exact rejection FIRST: every expectation below (including the
  // exact text inside the SW latch marker) is derived from this string, never
  // from the string the matcher hard-codes — a live prefix/suffix/quoting/
  // localisation difference against the hard-coded literal must be visible.
  const cap0 = await swProbe();
  const REAL_TEXT = (cap0 && cap0.rejected && (cap0.rejected.message || cap0.rejected.string)) || null;
  const FF_SW = 'userScripts API unavailable';      // the SW cached fail-fast text
  const FF_PAGE = 'chrome.userScripts unavailable'; // the file42 FN-gate text
  check('OFF: the SW probe rejects with a real browser rejection (captured verbatim)',
    !!REAL_TEXT, str(cap0 && cap0.rejected && cap0.rejected.message));

  // ---- negative control 1: cross-context strikes -----------------------------
  // One Run Script in tab A, one in tab B, both while OFF. The V7.1 key is
  // "tabId:frameId", so neither call may complete the other's streak: each must
  // still receive the REAL rejection, not a cached fail-fast, and no marker may
  // exist yet. With a global counter this is exactly where the second call would
  // latch and the marker would appear.
  const ctlA = await runScript(`return {ctl:'A'};`);
  const ctlB = await runScriptOn(tabB, `return {ctl:'B'};`);
  check('negative control — a single strike in tab A does not fast-fail tab B: both still get the REAL rejection',
    !!REAL_TEXT && errOf(ctlA) === REAL_TEXT && errOf(ctlB) === REAL_TEXT,
    'tabA.err=' + str(errOf(ctlA)) + ' tabB.err=' + str(errOf(ctlB)) + ' real=' + str(REAL_TEXT) +
    ' (fail-fast text would be "' + FF_SW + '…")');
  const earlySw = sw.logs.join('\n');
  check('negative control — two single strikes from two contexts have latched nothing (no marker anywhere)',
    !/userScripts reported disabled twice/.test(earlySw) &&
    !/userScripts toggle confirmed off/.test(page.logs.join('\n')) &&
    !/userScripts toggle confirmed off/.test(pageB.logs.join('\n')),
    'sw=' + str(swLogsFilter(earlySw)));

  // ---- negative control 2: extension-page sender ------------------------------
  // A tabbed extension page DOES have sender.tab, so it does not die on "no tab
  // or code" — the handler fails it on the PROTECTED-PAGE gate (measured
  // 2026-12-29: "This page is protected by Chrome…"), which returns BEFORE
  // execute and BEFORE the strike map. Measured by sw-log diff: the gate line
  // appears, no "execUserFunc rcvd" line and no latch marker appear for it.
  const uniq = 'v7ext' + Math.random().toString(36).slice(2);
  const preExt = sw.logs.length;
  const extCtl = await extSend({ type: 'execUserFunc', code: '1+1', args: [], id: uniq,
    ctx: { scriptId: uniq, trigInstId: uniq, tabId: tab, targetTabs: null }, t: Date.now() });
  const extNew = sw.logs.slice(preExt).join('\n');
  const extErr = (extCtl && extCtl.r && extCtl.r.error) || '';
  check('negative control — an extension-page sender cannot reach userScripts.execute: the SW fails it on the protected-page gate BEFORE execute (no rcvd line, no strike, no latch for it)',
    /This page is protected by Chrome/.test(extErr) &&
    /blocked — protected page/.test(extNew) &&
    !/execUserFunc rcvd/.test(extNew) &&
    !/userScripts reported disabled twice/.test(extNew),
    'reply=' + str(extCtl) + ' sw+=' + str(extNew.split('\n').slice(0, 4)));

  const trials = [];
  for (let i = 1; i <= opts.repeats; i++) {
    const s = await swProbe();
    const o = await runScript(`return {i:${i}, marker:'V7-OFF-TRIAL'};`);
    trials.push({ i, sw: s, run: o, swLogTail: sw.logs.slice(-4) });
    info('trial ' + i + ' (OFF) SW probe', str(s));
    info('trial ' + i + ' (OFF) Run Script', 'result=' + str(resOf(o)) + ' error=' + str(errOf(o)) +
      ' ms=' + str(s && s.ms));
    await sleep(300);
  }
  const captured = trials.map(t => t.sw && t.sw.rejected && t.sw.rejected.message).filter(Boolean);
  info('CHROME REJECTION TEXT (verbatim)', str(captured));
  check('Chrome rejected chrome.userScripts.execute while the toggle was OFF',
    captured.length === opts.repeats, 'captured ' + captured.length + '/' + opts.repeats +
    ' — first=' + str(captured[0]));

  // Does the shipped matcher classify that text as "the toggle is off"? (V7.1:
  // YES is the expectation now — a false verdict means the LIVE string differs
  // from the exact literal the matchers hard-code, which is the finding.)
  const mSw = SHIPPED.sw, m42 = SHIPPED.f42;
  if (!mSw || !m42) {
    check('shipped matchers could be extracted from ' + opts.extDir, false,
      'sw: ' + str(SHIPPED.swErr) + ' file42: ' + str(SHIPPED.f42Err));
  }
  const verdicts = captured.map(s => ({ sw: mSw ? !!mSw(s) : 'matcher-unreadable', f42: m42 ? !!m42(s) : 'matcher-unreadable' }));
  info('shipped matcher verdicts on the REAL browser text', str(verdicts));
  info('matchers agree with the live capture', str(captured.length > 0 && captured.every(s => s === REAL_TEXT)));
  const swLog = sw.logs.join('\n'), pageLog = page.logs.join('\n'), pageBLog = pageB.logs.join('\n');
  const swLatchLine = swLog.split('\n').find(l => l.includes('userScripts reported disabled twice')) || null;
  const f42LineA = pageLog.split('\n').find(l => l.includes('userScripts toggle confirmed off')) || null;
  const f42LineB = pageBLog.split('\n').find(l => l.includes('userScripts toggle confirmed off')) || null;
  info('SW log (filtered)', str(swLogsFilter(swLog)));
  info('page log (filtered)', str(pageLogsFilter(pageLog)));
  info('tab B page log (filtered)', str(pageLogsFilter(pageBLog)));
  function swLogsFilter(s) { return s.split('\n').filter(l => /userScripts|AC-F42|execUserFunc|disabled twice/.test(l)).slice(0, 8); }
  function pageLogsFilter(s) { return s.split('\n').filter(l => /AC-F42|userScripts|Allow user scripts/.test(l)).slice(0, 8); }

  const allMatch = captured.length > 0 && verdicts.every(v => v.sw === true && v.f42 === true);
  check('V7.1 — the shipped matchers accept the REAL captured wording (exact literal, both files)',
    allMatch && !!mSw && !!m42,
    allMatch ? 'both matchers true on ' + captured.length + ' captured samples' :
      'captured=' + str(captured[0]) + ' verdicts=' + str(verdicts[0]) +
      ' — the LIVE string differs from the hard-coded exact literal (prefix/suffix/quoting/localisation); report verbatim, do not touch mv3-build');
  check('the SW latches after two SAME-CONTEXT strikes, printing the exact fail-fast line',
    !!swLatchLine && !!REAL_TEXT &&
    swLatchLine.includes('userScripts reported disabled twice — execUserFunc fails fast for 60000ms: ' + REAL_TEXT),
    'line=' + str(swLatchLine) + ' (expected suffix: "… fails fast for 60000ms: " + captured string)');
  check('file42 confirms the toggle off in the tab that produced the reports (2x)', !!f42LineA, str(f42LineA));
  check('the tab with ONE page-side strike (tab B) is not gated by tab A\'s latch — no [AC-F42] marker there',
    !f42LineB, 'tabB=' + str(f42LineB));
  // Diagnostics for the page-side latch: window.__acUsOk/__acUsBad/__acUsOkAt are
  // written by the content script but live on the window, so the MAIN world can
  // read them. The canary distinguishes "the [AC-F42] warn never fired" from
  // "it fired and the console capture lost it".
  await page.ev('console.warn("AC-CANARY-POST-TRIALS")', 6000);
  const pageUs = await page.ev('JSON.stringify({ok:String(window.__acUsOk),bad:window.__acUsBad||0,at:window.__acUsOkAt||0})', 6000);
  info('tab A page latch state after the OFF trials', str(pageUs));

  const laterErrs = trials.slice(1).map(t => errOf(t.run));
  // Once either latch engages, later calls must receive ONLY cached answers. The
  // page latch (15 s, in front of the SW) means the SW-cached text is NOT what
  // runScript sees at this point — asserting that here would be a test bug; the
  // SW-cached answer gets its own verbatim measurement in the ON phase below.
  check('after the latching trial, later Run Script calls never receive a fresh real rejection — only cached answers',
    laterErrs.length > 0 && laterErrs.every(e => typeof e === 'string' && !String(e).includes(REAL_TEXT || ' ') &&
      (e.includes(FF_SW) || e.includes(FF_PAGE))),
    'errors=' + str(laterErrs) + ' (cached families: SW "' + FF_SW + '…" / page "' + FF_PAGE + '…")');
  const third = trials[trials.length - 1];
  check('the repeat that must fail fast does fail without hanging',
    !!third && !!third.sw && !!third.sw.rejected && third.sw.ms < 3000,
    'ms=' + str(third && third.sw && third.sw.ms) + ' rejected=' + !!(third && third.sw && third.sw.rejected));

  // ---- ON again, no reload, no SW restart -----------------------------------
  const on = await setToggle(dp, 'on');
  info('toggle ON', 'api=' + str(on.api) + ' call=' + str(on.call) + ' after=' + str(on.after) +
    (on.err ? ' err=' + on.err : ''));
  check('toggle ON applied (state read back)', !!(on.after && on.after.usOn === true), str(on.after));
  info('no-reload window', 'between OFF and this call: no chrome.tabs.reload, no Extensions.reload, no SW restart');

  sw.logs.length = 0;
  const gate = await runScript(`return {gate:1};`, 20000);
  const gateErr = errOf(gate);
  const swOkNow = await swProbe();
  check('the SW fail-fast gate is in the execUserFunc path only — chrome.userScripts.execute from the SW is not gated by the latch',
    !!(swOkNow && swOkNow.ran),
    str(swOkNow && (swOkNow.ran ? 'ran' : swOkNow.rejected && swOkNow.rejected.message)));
  if (WANT_DEAD) {
    info('pre-fix run', 'first post-ON call err=' + str(gateErr));
  } else if (swLatchLine) {
    check('the latch survives the toggle: the first post-ON Run Script is a CACHED answer (SW or page gate), never a fresh real rejection',
      typeof gateErr === 'string' && !gateErr.includes(REAL_TEXT || ' ') &&
      (gateErr.includes(FF_SW) || gateErr.includes(FF_PAGE)),
      'first post-ON err=' + str(gateErr) + ' (latch line=' + str(swLatchLine) + ')');
  } else {
    gap('no SW latch line appeared, so the post-ON gate behaviour cannot be attributed to it',
      'first post-ON err=' + str(gateErr) + ' — with the V7.1 matcher the latch is expected to engage; investigate the capture above');
  }

  // Poll the REAL Run Script path (same tab, no reload) until it works. Success
  // must arrive by the TTL boundary; every attempt is recorded verbatim with its
  // elapsed time, error and error FAMILY, so "recovered" is a timed measurement
  // and the livelock (each cached error re-latching the page gate for another
  // __AC_US_LATCH_MS) is visible as an alternating families pattern.
  const tOn = Date.now(); const attempts = []; let rec = null;
  for (let i = 0; i < 36; i++) {
    const a = await runScript(`const ids=await ACtl.getTabIds('#currentTab');return {ok:true,ids};`, 15000);
    const e = errOf(a);
    const fam = !(e || '').trim() ? null
      : String(e).includes(FF_SW) ? 'SW-cache'
      : String(e).includes(FF_PAGE) ? 'page-cache'
      : String(e).includes(REAL_TEXT || '\u0000') ? 'FRESH-real' : 'other:' + String(e).slice(0, 40);
    const at = { i, ms: Date.now() - tOn, err: e || null, family: fam, ok: !!(resOf(a) && resOf(a).ok) };
    attempts.push(at);
    info('recovery attempt', str(at));
    if (at.ok) { rec = at; break; }
    await sleep(2500);
  }
  const backSw = await swProbe();
  if (WANT_DEAD) {
    check('PRE-FIX BASELINE — ACtl.* stays DEAD after the toggle returns (no reload)',
      !rec && attempts.length >= 5, 'recovered=' + !!rec + ' attempts=' + attempts.length +
      ' lastErr=' + str(attempts.length ? attempts[attempts.length - 1].err : null));
  } else {
    check('the SW cached fail-fast answer was MEASURED verbatim at least once during polling (it becomes visible exactly when the page gate is open)',
      attempts.some(a => a.family === 'SW-cache'),
      'families=' + str(attempts.map(a => a.family)));
    check('RECOVERY — the Run Script path and ACtl.* work again with no reload and no SW restart (TTL-bounded)',
      !!rec, 'recoveredAfter=' + (rec ? rec.ms + 'ms' : 'never') + ' attempts=' + attempts.length +
      ' lastErr=' + str(attempts.length ? attempts[attempts.length - 1].err : null));
    check('postcondition — chrome.userScripts.execute works again after recovery',
      !!(backSw && backSw.ran),
      str(backSw && (backSw.ran ? 'ran' : backSw.rejected && backSw.rejected.message)));
    const f42LineA2 = page.logs.join('\n').split('\n').find(l => l.includes('userScripts toggle confirmed off')) || f42LineA;
    if (!swLatchLine || !f42LineA2) gap('recovery cannot be attributed to latch expiry',
      'missing marker(s): sw=' + str(swLatchLine) + ' file42=' + str(f42LineA2) +
      ' (post-polling re-read; window latch state was ' + str(pageUs) + ') — "it works again" is weak evidence unless both latches demonstrably engaged first');
  }

  // ---- hand the browser back -------------------------------------------------
  try {
    await sw.ev('(async()=>{try{const r=await chrome.storage.local.get("advOpts");const o=(r&&r.advOpts)||{};' +
      (advPrev === null || advPrev === undefined ? 'delete o.logPage;' : 'o.logPage=' + JSON.stringify(!!advPrev) + ';') +
      'await chrome.storage.local.set({advOpts:o});return 1}catch(e){return String(e&&e.message||e)}})()');
    info('advOpts.logPage', 'restored to ' + str(advPrev));
  } catch (e) { info('advOpts.logPage', 'restore failed: ' + (e && e.message)); }
  if (loadedByUs && opts.restore) {
    try {
      await browser.send('Extensions.unload', { extensionId: opts.extId });
      await sleep(1000);
      await browser.send('Extensions.loadUnpacked', { path: REPO_EXT_DIR });
      info('extension', 'restored ' + REPO_EXT_DIR);
    } catch (e) { info('extension', 'restore failed: ' + (e && e.message)); }
  }
  try { await dp.ws.close(); } catch (e) {}
  if (!opts.keep) { try { page.ws.close(); } catch (e) {} }
  // tab B was opened by this run — always take it back.
  try { pageB.ws.close(); } catch (e) {}
  try { await browser.send('Target.closeTarget', { targetId: pageBT.id }); } catch (e) {}
  console.log('\n================ V7 VERDICT ================');
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) console.log('measured items that did not reproduce: ' + gapN + ' (see [GAP ] lines)');
  console.log('V7 TOGGLE: ' + passN + ' pass, ' + failN + ' fail');
  browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(async e => {
  console.error('FATAL ' + ((e && e.stack) || e));
  try {
    const dp = global.__acV7dp;
    if (dp) await setToggle(dp, 'on');   // never leave the toggle off for the next run
  } catch (e2) { console.log('[WARN] could not restore the toggle: ' + (e2 && e2.message)); }
  console.log('V7 TOGGLE: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  process.exit(1);
});
