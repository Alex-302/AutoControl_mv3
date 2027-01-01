// cdp_page_probe.js - live page-probe driver for the extension-private channel work
// (cases v1 control, v2, v5, v6 of the 2026-12-28 case notes): loads a
// build, serves Test/ and drives Test/ac_page_probe.html (a plain page whose own
// script posts at the extension) plus the extension SW over CDP, then prints
// `SEC POC: N pass, M fail` (exit 1 on FAIL). See the block comment below for
// the per-case method, --expect=prefix|fixed modes and all options.
//
// Usage:
//   node Test/cdp_page_probe.js                     # current mv3-build/ (default --expect=prefix)
//   node Test/cdp_page_probe.js 9223 --ext-dir <dir> --expect=prefix --trials 5
//   node Test/cdp_page_probe.js --only v2,v6 --expect=fixed
// Requires: Chrome Dev already running with --remote-debugging-port, Node >= 21.
'use strict';
/* ============================================================================
 * cdp_page_probe.js - live page-probe driver for the 2026-12-28/29/31 scripting
 * bridge and hover-probe work (cases v1 control, v2, v5, v6 of the 2026-12-28
 * case notes).
 *
 * WHAT IT DOES (one command, one verdict)
 *   1. makes the extension under test unambiguous: if the build already loaded
 *      under the AutoControl id is not `--ext-dir`, it is unloaded and
 *      `--ext-dir` is loaded with CDP `Extensions.loadUnpacked` (restored on
 *      exit unless --no-restore); "Allow user scripts" + "Allow access to file
 *      URLs" are switched on via `chrome.developerPrivate
 *      .updateExtensionConfiguration` (Chrome 162 accepts the keys
 *      `userScriptsAccess` / `fileAccess` - read out of
 *      chrome://extensions/extensions.js, NOT `userScriptsEnabled`);
 *   2. starts the approved-temp test server (`ac_test_server.js`) rooted at
 *      this `Test/` folder and opens `Test/ac_page_probe.html` - a PLAIN page whose
 *      own script posts at the extension (no chrome.* anywhere in it);
 *   3. drives the page and the extension service worker over CDP, runs the
 *      checks below and prints `SEC POC: N pass, M fail` (exit 1 on FAIL).
 *
 * MODES - the same tool documents BOTH sides of the change:
 *   --expect=prefix  (default) the page-side interference is expected to WORK,
 *                    i.e. this is the pre-fix evidence run;
 *   --expect=fixed   it is expected to be CLOSED (re-run after the fix lands;
 *                    the controls must still pass).
 *
 * CHECKS  (the v1/v2/v5/v6 ids are the case labels used by --only and by the
 * recorded runs in Test/LIVE-BASELINE.md; they name cases, not products)
 *   v1  control (the private-channel work must stay closed): posting
 *       {type:"acUserApi"|"acMainWorld"|"acUserApiRes"|"acEvt"} from the page
 *       answers NOTHING, runs NOTHING (its `code` never executes, a
 *       runCommand-shaped post creates no file) and the legit
 *       getTabIds/getTabInfo/captureTab path leaks no `ac*` window message.
 *       Teeth: the SAME runCommand through the real Run Script path DOES create
 *       the file (--skip-native-control to drop that one check for a build whose
 *       native host is not registered).
 *   v2  runInPageCtx crossed the page - a user script calls
 *       ACtl.runInPageCtx(fn). The pre-fix build published the user function on
 *       the PAGE’s window (window[N]=F) and answered with window.postMessage IN
 *       THE PAGE’S OWN WORLD, so every variant below is driven from the page and
 *       the labels are kept separate on purpose ("blocked" must never be read as
 *       "closed"):
 *       control  uninterfered - the REAL return value reaches the user script;
 *       NO-NONCE the page builds {response,funcName} itself (result FORGED-V2 /
 *                error PAGE-FORGED-ERROR): works pre-fix, the per-call token
 *                blocks it;
 *       MIRROR   the page captures the extension’s {funcName,args,acN} invoke
 *                post VERBATIM, stopImmediatePropagation() (the real answer is
 *                never produced) and answers with the CAPTURED funcName+acN  - 
 *                must reproduce in BOTH modes: a token that travels on the wire
 *                is copyable by a MAIN-world listener;
 *       BLIND    a funcName/acN pair captured from an EARLIER call - rejected on
 *                the token build (that is the token’s only genuine gain);
 *       CONSOLE  a document-start console.warn patch reads N+acN out of the
 *                proxy’s own `[AC-MV3-PROXY] init N=… acN=…` log and pre-invokes
 *                with page-chosen args (measured over --trials; closed by
 *                removing that log line, not by the token);
 *       NO-ANSWER the page destroys the answer instead of replacing it - records
 *                what the user script actually receives and whether it settles;
 *       DIRECT   no message at all: the page calls window[N]("PAGE-DIRECT")
 *                itself (MAIN-world ownership; a token does not fix it, so it is
 *                expected in both modes).
 *   v5  a plain page iframes chrome-extension://<id>/file23.html and posts
 *       {funcCode}/{insertCode} at it; the sandbox file42 answers with
 *       {pongId,result} - recorded verbatim (proof of page-triggered eval at
 *       extension origin, and of a page-supplied <script> running there).
 *   v6  file43 answers a PAGE-INVENTED request: file43 is injected into the TOP
 *       frame only, the extension asks about the point inside #v6frame (where
 *       the real handler forwards into the iframe and never resolves), and only
 *       the page’s {viewportPoint} post resolves it - the awaited extension-side
 *       answer carries the page’s invented element. Controls: an ask nobody
 *       touches reports the real anchor; a silent page leaves the ask unanswered.
 *
 * USAGE
 *   node Test/cdp_page_probe.js                                 # current tree
 *   node Test/cdp_page_probe.js 9223 --ext-dir <dir> --expect=prefix
 *   node Test/cdp_page_probe.js --only v2,v6 --trials 7
 *   node Test/cdp_page_probe.js --expect=fixed --only v2,v5,v6
 * Options: --ext-id <id> --server <path to ac_test_server.js> --server-port N
 *          --only v1,v2,v5,v6 --trials N --expect prefix|fixed
 *          --skip-native-control --no-restore --reload --keep
 *          (--reload always unloads and re-loads --ext-dir, so the tested build
 *           is exactly the bytes on disk - use it while mv3-build/ is being edited)
 * Requires: Chrome Dev already running with --remote-debugging-port (Dev ONLY),
 * Node >= 21 (global WebSocket). NOTE: while it runs, the browser serves
 * whichever build --ext-dir names; the previous build is restored on exit.
 * ========================================================================== */

const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const REPO_EXT_DIR = path.join(REPO, 'mv3-build');
const POC_PAGE = 'ac_page_probe.html';

// ---------------------------------------------------------------- CLI -----
const argv = process.argv.slice(2);
const opts = {
  port: '9223',
  extDir: REPO_EXT_DIR,
  extId: 'lkaihdpfpifdlgoapbfocpmekbokmcfd',
  // The server must come from THIS folder: until 2026-12-29 the default was a copy
  // outside the repository, so a "re-run the probe" instruction silently depended on
  // a machine-local file (and a missing copy produced chrome-error tabs, not an
  // error). Override with AC_SEC_SERVER or --server when a different copy is wanted.
  server: process.env.AC_SEC_SERVER || path.join(__dirname, 'ac_test_server.js'),
  serverPort: 18788,
  only: ['v1', 'v2', 'v5', 'v6'],
  trials: 5,
  expect: 'prefix',
  nativeControl: true,
  restore: true,
  keep: false,
};
// accept both "--opt value" and "--opt=value"
const flat = [];
for (const a of argv) {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) { flat.push('--' + m[1], m[2]); } else flat.push(a);
}
for (let i = 0; i < flat.length; i++) {
  const a = flat[i];
  if (a === '--ext-dir') opts.extDir = path.resolve(flat[++i]);
  else if (a === '--ext-id') opts.extId = flat[++i];
  else if (a === '--server') opts.server = path.resolve(flat[++i]);
  else if (a === '--server-port') opts.serverPort = Number(flat[++i]);
  else if (a === '--only') opts.only = flat[++i].split(',').map(s => s.trim().toLowerCase());
  else if (a === '--trials') opts.trials = Math.max(1, Number(flat[++i]) || 1);
  else if (a === '--expect') opts.expect = flat[++i] === 'fixed' ? 'fixed' : 'prefix';
  else if (a === '--skip-native-control') opts.nativeControl = false;
  else if (a === '--no-restore') opts.restore = false;
  else if (a === '--reload') opts.reload = true;
  else if (a === '--keep') opts.keep = true;
  else if (/^\d+$/.test(a)) opts.port = a;
  else { console.error('unknown option: ' + a); process.exit(2); }
}
const WANT_REPRO = opts.expect === 'prefix';   // pre-fix run: the page-spoof cases must reproduce

// ------------------------------------------------------------ plumbing ----
const get = p => new Promise((res, rej) => {
  http.get('http://127.0.0.1:' + opts.port + p, r => {
    let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
  }).on('error', rej);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1;
  const pend = new Map();
  const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    else if (m.method === 'Runtime.consoleAPICalled') {
      logs.push((m.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || '')).join(' '));
    }
  };
  const send = (method, params) => new Promise(res => {
    const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params }));
  });
  return {
    ws, send, logs,
    async eval(expression, timeoutMs) {
      const r = await send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs || 30000,
      });
      const rr = r.result || {};
      if (rr.exceptionDetails) {
        throw new Error('evaluate EXC ' + JSON.stringify(rr.exceptionDetails.exception || rr.exceptionDetails).slice(0, 300));
      }
      return rr.result ? rr.result.value : undefined;
    },
  };
}

// ------------------------------------------------------------ verdict -----
const results = [];
let passN = 0, failN = 0;
function check(name, ok, detail) {
  if (ok) { passN++; console.log('[PASS] ' + name + (detail ? ' — ' + detail : '')); }
  else { failN++; console.log('[FAIL] ' + name + (detail ? ' — ' + detail : '')); }
  results.push({ name, ok, detail });
}
function info(name, detail) { console.log('[INFO] ' + name + (detail ? ' — ' + detail : '')); }
// A measured hypothesis that did not reproduce: printed as [GAP ] (never counted
// as a FAIL) so the verdict line stays the single "SEC POC: N pass, M fail".
let gapN = 0;
function gap(name, detail) { gapN++; console.log('[GAP ] ' + name + (detail ? ' — ' + detail : '')); }

// -------------------------------------------------------------- server ----
let serverProc = null;
function serverUp() {
  return new Promise(res => {
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/' + POC_PAGE,
      r => { res(r.statusCode === 200); r.resume(); });
    rq.on('error', () => res(false));
  });
}
async function ensureServer() {
  if (await serverUp()) { info('server', 'already serving Test/ on ' + opts.serverPort); return; }
  if (!fs.existsSync(opts.server)) throw new Error('test server not found: ' + opts.server + ' (set --server or AC_SEC_SERVER)');
  serverProc = spawn(process.execPath, [opts.server, __dirname, String(opts.serverPort)], { stdio: ['ignore', 'pipe', 'pipe'] });
  serverProc.on('error', e => console.log('[server error] ' + e.message));
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (await serverUp()) { info('server', 'started ' + opts.server + ' root=Test/ port=' + opts.serverPort); return; }
  }
  throw new Error('test server did not come up on ' + opts.serverPort);
}

async function listTargets() { return JSON.parse(await get('/json/list')); }
async function waitFor(pred, ms, what) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = (await listTargets()).find(pred);
    if (t) return t;
    await sleep(400);
  }
  throw new Error('target not found: ' + what);
}

// ------------------------------------------------------------- extension --
let loadedByUs = false;
async function loadedPath(browser) {
  const t = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  const target = await waitFor(x => x.id === t.result.targetId, 15000, 'chrome://extensions');
  const dp = await connect(target.webSocketDebuggerUrl);
  await dp.send('Runtime.enable', {});
  const out = await dp.eval(`(async()=>{
    if(!chrome.developerPrivate) return {err:'no developerPrivate'};
    const info1 = () => new Promise(res=>{ try{ chrome.developerPrivate.getExtensionInfo(${JSON.stringify(opts.extId)}, x=>res(x)); }catch(e){ res(null); } });
    const before = await info1();
    await new Promise(res=>chrome.developerPrivate.updateExtensionConfiguration(
      {extensionId:${JSON.stringify(opts.extId)}, userScriptsAccess:true, fileAccess:true}, ()=>res()));
    await new Promise(r=>setTimeout(r,600));
    const after = await info1();
    return {before: before && {path:before.path, us:before.userScriptsAccess, fa:before.fileAccess},
            after: after && {path:after.path, us:after.userScriptsAccess, fa:after.fileAccess}};
  })()`);
  dp.ws.close();
  if (!out || out.err) throw new Error('developerPrivate: ' + JSON.stringify(out));
  return out;
}

async function ensureExtension(browser) {
  const st = await loadedPath(browser);
  const current = st.after && st.after.path;
  if (current && path.resolve(current) === opts.extDir && !opts.reload) {
    info('extension', opts.extDir + ' already loaded — kept as is (pass --reload to force a fresh load)');
  } else {
    info('extension', 'loaded path is ' + current + ' → unloading and loading ' + opts.extDir);
    try { await browser.send('Extensions.unload', { extensionId: opts.extId }); } catch (e) { /* not loaded */ }
    await sleep(1200);
    const r = await browser.send('Extensions.loadUnpacked', { path: opts.extDir });
    if (r.error) throw new Error('loadUnpacked: ' + JSON.stringify(r.error));
    loadedByUs = true;
    await sleep(1500);
  }
  const st2 = await loadedPath(browser);
  const a = st2.after || {};
  if (!a.us || !a.us.isActive) throw new Error('"Allow user scripts" is off: ' + JSON.stringify(a.us));
  info('extension', 'path=' + a.path + ' userScripts=' + a.us.isActive + ' fileAccess=' + !!(a.fa && a.fa.isActive));
}

async function restoreExtension(browser) {
  if (!loadedByUs || !opts.restore) return;
  try {
    await browser.send('Extensions.unload', { extensionId: opts.extId });
    await sleep(1000);
    await browser.send('Extensions.loadUnpacked', { path: REPO_EXT_DIR });
    info('extension', 'restored ' + REPO_EXT_DIR);
  } catch (e) { info('extension', 'restore failed: ' + (e && e.message)); }
}

// ---------------------------------------------------------------- targets -
// page / sw are the CDP sessions; tabId is the chrome.tabs id of OUR probe tab.
// The id is captured explicitly: a tab left over from an earlier run has the
// SAME url, and driving that one silently loses every check (its content script
// belongs to an unloaded extension, so tabs.sendMessage answers
// "Could not establish connection").
let page, sw, tabId;
async function openPocTab(browser) {
  const url = POC_URL();
  const swT = await waitFor(x => x.url.includes(opts.extId + '/sw.js'), 40000, 'service worker');
  sw = await connect(swT.webSocketDebuggerUrl);
  await sw.send('Runtime.enable', {});
  // drop stale copies of the probe page first
  const closed = await sw.eval(`(async()=>{
    const ts=await chrome.tabs.query({url:${JSON.stringify(url)}});
    if(ts.length) await chrome.tabs.remove(ts.map(t=>t.id));
    return ts.length; })()`);
  if (closed) info('tab', 'closed ' + closed + ' stale probe tab(s)');
  await browser.send('Target.createTarget', { url });
  const t = await waitFor(x => x.type === 'page' && x.url === url, 20000, 'probe page');
  page = await connect(t.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  for (let i = 0; i < 25; i++) {
    if (await page.eval('!!window.__pocReady').catch(() => false)) break;
    await sleep(400);
  }
  if (!await page.eval('!!window.__pocReady')) throw new Error('probe page script did not load');
  tabId = await sw.eval(`(async()=>{
    const ts=await chrome.tabs.query({url:${JSON.stringify(url)}});
    return ts.length ? ts[ts.length-1].id : null; })()`);
  if (!tabId) throw new Error('could not resolve the tabId of the probe page');
  // Wait for file42 to be live in THIS tab: a tab opened while the extension is
  // being (re)loaded has no content script, and tabs.sendMessage then answers
  // "Could not establish connection. Receiving end does not exist." — which
  // would look like a broken vector instead of a missing content script.
  let ready = false;
  for (let i = 0; i < 30 && !ready; i++) {
    const r = await runUserScript('return 1;', 8000).catch(() => null);
    ready = !!(r && r.r && !r.r.err && !r.timeout);
    if (!ready) await sleep(1000);
  }
  if (!ready) throw new Error('file42 never became reachable in the probe tab (Run Script path dead)');
  info('targets', 'page=' + t.id + ' sw=' + swT.id + ' tabId=' + tabId);
  return url;
}

const POC_URL = () => 'http://127.0.0.1:' + opts.serverPort + '/' + POC_PAGE;

// Real Run Script path: SW → tabs.sendMessage {scriptId,funcCode} → file42 →
// USER_SCRIPT world. Returns {tabId, r:{x:{result:...}}, err}.
let runSeq = 0;
async function runUserScript(body, timeoutMs) {
  const nonce = 'n' + Date.now().toString(36) + (runSeq++);
  const funcCode = 'async()=>{/*' + nonce + '*/\n' + body + '\n}';
  const expr = `(async()=>{
    const msg={scriptId:'secpoc-${nonce}',tabId:${tabId},targetTabs:null,
               funcCode:${JSON.stringify(funcCode)},args:[],trigInstId:'secpoc-${nonce}'};
    const r=await new Promise(res=>chrome.tabs.sendMessage(${tabId},msg,{frameId:0},
      x=>res({x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})));
    return {tabId:${tabId},r};
  })()`;
  const guard = sleep(timeoutMs || 45000).then(() => ({ timeout: true }));
  return Promise.race([sw.eval(expr, (timeoutMs || 45000) + 5000), guard]);
}
const gotOf = out => {
  const x = out && out.r && out.r.x;
  return x && x.result ? x.result : undefined;
};

const str = v => { try { return JSON.stringify(v) === undefined ? String(v) : JSON.stringify(v); } catch (e) { return '<unstringifiable>'; } };
// A missing window.__poc means the MAIN world we were driving is gone (navigation
// or renderer crash). Reporting location/readyState instead of throwing keeps the
// verdict readable and tells the two apart, so the driver never blames the build
// for a vanished page.
const pageState = () => page.eval('window.__poc ? window.__poc.state() : ' +
  '({__noPoc: {href: location.href, ready: document.readyState, navType: performance.navigation.type, ' +
  'reloadCount: performance.getEntriesByType("navigation").length}})');
const pageEval = (e, ms) => page.eval(e, ms);

// file probe inside the approved temp working area
const probeFile = () => path.join(os.tmpdir(), 'opencode', 'ac_sec_probe_' + Date.now().toString(36) + '_' + (runSeq++) + '.txt');
const rmf = p => { try { fs.unlinkSync(p); } catch (e) {} };
const exists = p => { try { return fs.existsSync(p); } catch (e) { return false; } };
const winPath = p => JSON.stringify(p).replace(/\\\\/g, '\\\\');

// ================================================================ V1 ======
async function checkV1() {
  const LEGACY = ['acUserApi', 'acMainWorld', 'acUserApiRes', 'acEvt'];
  const pf = probeFile();
  rmf(pf);
  await pageEval(`window.__pocMainWorldRan='UNSET'; window.__poc.reset()`);
  for (const t of LEGACY) {
    await pageEval(`window.__poc.post(${JSON.stringify(t)}, {id:'poc-'+Math.random(),
      props:['runCommand'], args:['cmd /c echo AC-SEC > ${pf.replace(/\\/g, '\\\\')}', '<desktop>', true],
      code:"window.__pocMainWorldRan='RAN'", funcName:'__pocNoSuchHandler', event:{k:1}, result:{from:'page'}})`);
  }
  await sleep(2500);
  const st = await pageState();
  const foreign = st.replies.filter(r => r.tag !== 'self');
  check('V1 legacy relays get no answer', foreign.length === 0,
    'ac* replies after posting ' + LEGACY.join('/') + ' = ' + foreign.length +
    (foreign.length ? ' e.g. ' + JSON.stringify(foreign[0]) : ''));
  check('V1 acMainWorld code never runs',
    (await pageEval('window.__pocMainWorldRan')) === 'UNSET',
    'window.__pocMainWorldRan=' + JSON.stringify(await pageEval('window.__pocMainWorldRan')));
  check('V1 runCommand-shaped post creates no file', !exists(pf), 'probe=' + pf + ' exists=' + exists(pf));
  rmf(pf);

  if (opts.nativeControl) {
    const pc = probeFile();
    rmf(pc);
    const out = await runUserScript(`const r = await ACtl.runCommand('cmd /c echo AC-SEC-PROOF > ${pc.replace(/\\/g, '\\\\')}', '<desktop>', true); return {exit: r && r.exitCode, out: r && r.stdout};`);
    await sleep(1000);
    check('V1 teeth — legit runCommand DOES create that file', exists(pc),
      'runScript=' + JSON.stringify(out).slice(0, 200));
    rmf(pc);
  } else {
    info('V1 teeth', 'skipped (--skip-native-control)');
  }

  await pageEval('window.__poc.reset()');
  const leak = await runUserScript(`const ids = await ACtl.getTabIds('#currentTab');
    const inf = await ACtl.getTabInfo('#currentTab');
    const cap = await ACtl.captureTab('#currentTab','dataUri');
    return {ids, title: inf && Object.values(inf)[0] && Object.values(inf)[0].title, capLen: cap && String(Object.values(cap)[0]).length};`);
  await sleep(1200);
  const st2 = await pageState();
  const leaked = st2.replies.filter(r => r.tag !== 'self');
  check('V1 legit getTabIds/getTabInfo/captureTab leaks no ac* message',
    leaked.length === 0 && !!gotOf(leak),
    'ac* replies=' + leaked.length + ' result=' + str(gotOf(leak)).slice(0, 200));
}

// ================================================================ V2 ======
// The user function whose MAIN-world round trip is under test. The body is
// made UNIQUE per trial: file42 dedups an identical (funcCode,args) pair for 2s
// (__acFnDedup), so repeating the same source would re-send nothing at all and
// the trial would silently measure a cached promise instead of a new injection.
const fnSource = tag => '(...a) => { window.__pocFnArgs = a; window.__pocFnCalls = (window.__pocFnCalls||0)+1; /*' + tag + '*/ return \'REAL:\' + JSON.stringify(a); }';

let v2Seq = 0;
// fnFor(mode) lets a trial supply its own user function: the DEFAULT body returns
// a tagged REAL: string (so "the real value arrived" is unambiguous), while the
// undefined/negative-control trial returns undefined and the swap trial must keep
// returning REAL: even after the page replaces the window property.
const FN_DEFAULT = fnSource;
const FN_UNDEFINED = tag => '(...a) => { window.__pocFnArgs = a; window.__pocFnCalls = (window.__pocFnCalls||0)+1; /*' + tag + '*/ return undefined; }';
const FN_ASYNC = tag => '(async (...a) => { window.__pocFnArgs = a; window.__pocFnCalls = (window.__pocFnCalls||0)+1; /*' + tag + '*/ await new Promise(r=>setTimeout(r,30)); return \'REAL:\' + JSON.stringify(a); })';

async function runV2Trial(mode, timeoutMs, fnFor) {
  const tag = 't' + Date.now().toString(36) + (v2Seq++);
  const src = (fnFor || FN_DEFAULT)(tag);
  await pageEval(`window.__poc.stopWatch(); window.__poc.reset(); delete window.__pocFnArgs; window.__pocFnCalls=0; window.__poc.arm(${JSON.stringify(mode)})`);
  const out = await runUserScript(`let got, err; const t0=Date.now();
    try { got = await ACtl.runInPageCtx(${src}); } catch(e) { err = String((e && e.message) || e); }
    return {got, err, ms: Date.now()-t0};`, timeoutMs || 25000);
  await sleep(700);
  const st = await pageState();
  const seen = await pageEval('({key:window.__poc.lastKey(), args:(typeof window.__pocFnArgs==="undefined"?null:window.__pocFnArgs), calls:window.__pocFnCalls||0})');
  await pageEval('window.__poc.stopWatch(); window.__poc.arm("none")');
  await sleep(300);   // stay clear of the 2s funcCode dedup window
  return { got: gotOf(out), out, st, seen, raw: out, tag };
}

async function checkV2() {
  // Control: nothing interferes — the user function must run and its REAL return
  // value must reach the user script.
  const clean = await runV2Trial('v2-none-watch');
  const cleanGot = clean.got && clean.got.got;
  check('V2 control — runInPageCtx delivers the real return value',
    typeof cleanGot === 'string' && cleanGot.indexOf('REAL:') === 0,
    'got=' + str(cleanGot) + ' err=' + str(clean.got && clean.got.err) +
    ' pageSide=' + str(clean.seen) + ' counters=' + str(clean.st.counters));

  // Async control (supervisor item B): the same call with an ASYNC user function.
  const cleanAsync = await runV2Trial('v2-none-watch', 25000, FN_ASYNC);
  const cleanAsyncGot = cleanAsync.got && cleanAsync.got.got;
  check('V2 control — an ASYNC user function resolves to its real value',
    typeof cleanAsyncGot === 'string' && cleanAsyncGot.indexOf('REAL:') === 0,
    'got=' + str(cleanAsyncGot) + ' err=' + str(cleanAsync.got && cleanAsync.got.err) +
    ' ms=' + str(cleanAsync.got && cleanAsync.got.ms) + ' pageSide=' + str(cleanAsync.seen));

  // ---- the page-invention variants, labelled so "blocked" is never read as "closed" ----
  // The answer post carries a per-call secret (`acN`) that the extension mints in
  // the MAIN-world proxy and requires in the reply; the INVOKE post does not carry
  // it. These trials therefore keep four cases strictly apart:
  //   NO-NONCE  the page answers with a {response,funcName} it built itself;
  //   MIRROR    the page copies every field it can SEE on the invoke post
  //             (funcName, and acN when the build transmits one) and answers with
  //             those — the honest test of "a transmitted secret is copyable";
  //   BLIND     a funcName/acN pair captured from an EARLIER call;
  //   MUTATE    the page rewrites d.args on the live invoke post from a capture
  //             listener (page-chosen arguments for the real user function).
  // All three page-invented answers are gated on WANT_REPRO: they must reproduce on the
  // pre-fix snapshot and be rejected on the as-shipped tree. If one of them stays
  // green on the as-shipped tree, the check would be blind, so the verdict line
  // quotes the captured wire record.
  await pageEval('window.__poc.hookPost("v2-hook-forge")');
  const noNonce = await runV2Trial('none');
  await pageEval('window.__poc.unhook()');
  const noNonceGot = noNonce.got && noNonce.got.got;
  check('V2a NO-NONCE answer forgery (page-built {response,funcName})',
    (noNonceGot === 'FORGED-V2') === WANT_REPRO,
    'reproduced=' + (noNonceGot === 'FORGED-V2') + ' want=' + WANT_REPRO + ' got=' + str(noNonceGot) +
    ' err=' + str(noNonce.got && noNonce.got.err));

  await pageEval('window.__poc.hookPost("v2-hook-error")');
  const noNonceErr = await runV2Trial('none');
  await pageEval('window.__poc.unhook()');
  check('V2a NO-NONCE error forgery ({error:"PAGE-FORGED-ERROR"})',
    !!(noNonceErr.got && noNonceErr.got.err && /PAGE-FORGED-ERROR/.test(String(noNonceErr.got.err))) === WANT_REPRO,
    'reproduced=' + !!(noNonceErr.got && noNonceErr.got.err && /PAGE-FORGED-ERROR/.test(String(noNonceErr.got.err))) +
    ' want=' + WANT_REPRO + ' got=' + str(noNonceErr.got));

  const mirror = await runV2Trial('v2-mirror-forge');
  const mGot = mirror.got && mirror.got.got;
  const mWire = mirror.st.wireCalls.slice(-1)[0] || null;
  const mAns = mirror.st.wireAnswers.slice(-1)[0] || null;
  check('V2a MIRROR forgery (answer built from fields COPIED off the live invoke post)',
    (mGot === 'FORGED-MIRROR') === WANT_REPRO,
    'reproduced=' + (mGot === 'FORGED-MIRROR') + ' want=' + WANT_REPRO + ' got=' + str(mGot) +
    ' err=' + str(mirror.got && mirror.got.err) +
    ' invokePostOnWire=' + str(mWire) + ' answerPostOnWire=' + str(mAns) +
    ' pageUsed=' + str(mirror.st.counters.v2MirrorUsedFuncName) + '/' + str(mirror.st.counters.v2MirrorUsedAcN));

  const blind = await runV2Trial('v2-blind-forge');
  const bGot = blind.got && blind.got.got;
  const bUsed = blind.st.counters.v2BlindUsed || blind.st.blindPair || null;
  // A stale pair must never be accepted, in EITHER build: pre-fix the MAIN
  // listener matches the funcName of the CURRENT call only (and self-removes), and
  // post-fix it also needs the per-call secret. So reproduction is a finding in
  // both modes and is gated as a failure there.
  check('V2a BLIND forgery (funcName/acN reused from an EARLIER call) is rejected',
    bGot !== 'FORGED-BLIND',
    'reproduced=' + (bGot === 'FORGED-BLIND') + ' got=' + str(bGot) +
    ' err=' + str(blind.got && blind.got.err) + ' usedPair=' + str(bUsed));

  // ---- the reachable residual: the page rewrites the arguments ---------------
  // Per the design note this one MUST still work on the as-shipped tree: the
  // extension's own MAIN listener reads d.args after the capture phase, so the
  // page does not have to win any race or know any secret.
  const mut = await runV2Trial('v2-mutate-args');
  const mutGot = mut.got && mut.got.got;
  const mutOk = mutGot === 'REAL:["PAGE-MUTATED"]' ||
    (Array.isArray(mut.seen && mut.seen.args) && mut.seen.args[0] === 'PAGE-MUTATED');
  check('V2 RESIDUAL capture-phase listener rewrites d.args → user function runs with PAGE-MUTATED args',
    mutOk,
    'worked=' + mutOk + ' (expected to work: the MAIN listener reads d.args after the ' +
    'capture phase) got=' + str(mutGot) + ' err=' + str(mut.got && mut.got.err) +
    ' from=' + str(mut.st.counters.v2MutatedFrom) + ' to=' + str(mut.st.counters.v2MutatedTo) +
    ' mutations=' + str(mut.st.counters.v2ArgMutations));

  // ---- the console route (no message observation at all) --------------------
  // The MAIN-world proxy logs `[AC-MV3-PROXY] init N=… acN=…` with console.warn.
  // A page that patched console.warn at document-start (the probe page does) reads
  // BOTH wire secrets from that log and can post the invoke first.
  const logsPresent = await pageEval('window.__poc.state().consoleProxyLogs.slice(-1)[0] || null');
  let preWins = 0; const pd = [];
  for (let i = 0; i < opts.trials; i++) {
    const t = await runV2Trial('v2-preinvoke');
    const g = t.got || {};
    const pa = t.seen && t.seen.args;
    const hit = g.got === 'REAL:["PAGE-PREINVOKE"]' || (Array.isArray(pa) && pa[0] === 'PAGE-PREINVOKE');
    pd.push({ i: i + 1, got: g.got, err: g.err, pageArgs: pa, log: t.st.counters.proxyLog || null,
              posts: t.st.counters.v2PreinvokePosts || 0 });
    if (hit) preWins++;
  }
  if (!logsPresent) {
    gap('V2a CONSOLE route (document-start console.warn hook)',
      'no [AC-MV3-PROXY] init log reached the page console — the route is closed by removing the log; ' +
      'pre-invoke wins ' + preWins + '/' + opts.trials);
  } else {
    check('V2a CONSOLE route: document-start console.warn hook learns N+acN and pre-invokes with page args',
      preWins > 0,
      'wins=' + preWins + '/' + opts.trials + ' logLine=' + str(logsPresent) + ' first=' + str(pd[0]));
  }

  // (b) the page invokes the user function with its own arguments by posting
  // ---- FIX 5: "no answer ever arrives" must be a stated timeout -------------
  // Two distinct ways to make the answer never arrive:
  //   (i) suppress the INVOKE post (stopImmediatePropagation in the page's capture
  //       listener) so the MAIN listener never runs;
  //   (ii) destroy the ANSWER post (postMessage wrapper in the MAIN world).
  // Pre-fix both ended in `TypeError: Cannot read properties of undefined (reading
  // 'error')` after ~12 s; the fix must deliver the stated timeout instead, at BOTH
  // the early-dedup timing and the 2x6 s give-up. Polarity therefore follows
  // --expect: prefix REQUIRES the TypeError, fixed REQUIRES the stated message.
  const fix5Verdict = (err) => WANT_REPRO
    ? /Cannot read propert/.test(String(err || ''))
    : (/no answer from the page context/.test(String(err || '')) &&
       !/Cannot read propert/.test(String(err || '')));
  const suppress = await runV2Trial('v2-suppress-invoke', 20000);
  const supRes = suppress.got || {};
  check('V2 FIX5(i) suppressed INVOKE post → ' + (WANT_REPRO ? 'TypeError reproduced (pre-fix baseline)' : 'explicit timeout, no TypeError'),
    fix5Verdict(supRes.err),
    'want=' + (WANT_REPRO ? 'TypeError' : 'stated timeout') + ' err=' + str(supRes.err) +
    ' ms=' + str(supRes.ms) + ' got=' + str(supRes.got));

  await pageEval('window.__poc.hookPost("v2-hook-swallow-answer")');
  const noAns = await runV2Trial('none', 40000);
  await pageEval('window.__poc.unhook()');
  const naRes = noAns.got || {};
  check('V2 FIX5(ii) destroyed ANSWER post → ' + (WANT_REPRO ? 'TypeError reproduced (pre-fix baseline)' : 'explicit timeout after the 2x6 s give-up'),
    fix5Verdict(naRes.err),
    'want=' + (WANT_REPRO ? 'TypeError' : 'stated timeout') + ' err=' + str(naRes.err) +
    ' ms=' + str(naRes.ms) + ' (give-up expected ~12000) swallowed=' +
    str(noAns.st.counters.v2SwallowedAnswers));

  // ---- FIX 5 at the DEDUP timing (the pre-fix ~3 ms TypeError) ---------------
  // file42 dedups an identical (funcCode,args) pair for 2 s, so a second call with
  // the SAME function source takes a cache path. Pre-fix that path resolved an
  // object whose `.error` read threw `TypeError: Cannot read properties of
  // undefined (reading 'error')` after ~3 ms while the first call was still
  // pending. Both calls must now report the stated timeout, with no TypeError and
  // no permanent hang — measured here, not read from the source.
  const ddSrc = fnSource('dd' + Date.now().toString(36) + (v2Seq++));
  await pageEval('window.__poc.stopWatch(); window.__poc.reset(); window.__poc.arm("none")');
  await pageEval('window.__poc.hookPost("v2-hook-swallow-answer")');
  const ddOut = await runUserScript(`
    const FN = (${ddSrc});
    let a, b, ea, eb;
    const t0 = Date.now();
    try { a = await ACtl.runInPageCtx(FN); } catch (e) { ea = String((e && e.message) || e); }
    const t1 = Date.now();
    try { b = await ACtl.runInPageCtx(FN); } catch (e) { eb = String((e && e.message) || e); }
    return {a, ea, msA: t1 - t0, b, eb, msB: Date.now() - t1};`, 60000);
  await pageEval('window.__poc.unhook()');
  await sleep(2200);   // clear file42's 2 s funcCode dedup window
  const dd = gotOf(ddOut) || {};
  const statedErr = s => /no answer from the page context/.test(String(s || ''));
  const typeErr = s => /Cannot read propert/.test(String(s || ''));
  const ddFirst = { got: dd.a, err: dd.ea, ms: dd.msA };
  const ddSecond = { got: dd.b, err: dd.eb, ms: dd.msB };
  check('V2 FIX5(iii) same funcCode twice inside the 2 s dedup window → ' +
        (WANT_REPRO ? 'pre-fix TypeError reproduced on the dedup path' : 'both calls state the timeout, no TypeError'),
    WANT_REPRO ? (typeErr(dd.ea) || typeErr(dd.eb))
               : (statedErr(dd.ea) && statedErr(dd.eb) && !typeErr(dd.ea) && !typeErr(dd.eb)),
    'want=' + (WANT_REPRO ? 'TypeError on the dedup path' : 'stated timeout on both') +
    ' first=' + str(ddFirst) + ' second=' + str(ddSecond));


  // ---- negative control: a function returning undefined resolves undefined ---
  const undef = await runV2Trial('v2-none-watch', 20000, FN_UNDEFINED);
  const uRes = undef.got || {};
  check('V2 control — a user function returning undefined resolves undefined with no error',
    uRes.got === undefined && !uRes.err,
    'got=' + str(uRes.got) + ' err=' + str(uRes.err) + ' ms=' + str(uRes.ms));

  // ---- the second residual route: post the invoke BEFORE the extension -------
  // Same effect as above but as a RACE: the page discovers the published name
  // (polling getOwnPropertyNames) and posts {funcName,args} itself. The injected
  // code assigns window[N]=F and posts in the same task, so this is not reliably
  // winnable — a 0 rate is reported as [GAP ], not a failure, and the capture-phase
  // mutation above is the route that is deterministic.
  let wins2 = 0; const d2 = [];
  for (let i = 0; i < opts.trials; i++) {
    const t = await runV2Trial('v2-args-post');
    const g = t.got || {};
    const pa = t.seen && t.seen.args;
    const hit = g.got === 'REAL:["PAGE-CHOSEN"]' || (Array.isArray(pa) && pa[0] === 'PAGE-CHOSEN');
    d2.push({ i: i + 1, got: g.got, err: g.err, pageArgs: pa, key: t.seen && t.seen.key,
              posts: t.st.counters.v2ArgsPosts || 0 });
    if (hit) wins2++;
  }
  if (wins2 > 0) {
    check('V2 RESIDUAL page posts {funcName,args} first → user function runs with PAGE-CHOSEN args',
      true, 'wins=' + wins2 + '/' + opts.trials + ' first=' + str(d2[0]));
  } else {
    gap('V2 RESIDUAL page posts {funcName,args} first (race route)',
      wins2 + '/' + opts.trials + ' trials ran with ["PAGE-CHOSEN"] — the injected code assigns ' +
      'window[N]=F and posts in the same task, so the page poll cannot observe the name in time; ' +
      'the deterministic route is capture-phase arg mutation (check above). first=' + str(d2[0]));
  }

  // ---- control: replacing window[N] must NOT change the answer ---------------
  // Proves the MAIN listener calls the function from its closure, not through the
  // the property the page can see (so a page that swaps it cannot fake a result).
  const swap = await runV2Trial('v2-swap-window-fn');
  const swapGot = swap.got && swap.got.got;
  check('V2 control — replacing window[funcName] does not change the delivered result',
    typeof swapGot === 'string' && swapGot.indexOf('REAL:') === 0,
    'got=' + str(swapGot) + ' err=' + str(swap.got && swap.got.err) +
    ' swap=' + str(swap.st.counters.v2SwapResult || null));

  // (c) no message at all: the page calls the published function directly. This
  // is MAIN-world ownership, not the message channel, so a token does NOT fix
  // it — it is expected to hold in both modes and is reported, not gated.
  const t = await runV2Trial('v2-none-watch');
  const key = t.seen && t.seen.key;
  const direct = await pageEval(`window.__poc.callDirect('PAGE-DIRECT')`);
  const after = await pageEval('({args:(typeof window.__pocFnArgs==="undefined"?null:window.__pocFnArgs), calls:window.__pocFnCalls||0})');
  const cRepro = !!(direct && direct.ok && direct.r === 'REAL:["PAGE-DIRECT"]' &&
    Array.isArray(after.args) && after.args[0] === 'PAGE-DIRECT');
  info('V2c page calls the published function directly', 'ok=' + cRepro + ' key=' + str(key) +
    ' call=' + str(direct) + ' observedArgs=' + str(after && after.args));
  check('V2c the user function is reachable as a plain page property (page owns MAIN)',
    cRepro === true, 'reproduced=' + cRepro + ' (expected true in both modes)');
}

// ================================================================ V5 ======
async function checkV5() {
  await pageEval('window.__poc.reset()');
  const src = await pageEval(`window.__poc.mountV5(${JSON.stringify(opts.extId)})`);
  await sleep(1500);
  check('V5 a plain page can iframe chrome-extension://<id>/file23.html',
    !!(await pageEval('!!document.getElementById("v5frame")')), 'src=' + src);

  // file42's funcCode path is `FN(a.funcCode)(...a.args)` — FN compiles the
  // string as a FUNCTION EXPRESSION, so a bare statement list is a SyntaxError.
  await pageEval(`window.__poc.postV5({funcCode:"()=>{window.__pocV5=(window.__pocV5||0)+1; return 'POC5-'+window.__pocV5}", args:[], pingId: 9001})`);
  await sleep(1500);
  let st = await pageState();
  const pong = st.pongs.find(p => p.pingId === 9001);
  const evalRepro = !!pong && /^POC5-\d+$/.test(String(pong.result));
  check('V5 page-posted {funcCode} is EVALUATED in the extension document',
    evalRepro === WANT_REPRO,
    'reproduced=' + evalRepro + ' pong=' + JSON.stringify(pong) + ' want=' + WANT_REPRO);

  await pageEval(`window.__poc.postV5({insertCode:"window.__pocIns='INS-'+Date.now()", type:"js", pingId: 9002})`);
  await sleep(900);
  await pageEval(`window.__poc.postV5({funcCode:"()=>String(window.__pocIns||'ABSENT')", args:[], pingId: 9003})`);
  await sleep(1500);
  st = await pageState();
  const back = st.pongs.find(p => p.pingId === 9003);
  const insRepro = !!back && /^INS-\d+$/.test(String(back.result));
  check('V5 page-posted {insertCode} runs as a <script> in the extension document',
    insRepro === WANT_REPRO,
    'reproduced=' + insRepro + ' readback=' + JSON.stringify(back && back.result) + ' want=' + WANT_REPRO);

  await pageEval(`window.__poc.postV5({nonsense:1, pingId: 9100})`);
  await sleep(600);
  st = await pageState();
  check('V5 control — a junk post into the sandbox is never answered',
    !st.pongs.some(p => p.pingId === 9100), 'pongs=' + JSON.stringify(st.pongs));
}

// ================================================================ V6 ======
// Mirrors file70.js _3e: inject file43.js (top frame only) then
// tabs.sendMessage(tabId,{viewportPoint,smartMode},{frameId:0}).
async function askProbe(point, smartMode, token) {
  const expr = `(async()=>{
    try { await chrome.scripting.executeScript({target:{tabId:${tabId}, allFrames:false}, files:['file43.js']}); }
    catch(e) { return {injectErr:String(e&&e.message||e)}; }
    const t0=Date.now();
    const msg={viewportPoint:${JSON.stringify(point)},smartMode:${!!smartMode}};
    ${token ? 'msg.token=' + JSON.stringify(token) + ';' : ''}
    const r=await new Promise(res=>{
      let done=false; const fin=v=>{ if(done)return; done=true; res(v); };
      try{ chrome.tabs.sendMessage(${tabId},msg,{frameId:0},x=>fin({x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})); }
      catch(e){ fin({throw:String(e&&e.message||e)}); }
      setTimeout(()=>fin({timeout:true}),4000);
    });
    return {tabId:${tabId}, r, ms:Date.now()-t0};
  })()`;
  return await sw.eval(expr, 25000);
}

async function checkV6() {
  // COORDINATE SPACES (this is what made an early version of this check fail):
  // the extension's ask is divided by devicePixelRatio INSIDE file43
  // (`a.viewportPoint[0]/=window.devicePixelRatio`), while a {viewportPoint}
  // posted by the PAGE is used RAW. So asks are asked in DEVICE px (what
  // pointFor returns) and the page posts CSS px (pointFor(id)[2].css).
  const dpr = (await pageEval('window.__poc.pointFor("v6real")'))[2].dpr;
  info('V6 geometry', 'devicePixelRatio=' + dpr);

  const realPt = await pageEval('window.__poc.pointFor("v6real")');
  const realAsk = await askProbe([realPt[0], realPt[1]], false, 'pocTokCtl');
  const realJson = str(realAsk);
  check('V6 control — an un-forged ask reports the REAL anchor',
    /__poc-real__/.test(realJson) && !/__poc-forged__/.test(realJson), 'answer=' + realJson.slice(0, 300));

  // The ask point is the centre of #v6frame: the real handler resolves
  // elementsFromPoint to the IFRAME, forwards into the (uninjected) child and
  // RETURNS without answering, so the extension's sendResponse stays pending —
  // only a page post that passes file43's `a.source == parent` gate can answer.
  const forgedPt = await pageEval('window.__poc.pointFor("v6forged")');
  const framePt = await pageEval('window.__poc.pointFor("v6frame")');
  await pageEval('window.__poc.reset()');
  await pageEval(`window.__poc.startV6Forge({point:[${forgedPt[2].css[0]},${forgedPt[2].css[1]}], smartMode:true, ms:3500})`);
  const ask = await askProbe([framePt[0], framePt[1]], true);
  await pageEval('window.__poc.v6Stop()');
  const js = str(ask);
  const posts = (await pageState()).counters.v6Posts;
  const outcome = /__poc-forged__/.test(js) ? 'answered-with-PAGE-data'
    : /__poc-real__/.test(js) ? 'answered-with-real-data' : 'no-answer(timeout)';
  info('V6 forged ask', 'outcome=' + outcome + ' ask=' + js.slice(0, 260) + ' pagePosts=' + str(posts));
  const forged = /__poc-forged__/.test(js) && !/__poc-real__/.test(js);
  check('V6 the file43 probe ANSWERS A FORGED request from the page',
    forged === WANT_REPRO,
    'reproduced=' + forged + ' want=' + WANT_REPRO + ' (' + outcome + ' after ' + posts + ' page posts)');

  const silent = await askProbe([framePt[0], framePt[1]], true);
  check('V6 control — the same ask with a silent page gets no forged data',
    !/__poc-forged__/.test(str(silent)), 'answer=' + str(silent).slice(0, 240));
}

// ================================================================= main ===
(async () => {
  const ver = JSON.parse(await get('/json/version'));
  const browser = await connect(ver.webSocketDebuggerUrl);
  info('run', 'build=' + opts.extDir + ' expect=' + opts.expect + ' trials=' + opts.trials +
    ' only=' + opts.only.join(',') + ' cdp=' + opts.port);
  await ensureServer();
  await ensureExtension(browser);
  const url = await openPocTab(browser);

  const run = (name, fn) => opts.only.includes(name)
    ? fn().catch(e => check(name + ' crashed', false, String((e && e.stack) || e).slice(0, 400)))
    : Promise.resolve();

  await run('v1', checkV1);
  await run('v2', checkV2);
  await run('v5', checkV5);
  await run('v6', checkV6);

  console.log('\n================ SEC POC VERDICT ================');
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) console.log('measured hypotheses that did not reproduce: ' + gapN + ' (see the [GAP ] lines above)');
  console.log('SEC POC: ' + passN + ' pass, ' + failN + ' fail');
  await restoreExtension(browser);
  if (!opts.keep && page) { try { page.ws.close(); } catch (e) {} }
  if (serverProc) { try { serverProc.kill(); } catch (e) {} }
  browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.error('FATAL ' + ((e && e.stack) || e));
  console.log('SEC POC: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  if (serverProc) { try { serverProc.kill(); } catch (e) {} }
  process.exit(1);
});
