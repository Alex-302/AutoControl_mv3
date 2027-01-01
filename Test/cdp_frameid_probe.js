// cdp_frameid_probe.js - MEASURE, on the real browser, which frame a MAIN-world
// injection from a subframe actually lands in, and what `sender` the SW really sees on
// chrome.runtime.onUserScriptMessage. Built for one question (2026-12-29):
//
//   "ACtl.runInPageCtx inside ACtl.runInFrames runs in the TOP frame
//    ([AC-MV3-EXEC-MAIN] res=object frame=0)" — is that PRE-EXISTING or a REGRESSION?
//
// It answers it in two halves, both measured, never inferred:
//  A) the SHIPPED decision path: which frame the MAIN-world code really reaches — proven by
//     a VISIBLE dialog (Page.javascriptDialogOpening) whose frameId is compared against
//     Chrome's own Page.getFrameTree (the same proof as Test/LIVE-BASELINE.md §16).
//  B) the INPUTS to that decision: the full `sender` object (id, url, frameId, tab.id,
//     documentId) logged by an instrumented copy of the build (Test/ac_probe_build.js), for
//     the mainWorld / execResult / api user-script channels and for the frameId that
//     execUserFunc bakes into __acCtx.
//
// Two runs (HEAD build and a pre-change build) are directly comparable: same fixture, same
// injected text, same assertions, same output format.
//
// usage:
//   node Test/cdp_frameid_probe.js --launch --cdp 9224 --ext-dir <dirWithMv3Build> \
//        --profile <newDirUnderTemp> [--chrome <chrome.exe>] [--server-port 18777] [--label HEAD]
//   node Test/cdp_frameid_probe.js --cdp 9224 --ext-dir <dir> [--server-port 18777] [--label HEAD]
//   node Test/cdp_frameid_probe.js --kill --cdp 9224
//
// --order <ids>   runs ONLY the listed cases, in the given order (ids: p0,p1,top,child).
//      WHY this exists and why it is not cosmetic: the product MEMOISES runInPageCtx per tab
//      (the bundle's "runInPageCtx <code>" seen-guard + the F() value dedup), so when `top`
//      runs before `child` the child's request is answered from that cache and NOTHING is
//      injected anywhere. "ACtl.runInPageCtx from a subframe lands in frame 0" is therefore a
//      claim only a `--order child` run in a fresh tab can decide.
//
// --launch spawns Chrome Dev with --remote-debugging-port=<cdp>, a NON-DEFAULT
// --user-data-dir (Chrome 136+ ignores the port otherwise), --load-extension=<ext-dir>,
// then enables "Allow user scripts" with the same call the chrome://extensions UI uses
// (chrome.developerPrivate.updateExtensionConfiguration) and read it back.
// The tool NEVER touches the user's main browser: it only ever talks to the port you give
// it, and --kill closes only the browser listening on that port.
// Exit: 0 when both probes produced a verdict, 1 otherwise. Writes: nothing in the repo.
'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const SERVER = path.join(__dirname, 'ac_test_server.js');
const FIXTURE = 'ac_dialog.html';
const CHILD = 'ac_dialog_child.html';
const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe';

const argv = process.argv.slice(2);
const opts = {
  cdp: '9224', serverPort: '18777', extDir: null, profile: null, chrome: DEFAULT_CHROME,
  launch: false, kill: false, label: 'BUILD', serverOwned: null, order: null,
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--cdp') opts.cdp = argv[++i];
  else if (a === '--ext-dir') opts.extDir = argv[++i];
  else if (a === '--profile') opts.profile = argv[++i];
  else if (a === '--chrome') opts.chrome = argv[++i];
  else if (a === '--server-port') opts.serverPort = argv[++i];
  else if (a === '--label') opts.label = argv[++i];
  else if (a === '--launch') opts.launch = true;
  else if (a === '--kill') opts.kill = true;
  else if (a === '--order') opts.order = argv[++i];
}
if (opts.extDir) opts.extDir = path.resolve(opts.extDir);
const buildDir = opts.extDir ? (fs.existsSync(path.join(opts.extDir, 'mv3-build', 'sw.js')) ? path.join(opts.extDir, 'mv3-build') : opts.extDir) : null;

const get = (p, port) => new Promise((res, rej) => http.get('http://127.0.0.1:' + (port || opts.cdp) + p, r => {
  let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
}).on('error', rej));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const x = JSON.stringify(v); return x === undefined ? String(v) : x; } catch (e) { return '<unstringifiable>'; } };
const j = s => JSON.stringify(s);
const clock = () => new Date().toISOString().slice(11, 23);

async function connect(url, label) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1; const pend = new Map();
  const s = { label, ws, dialogs: [], logs: [], ctxs: [] };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Page.javascriptDialogOpening') {
      const p = m.params || {};
      const rec = { t: Date.now(), clock: clock(), session: label, type: p.type, message: p.message, url: p.url, frameId: p.frameId, raw: p, handled: false };
      s.dialogs.push(rec);
      console.log('[DLG ] ' + rec.clock + ' [' + label + '] frameId=' + rec.frameId + ' url=' + rec.url +
        '\n        message=' + str(rec.message));
    } else if (m.method === 'Runtime.consoleAPICalled') {
      const line = (m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || ''))).join(' ');
      s.logs.push({ t: Date.now(), line });
    } else if (m.method === 'Runtime.executionContextCreated') {
      s.ctxs.push(m.params.context);
    }
  };
  s.send = (method, params) => new Promise(res => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  s.ev = (expression, ms) => {
    const cap = ms || 20000;
    return Promise.race([
      (async () => {
        const r = await s.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap });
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

// ------------------------------------------------------------------ launch ----
async function launch() {
  if (!opts.extDir || !opts.profile) { console.log('LAUNCH FAIL — --ext-dir and --profile are required with --launch'); process.exit(2); }
  if (!fs.existsSync(opts.chrome)) { console.log('LAUNCH FAIL — chrome not found: ' + opts.chrome); process.exit(2); }
  let up = false;
  try { await get('/json/version'); up = true; } catch (e) { /* not up */ }
  if (up) {
    if (!argv.includes('--reuse')) {
      // Measured cost of not doing this: three browsers left over from earlier launches were
      // all still listening on 9224, so "launch" silently attached to the oldest one and the
      // run measured a different profile than the --profile it was given.
      console.log('LAUNCH FAIL — port ' + opts.cdp + ' is already serving CDP. Either pass --reuse to use it,' +
        ' close that instance (node Test/cdp_frameid_probe.js --kill --cdp ' + opts.cdp + '), or pick another --cdp.');
      process.exit(2);
    }
    console.log('[INFO] port ' + opts.cdp + ' already serves CDP — reusing it (no new browser)');
    return null;
  }
  const args = [
    '--remote-debugging-port=' + opts.cdp,
    '--user-data-dir=' + opts.profile,
    // NOTE: no --load-extension here. Measured: in a disposable profile it registers NOTHING
    // (chrome.developerPrivate.getExtensionInfo → null, no sw target, extension pages answer
    // net::ERR_BLOCKED_BY_CLIENT), while CDP Extensions.loadUnpacked installs the same path
    // with state=ENABLED. The extension is therefore installed by discoverExtension() below.
    '--no-first-run', '--no-default-browser-check', '--lang=en-US',
    'about:blank',
  ];
  console.log('[INFO] launching ' + opts.chrome + '\n        ' + args.join(' '));
  const p = spawn(opts.chrome, args, { detached: true, stdio: 'ignore' });
  p.unref();
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    try { await get('/json/version'); up = true; break; } catch (e) { /* keep waiting */ }
  }
  if (!up) { console.log('LAUNCH FAIL — CDP never came up on ' + opts.cdp); process.exit(1); }
  console.log('[INFO] browser up on ' + opts.cdp + ' (pid ' + p.pid + ', profile ' + opts.profile + ')');
  return p;
}
async function killInstance() {
  const ver = JSON.parse(await get('/json/version'));
  const b = await connect(ver.webSocketDebuggerUrl, 'browser');
  await b.send('Browser.close', {}).catch(() => {});
  await sleep(800);
  try { await get('/json/version'); console.log('[INFO] Browser.close sent but the port still answers (pid may need cleanup)'); }
  catch (e) { console.log('PROBE INSTANCE CLOSED (port ' + opts.cdp + ')'); }
  try { b.ws.close(); } catch (e) {}
}

// ------------------------------------------------------- extension discovery ----
async function findExtension() {
  const t = (await listTargets()).find(x => x.type === 'service_worker' && /chrome-extension:\/\//.test(x.url || '') && /sw\.js/.test(x.url || ''));
  if (!t) return null;
  const id = (/chrome-extension:\/\/([a-p]+)\//.exec(t.url) || [])[1];
  return { id, target: t };
}
// Syntax gate for every expression we hand to Runtime.evaluate: a mis-parenthesized string
// shows up as SyntaxError inside the page and is then indistinguishable from "the product
// path is dead". Every expression below is built through expr(), which parses it in Node
// FIRST, so a harness typo can never be read as a product finding.
function expr(src) {
  try { new Function('return (' + src + ')'); }
  catch (e) { throw new Error('harness expression does not parse: ' + e.message + ' :: ' + src.slice(0, 200)); }
  return src;
}

// Extension discovery. --load-extension does register the unpacked dir, but a MV3 service
// worker produces a CDP target only after it has actually started, and an extension whose
// "Allow user scripts" is off never gets far enough to start it. So: ask for the id with
// Extensions.loadUnpacked (idempotent for an already-installed path — it returned the same
// id in the first run and is the only CDP way to name an unpacked dir), verify with
// chrome.developerPrivate.getExtensionInfo that the INSTALLED path really is the build under
// test, then wake the worker by opening one of its own pages.
async function discoverExtension(browser) {
  const ct = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  await sleep(2500);
  const tgt = (await listTargets()).find(x => x.id === ct.result.targetId);
  const dp = await connect(tgt && tgt.webSocketDebuggerUrl, 'extensions');
  let id = null;
  const direct = await findExtension();
  if (direct) { id = direct.id; console.log('[INFO] found a live sw target for ' + id); }
  if (!id) {
    const r = await browser.send('Extensions.loadUnpacked', { path: buildDir });
    id = r && r.result && r.result.id;
    console.log('[INFO] Extensions.loadUnpacked(' + buildDir + ') → ' + str(r).slice(0, 200));
  }
  if (!id) { try { dp.ws.close(); } catch (e) {} return null; }
  // Wait for the item to become real. Measured: right after Extensions.loadUnpacked the
  // worker is ALREADY running (a service_worker target for <id>/sw.js exists) while
  // chrome.developerPrivate still answers null / "No such extension found for call to
  // 'developerPrivate.updateExtensionConfiguration'", and extension pages answer
  // net::ERR_BLOCKED_BY_CLIENT. Seconds later all three are good. Failing fast on the first
  // null is what made a working build look unmeasurable, so this polls and prints the trace.
  let info = null;
  const trace = [];
  for (let i = 0; i < 40; i++) {
    info = await dp.ev(expr(
      'new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + j(id) +
      ',x=>r(x&&{path:x.path,state:x.state,enabled:x.enabled,type:x.type,userScriptsAccess:x.userScriptsAccess})))'));
    const okShape = !!(info && info.path && path.resolve(String(info.path)) === path.resolve(buildDir));
    trace.push({ t: i, info: info === undefined ? '<undefined>' : (info && info.state ? { state: info.state, path: info.path } : info) });
    if (okShape && /ENABLED/i.test(String(info.state))) break;
    await sleep(1000);
  }
  if (trace.length > 6) console.log('[INFO] readiness trace (first 6): ' + str(trace.slice(0, 6)));
  const samePath = !!(info && buildDir && path.resolve(String(info.path || '')) === path.resolve(buildDir));
  console.log('[INFO] installed id=' + id + ' info=' + str(info) + ' pathIsBuildUnderTest=' + samePath);
  if (!samePath) {
    console.log('[WARN] the installed extension is not the directory under test — refusing to measure it');
    try { dp.ws.close(); } catch (e) {} return { id, info, mismatch: true };
  }
  if (info && info.state && !/ENABLED/i.test(String(info.state))) {
    console.log('[WARN] the installed item is state=' + str(info.state) + ' after waiting — Chrome will not run it ' +
      '(its pages answer net::ERR_BLOCKED_BY_CLIENT)');
    try { dp.ws.close(); } catch (e) {} return { id, info, disabled: true };
  }
  let wake = null;
  try { wake = await browser.send('Target.createTarget', { url: 'chrome-extension://' + id + '/main.html' }); } catch (e) { wake = { err: String(e) }; }
  await sleep(2500);
  if (wake && wake.result) { try { await browser.send('Target.closeTarget', { targetId: wake.result.targetId }); } catch (e) {} }
  try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) {}
  try { dp.ws.close(); } catch (e) {}
  for (let i = 0; i < 12; i++) {
    const e = await findExtension();
    if (e) return { id, info };
    await wakeSw(id);
    await sleep(600);
  }
  return { id, info, noTarget: true };
}
async function enableUserScripts(id) {
  const ver = JSON.parse(await get('/json/version'));
  const browser = await connect(ver.webSocketDebuggerUrl, 'browser');
  const ct = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  await sleep(2500);
  const tgt = (await listTargets()).find(x => x.id === ct.result.targetId);
  const dp = await connect(tgt && tgt.webSocketDebuggerUrl, 'extensions');
  const infoExpr = 'new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + j(id) +
    ',x=>r(x&&{path:x.path,enabled:x.enabled,state:x.state,userScriptsAccess:x.userScriptsAccess})))';
  const st0 = await dp.ev(expr(infoExpr));
  console.log('[INFO] extension ' + id + ' info=' + str(st0));
  const trace = { before: st0, attempts: [], after: st0 };
  const usOnOf = (s) => !!(s && s.userScriptsAccess && s.userScriptsAccess.isActive);
  // The call chrome://extensions' own cr-toggle makes (read out of chrome://extensions
  // extensions.js: setItemAllowedUserScripts → updateExtensionConfiguration_) — ONE callback,
  // exactly as the shipped Test/cdp_v7_toggle_test.js does it; the state is then POLLED, not
  // trusted from the callback.
  const tryOnce = async (label) => {
    const call = await dp.ev(expr(
      'new Promise(res=>{try{chrome.developerPrivate.updateExtensionConfiguration({extensionId:' + j(id) +
      ',userScriptsAccess:true},()=>res({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))' +
      '}catch(e){res({throw:String(e&&e.message||e)})}})'));
    let after = null;
    for (let i = 0; i < 40; i++) {
      after = await dp.ev(expr(infoExpr));
      if (usOnOf(after)) break;
      await sleep(250);
    }
    trace.attempts.push({ label, call, after });
    console.log('[INFO] toggle attempt "' + label + '" call=' + str(call) + ' → ' + str(after && after.userScriptsAccess));
    return after;
  };
  let st = st0;
  if (!usOnOf(st)) st = await tryOnce('updateExtensionConfiguration');
  if (!usOnOf(st)) {
    // A brand-new profile has Developer mode OFF, and the per-extension "Allow user scripts"
    // toggle is not settable then. Turn developer mode on through the settings pref (the same
    // pref the chrome://extensions switch writes) and retry.
    const pref = await dp.ev(expr(
      'new Promise(r=>{try{chrome.settingsPrivate.setPref("extensions.ui.developer_mode",true,(),' +
      'r({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){r({throw:String(e&&e.message||e)})}})'));
    console.log('[INFO] settingsPrivate.setPref(developer_mode) → ' + str(pref));
    await sleep(1500);
    st = await tryOnce('after developer_mode');
  }
  trace.after = st;
  try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) {}
  try { dp.ws.close(); } catch (e) {}
  return { ...trace, browser };
}

// Wakes the MV3 service worker and reports what the extension itself can see about it.
// Measured on this build: a chrome-extension:// page must be ALLOWED TO FINISH LOADING before
// Runtime.evaluate sees `chrome` (evaluating right after Target.createAnswer produced
// "Cannot read properties of undefined (reading 'sendMessage')" — the context was not the
// loaded extension document yet). So the page is opened, its URL is awaited, and only then is
// it used. sendMessage/getPlatformInfo are exactly what starts a dormant worker.
const WAKE_PAGES = ['main.html', 'offscreen.html'];
async function wakeSw(id) {
  const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'wake');
  for (const page of WAKE_PAGES) {
    const t = await b.send('Target.createTarget', { url: 'chrome-extension://' + id + '/' + page });
    let tgt = null;
    for (let i = 0; i < 20; i++) {
      tgt = (await listTargets()).find(x => x.id === t.result.targetId);
      if (tgt && String(tgt.url || '').indexOf('chrome-extension://' + id + '/') === 0) break;
      await sleep(300);
    }
    if (!tgt || !tgt.webSocketDebuggerUrl) {
      console.log('[INFO] wake page ' + page + ' never reached the extension origin (' + str(tgt && tgt.url) + ')');
      if (t && t.result) { try { await b.send('Target.closeTarget', { targetId: t.result.targetId }); } catch (e) {} }
      continue;
    }
    const s = await connect(tgt.webSocketDebuggerUrl, 'wakepage');
    const env = await s.ev(expr(
      '(()=>{try{return{href:location.href,hasChrome:typeof chrome,hasRuntime:typeof (chrome&&chrome.runtime),' +
      'hasTabs:typeof (chrome&&chrome.tabs),title:document.title}}catch(e){return{err:String(e&&e.message||e)}}})()'));
    const sent = await s.ev(expr(
      'new Promise(r=>{try{chrome.runtime.sendMessage({__acProbeWake:1},x=>r({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}' +
      'catch(e){r({throw:String(e&&e.message||e)})}})'));
    const ctx = await s.ev(expr(
      'new Promise(r=>{try{if(!chrome.runtime.getContexts)return r({api:"absent"});' +
      'chrome.runtime.getContexts({contextTypes:["SERVICE_WORKER"]},c=>r({api:"present",contexts:(c||[]).map(x=>x.url)}))}' +
      'catch(e){r({throw:String(e&&e.message||e)})}})'));
    const ping = await s.ev(expr(
      'new Promise(r=>{try{chrome.runtime.getPlatformInfo(i=>r({ok:1,os:i&&i.os,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}' +
      'catch(e){r({throw:String(e&&e.message||e)})}})'));
    console.log('[INFO] wake(' + page + ') context=' + str(env) + ' sendMessage=' + str(sent) +
      ' getContexts=' + str(ctx) + ' getPlatformInfo=' + str(ping));
    try { s.ws.close(); } catch (e) {}
    try { await b.send('Target.closeTarget', { targetId: t.result.targetId }); } catch (e) {}
    if (env && env.hasRuntime === 'object') return true;
  }
  try { b.ws.close(); } catch (e) {}
  return false;
}

// Opens one of the extension's OWN pages and returns a live CDP session on it (the caller
// keeps it for the whole run). Unlike the wake helper, this one is not closed afterwards: it
// is the context the driver dispatches Run Script from and reads probe records with.
async function openExtPage(id, page) {
  const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'extui-browser');
  const t = await b.send('Target.createTarget', { url: 'chrome-extension://' + id + '/' + page });
  let tgt = null;
  for (let i = 0; i < 30; i++) {
    tgt = (await listTargets()).find(x => x.id === t.result.targetId);
    if (tgt && String(tgt.url || '').indexOf('chrome-extension://' + id + '/') === 0) break;
    await sleep(300);
  }
  if (!tgt || !tgt.webSocketDebuggerUrl) {
    console.log('[INFO] extension page ' + page + ' never came up (' + str(tgt && tgt.url) + ')');
    try { b.ws.close(); } catch (e) {}
    return null;
  }
  const s = await connect(tgt.webSocketDebuggerUrl, 'extui');
  await s.send('Runtime.enable', {}).catch(() => {});
  const env = await s.ev(expr(
    '(()=>{try{return{href:location.href,hasRuntime:typeof (chrome&&chrome.runtime),hasTabs:typeof (chrome&&chrome.tabs),' +
    'hasStorage:typeof (chrome&&chrome.storage&&chrome.storage.local)}}catch(e){return{err:String(e&&e.message||e)}}})()'));
  console.log('[INFO] extension page context=' + str(env));
  try { b.ws.close(); } catch (e) {}
  return s;
}

// The SW target only exists while the worker is alive, and a reload/kill wipes it. Poll for
// it and WAKE the worker whenever it is missing.
async function findSwTarget(id) {
  for (let i = 0; i < 12; i++) {
    const t = (await listTargets()).find(x => x.url && x.url.indexOf(id + '/sw.js') >= 0 && x.webSocketDebuggerUrl);
    if (t) return t;
    await wakeSw(id);
    await sleep(1200);
  }
  console.log('[INFO] SW target never appeared. Full CDP target list at that moment:');
  try {
    const all = await listTargets();
    all.forEach(x => console.log('        ' + str({ type: x.type, url: String(x.url || '').slice(0, 120), id: x.id, ws: !!x.webSocketDebuggerUrl })));
  } catch (e) { console.log('        (list failed: ' + str(e && e.message || e) + ')'); }
  return null;
}

// ------------------------------------------------------------------ server ----
async function ensureServer() {
  const ok = async () => {
    try { const r = await new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE, x => {
      let d = ''; x.on('data', c => d += c); x.on('end', () => res(x.statusCode === 200 && /Dialog proof/.test(d)));
    }).on('error', rej)); return !!r; } catch (e) { return false; }
  };
  if (await ok()) { console.log('[INFO] server already serving /' + FIXTURE + ' on ' + opts.serverPort); return null; }
  console.log('[INFO] starting ' + SERVER + ' on ' + opts.serverPort);
  const p = spawn(process.execPath, [SERVER, __dirname, String(opts.serverPort)], { stdio: 'ignore', detached: true });
  p.unref();
  for (let i = 0; i < 30 && !(await ok()); i++) await sleep(300);
  if (!(await ok())) { console.log('PROBE FAIL — test server never served /' + FIXTURE); process.exit(1); }
  return p;
}

// --------------------------------------------------------------- the probes ----
// Injected bodies. They run in the TARGET world; every string is self-identifying so the
// dialog text alone says which document drew it (see Test/LIVE-BASELINE.md §16.2).
const MAIN_ALERT = (caseTag) =>
  "(typeof window.__AC_PAGE_SENTINEL==='string'?window.__AC_PAGE_SENTINEL:'NOT-VISIBLE')";
function bodyTopRun(nonce) {
  return 'function(){return Promise.resolve(ACtl.runInPageCtx(function(){' +
    "var s=" + MAIN_ALERT() + ';' +
    "var t=document.documentElement?document.documentElement.getAttribute('data-ac-tag'):'?';" +
    "alert('AC-PROBE|" + nonce + "|MAIN-TOP-PROBE|href='+location.href+'|sentinel='+s+'|tag='+t+'|typeofACtl='+(typeof ACtl));" +
    "return {href:location.href,tag:t,world:'MAIN'};}))}";
}
function bodyPlain(nonce) {
  // Ground truth FIRST: does chrome.userScripts injection run AT ALL in this profile? Every
  // MAIN-world case below is built on top of this path, so if this one does not draw a dialog
  // the answer is "the profile cannot run user scripts", not "runInPageCtx targets frame 0".
  return 'function(){var t=document.documentElement?document.documentElement.getAttribute(\'data-ac-tag\'):\'?\';' +
    "alert('AC-PROBE|" + nonce + "|PLAIN-USER-SCRIPT|href='+location.href+'|tag='+t+'|typeofACtl='+(typeof ACtl)+'|winTop='+(window===top));" +
    "return {href:location.href,tag:t,world:'USER_SCRIPT'};}";
}
function bodyFrames(nonce) {
  // What ACtl.runInFrames itself does: the ACtl API call goes over chrome.runtime
  // .onUserScriptMessage, so this case also makes the [AC-PROBE] api-in log fire once per
  // frame, with the sender Chrome really delivered.
  return 'function(){return Promise.resolve(ACtl.runInFrames("#currentTab",{depth:1},function(){' +
    "var t=document.documentElement?document.documentElement.getAttribute('data-ac-tag'):'?';" +
    "alert('AC-PROBE|" + nonce + "|RUNINFRAMES|href='+location.href+'|tag='+t+'|winTop='+(window===top));" +
    "return {href:location.href,tag:t};}))}";
}
function bodyChildRun(nonce) {
  return 'function(){return Promise.resolve(ACtl.runInFrames("#currentTab",{depth:1},function(){' +
    "return Promise.resolve(ACtl.runInPageCtx(function(){" +
    "var s=" + MAIN_ALERT() + ';' +
    "var t=document.documentElement?document.documentElement.getAttribute('data-ac-tag'):'?';" +
    "alert('AC-PROBE|" + nonce + "|MAIN-CHILD-PROBE|href='+location.href+'|sentinel='+s+'|tag='+t+'|typeofACtl='+(typeof ACtl));" +
    "return {href:location.href,tag:t,world:'MAIN'};}));}))}";
}

(async () => {
  if (argv.includes('--selftest')) {
    // The injected text must be valid JS in the TARGET world: prove it parses here, so a
    // broken body never shows up as "the injection path is dead" in a live run.
    let bad = 0;
    for (const [n, f] of [['bodyPlain', bodyPlain], ['bodyFrames', bodyFrames], ['bodyTopRun', bodyTopRun], ['bodyChildRun', bodyChildRun]]) {
      const src = f('SELFTEST');
      try { new Function('return (' + src + ')')(); console.log('[PASS] ' + n + ' parses, len=' + src.length); }
      catch (e) { bad++; console.log('[FAIL] ' + n + ' does not parse: ' + e.message); }
    }
    process.exit(bad ? 1 : 0);
  }
  if (opts.kill) { await killInstance(); process.exit(0); }
  const spawned = opts.launch ? await launch() : null;
  const ver = JSON.parse(await get('/json/version'));
  console.log('=== FRAME-ID PROBE [' + opts.label + '] ===');
  console.log('[INFO] build dir=' + str(buildDir) + ' cdp=' + opts.cdp +
    ' browser=' + ver.Browser + ' os=' + str(ver['User-Agent']).slice(0, 60));

  const bootBrowser = await connect(ver.webSocketDebuggerUrl, 'browser');
  const ext = await discoverExtension(bootBrowser);
  try { bootBrowser.ws.close(); } catch (e) {}
  if (!ext || !ext.id) { console.log('PROBE FAIL — extension from ' + str(buildDir) + ' not found/started on ' + opts.cdp); process.exit(1); }
  if (ext.mismatch || ext.disabled) {
    console.log('PROBE FAIL — the installed item is not measurable (' + (ext.mismatch ? 'path mismatch' : 'state ' + str(ext.info && ext.info.state)) +
      '); state=' + str(ext.info && ext.info.state) + ' — see Docs/CDP-DEBUGGING.md note in Test/cdp_frameid_probe.js');
    process.exit(1);
  }
  console.log('[INFO] extension id=' + ext.id + ' (from its service_worker target)');
  const tog = await enableUserScripts(ext.id);
  console.log('[INFO] userScripts before=' + str(tog.before && tog.before.userScriptsAccess) +
    ' attempts=' + str((tog.attempts || []).map(a => ({ label: a.label, call: a.call }))) +
    ' after=' + str(tog.after && tog.after.userScriptsAccess));
  const usOn = !!(tog.after && tog.after.userScriptsAccess && tog.after.userScriptsAccess.isActive);
  const pathMatches = !!(tog.after && buildDir && path.resolve(String(tog.after.path || '')) === path.resolve(buildDir));
  console.log((usOn && pathMatches ? '[PASS] ' : '[FAIL] ') + 'precondition — the build under test is loaded and "Allow user scripts" is ON' +
    ' — path=' + str(tog.after && tog.after.path) + ' usOn=' + usOn);
  if (!usOn || !pathMatches) {
    console.log('PROBE FAIL — precondition not met; every case below would be a false negative, so they are not run');
    try { tog.browser.ws.close(); } catch (e) {}
    if (opts.launch) { try { await (await connect(ver.webSocketDebuggerUrl, 'b2')).send('Browser.close', {}); } catch (e) {} }
    process.exit(1);
  }
  if (tog.before && tog.before.userScriptsAccess && !tog.before.userScriptsAccess.isActive) {
    // The toggle was flipped BY THIS RUN. The SW caches "userScripts API unavailable" after
    // the first rejection (__acExecUsFailed in sw.js) — but nothing has executed user scripts
    // yet at this point, so no cache exists to clear. chrome.runtime.reload() was tried here
    // and measured as harmful: after it the item left the usable state and its pages answered
    // net::ERR_BLOCKED_BY_CLIENT again. So: give Chrome a moment, do NOT reload.
    console.log('[INFO] toggle flipped by this run — waiting 3 s for it to take effect (no extension reload)');
    await sleep(3000);
  }

  const server = await ensureServer();
  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE;
  const browser = await connect(ver.webSocketDebuggerUrl, 'browser');
  const ct = await browser.send('Target.createTarget', { url: 'about:blank' });
  await sleep(700);
  const pageTgt = (await listTargets()).find(x => x.id === ct.result.targetId);
  const page = await connect(pageTgt.webSocketDebuggerUrl, 'page');
  await page.send('Page.enable', {});
  await page.send('Runtime.enable', {});
  await page.send('Target.activateTarget', { targetId: ct.result.targetId }).catch(() => {});
  await page.send('Page.navigate', { url });
  await sleep(2500);
  // Answer the fixture's own blocking decoys so nothing stalls.
  const answerAll = async () => {
    for (let i = 0; i < 12; i++) {
      const un = page.dialogs.filter(d => !d.handled);
      if (!un.length) break;
      for (const d of un) { await page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); d.handled = true; }
      await sleep(250);
    }
  };
  await answerAll();

  const tree = await page.send('Page.getFrameTree', {});
  const frames = [];
  (function walk(n, d) {
    const f = n && n.frame; if (!f) return;
    frames.push({ id: f.id, url: f.url, depth: d, securityOrigin: f.securityOrigin });
    (n.childFrames || []).forEach(c => walk(c, d + 1));
  })(tree.result && tree.result.frameTree, 0);
  console.log('[INFO] Chrome frame tree: ' + str(frames.map(f => ({ d: f.depth, url: String(f.url).replace('http://127.0.0.1:' + opts.serverPort + '/', ''), id: f.id }))));

  // ---- the driver's hands: a real extension context ------------------------------------
  // Measured here: an unpacked extension loaded with --load-extension in a fresh profile
  // exposed NO service_worker CDP target at all, so a driver that must attach to the worker
  // cannot even dispatch Run Script. An EXTENSION PAGE is used instead: it is a first-class
  // extension context with the same chrome.tabs/chrome.storage, it wakes the worker, and it
  // can read the [AC-PROBE] records the instrumented build writes to chrome.storage.local.
  // The SW session is still taken when it exists — as a second, independent channel.
  const extUi = await openExtPage(ext.id, 'main.html');
  if (!extUi) { console.log('PROBE FAIL — no extension-page context for ' + ext.id); process.exit(1); }

  const PROBE_PREFIX = '__acProbe.';
  const seenProbe = new Set();
  const clearProbeRecords = async () => {
    const r = await extUi.ev(expr('new Promise(res=>{try{chrome.storage.local.get(null,v=>{const ks=Object.keys(v||{})' +
      '.filter(k=>k.indexOf(' + j(PROBE_PREFIX) + ')===0);ks.length?chrome.storage.local.remove(ks,()=>res({removed:ks.length})):res({removed:0})})}' +
      'catch(e){res({throw:String(e&&e.message||e)})}})'));
    seenProbe.clear();
    console.log('[INFO] probe records cleared: ' + str(r));
    return r;
  };
  const readProbeRecords = async () => {
    const recs = await extUi.ev(expr('new Promise(res=>{try{chrome.storage.local.get(null,v=>{const o=[];Object.keys(v||{})' +
      '.filter(k=>k.indexOf(' + j(PROBE_PREFIX) + ')===0).sort().forEach(k=>o.push(v[k]));res({items:o})})}' +
      'catch(e){res({throw:String(e&&e.message||e)})}})'));
    if (!recs || !Array.isArray(recs.items)) { console.log('[WARN] probe records unreadable: ' + str(recs)); return []; }
    const out = [];
    for (const it of recs.items) {
      const key = (it && it.at ? String(it.at) : '') + '|' + (it && it.tag ? it.tag : '') + '|' + str(it && it.data);
      if (seenProbe.has(key)) continue;
      seenProbe.add(key);
      out.push('[AC-PROBE] ' + (it && it.tag) + ' ' + str(it && it.data));
    }
    return out;
  };

  const swT = await findSwTarget(ext.id); // best effort — may legitimately be null
  const sw = swT ? await connect(swT.webSocketDebuggerUrl, 'sw') : null;
  let swCursor = 0;
  if (sw) {
    await sw.send('Runtime.enable', {});
    const hook = await sw.ev(expr(`(()=>{try{
      if(!self.__acProbeLog){self.__acProbeLog=[];
        const orig={};
        ['warn','log','error'].forEach(k=>{orig[k]=console[k].bind(console);
          console[k]=function(){const a=Array.prototype.slice.call(arguments);
            try{self.__acProbeLog.push(a.map(x=>{try{return typeof x==='string'?x:JSON.stringify(x)}catch(e){return String(x)}}).join(' '))}catch(e){}
            try{orig[k].apply(null,a)}catch(e){}};});
        return {hooked:true};}
      return {hooked:false,already:(self.__acProbeLog||[]).length};}catch(e){return{err:String(e&&e.message||e)}}})()`));
    console.log('[INFO] SW console hook=' + str(hook));
  } else {
    console.log('[INFO] no service_worker CDP target exists for this build in this profile — ' +
      'the [AC-PROBE]/[AC-MV3] record below comes from chrome.storage.local, written by the instrumented build itself');
  }
  const swLogs = [];
  const pumpSwLog = async () => {
    (await readProbeRecords()).forEach(line => swLogs.push({ t: Date.now(), line }));
    if (sw) {
      const r = await sw.ev(expr('({n:(self.__acProbeLog||[]).length,tail:(self.__acProbeLog||[]).slice(' + swCursor + ')})'));
      if (r && Array.isArray(r.tail)) { swCursor = r.n; r.tail.forEach(line => swLogs.push({ t: Date.now(), line: String(line) })); }
    }
  };
  const tabInfo = await extUi.ev(expr('(async()=>{const t=await chrome.tabs.query({url:' + j(url) +
    '});return t.length?{id:t[t.length-1].id,url:t[t.length-1].url}:null})()'));
  if (!tabInfo || !tabInfo.id) { console.log('PROBE FAIL — fixture tab not found'); process.exit(1); }
  const tab = tabInfo.id;

  const nonce = 'fp' + Math.random().toString(36).slice(2);
  let callN = 0;
  const runScript = (funcCode) => {
    const key = 'fp' + nonce + '#' + (++callN);
    const p = extUi.ev(expr('(async()=>{const msg={scriptId:' + j(key) + ',tabId:' + tab + ',targetTabs:null,funcCode:' +
      j(funcCode) + ',args:[],trigInstId:' + j(key) + '};' +
      'const t0=Date.now();const x=await new Promise(res=>chrome.tabs.sendMessage(' + tab + ',msg,{frameId:0},' +
      'x=>res({x:x===undefined?null:x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})));' +
      'return {ms:Date.now()-t0,key:' + j(key) + ',x}})()'), 60000);
    return { key, p };
  };
  const probeLines = async (from) => {
    await pumpSwLog();
    return swLogs.slice(from).map(l => l.line)
      .filter(l => /\[AC-PROBE\]|AC-MV3-EXEC-MAIN|AC-MV3-RIPC|AC-MV3\]/.test(l));
  };

  // Ground truth about the tab itself, measured with chrome.scripting (a channel that cannot
  // fail silently): is file42 present in the tab's isolated world, and is ACtl visible in the
  // user-script world? Without this, "no dialog" is ambiguous between "the injection path is
  // dead" and "the content script was never injected in this profile".
  const sanity = await extUi.ev(expr('new Promise(res=>{try{chrome.scripting.executeScript({target:{tabId:' + tab +
    ',frameIds:[0]},world:"ISOLATED",func:()=>({f42:!!document.__acF42,f42T:document.__acF42T||0,fn:typeof window.FN,' +
    'acCtl:typeof window.ACtl,href:location.href})}).then(r=>res({rows:(r||[]).map(x=>x&&x.result)}),e=>res({err:String(e&&e.message||e)}))}' +
    'catch(e){res({throw:String(e&&e.message||e)})}})'), 30000);
  console.log('[INFO] tab sanity via chrome.scripting (ISOLATED world): ' + str(sanity));
  // Is there ANY listener in that tab? A reply means file42 is alive; a lastError means the
  // content script is not injected, which changes the meaning of every "no dialog" below.
  const ping = await extUi.ev(expr('new Promise(res=>{try{chrome.tabs.sendMessage(' + tab + ',{type:"__acProbePing"},{frameId:0},x=>' +
    'res({x:x===undefined?null:x,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}' +
    'catch(e){res({throw:String(e&&e.message||e)})}})'), 15000);
  console.log('[INFO] tabs.sendMessage probe-ping into the fixture tab: ' + str(ping));
  const results = [];
  const runProbe = async (name, bodyFactory, expectDepth, marker) => {
    await answerAll(); // nothing from a previous case may still be on screen
    // "#currentTab" is resolved by the PRODUCT against the ACTIVE tab, and this driver has an
    // extension page open of its own — measured: with the extension page active,
    // ACtl.runInFrames("#currentTab",{depth:1}) returned [] because "the current tab" was
    // main.html, not the fixture. The fixture is therefore activated before every case.
    await page.send('Target.activateTarget', { targetId: ct.result.targetId }).catch(() => {});
    await sleep(400);
    const mark = swLogs.length;
    const since = Date.now() - 1000;
    const { key, p } = runScript(bodyFactory(nonce));
    // Only dialogs that opened AFTER this case started AND carry this case's own marker:
    // without both filters a dialog left over from the previous case is re-counted (measured).
    const recs = await (async () => {
      const dl = Date.now() + 20000;
      while (Date.now() < dl) {
        const hit = page.dialogs.filter(d => d.t >= since && String(d.message || '').indexOf('AC-PROBE|' + nonce + '|' + marker) === 0);
        if (hit.length) return hit;
        await sleep(120);
      }
      return [];
    })();
    for (const d of recs) {
      await page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      d.handled = true;
    }
    // The alert BLOCKS the user function, so the dispatcher can only answer after the
    // dismissal above; a short grace is enough and a long one just stalls the run.
    let res = null;
    try { res = await Promise.race([p, sleep(25000).then(() => ({ __graceTimeout: 25000 }))]); }
    catch (e) { res = { __evThrow: String(e && e.message || e) }; }
    await sleep(600); // let the SW finish logging this case
    const lines = await probeLines(mark);
    const m = recs[0] ? String(recs[0].message) : '';
    const exp = frames.find(f => f.depth === expectDepth);
    const top = frames.find(f => f.depth === 0);
    const got = recs[0] ? recs[0].frameId : null;
    const verdict = !recs.length ? 'NO DIALOG (no document drew one)'
      : (exp && got === exp.id) ? 'LANDED IN THE EXPECTED FRAME (depth ' + expectDepth + ')'
        : (top && got === top.id) ? 'LANDED IN THE TOP FRAME (depth 0) — NOT the child'
          : 'LANDED IN ANOTHER FRAME: ' + got;
    console.log('\n---- probe ' + name + ' ----');
    console.log('[RESULT] ' + name + ' — ' + verdict);
    console.log('         expected frameId=' + str(exp && exp.id) + ' got=' + str(got) +
      ' (top=' + str(top && top.id) + ') dialogs=' + recs.length);
    console.log('         dialog text=' + str(m));
    console.log('         dispatcher key=' + str(key) + ' caller result=' + str(res).slice(0, 400));
    console.log('         SW lines (verbatim, this case only):');
    lines.forEach(l => console.log('           ' + l.slice(0, 700)));
    if (!lines.length) console.log('           (none — no [AC-PROBE]/[AC-MV3] line in this case)');
    results.push({ name, verdict, expected: exp && exp.id, got, message: m, swLines: lines, result: res, key });
    await answerAll();
    await sleep(400);
  };

  // Case table. The ORDER matters: the product memoises runInPageCtx per tab (the bundle's
  // "runInPageCtx <code>" seen-guard and the F() value dedup), so a case that runs second can
  // be answered from the first one's cached value without any injection at all. That is why a
  // child-frame MAIN-world claim is only meaningful as a --order child run in a fresh tab.
  const CASES = [
    { id: 'p0', name: 'P0 PLAIN user-script alert (does chrome.userScripts injection run at all here)', body: bodyPlain, depth: 0, marker: 'PLAIN-USER-SCRIPT' },
    { id: 'p1', name: 'P1 ACtl.runInFrames depth 1 (per-frame ACtl API + sender)', body: bodyFrames, depth: 1, marker: 'RUNINFRAMES' },
    { id: 'top', name: 'TOP (ACtl.runInPageCtx from the top frame)', body: bodyTopRun, depth: 0, marker: 'MAIN-TOP-PROBE' },
    { id: 'child', name: 'CHILD (ACtl.runInPageCtx inside ACtl.runInFrames depth 1)', body: bodyChildRun, depth: 1, marker: 'MAIN-CHILD-PROBE' },
  ];
  const order = opts.order ? String(opts.order).split(',').map(s => s.trim()).filter(Boolean) : CASES.map(c => c.id);
  for (const id of order) {
    const c = CASES.find(x => x.id === id);
    if (!c) { console.log('PROBE FAIL — unknown --order id "' + id + '" (known: ' + CASES.map(x => x.id).join(',') + ')'); process.exit(2); }
    await runProbe(c.name, c.body, c.depth, c.marker);
  }

  console.log('\n================ SUMMARY [' + opts.label + '] ================');
  results.forEach(r => console.log('  ' + r.name + ' → ' + r.verdict + ' | frameId ' + str(r.got)));
  console.log('  extension id=' + ext.id + ' label=' + opts.label + ' nonce=' + nonce);

  try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) {}
  if (opts.launch) {
    try { await browser.send('Browser.close', {}); } catch (e) {}
  }
  for (const s of [sw, page, browser]) { try { s.ws.close(); } catch (e) {} }
  try { if (spawned) process.kill(-spawned.pid); } catch (e) {}
  try { if (server) process.kill(-server.pid); } catch (e) {}
  const ok = results.length === order.length && results.length > 0 &&
    results.every(r => r.verdict.indexOf('NO DIALOG') < 0);
  console.log(ok ? 'FRAME-ID PROBE OK' : 'FRAME-ID PROBE INCOMPLETE (see [RESULT] lines)');
  process.exit(ok ? 0 : 1);
})().catch(e => { console.log('FRAME-ID PROBE FATAL ' + ((e && e.stack) || e)); process.exit(1); });
