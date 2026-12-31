// cdp_api_test_run.js - live driver that runs the 23-case ACtl API suite (Test/SCRIPTING-API-TEST.js) over the REAL Run Script transport (SW -> file42 -> USER_SCRIPT world).
//
// WHY: the page-side suite is only meaningful when it is dispatched exactly as the runScript action
// does - chrome.tabs.sendMessage {scriptId,funcCode,args,tabId,targetTabs,trigInstId} into file42's
// scriptId branch - so this tool plays only the SW dispatcher role (no chrome.* from the page, no
// emulated ACtl) and judges what the suite prints: it proves the build under test is the bytes on
// disk and "Allow user scripts" is ON, that the fixture really loaded, that console capture is live
// (AC-CANARY), that the suite's own SUMMARY line says 23/23 with every case PASSing, and that the
// 2026-12-28 result guards ("mismatch dropped", "[AC-DUP]", 120 s stall) stayed silent.
//
// Usage:
//   node Test/cdp_api_test_run.js [cdpPort] [serverPort] [--test FILE] [--host PAGE] [--ext-dir DIR] [--ac-id ID] [--desktop DIR] [--reload] [--timeout SECONDS] [--no-close]
// Requires: Chrome Dev already running on --remote-debugging-port (never launched or killed), the extension loadable, Test/ served (the tool spawns Test/ac_test_server.js itself and hard-fails when it never binds).
// Exit: [PASS]/[FAIL]/[GAP ] lines plus "API RUN: N pass, M fail" and the verbatim SUMMARY line; 0 with 0 FAIL, 1 on any FAIL. Writes only AC-API-TEST.txt under --desktop; nothing in the repo.
'use strict';
/* ============================================================================
 * cdp_api_test_run.js — live driver for the 23-case ACtl API suite.
 *
 * WHY: Test/SCRIPTING-API-TEST.js is a page-side self-test of the whole ACtl API
 * and it is only meaningful on the REAL Run Script path: the service worker sends
 *   chrome.tabs.sendMessage(tab, {scriptId, funcCode, args, tabId, targetTabs, trigInstId})
 * → file42.js scriptId branch → chrome.userScripts (USER_SCRIPT world). Nothing here
 * calls chrome.* from the page, and no ACtl function is emulated: the driver only
 * plays the role of the SW's runScript dispatcher, with the shipped message shape.
 *
 * What it verifies (and why each check is there):
 *   1. the build under test is the one on disk (--reload: unload + loadUnpacked,
 *      so tested bytes == mv3-build/ bytes) and "Allow user scripts" is ON;
 *   2. the tab really loaded the local fixture (a chrome-error page produced
 *      meaningless FAILs once before — see Test/LIVE-BASELINE.md §9b run ledger);
 *   3. console capture works, proven by an AC-CANARY line (a dead capture would
 *      silently "lose" the summary and look like a stall);
 *   4. the suite's own summary line, quoted verbatim — 23/23 or it is a FAIL;
 *   5. no dedup/result-guard fallout from the 2026-12-28 hardening: zero SW lines
 *      matching "mismatch dropped", "[AC-DUP]" or "STUCK", and the whole round
 *      trip under the 120 s stall threshold the SW guard itself warns about.
 *
 * usage: node Test/cdp_api_test_run.js [cdpPort] [serverPort]
 *            [--test FILE] [--host PAGE] [--ext-dir DIR] [--ac-id ID]
 *            [--desktop DIR] [--reload] [--timeout SECONDS] [--no-close]
 * Requires: Chrome Dev already running with --remote-debugging-port (the tool
 * never launches and never kills a browser), the extension loadable, and this
 * folder served (the tool starts Test/ac_test_server.js itself when the port is
 * closed, and hard-fails when it never binds). Writes: only --desktop
 * (AC-API-TEST.txt, the suite's own saveURL target) and nothing in the repo.
 * Exit: 0 with 0 FAIL, 1 on any FAIL.
 * ========================================================================== */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SERVER = path.join(__dirname, 'ac_test_server.js');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const APPROVED_TEMP = require('path').join(process.env.TEMP || require('os').tmpdir(), 'opencode');

const args = process.argv.slice(2);
const opts = {
  port: '9223', serverPort: '18777',
  test: path.join(__dirname, 'SCRIPTING-API-TEST.js'),
  host: 'ac_api_host.html',
  extDir: path.join(REPO, 'mv3-build'),
  acId: DEFAULT_EXT_ID,
  desktop: APPROVED_TEMP,
  reload: false, close: true, timeout: 180,
};
let pos = 0;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--test') opts.test = args[++i];
  else if (a === '--host') opts.host = args[++i];
  else if (a === '--ext-dir') opts.extDir = args[++i];
  else if (a === '--ac-id') opts.acId = args[++i];
  else if (a === '--desktop') opts.desktop = args[++i];
  else if (a === '--reload') opts.reload = true;
  else if (a === '--no-close') opts.close = false;
  else if (a === '--timeout') opts.timeout = Math.max(30, Number(args[++i]) || 180);
  else if (!a.startsWith('--')) { if (pos++ === 0) opts.port = a; else opts.serverPort = a; }
}
opts.extDir = path.resolve(opts.extDir);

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
    async ev(expression, ms) {
      const cap = ms || 20000;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap });
          const rr = r.result || {};
          if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 300) };
          return rr.result ? rr.result.value : undefined;
        })(),
        sleep(cap + 2000).then(() => ({ __cdpTimeout: cap + 2000 })),
      ]);
    },
  };
}

async function serverUp() {
  return new Promise(res => {
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/' + opts.host, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => res(r.statusCode === 200 && /AC API host page|AutoControl API host page/i.test(d)));
    });
    rq.on('error', () => res(false));
    rq.setTimeout(1500, () => { rq.destroy(); res(false); });
  });
}
const listTargets = async () => JSON.parse(await get('/json/list'));

let passN = 0, failN = 0, gapN = 0;
function check(name, ok, detail) {
  (ok ? passN++ : failN++);
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + detail : ''));
}
function gap(n, d) { gapN++; console.log('[GAP ] ' + n + (d ? ' — ' + d : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  if (!fs.existsSync(opts.test)) throw new Error('no such --test file: ' + opts.test);
  if (!fs.existsSync(opts.extDir)) throw new Error('no such --ext-dir: ' + opts.extDir);
  if (!fs.existsSync(opts.desktop)) throw new Error('no such --desktop (the suite writes AC-API-TEST.txt there): ' + opts.desktop);
  info('run', 'test=' + path.basename(opts.test) + ' build=' + opts.extDir + ' cdp=' + opts.port +
    ' browser=' + ver.Browser + ' timeout=' + opts.timeout + 's');
  const browser = await connect(ver.webSocketDebuggerUrl);

  // ---- the server is a PRECONDITION, not a nice-to-have ----------------------
  if (!await serverUp()) {
    info('server', 'starting ' + SERVER + ' root=' + __dirname + ' port=' + opts.serverPort);
    spawn(process.execPath, [SERVER, __dirname, String(opts.serverPort)], { stdio: 'ignore' });
    for (let i = 0; i < 30 && !await serverUp(); i++) await sleep(300);
    if (!await serverUp()) throw new Error('test server never served /' + opts.host + ' on ' + opts.serverPort +
      ' — refusing to run the suite against error pages');
  }

  // ---- the build under test must be the bytes on disk -------------------------
  let dpT = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
  await sleep(2200);
  let dp = await connect((await listTargets()).find(x => x.id === dpT.result.targetId).webSocketDebuggerUrl);
  const state = async () => {
    const x = await dp.ev('new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + JSON.stringify(opts.acId) +
      ',x=>r(x&&{path:x.path,userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,enabled:x.enabled})))');
    if (!x) return x;
    x.usOn = !!(x.userScriptsAccess && x.userScriptsAccess.isActive); // only isActive is the switch
    return x;
  };
  let st = await state();
  if (!st || !st.usOn) throw new Error('"Allow user scripts" must be ON at start, got ' + str(st));
  if (opts.reload || !st.path || path.resolve(st.path) !== opts.extDir) {
    info('extension', 'loaded path=' + str(st && st.path) + ' → unload + loadUnpacked ' + opts.extDir);
    try { await browser.send('Extensions.unload', { extensionId: opts.acId }); } catch (e) { /* not loaded */ }
    await sleep(1200);
    const r = await browser.send('Extensions.loadUnpacked', { path: opts.extDir });
    if (r.error) throw new Error('loadUnpacked: ' + JSON.stringify(r.error));
    await sleep(2000);
    try { await browser.send('Target.closeTarget', { targetId: dpT.result.targetId }); } catch (e) {}
    dpT = await browser.send('Target.createTarget', { url: 'chrome://extensions/' });
    await sleep(2200);
    dp = await connect((await listTargets()).find(x => x.id === dpT.result.targetId).webSocketDebuggerUrl);
    st = await state();
  } else {
    info('extension', opts.extDir + ' already loaded — kept as is (pass --reload to force a fresh load)');
  }
  check('precondition — the build under test is loaded from mv3-build/ and "Allow user scripts" is ON',
    !!(st && st.usOn && path.resolve(String(st.path || '')) === opts.extDir), str(st));

  // ---- a brand-new document, always ------------------------------------------
  // Runtime.enable REPLAYS a stale tab's buffered console, so an old "23/23" can
  // masquerade as a fresh one; and a tab opened before loadUnpacked has no file42.
  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + opts.host;
  for (const t of (await listTargets()).filter(x => x.type === 'page' && x.url === url)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(500);
  const ct = await browser.send('Target.createTarget', { url });
  await sleep(2500);
  const pageT = (await listTargets()).find(x => x.id === ct.result.targetId);
  if (!pageT) throw new Error('host tab did not open');
  const page = await connect(pageT.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  const got = await page.ev('({href:location.href,title:document.title,body:document.body&&document.body.innerText.slice(0,40)})', 8000);
  check('precondition — the tab really loaded the local fixture (not a chrome-error page)',
    !!got && String(got.href) === url, str(got));

  const swT = (await listTargets()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
  if (!swT) throw new Error('no SW target for ' + opts.acId + ' — is the extension enabled?');
  const sw = await connect(swT.webSocketDebuggerUrl);
  await sw.send('Runtime.enable', {});
  const tabInfo = await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(url) +
    '});return ts.length?{id:ts[ts.length-1].id}:null})()');
  const tab = tabInfo && tabInfo.id;
  if (!tab) throw new Error('could not resolve the host tab id');
  info('targets', 'page=' + pageT.id + ' sw=' + swT.id + ' tabId=' + tab);

  // Console capture must be PROVEN: without the canary, "no summary line" cannot be
  // told apart from "the summary came and the capture lost it".
  const canary = 'AC-CANARY-API-' + Math.random().toString(36).slice(2);
  await page.ev('console.warn("' + canary + '")', 6000);
  await sleep(400);
  const canarySeen = page.logs.some(l => l.includes(canary));
  check('precondition — page console capture is live (canary seen)', canarySeen,
    'canary=' + canary + ' capturedLines=' + page.logs.length);

  // ---- the suite itself, through the shipped Run Script transport -------------
  let script = fs.readFileSync(opts.test, 'utf8');
  const tempOut = (opts.desktop + '/AC-API-TEST.txt').replace(/\\\\/g, '/');
  script = script.replace(/https:\/\/example\.org\/\?ac-api-test=/g, 'http://127.0.0.1:' + opts.serverPort + '/slow?ac-api-test=')
                 .replace(/'<desktop>\/AC-API-TEST\.txt'/g, JSON.stringify(tempOut))
                 .replace(/'<desktop>'/g, JSON.stringify(opts.desktop.replace(/\\/g, '/')));
  const funcCode = 'async()=>{\n' + script + '\n}';
  const nonce = 'apitest' + Math.random().toString(36).slice(2);
  sw.logs.length = 0;
  const t0 = Date.now();
  const send = await sw.ev('(async()=>{const msg={scriptId:' + JSON.stringify(nonce) + ',tabId:' + tab +
    ',targetTabs:null,funcCode:' + JSON.stringify(funcCode) + ',args:[],trigInstId:' + JSON.stringify(nonce) + '};' +
    'const t0=Date.now();const x=await new Promise(res=>chrome.tabs.sendMessage(' + tab + ',msg,{frameId:0},' +
    'x=>res({x:x===undefined?null:x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})));' +
    'return {ms:Date.now()-t0,x}})()', (opts.timeout + 20) * 1000);
  const roundTripMs = Date.now() - t0;
  info('Run Script round trip', 'ms=' + roundTripMs + ' reply=' + str(send).slice(0, 400));
  check('transport — the SW→file42 Run Script round trip answered without lastError',
    !!send && !(send.err && !send.x), 'ms=' + roundTripMs + ' err=' + str(send && send.err));

  // Wait for the suite's own last line instead of a fixed sleep.
  const deadline = Date.now() + opts.timeout * 1000;
  let summary = null;
  while (Date.now() < deadline && !summary) {
    await sleep(500);
    summary = page.logs.find(l => l.includes('[AC-API-TEST: SUMMARY]')) || null;
  }
  const finished = page.logs.find(l => l.includes('[AC-API-TEST: FINISHED]')) || null;
  const failuresLine = page.logs.find(l => l.includes('[AC-API-TEST: FAILURES]')) || null;
  const apiLogs = page.logs.filter(l => l.includes('[AC-API-TEST'));
  if (apiLogs.length) {
    console.log('--- [AC-API-TEST] lines verbatim (' + apiLogs.length + ') ---');
    apiLogs.forEach(l => console.log(l));
    console.log('--- end of [AC-API-TEST] lines ---');
  }
  check('the suite ran in THIS document and printed its SUMMARY line', !!summary,
    summary ? summary : 'no SUMMARY line within ' + opts.timeout + 's (canary seen=' + canarySeen +
      ', apiLines=' + apiLogs.length + '): a lost summary is a FAIL, never a pass');
  check('SUMMARY — 23/23 passed, 0 failed (verbatim above)',
    !!summary && /23\/23 passed, 0 failed/.test(summary), str(summary));
  const failBanners = page.logs.filter(l => /\[AC-API-TEST: FAIL\]/.test(l));
  check('no [AC-API-TEST: FAIL] banner appeared', failBanners.length === 0, str(failBanners.slice(0, 4)));
  // The suite prints every case PASS TWICE — once live from pass() and once in the
  // aligned summary block (verified in the log of 2026-12-29: 46 lines / 23 names).
  // So the per-case check is a per-NAME check: 23 distinct names, each reported PASS
  // exactly twice. (A first version of this driver compared a raw line count to 23
  // and FAILed on its own arithmetic — a tool bug, not a product finding.)
  const names = page.logs.filter(l => /^\[AC-API-TEST: .+\] PASS(\s|$)/.test(l))
    .map(l => /^\[AC-API-TEST: (.+?)\] PASS/.exec(l)[1]);
  const uniq = [...new Set(names)];
  const counts = {};
  names.forEach(n => { counts[n] = (counts[n] || 0) + 1; });
  check('all 23 cases report PASS individually (23 distinct case names, each PASS twice: live + summary block)',
    uniq.length === 23 && names.length === 46 && uniq.every(n => counts[n] === 2),
    'distinct=' + uniq.length + ' lines=' + names.length + ' uneven=' +
      str(uniq.filter(n => counts[n] !== 2)) + ' names=' + str(uniq.slice(0, 3)) + '…');
  check('the run finished (FINISHED line with duration)', !!finished, str(finished));

  // ---- the 2026-12-28 result guards must stay silent -----------------------------
  const swAll = sw.logs.join('\n');
  const mismatch = sw.logs.filter(l => /mismatch dropped/i.test(l));
  const dup = sw.logs.filter(l => /\[AC-DUP\]/.test(l));
  const stuck = sw.logs.filter(l => /STUCK|stuck/i.test(l));
  check('no "execResult … mismatch dropped" line in the SW console', mismatch.length === 0,
    mismatch.length ? str(mismatch.slice(0, 5)) : '0 occurrences');
  check('no "[AC-DUP]" line in the SW console', dup.length === 0,
    dup.length ? str(dup.slice(0, 5)) : '0 occurrences');
  check('no 120 s stall / stuck action queue during the run',
    stuck.length === 0 && roundTripMs < 120000,
    'roundTrip=' + roundTripMs + 'ms stuck=' + str(stuck.slice(0, 3)));
  const rcvd = sw.logs.filter(l => /execUserFunc rcvd/.test(l));
  info('SW execUserFunc activity', 'lines=' + rcvd.length + ' first=' + str(rcvd.slice(0, 1)).slice(0, 260));
  if (!swAll.length) gap('the SW console produced no lines at all this run',
    'the three guard checks above are then vacuous — re-check that the SW target was the live one');

  console.log('================ VERDICT ================');
  console.log('API RUN: ' + passN + ' pass, ' + failN + ' fail' + (gapN ? ', ' + gapN + ' gap' : ''));
  console.log('SUMMARY LINE (verbatim): ' + (summary || '(none)'));

  // ---- hand the browser back --------------------------------------------------
  if (opts.close) { try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) {} }
  try { await browser.send('Target.closeTarget', { targetId: dpT.result.targetId }); } catch (e) {}
  sw.ws.close(); page.ws.close(); dp.ws.close(); browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.log('================ VERDICT ================');
  console.log('API RUN: ' + passN + ' pass, ' + failN + ' fail — FATAL ' + (e && e.stack || e));
  process.exit(1);
});
