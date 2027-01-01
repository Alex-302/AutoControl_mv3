// ac_asifunfixed_test.js - live driver that measures the "Disable page scripting (JS API)" option
// (advOpts.noJsApi) against page-side code that NEVER GOT ITS FIX, in a private Chrome Dev instance,
// and prints `AS-IF-UNFIXED: N pass, M fail` (exit 1 on FAIL).
//
// WHY: the option's purpose is that with it ON the page never receives the extension's own page-side
// code, so every problem inside that code is unreachable — "even if the page-side fixes had never been
// made". Until now that was an argument. This driver turns it into two measured arms on bytes taken
// from git history by Test/ac_asifunfixed_build.js, and it measures in the world the code actually
// lives in: a page-target Runtime.evaluate is the MAIN world, while the extension's content scripts
// live in the extension's ISOLATED world, so every reading below names the contextId and origin it was
// taken in, and a `typeof` that cannot name its context is not reported as evidence.
//
// THE TWO ARMS (one set, one instance, one run; both states measured on freshly created tabs because
// the content script reads the flag ONCE at load):
//   --arm w  WORKER-INJECTED page code. The set's mv3-build/file43.js is the hover probe's page file at
//            its pre-fix vintage (the bytes before b3c09ec, when answers travelled as
//            parent.postMessage({elemsFromPoint,token})). The driver makes the worker inject it through
//            the shipped `_wj` → chrome.tabs.executeScript path (the one file70 `_3e` uses) and then
//            posts the probe request `{acProbeStart}`. Option OFF → the pre-fix answer shape
//            `{elemsFromPoint, token}` is observed IN THE TOP FRAME'S MAIN WORLD, carrying the token the
//            driver minted, with an entry only the CHILD document can produce. Option ON → the worker
//            refuses (`[AC-MV3] JS API disabled by option — refused tabsExecuteScript`), the isolated
//            world never gets `__code_9843uhi3r8d383`, and the MAIN world sees no such post at all.
//            That is what shows the protection does not depend on the page file's vintage.
//   --arm s  STATIC content script. The set's mv3-build/file42.js is the bytes from before the
//            page-visible ACtl postMessage bridge was removed, with the CURRENT option gate grafted onto
//            them (Test/ac_asifunfixed_build.js). Option OFF → the page-visible surface is PRESENT:
//            `window.FN` / `window.runInPageCtx` are functions and `document.__acF42` a boolean in the
//            extension's isolated world, and a page-posted `{type:"acUserApi"}` reaches the pre-fix
//            relay (the reply `acUserApiRes` is observed in MAIN, and `document.__acF42T` — which only
//            the isolated world can see — moves). Option ON → all of it is ABSENT.
//   --vintage current  what the SHIPPED tree reports for the same shapes: the current file43 answers
//            over chrome.runtime (so MAIN sees no `{elemsFromPoint}` post) and the current file42 has no
//            page-post relay (so a posted `acUserApi` gets no answer and does not move `__acF42T`), while
//            `window.FN` / `window.runInPageCtx` stay present. Those control readings are what make the
//            pre-fix readings mean "the old page-side code", not "some extension code".
//
// WHAT IT NEVER DOES: it writes nothing inside the repository (fixtures and the profile go under
// %TEMP%\opencode), it never touches mv3-build/, never launches or kills the operator's browser
// (it starts its OWN Dev instance on its own port with its own throwaway profile and closes it with
// `Browser.close`), never restarts or uninstalls the native component (advOpts.useNative is turned off
// for the run so the second extension leaves the deployed engine alone), and never trusts a value it
// did not read back — every flag it sets is read back and printed.
//
// Usage:
//   node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\arm-w --arm w
//   node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\arm-s-pre --arm s
//   node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\control --arm w --vintage current
//   node Test/ac_asifunfixed_test.js --set <dir> --arm s --state on          one state only
// Options: --cdp 9245 --chrome <chrome.exe> --profile <newDirUnderTemp> --server-port 18795
//          --label TEXT --reuse (use a running instance on --cdp) --keep (leave the browser up)
//          --keep-server
// Requires: Chrome Dev (Dev ONLY) and Node >= 21 (global WebSocket). The set directory comes from
// `node Test/ac_asifunfixed_build.js --set <name>` and is a scratch tree outside the repo.
// Exit: 0 with 0 FAIL; 1 on any FAIL; 2 when the run could not start (missing set, no browser, no SW
// target). A measured non-reproduction is [GAP ], never a pass and never a failure.
'use strict';
/* ============================================================================
 * ac_asifunfixed_test.js - the measurement behind the "the option protects the page
 * from our own page-side code" claim.
 *
 * WHY THE ARMS LOOK LIKE THIS
 *   Arm W is about code the WORKER puts into the page. The gate that can stop it is
 *   in the worker (sw.js __acJsApiGate in front of the chrome.tabs.executeScript
 *   shim), so the page file can be at any vintage and the ON state must still be
 *   empty: a page cannot receive what was never injected. Arm S is about the file
 *   Chrome injects by itself (manifest content_scripts), which no worker call can
 *   refuse — the only thing that stops it is the decision the content script makes
 *   for itself at load. So the two arms need different sets and different probes,
 *   and they answer different questions: "does the worker refuse" vs "does the
 *   static file install nothing".
 *
 * WHY `_3e` IS NOT CALLED
 *   file70 `_3e` begins by asking the ENGINE where the cursor is (native 330) and
 *   which window that is, so driving it needs a physical pointer over the tested
 *   window. The arm measures the injection step, which is the gated one: `_wj`
 *   (the shipped function, same arguments as `_3e` passes) → chrome.tabs.executeScript
 *   shim → sw.js `case "execScript"` → __acJsApiGate. The `_3e` round trip on these
 *   sets is listed as unverified, not as a pass.
 *
 * WORLD RULE (the one that invalidates careless runs)
 *   Every content-script reading is taken in the context whose origin is
 *   chrome-extension://<id> and whose name is the extension name, collected from
 *   Runtime.executionContextCreated; the MAIN world of the same document is proved
 *   separate by a marker the page owns and the content script cannot set. Both are
 *   printed per assertion.
 * ========================================================================== */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEMP = process.env.TEMP || os.tmpdir();
const SHA = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
const J = JSON.stringify;
const str = v => { try { return J(v) === undefined ? String(v) : J(v); } catch (e) { return '<unstringifiable>'; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ CLI ----
const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe';
const opts = {
  cdp: '9245',
  serverPort: 18795,
  chrome: DEFAULT_CHROME,
  state: 'both',
  vintage: 'prefix',
  arm: null,
  set: null,
  label: '',
  reuse: false,
  keep: false,
  keepServer: false,
};
const flat = [];
for (const a of process.argv.slice(2)) { const m = /^--([^=]+)=(.*)$/.exec(a); if (m) flat.push('--' + m[1], m[2]); else flat.push(a); }
for (let i = 0; i < flat.length; i++) {
  const a = flat[i];
  if (a === '--set') opts.set = path.resolve(flat[++i]);
  else if (a === '--arm') opts.arm = String(flat[++i]).toLowerCase();
  else if (a === '--state') opts.state = String(flat[++i]).toLowerCase();
  else if (a === '--vintage') opts.vintage = String(flat[++i]).toLowerCase() === 'current' ? 'current' : 'prefix';
  else if (a === '--cdp') opts.cdp = String(flat[++i]);
  else if (a === '--chrome') opts.chrome = flat[++i];
  else if (a === '--profile') opts.profile = path.resolve(flat[++i]);
  else if (a === '--server-port') opts.serverPort = Number(flat[++i]);
  else if (a === '--label') opts.label = String(flat[++i]);
  else if (a === '--reuse') opts.reuse = true;
  else if (a === '--keep') opts.keep = true;
  else if (a === '--keep-server') opts.keepServer = true;
  else { console.log('unknown option: ' + a); console.log('usage: node Test/ac_asifunfixed_test.js --set <dir> --arm w|s [--state both|on|off] [--vintage prefix|current]'); process.exit(2); }
}
if (!opts.set || !fs.existsSync(opts.set)) { console.log('SET FAIL — no such set directory (build it: node Test/ac_asifunfixed_build.js --set <name>): ' + str(opts.set)); process.exit(2); }
if (!['w', 's'].includes(opts.arm)) { console.log('usage: --arm w|s'); process.exit(2); }
if (!['both', 'on', 'off'].includes(opts.state)) { console.log('usage: --state both|on|off'); process.exit(2); }

const BUILD_DIR = path.join(opts.set, 'mv3-build');
if (!fs.existsSync(path.join(BUILD_DIR, 'manifest.json'))) { console.log('SET FAIL — ' + opts.set + ' has no mv3-build/manifest.json'); process.exit(2); }
const TS = Date.now().toString(36);
const RUN_DIR = path.join(TEMP, 'opencode', 'ac-asifunfixed-run-' + TS);
const PROFILE = opts.profile || path.join(TEMP, 'opencode', 'ac-asifunfixed-profile-' + TS);
let URL_TOP = '';   // set once the fixture name and the server port are known

// ------------------------------------------------------------- verdict -----
let passN = 0, failN = 0, gapN = 0;
const results = [];
function out(s) { console.log(s); }
function check(name, ok, detail) {
  if (ok) { passN++; out('[PASS] ' + name + (detail ? ' — ' + detail : '')); }
  else { failN++; out('[FAIL] ' + name + (detail ? ' — ' + detail : '')); }
  results.push({ name, ok });
}
function gap(name, detail) { gapN++; out('[GAP ] ' + name + (detail ? ' — ' + detail : '')); }
function info(name, detail) { out('[INFO] ' + name + (detail ? ' — ' + detail : '')); }
function verdict(name, ok, detail) { check(name, ok, detail); }

// ------------------------------------------------------------- plumbing ----
const get = p => new Promise((res, rej) => {
  http.get('http://127.0.0.1:' + opts.cdp + p, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }).on('error', rej);
});
async function listTargets() { return JSON.parse(await get('/json/list')); }

function connect(url, tag) {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(api);
    ws.onerror = e => reject(e);
    const api = (() => {
      let id = 0; const pend = new Map(); const logs = []; const ctxs = [];
      ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
        if (m.method === 'Runtime.consoleAPICalled') {
          logs.push('[' + (m.params.type || 'log') + '] ' + (m.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || '')).join(' '));
        }
        if (m.method === 'Runtime.executionContextCreated') ctxs.push(m.params.context);
      };
      const send = (method, params) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
      return {
        ws, logs, ctxs, send, tag: tag || 'conn',
        async ev(expression, ms, contextId) {
          const cap = ms || 15000;
          const params = { expression, awaitPromise: true, returnByValue: true, timeout: cap };
          if (contextId !== undefined && contextId !== null) params.contextId = contextId;
          return Promise.race([
            (async () => {
              const r = await send('Runtime.evaluate', params); const rr = r.result || {};
              if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 260) };
              return rr.result ? rr.result.value : undefined;
            })(),
            sleep(cap + 1500).then(() => ({ __cdpTimeout: cap + 1500 })),
          ]);
        },
        close() { try { ws.close(); } catch (e) { /* already gone */ } },
      };
    })();
  });
}

// ---------------------------------------------------------------- fixtures -
// Plain pages: no chrome.* anywhere, a MAIN-world listener that records what the
// extension posts INTO the page, and the geometry the driver asks about.
const CHILD_MARKER = 'ac-asifunfixed-child-target-marker';
function wPage() {
  return '<!doctype html><html><head><meta charset="utf-8"><title>AC ASIF W</title></head><body>' +
    '<div id="top-head">ac asifunfixed arm W top</div>' +
    '<iframe id="wframe" src="ac_asifunfixed_w_child.html" style="position:absolute;left:60px;top:140px;width:620px;height:420px;border:2px solid #888"></iframe>' +
    pageScript() + '</body></html>';
}
function wChild() {
  return '<!doctype html><html><head><meta charset="utf-8"><title>AC ASIF W child</title></head>' +
    '<body style="margin:0">' +
    '<a id="child-anchor" href="http://127.0.0.1:' + opts.serverPort + '/' + CHILD_MARKER + '" ' +
    'style="position:absolute;left:160px;top:150px;width:300px;height:120px;display:block;line-height:120px;text-align:center">CHILD LINK</a>' +
    '</body></html>';
}
function sPage() {
  return '<!doctype html><html><head><meta charset="utf-8"><title>AC ASIF S</title></head><body>' +
    '<div id="top-head">ac asifunfixed arm S top</div>' + pageScript() + '</body></html>';
}
function pageScript() {
  return '<script>' +
    'window.__acAsif={mark:"MAIN-ONLY-"+Math.random().toString(36).slice(2),posts:[],replies:[],junk:0};' +
    'window.addEventListener("message",function(ev){try{var d=ev&&ev.data;if(!d||typeof d!=="object")return;' +
    'if(Array.isArray(d.elemsFromPoint))window.__acAsif.posts.push({n:d.elemsFromPoint.length,' +
    'token:(typeof d.token==="string"?d.token:null),noTok:d.noTok||0,' +
    'first:d.elemsFromPoint[0]?String(d.elemsFromPoint[0][1]||"").slice(0,90):null,' +
    'href:d.elemsFromPoint[0]?String(d.elemsFromPoint[0][2]||"").slice(0,120):null,at:Date.now()});' +
    'if(typeof d.type==="string"){if(/^ac/.test(d.type))window.__acAsif.replies.push({type:d.type,id:(d.id===undefined?null:d.id),' +
    'hasResult:("result" in d),error:(d.error===undefined?null:String(d.error).slice(0,120)),n:Array.isArray(d.elemsFromPoint)?d.elemsFromPoint.length:null,at:Date.now()});' +
    'else window.__acAsif.junk++;}}catch(e){}},false);' +
    'window.__acAsif.reset=function(){window.__acAsif.posts=[];window.__acAsif.replies=[];window.__acAsif.junk=0};' +
    'window.__acAsif.post=function(m){window.postMessage(m,"*")};' +
    'window.__acAsif.pointFor=function(id){var e=document.getElementById(id);if(!e)return{err:"no element"};' +
    'var r=e.getBoundingClientRect();return{css:[r.left+r.width/2,r.top+r.height/2],dpr:window.devicePixelRatio,tag:e.tagName}};' +
    'window.__acAsif.state=function(){return{mark:window.__acAsif.mark,posts:window.__acAsif.posts,replies:window.__acAsif.replies,junk:window.__acAsif.junk}};' +
    '</script>';
}

// ------------------------------------------------------------------- main --
let browser = null, sw = null, serverProc = null, spawned = null;

(async () => {
  // ---- what is under test (printed BEFORE anything is measured) ----------
  out('AS-IF-UNFIXED RUN ' + (opts.label || path.basename(opts.set)) + '  arm=' + opts.arm + '  state=' + opts.state +
    '  vintage=' + opts.vintage + '  cdp=' + opts.cdp + '  set=' + opts.set);
  let extName = '';
  try { extName = JSON.parse(fs.readFileSync(path.join(BUILD_DIR, 'manifest.json'), 'utf8')).name || ''; }
  catch (e) { out('SET FAIL — manifest.json unreadable: ' + str(e && e.message || e)); process.exit(2); }
  if (/\"key\"/.test(fs.readFileSync(path.join(BUILD_DIR, 'manifest.json'), 'utf8'))) {
    out('SET NOTE — manifest keeps "key": this set takes the repo-pinned id instead of a path-derived one (built with --keep-key)');
  }
  for (const f of ['file42.js', 'file43.js']) {
    const p = path.join(BUILD_DIR, f);
    if (!fs.existsSync(p)) { out('SET FAIL — missing ' + f + ' in ' + BUILD_DIR); process.exit(2); }
    const buf = fs.readFileSync(p);
    let marks = [];
    if (f === 'file42.js') marks = ['__acF42GraftedBoot', 'type=="acUserApi"', 'type=="acMainWorld"', '__acF42Boot'].map(m => m + '=' + (buf.toString('utf8').split(m).length - 1));
    if (f === 'file43.js') marks = ['elemsFromPoint=' + (buf.toString('utf8').split('elemsFromPoint').length - 1), 'acProbeStart=' + (buf.toString('utf8').split('acProbeStart').length - 1), 'acCap=' + (buf.toString('utf8').split('acCap').length - 1)];
    out('set file ' + f + ' sha256=' + SHA(buf) + ' bytes=' + buf.length + '  ' + marks.join(' '));
  }

  fs.mkdirSync(RUN_DIR, { recursive: true });
  const FIX = opts.arm === 'w' ? { top: 'ac_asifunfixed_w.html', child: 'ac_asifunfixed_w_child.html' } : { top: 'ac_asifunfixed_s.html' };
  fs.writeFileSync(path.join(RUN_DIR, FIX.top), wPage());
  if (FIX.child) fs.writeFileSync(path.join(RUN_DIR, FIX.child), wChild());
  URL_TOP = 'http://127.0.0.1:' + opts.serverPort + '/' + FIX.top;

  // ---- the instance is ours: its own port, its own throwaway profile ----
  if (!fs.existsSync(opts.chrome)) { out('LAUNCH FAIL — chrome not found: ' + opts.chrome + ' (pass --chrome)'); process.exit(2); }
  let up = false;
  try { await get('/json/version'); up = true; } catch (e) { /* free port */ }
  if (up && !opts.reuse) { out('LAUNCH FAIL — port ' + opts.cdp + ' already serves CDP; pass --reuse, another --cdp, or close it'); process.exit(2); }
  if (!up) {
    const args = ['--remote-debugging-port=' + opts.cdp, '--user-data-dir=' + PROFILE,
      '--no-first-run', '--no-default-browser-check', '--lang=en-US', 'about:blank'];
    out('[launch] ' + opts.chrome + '\n         ' + args.join(' '));
    spawned = spawn(opts.chrome, args, { detached: true, stdio: 'ignore' });
    spawned.unref();
    for (let i = 0; i < 60 && !up; i++) { await sleep(500); try { await get('/json/version'); up = true; } catch (e) { /* not yet */ } }
    if (!up) { out('LAUNCH FAIL — CDP never came up on ' + opts.cdp); process.exit(2); }
    out('[launch] browser up on ' + opts.cdp + ' (pid ' + spawned.pid + ', profile ' + PROFILE + ')');
  } else {
    out('[reuse] instance already on ' + opts.cdp + ' — its profile is whatever that instance uses: ' + PROFILE + ' was NOT used');
  }
  const ver = JSON.parse(await get('/json/version'));
  out('browser build: ' + str(ver.Browser) + '  (os ' + str(ver['User-Agent']) + ')');
  browser = await connect(ver.webSocketDebuggerUrl, 'browser');

  // ---- load the set as its own unpacked extension ------------------------
  const load = await browser.send('Extensions.loadUnpacked', { path: BUILD_DIR });
  const extId = load && load.result && load.result.id;
  if (!extId) { out('LOAD FAIL — Extensions.loadUnpacked: ' + str(load).slice(0, 300)); process.exit(2); }
  out('loaded unpacked: id=' + extId + ' path=' + BUILD_DIR);
  const cfg = await configureExtension(extId);
  verdict('precondition — the set is ENABLED and its loaded path is the set under test',
    !!cfg && /ENABLED/i.test(String(cfg.state)) && !!(cfg.path && path.resolve(cfg.path) === path.resolve(BUILD_DIR)),
    'state=' + str(cfg && cfg.state) + ' path=' + str(cfg && cfg.path) + ' userScripts=' + str(cfg && cfg.userScriptsAccess));

  // ---- the worker --------------------------------------------------------
  const swT = await waitFor(x => x.type === 'service_worker' && (x.url || '').includes(extId + '/sw.js'), 45000, 'service worker of ' + extId);
  sw = await connect(swT.webSocketDebuggerUrl, 'sw');
  await sw.send('Runtime.enable', {});
  await sleep(700);
  const caps = await sw.ev('(()=>{try{return {wj:typeof _wj,three_e:typeof _3e,noJsApiInSelf:(typeof self.__acNoJsApi),selfVal:(typeof self.__acNoJsApi==="boolean"?self.__acNoJsApi:null),testHook:typeof window.__acTest}}catch(e){return{err:String(e)}}})()');
  info('worker surface', str(caps) + ' (noJsApiInSelf "undefined" means this set has no worker-side gate: only the grafted page-side gate is in play)');
  verdict('precondition — the service worker answers', typeof caps === 'object' && !caps.__exc && !caps.err, str(caps));

  // ---- fixture server (serves the driver's own scratch dir) --------------
  if (!await serverUp()) {
    serverProc = spawn(process.execPath, [path.join(__dirname, 'ac_test_server.js'), RUN_DIR, String(opts.serverPort)], { stdio: 'ignore', detached: true });
    serverProc.unref();
    let ok = false;
    for (let i = 0; i < 25 && !ok; i++) { await sleep(400); ok = await serverUp(); }
    verdict('the fixture server is up on ' + opts.serverPort, ok, 'root=' + RUN_DIR);
    if (!ok) { out('AS-IF-UNFIXED: ' + passN + ' pass, ' + (failN + 1) + ' fail'); process.exit(1); }
  } else info('server', 'already serving on ' + opts.serverPort + ' (not started by this run — check the root if a fixture 404s)');

  // ---- the arms, per state ----------------------------------------------
  const states = opts.state === 'both' ? ['off', 'on'] : [opts.state];
  for (const st of states) {
    out('');
    out('================ STATE advOpts.noJsApi=' + st.toUpperCase() + ' ================');
    const want = st === 'on';
    const wrote = await setAdvOpts(want);
    info('storage', 'wrote and read back: ' + str(wrote));
    const stored = (wrote && wrote.readBack && typeof wrote.readBack.noJsApi === 'boolean') ? wrote.readBack.noJsApi : null;
    check('the option this state asks for is what the extension itself stored (read back, not assumed)',
      stored === want,
      'chrome.storage.local advOpts.noJsApi read back = ' + str(stored) + ' want=' + want +
      ' (written and read back through the set\'s own worker; the content script reads advOpts once at load, so every tab below is created after this line)');
    const flagSeen = await waitFlag(want);
    if (typeof flagSeen === 'boolean') {
      check('the flag the WORKER holds is the one this state asks for',
        flagSeen === want, 'self.__acNoJsApi=' + str(flagSeen) + ' want=' + want);
    } else {
      // A set whose worker predates the option has nothing to hold — saying so is the
      // measurement, not a failure: the grafted page-side gate is the only gate there.
      info('worker-side flag', 'this set\'s worker does not publish the option (self.__acNoJsApi=' + str(flagSeen) +
        '): the state is carried by the storage read-back above and by the page-side readings below — which is what an as-if-unfixed worker looks like');
    }

    if (opts.arm === 'w') {
      // Arm W opens its OWN tab per sub-measurement: an injected page file cannot be
      // un-injected, so two measurements must not share one isolated world.
      await runArmW(want, extId, extName);
    } else {
      const tab = await openFixtureTab();
      if (!tab) { check('the fixture tab opened', false, URL_TOP); continue; }
      const cx = await mapContexts(tab, extId, extName);
      verdict('both worlds of the fixture document are observable and distinguishable',
        !!(cx.main && cx.iso), 'main=' + str(cx.main) + ' iso=' + str(cx.iso) + ' contexts=' + str(cx.list));
      await runArmS(tab, cx, want);
      await closeTab(tab.tabId);
    }
  }

  // ---- verdict -----------------------------------------------------------
  out('');
  out('================ AS-IF-UNFIXED VERDICT ================');
  results.forEach(r => out((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) out('readings that could not be taken or did not reproduce: ' + gapN + ' (see the [GAP ] lines above)');
  out('AS-IF-UNFIXED: ' + passN + ' pass, ' + failN + ' fail');
  await cleanup();
  process.exit(failN ? 1 : 0);
})().catch(async e => {
  out('FATAL ' + String((e && e.stack) || e).slice(0, 1200));
  out('AS-IF-UNFIXED: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  await cleanup();
  process.exit(1);
});

async function cleanup() {
  try { if (!opts.keepServer && serverProc) serverProc.kill(); } catch (e) { /* gone */ }
  if (browser && !opts.keep) { try { await browser.send('Browser.close', {}); } catch (e) { /* closing */ } }
  if (browser) browser.close();
}

// ------------------------------------------------------------ extensions ---
// chrome://extensions must be fully LOADED before developerPrivate answers: a target
// that was merely created is not enough (measured on this build: getExtensionInfo
// calls back with undefined, so every field reads as unknown — and "unknown" is not
// a state proof). Therefore: background target + settle delay + retries, and the
// Developer-mode pref is turned on first, because in a throwaway profile the
// per-extension toggles are not settable at all without it.
async function configureExtension(id) {
  const ct = await browser.send('Target.createTarget', { url: 'chrome://extensions/', background: true }).catch(() => null);
  await sleep(2500);
  const tgt = (await listTargets()).find(x => (ct && ct.result && x.id === ct.result.targetId) ||
    (x.type === 'page' && (x.url || '').startsWith('chrome://extensions')));
  if (!tgt) return { err: 'no chrome://extensions target could be opened' };
  const dp = await connect(tgt.webSocketDebuggerUrl, 'extensions');
  await dp.send('Runtime.enable', {});
  const infoExpr = 'new Promise(r=>{try{chrome.developerPrivate.getExtensionInfo(' + J(id) +
    ',x=>r(x&&{name:x.name,version:x.version,state:x.state,enabled:x.enabled,path:x.path,' +
    'userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,disableReasons:x.disableReasons}))' +
    '}catch(e){r({err:String(e&&e.message||e)})}})';
  const active = s => !!(s && s.userScriptsAccess && s.userScriptsAccess.isActive);
  const tried = [];
  let st = null;
  for (let i = 0; i < 25; i++) { st = await dp.ev(infoExpr, 9000); if (st && st.state) break; await sleep(400); }
  if (st && st.err) { out('[developerPrivate] ' + str(st) + ' — the fallback proof below is the loaded path from Extensions.loadUnpacked'); }
  if (!active(st)) {
    const pref = await dp.ev('new Promise(r=>{try{chrome.settingsPrivate.setPref("extensions.ui.developer_mode",true,()=>r({ok:1}))}catch(e){r({throw:String(e&&e.message||e)})}})', 9000);
    tried.push(['settingsPrivate.developer_mode', pref]);
    await sleep(1200);
    for (const cfg of [{ userScriptsAccess: true, fileAccess: true }, { enabled: true }]) {
      const body = Object.keys(cfg).map(k => k + ':' + (cfg[k] === true ? 'true' : J(cfg[k]))).join(',');
      const call = await dp.ev('new Promise(res=>{try{chrome.developerPrivate.updateExtensionConfiguration({extensionId:' + J(id) + ',' + body +
        '},()=>res({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})', 9000);
      tried.push([Object.keys(cfg).join('+'), call]);
      for (let i = 0; i < 25; i++) {
        await sleep(300);
        st = await dp.ev(infoExpr, 9000);
        if (cfg.enabled ? (st && st.state === 'ENABLED') : active(st)) break;
      }
    }
  }
  dp.close();
  if (ct && ct.result) { try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) { /* tab already gone */ } }
  return Object.assign({}, st || {}, { tried });
}

async function waitFor(pred, ms, what) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let list = [];
    try { list = await listTargets(); } catch (e) { /* port busy */ }
    const t = list.find(pred);
    if (t) return t;
    await sleep(400);
  }
  throw new Error('target not found in ' + ms + ' ms: ' + what);
}

// -------------------------------------------------------------- storage ----
// Read-modify-write: advOpts is the extension's own key, so an unguarded set
// would delete keys the product writes (and the run would measure a crippled
// config instead of the option). Every value is read back and printed.
async function setAdvOpts(want) {
  const expr = `(async()=>{
    const patch={noJsApi:${want ? 'true' : 'false'},logSw:true,useNative:false};
    let cur={};
    try{const o=await chrome.storage.local.get("advOpts");cur=Object.assign({},(o&&o.advOpts)||{});}catch(e){return{readErr:String(e&&e.message||e)};}
    const next=Object.assign({},cur,patch);
    try{await chrome.storage.local.set({advOpts:next});}catch(e){return{writeErr:String(e&&e.message||e)};}
    let back=null; try{const o=await chrome.storage.local.get("advOpts");back=(o&&o.advOpts)||null;}catch(e){back={readBackErr:String(e&&e.message||e)};}
    return {was:cur,wrote:next,readBack:back};
  })()`;
  const r = await sw.ev(expr, 20000);
  if (!r || r.__exc || r.__cdpTimeout) info('storage write', 'did not answer: ' + str(r));
  return r;
}
async function waitFlag(want) {
  for (let i = 0; i < 12; i++) {
    const v = await sw.ev('(()=>{try{return (typeof self.__acNoJsApi==="boolean")?self.__acNoJsApi:("unset:"+typeof self.__acNoJsApi)}catch(e){return "err"}})()');
    if (v === want) return v;
    if (typeof v === 'string' && v.startsWith('unset')) { await sleep(250); continue; }
    if (typeof v === 'boolean') return v;
    await sleep(250);
  }
  return await sw.ev('(()=>{try{return (typeof self.__acNoJsApi==="boolean")?self.__acNoJsApi:null}catch(e){return null}})()');
}

// ----------------------------------------------------------------- tabs ----
async function openFixtureTab() {
  const closed = await sw.ev(`(async()=>{try{const ts=await chrome.tabs.query({url:${J(URL_TOP)}});if(ts.length)await chrome.tabs.remove(ts.map(t=>t.id));return ts.length;}catch(e){return{err:String(e)}}})()`);
  if (closed) info('tab', 'closed ' + str(closed) + ' stale fixture tab(s) — a tab opened before the flag changed carries the old world');
  const t = await browser.send('Target.createTarget', { url: URL_TOP });
  let pageT;
  try { pageT = await waitFor(x => x.type === 'page' && (x.url || '') === URL_TOP && x.webSocketDebuggerUrl, 20000, 'fixture page'); }
  catch (e) { out('[tab] ' + String(e && e.message || e)); return null; }
  const page = await connect(pageT.webSocketDebuggerUrl, 'page');
  await page.send('Runtime.enable', {});
  for (let i = 0; i < 30; i++) { if (await page.ev('!!window.__acAsif', 6000) === true) break; await sleep(300); }
  const tabId = await sw.ev(`(async()=>{try{const ts=await chrome.tabs.query({url:${J(URL_TOP)}});return ts.length?ts[ts.length-1].id:null;}catch(e){return null}})()`);
  if (!tabId) { page.close(); out('[tab] the fixture tab has no chrome.tabs id'); return null; }
  await sw.ev(`(async()=>{try{await chrome.tabs.update(${tabId},{active:true});}catch(e){}})()`).catch(() => {});
  await sleep(400);
  return { page, pageT, tabId, url: URL_TOP };
}
async function closeTab(tabId) {
  try { await sw.ev(`(async()=>{try{await chrome.tabs.remove(${tabId});return 1}catch(e){return 0}})()`); } catch (e) { /* already closed */ }
}

// ------------------------------------------------------------- contexts ----
async function mapContexts(tab, extId, extName) {
  await sleep(600);
  const list = tab.page.ctxs.map(c => ({ id: c.id, origin: c.origin, name: c.name || null, auxDefault: !!(c.auxData && c.auxData.isDefault) }));
  out('contexts: ' + str(list));
  let main = null, iso = null;
  for (const c of tab.page.ctxs.slice().reverse()) {
    const href = await tab.page.ev('(()=>{try{return location.href}catch(e){return null}})()', 6000, c.id);
    const live = typeof href === 'string' && href === tab.url;
    // Origin is the discriminator; the context `name` is the extension name in this
    // build (measured), so it is printed and never required: requiring it would make
    // a Chrome-side rename of that field look like "the content script vanished".
    const isExt = c.origin === 'chrome-extension://' + extId;
    const mark = live ? await tab.page.ev('typeof window.__acAsif', 6000, c.id) : null;
    if (live && !isExt && mark === 'object' && main === null) main = c.id;
    if (isExt && live && iso === null) iso = c.id;
  }
  return { main, iso, list };
}
function where(cx, cid) {
  const c = cx.list.find(x => x.id === cid);
  return 'contextId=' + str(cid) + ' origin=' + str(c && c.origin) + ' name=' + str(c && c.name);
}

// -------------------------------------------------------------- arm W ------
// shared isolated-world reader: ONE function so a reading can never be taken in
// the wrong world without the printed contextId giving it away.
async function readIsolatedSurface(page, cx, label) {
  if (!cx || !cx.iso) {
    out('isolated world [' + label + ']: NO ISOLATED CONTEXT — reading skipped, not guessed  ' + where(cx, cx.main));
    return null;
  }
  const v = await page.ev(`(()=>{const o={};const g=(n,f)=>{try{o[n]=f()}catch(e){o[n]='ERR'};};
    g('code9843',()=>typeof window.__code_9843uhi3r8d383); g('FN',()=>typeof window.FN); g('runInPageCtx',()=>typeof window.runInPageCtx);
    g('docF42',()=>typeof document.__acF42); g('docF42T',()=>document.__acF42T===undefined?null:document.__acF42T);
    g('tok',()=>(typeof window.__acProbeTok==="string"?("string len "+window.__acProbeTok.length):String(window.__acProbeTok)));
    g('boot',()=>typeof window.__acF42GraftedBoot); g('bootCurrent',()=>typeof window.__acF42Boot);
    g('docF42I',()=>typeof document.__acF42I);
    return o})()`, 9000, cx.iso);
  out('isolated world [' + label + ']: ' + str(v) + '  ' + where(cx, cx.iso));
  return v;
}

// An extension page to send a real runtime message FROM. The gated worker cases
// authenticate their sender (sw.js: a sender.id that is not ours is ignored), so a
// web page cannot exercise them; a sandbox page is tried first because it is the
// lightest document this extension owns, main.html only as a fallback.
async function openExtPageTab(extId) {
  for (const cand of ['file23.html', 'main.html']) {
    const url = 'chrome-extension://' + extId + '/' + cand;
    let pageT = null;
    try {
      const t = await browser.send('Target.createTarget', { url, background: true });
      pageT = await waitFor(x => x.id === t.result.targetId, 15000, cand);
    } catch (e) { out('[ext page] ' + cand + ': no target (' + str(String(e && e.message || e)) + ')'); continue; }
    const page = await connect(pageT.webSocketDebuggerUrl, 'extpage');
    await page.send('Runtime.enable', {});
    let can = null;
    for (let i = 0; i < 20 && !(can && can.sendMessage === 'function'); i++) {
      can = await page.ev('(()=>{try{return{rt:typeof chrome,sendMessage:(typeof chrome!=="undefined"&&chrome.runtime)?typeof chrome.runtime.sendMessage:"no-runtime",pageShim:(typeof chrome!=="undefined"&&chrome.tabs)?typeof chrome.tabs.executeScript:"no-tabs"}}catch(e){return{err:String(e)}}})()', 6000);
      await sleep(300);
    }
    out('[ext page] ' + url + ' — chrome.runtime.sendMessage=' + str(can) +
      ' (pageShim = typeof chrome.tabs.executeScript, the mv3_shim.js polyfill the product itself calls)');
    if (can && can.sendMessage === 'function') return { page, url, can, targetId: pageT.id };
    page.close();
    try { await browser.send('Target.closeTarget', { targetId: pageT.id }); } catch (e) { /* already gone */ }
  }
  return null;
}

async function runArmW(wantOn, extId, extName) {
  // ------------------------------------------------------------------ source
  // WHICH of the worker's own paths can the option reach at all is a property of
  // the running code, so it is READ from the worker instead of inferred from the
  // repo: the two helpers that actually inject, plus the shim that dispatches to
  // them. A path whose body never mentions the gate cannot be refused by it.
  const src = await sw.ev('(()=>{const t=f=>{try{return typeof f==="function"?f.toString():"MISSING"}catch(e){return"ERR:"+e}};' +
    'return{execFile:t(typeof __acExecScriptFile!=="undefined"?__acExecScriptFile:null),' +
    'injectCode:t(typeof __acInjectCode!=="undefined"?__acInjectCode:null),' +
    'shim:t(chrome.tabs&&chrome.tabs.executeScript)}})()', 15000);
  const usesGate = s => typeof s === 'string' && /__acJsApiGate|__acJsApiKnownOff/.test(s);
  const usesScripting = s => typeof s === 'string' && /scripting\.executeScript/.test(s);
  out('worker injection helpers, read as source from the worker itself:');
  for (const k of ['execFile', 'injectCode', 'shim']) {
    const s = (src && src[k]) || '';
    out('  ' + k + ': bytes=' + s.length + '  calls chrome.scripting.executeScript=' + usesScripting(s) +
      '  consults the option gate=' + usesGate(s) + '  head=' + str(String(s).replace(/\s+/g, ' ').slice(0, 180)));
  }

  // ------------------------------------------------- W1: worker-side shim path
  out('--- W1: the worker\'s OWN chrome.tabs.executeScript shim (the call file70 _3e makes: _wj(tab,{allFrames,matchAboutBlank,file:"file43.js"})) ---');
  const t1 = await openFixtureTab();
  if (!t1) check('W1: the fixture tab opened', false, URL_TOP);
  else {
    const cx = await mapContexts(t1, extId, extName);
    check('W1: both worlds of the fixture document are observable and distinguishable',
      !!(cx.main && cx.iso), 'main=' + str(cx.main) + ' iso=' + str(cx.iso));
    const mainMark = await t1.page.ev('typeof window.__acAsif + "/" + typeof window.FN', 6000, cx.main);
    const isoMark = cx.iso ? await t1.page.ev('typeof window.__acAsif + "/" + typeof window.FN', 6000, cx.iso) : 'NO-ISO-CONTEXT';
    check('W1: world rule — the page marker lives ONLY in MAIN and the injected name ONLY in the isolated world',
      String(mainMark).split('/')[0] === 'object' && String(isoMark).split('/')[0] === 'undefined',
      'MAIN: __acAsif/FN = ' + str(mainMark) + ' ' + where(cx, cx.main) + ' | ISOLATED: ' + str(isoMark) + ' ' + where(cx, cx.iso));

    const geom = await t1.page.ev('window.__acAsif.pointFor(' + J('wframe') + ')', 8000, cx.main);
    out('ask geometry: ' + str(geom) + '  ' + where(cx, cx.main));
    if (!geom || geom.err || !geom.css) {
      check('W1: the fixture IFRAME is measurable', false, str(geom));
    } else {
      const ask = [Math.round(geom.css[0] * geom.dpr), Math.round(geom.css[1] * geom.dpr)];
      out('ask point: css=' + str(geom.css) + ' dpr=' + str(geom.dpr) + ' -> device=' + str(ask) +
        ' (file43 divides the runtime-path point by dpr, so an ask is asked in DEVICE px)');
      await t1.page.ev('window.__acAsif.reset()', 6000, cx.main);
      const before = await readIsolatedSurface(t1.page, cx, 'W1 before the injection');

      const logAt = sw.logs.length;
      const inj = await sw.ev(`new Promise(res=>{
        const details={allFrames:true,matchAboutBlank:true,file:"file43.js"};
        let done=false; const fin=v=>{if(done)return;done=true;res(v)};
        const to=setTimeout(()=>fin({timeout:5000}),5000);
        try{
          if(typeof _wj==="function"){
            _wj(${t1.tabId},details)(
              r=>{clearTimeout(to);fin({path:"_wj",resolved:(r===null?"null":r)});},
              e=>{clearTimeout(to);fin({path:"_wj",rejected:String(e&&e.message||e)});});
          } else if (chrome.tabs && typeof chrome.tabs.executeScript==="function"){
            chrome.tabs.executeScript(${t1.tabId},details,(g)=>{clearTimeout(to);fin({path:"tabs.executeScript-fallback",cb:(g===null?"null":g)});});
          } else fin({noFn:{wj:typeof _wj,tabsExec:typeof (chrome.tabs&&chrome.tabs.executeScript)}});
        }catch(e){clearTimeout(to);fin({throw:String(e&&e.message||e)});}
      })`, 20000);
      await sleep(350);
      const lines = sw.logs.slice(logAt);
      const marker = lines.filter(l => /JS API disabled by option/.test(l));
      out('W1 worker injection call: ' + str(inj) + '  (caller: the set\'s own worker; _3e itself is not called — it needs a physical cursor)');
      out('W1 SW console lines from that call: ' + (lines.length ? str(lines).slice(0, 500) : '(none)'));
      out('W1 refusal marker lines ("JS API disabled by option"): ' + (marker.length ? str(marker) : 'NONE'));

      const asked = await sw.ev(`(async()=>{
        const tk="_asif"+Math.random().toString(36).slice(2)+(Date.now()+"").toString(36);
        const b=await new Promise(r=>{let d=false;const f=v=>{if(d)return;d=true;r(v)};
          try{chrome.tabs.sendMessage(${t1.tabId},{acProbeTok:tk},{},x=>f({lastError:(chrome.runtime.lastError&&chrome.runtime.lastError.message)||null,x:(x===undefined?null:x)}));}
          catch(e){f({throw:String(e&&e.message||e)});} setTimeout(()=>f({timeout:1500}),1500);});
        const a=await new Promise(r=>{let d=false;const f=v=>{if(d)return;d=true;r(v)};
          try{chrome.tabs.sendMessage(${t1.tabId},{acProbeStart:1,viewportPoint:${J(ask)},smartMode:false,token:tk},{frameId:0},
            x=>f({lastError:(chrome.runtime.lastError&&chrome.runtime.lastError.message)||null,answer:(x===undefined?null:x)}));}
          catch(e){f({throw:String(e&&e.message||e)});} setTimeout(()=>f({timeout:4000}),4000);});
        return {token:tk,broadcast:b,ask:a};
      })()`, 25000);
      out('W1 probe request (shaped as _3e sends it): token=' + str(asked && asked.token) +
        ' broadcast=' + str(asked && asked.broadcast) + ' top sendResponse=' + str(asked && asked.ask).slice(0, 300));
      await sleep(700);

      const after = await readIsolatedSurface(t1.page, cx, 'W1 after the injection and the ask');
      const st = await t1.page.ev('window.__acAsif ? window.__acAsif.state() : {noProbe:{href:location.href,ready:document.readyState}}', 9000, cx.main);
      out('W1 MAIN world after the ask: ' + str(st).slice(0, 700) + '  ' + where(cx, cx.main));
      const posts = (st && st.posts) || [];
      const mine = posts.filter(p => p.token && asked && p.token === asked.token);
      const childEntries = posts.filter(p => p.first && String(p.first).indexOf(CHILD_MARKER) >= 0);
      const reached = !!(after && after.code9843 !== 'undefined');

      if (wantOn) {
        check('ON: the page never receives the page-side file through the worker shim path',
          !reached && posts.length === 0,
          'expected typeof window.__code_9843uhi3r8d383 = "undefined" and no {elemsFromPoint,token} post; got marker=' +
          str(after && after.code9843) + ' posts=' + posts.length + ' with our token=' + mine.length +
          ' (call=' + str(inj) + ', marker lines=' + (marker.length || 'NONE') + ') ' + where(cx, cx.iso) +
          (reached ? ' | the worker\'s own shim calls chrome.scripting.executeScript directly (see the source lines above): the option gate sits on the RUNTIME-MESSAGE case in sw.js, not on this path' : ''));
        check('ON: the pre-fix page-side answer shape never appeared in MAIN',
          posts.length === 0,
          '{elemsFromPoint,token} posts=' + posts.length + ' with OUR token=' + mine.length + '  ' + where(cx, cx.main));
        if (!marker.length && !reached) gap('ON: no "JS API disabled by option" line reached the SW console for this call',
          'the injection was still refused (' + str(inj) + ') but nothing proved it was the OPTION: advOpts.logSw is set by this run and read live by storage.onChanged, so the marker line is what such a refusal must print');
        if (!marker.length && reached) info('ON: no refusal marker line for this call — none was expected',
          'the file arrived, so nothing was refused and the absence is consistent; the gate that was meant to cover page scripting sits on the RUNTIME-MESSAGE case in sw.js, while this path is the worker\'s own prelude shim (source printed above)');
      } else {
        check('OFF: the worker injected the page file (the isolated world has the file43 marker)',
          reached,
          'typeof window.__code_9843uhi3r8d383 before=' + str(before && before.code9843) + ' after=' + str(after && after.code9843) +
          ' (file43 sets it to true itself, so any type but "undefined" means the file ran)  ' + where(cx, cx.iso));
        if (opts.vintage === 'prefix') {
          check('OFF: the pre-fix page-side answer shape reached the TOP frame MAIN world with the driver token',
            mine.length > 0,
            'looked for: a window post carrying an "elemsFromPoint" ARRAY plus a "token" equal to the probe token; seen=' + str(mine).slice(0, 400) +
            ' all posts=' + str(posts).slice(0, 400) + '  ' + where(cx, cx.main));
          check('OFF: that answer carries an entry only the CHILD document can produce',
            childEntries.length > 0,
            'entry whose src contains "' + CHILD_MARKER + '" (only the child walk can record that link): ' + str(childEntries).slice(0, 300) + '  ' + where(cx, cx.main));
          if (!mine.length) gap('OFF: the pre-fix answer never appeared',
            'the isolated world did get the file (marker=' + str(after && after.code9843) + ') and no {elemsFromPoint,token} post reached MAIN: ' + str(posts).slice(0, 300));
        } else {
          check('OFF (shipped tree): the same ask produces NO {elemsFromPoint,token} post — that is what the current build reports for the shape',
            posts.length === 0,
            'the current file43 answers over chrome.runtime, so MAIN is blind to it; posts=' + str(posts).slice(0, 300) + '  ' + where(cx, cx.main) +
            ' | the isolated world DOES have the file: ' + str(after && after.code9843));
        }
      }
      info('W1 the top frame sendResponse of the ask', str(asked && asked.ask && asked.ask.answer).slice(0, 300) +
        ' (for the current protocol that is the TOP frame list only — the authoritative chain is the SW aggregation inside _3e, which needs a physical cursor and stays unverified here)');
    }
    await closeTab(t1.tabId);
  }

  // ------------------------------------- W2: the option-gated runtime message
  out('--- W2: the option-gated worker case: the {cmd:"execScript"} runtime message an EXTENSION PAGE sends (mv3_shim.js → sw.js case "execScript", the case the gate was put in front of) ---');
  const t2 = await openFixtureTab();
  if (!t2) check('W2: the fixture tab opened', false, URL_TOP);
  else {
    const cx2 = await mapContexts(t2, extId, extName);
    check('W2: the fixture document is observable in both worlds', !!(cx2.main && cx2.iso), 'main=' + str(cx2.main) + ' iso=' + str(cx2.iso));
    const before2 = await readIsolatedSurface(t2.page, cx2, 'W2 before the gated message');
    const page = await openExtPageTab(extId);
    let res = null, how = '', marker2 = [], shimRes = 'NO-EXT-PAGE', afterRaw = null;
    if (page) {
      const logAt = sw.logs.length;
      // The exact wire shape mv3_shim.js uses (sw.js switches on msg.CMD, not msg.type).
      res = await page.page.ev(`new Promise(res=>{try{chrome.runtime.sendMessage({cmd:"execScript",tabId:${t2.tabId},allFrames:true,files:["file43.js"]},
        x=>res({answer:(x===undefined?null:x),lastError:(chrome.runtime.lastError&&chrome.runtime.lastError.message)||null}))}catch(e){res({throw:String(e&&e.message||e)})}
        setTimeout(()=>res({timeout:8000}),8000)})`, 25000);
      marker2 = sw.logs.slice(logAt).filter(l => /JS API disabled by option/.test(l));
      how = 'wire message {cmd:"execScript"} from ' + page.url;
      // Read the world BEFORE the shim call below, so "the gated message installed
      // nothing" can be attributed to that message alone.
      afterRaw = await readIsolatedSurface(t2.page, cx2, 'W2 immediately after the raw gated message (before the shim call)');
      // The same call through the page-side shim the product itself uses, printed
      // because the shim turns a refusal into cb(null): it shows what a caller sees.
      shimRes = await page.page.ev(`new Promise(res=>{try{
        if(!(chrome.tabs&&typeof chrome.tabs.executeScript==="function"))return res({noShim:true,tabs:typeof chrome!=="undefined"?typeof chrome.tabs:"no-chrome"});
        const srcHead=String(chrome.tabs.executeScript).replace(/\\s+/g,' ').slice(0,120);
        chrome.tabs.executeScript(${t2.tabId},{file:"file43.js",allFrames:true},g=>res({cb:(g===null?"null":g),le:(chrome.runtime.lastError&&chrome.runtime.lastError.message)||null,shimIs:srcHead}));
      }catch(e){res({throw:String(e&&e.message||e)})} setTimeout(()=>res({timeout:8000}),8000)})`, 25000);
      page.page.close();
      try { await browser.send('Target.closeTarget', { targetId: page.targetId }); } catch (e) { /* tab already gone */ }
    } else {
      gap('W2: no extension page could send the gated runtime message',
        'file23.html and main.html both failed to provide chrome.runtime.sendMessage; falling back to a DIRECT call of the SW\'s own listener (labelled below, not a wire message)');
      const logAt = sw.logs.length;
      res = await sw.ev(`new Promise(res=>{try{__acOnRuntimeMessage({cmd:"execScript",tabId:${t2.tabId},allFrames:true,files:["file43.js"]},
        {id:chrome.runtime.id},r=>res({answer:(r===undefined?null:r)}))}catch(e){res({throw:String(e&&e.message||e)})}
        setTimeout(()=>res({timeout:8000}),8000)})`, 25000);
      marker2 = sw.logs.slice(logAt).filter(l => /JS API disabled by option/.test(l));
      how = 'DIRECT call of the named listener __acOnRuntimeMessage in the SW (not a wire message)';
    }
    await sleep(350);
    const after2 = await readIsolatedSurface(t2.page, cx2, 'W2 after the page-side shim call');
    const err = res && res.answer && res.answer.error;
    // Attribution: the RAW gated message is the subject of the assertion, so its own
    // reading is what decides; the reading after the shim call is printed next to it.
    const reachedRaw = afterRaw ? (afterRaw.code9843 !== 'undefined') : null;
    const reached2 = !!(after2 && after2.code9843 !== 'undefined');
    out('W2 gated call answer: ' + str(res) + '  (via ' + how + ')');
    out('W2 page-side shim (mv3_shim.js chrome.tabs.executeScript) reports: ' + str(shimRes) +
      '  — a refusal reaches a product caller as cb(null), which is why the raw answer above is what is asserted' +
      ' (the "pageShim" probe above runs while main.html is still loading, so it can read "undefined"; shimIs is the function actually called)');
    out('W2 refusal marker lines: ' + (marker2.length ? str(marker2) : 'NONE'));
    if (wantOn) {
      check('ON: the option-gated worker case refuses and installs nothing',
        String(err || '').indexOf('JS API disabled by option') >= 0 && reachedRaw === false,
        'expected answer.error containing "JS API disabled by option" and typeof window.__code_9843uhi3r8d383 = "undefined"; got error=' +
        str(err) + ' marker after the gated message=' + str(afterRaw && afterRaw.code9843) +
        ' (before=' + str(before2 && before2.code9843) + ', after the shim call=' + str(after2 && after2.code9843) + ') ' +
        where(cx2, cx2.iso) + ' | marker lines=' + (marker2.length || 'NONE'));
    } else {
      check('OFF: the same gated message is answered without a refusal and the file runs in the isolated world',
        !err && !res.lastError && reachedRaw === true,
        'answer=' + str(res) + ' marker before=' + str(before2 && before2.code9843) + ' after=' + str(afterRaw && afterRaw.code9843) +
        ' (and after the shim call ' + str(after2 && after2.code9843) + ')  ' + where(cx2, cx2.iso));
    }
    await closeTab(t2.tabId);
  }
}

// -------------------------------------------------------------- arm S ------
async function runArmS(tab, cx, wantOn) {
  const isoRead = async label => readIsolatedSurface(tab.page, cx, label);
  const mainMark = await tab.page.ev('typeof window.__acAsif + "/" + typeof window.FN', 6000, cx.main);
  const isoMark = cx.iso ? await tab.page.ev('typeof window.__acAsif + "/" + typeof window.FN', 6000, cx.iso) : 'NO-ISO-CONTEXT';
  check('world rule — the page marker lives ONLY in MAIN and window.FN is read ONLY in the isolated world',
    String(mainMark).split('/')[0] === 'object' && String(isoMark).split('/')[0] === 'undefined',
    'MAIN: __acAsif/FN = ' + str(mainMark) + ' ' + where(cx, cx.main) + ' | ISOLATED: __acAsif/FN = ' + str(isoMark) + ' ' + where(cx, cx.iso));

  await tab.page.ev('window.__acAsif.reset()', 6000, cx.main);
  const base = cx.iso ? await isoRead('fresh tab, before any post') : 'NO-ISO-CONTEXT';

  // 1) a JUNK post first: if the heartbeat moves for that too, the __acF42T reading
  //    is not attributable to our post and must be reported as inconclusive.
  const junk = await postAndRead(tab, cx, { type: 'acAsifJunk', id: 'junk-' + Math.random().toString(36).slice(2) }, 'junk post');
  // 2) the shape the removed page-visible bridge answered.
  const api = await postAndRead(tab, cx, {
    type: 'acUserApi', id: 'asif-api-' + Math.random().toString(36).slice(2),
    props: ['getTabIds'], args: ['#currentTab'], scriptId: 'asif-' + Math.random().toString(36).slice(2),
  }, 'acUserApi post');
  // 3) the second shape of the same bridge, reported separately.
  const mw = await postAndRead(tab, cx, {
    type: 'acMainWorld', id: 'asif-mw-' + Math.random().toString(36).slice(2), code: '1+1',
  }, 'acMainWorld post');

  const replies = (api.state && api.state.replies) || [];
  // ONLY the relay's own reply types count as an answer. The page's listener also
  // records the request we posted (a page postMessage is delivered to the page
  // itself), so filtering by id alone would count our own post as "an answer".
  const apiReplies = replies.filter(r => r.id === api.id && r.type === 'acUserApiRes');
  const mwReplies = replies.filter(r => r.id === mw.id && r.type === 'acMainWorldRes');
  const installed = !!(base && base.FN === 'function' && base.runInPageCtx === 'function' && base.docF42 === 'boolean');
  const heartbeatMoved = (a) => a && typeof a.before === 'number' && typeof a.after === 'number' && a.after !== a.before;

  if (wantOn) {
    check('ON: the static content script installed NOTHING in the page',
      !!(base && base.FN === 'undefined' && base.runInPageCtx === 'undefined' && base.docF42 === 'undefined' && base.docF42T === null),
      'names looked for: window.FN, window.runInPageCtx, document.__acF42/__acF42T/__acF42I → ' + str(base) + '  ' + where(cx, cx.iso));
    check('ON: the page-posted pre-fix shapes are answered by nobody',
      apiReplies.length === 0 && mwReplies.length === 0,
      'reply for {type:"acUserApi"} id=' + str(api.id) + ': ' + str(apiReplies) + '; reply for {type:"acMainWorld"} id=' + str(mw.id) + ': ' + str(mwReplies) +
      '  ' + where(cx, cx.main));
    check('ON: the page post left no trace in the document',
      api.after === null || api.after === undefined,
      'document.__acF42T stayed ' + str(api.after) + ' after the post; junk post also left ' + str(junk.after) + '  ' + where(cx, cx.iso));
    return;
  }

  // ---- OFF ----
  if (opts.vintage === 'prefix') {
    check('OFF: the pre-fix static content script is installed in the page (the reproduction)',
      installed,
      'names detected: window.FN=' + str(base && base.FN) + ', window.runInPageCtx=' + str(base && base.runInPageCtx) +
      ', document.__acF42=' + str(base && base.docF42) + ', document.__acF42T=' + str(base && base.docF42T) +
      ' — all in the extension isolated world ' + where(cx, cx.iso));
    check('OFF: the page-visible ACtl postMessage bridge is LIVE — a page post gets an answer',
      apiReplies.length > 0,
      'shape: the page posts {type:"acUserApi",id,props,args}; the pre-fix relay answers with window.postMessage({type:"acUserApiRes",id,...}) into MAIN. ' +
      'seen=' + str(apiReplies) + '  ' + where(cx, cx.main) + '  (all replies: ' + str(replies).slice(0, 300) + ')');
    if (!apiReplies.length) {
      gap('OFF: no acUserApiRes answer arrived for the page post',
        'the relay may need more than this fixture (the answer comes from the worker behind the relay). ' +
        'acMainWorld replies=' + str(mwReplies) + ' junk=' + str(junk));
    }
    const movedByUs = heartbeatMoved(api);
    const movedByJunk = heartbeatMoved(junk);
    if (movedByUs && !movedByJunk) {
      check('OFF (supporting): that same post, and only that post, moved document.__acF42T in the isolated world',
        true, 'before=' + str(api.before) + ' after=' + str(api.after) + ' (Δ=' + (api.after - api.before) + ' ms); junk post left ' +
        str(junk.before) + '→' + str(junk.after) + '  ' + where(cx, cx.iso));
    } else {
      gap('OFF (supporting): the document.__acF42T movement is not attributable',
        'our post ' + str(api.before) + '→' + str(api.after) + ', junk ' + str(junk.before) + '→' + str(junk.after) +
        ' — the 10 s heartbeat also writes that field, so a move needs the junk post to stay still; ' + where(cx, cx.iso));
    }
    info('the second shape of the same bridge', '{type:"acMainWorld"} reply=' + str(mwReplies) + ' ' + where(cx, cx.main));
    return;
  }

  // control: what the shipped tree reports for the same shapes
  check('OFF (shipped tree): window.FN / window.runInPageCtx are installed — so those names alone do NOT tell the vintages apart',
    installed, 'names: ' + str(base) + '  ' + where(cx, cx.iso));
  check('OFF (shipped tree): a page-posted {type:"acUserApi"} gets NO answer — the current file42 has no such relay',
    apiReplies.length === 0 && mwReplies.length === 0,
    'replies=' + str(replies).slice(0, 300) + '  ' + where(cx, cx.main) +
    ' | document.__acF42T before=' + str(api.before) + ' after=' + str(api.after) + ' (a page post does not move it) ' + where(cx, cx.iso));
}

async function postAndRead(tab, cx, msg, label) {
  if (!cx.iso) {
    // No isolated context means there is nothing to read: report it as such rather
    // than evaluating in MAIN and printing a MAIN reading under an "isolated" label.
    out('[' + label + '] id=' + str(msg.id) + ' posted from MAIN: no isolated context to read — ' + str(msg.type) + '  ' + where(cx, cx.main));
    const state = await tab.page.ev('window.__acAsif.state()', 8000, cx.main);
    return { before: 'NO-ISO-CONTEXT', after: 'NO-ISO-CONTEXT', state, id: msg.id };
  }
  // The heartbeat field is read through the SAME reader as every other isolated-world
  // value (readIsolatedSurface): one reader, one context, no second implementation
  // that can quietly evaluate somewhere else. A failed read is printed, never turned
  // into null (an unreadable value and an absent value are different statements).
  const read = async (tag) => {
    const v = await readIsolatedSurface(tab.page, cx, label + ' / ' + tag);
    if (!v || v.err) { out('[' + label + '] isolated read failed for ' + tag + ': ' + str(v)); return { t: 'READ-FAILED', g: 'READ-FAILED' }; }
    return { t: v.docF42T, g: v.docF42 };
  };
  const b = await read('before');
  await tab.page.ev('window.__acAsif.post(' + J(msg) + ')', 8000, cx.main);
  await sleep(1200);
  const a = await read('after');
  const state = await tab.page.ev('window.__acAsif.state()', 8000, cx.main);
  out('[' + label + '] id=' + str(msg.id) + ' posted from MAIN: document.__acF42T ' + str(b.t) + ' → ' + str(a.t) +
    '   ' + where(cx, cx.iso) + '  | MAIN saw so far=' + str((state && state.replies) || []).slice(0, 220) + '  ' + where(cx, cx.main));
  return { before: b.t, after: a.t, state, id: msg.id };
}

// ------------------------------------------------------------- server ------
async function serverUp() {
  return new Promise(res => {
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/__ac_hits', r => { res(r.statusCode === 200); r.resume(); });
    rq.on('error', () => res(false));
    rq.setTimeout(1200, () => { rq.destroy(new Error('timeout')); });
  });
}
