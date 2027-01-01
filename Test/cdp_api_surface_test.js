// cdp_api_surface_test.js - live check that the tab/frame-facing ACtl surfaces (runInFrames per frame filter, captureTab, setClipboard/getClipboard) RETURN the right values on the build under test.
//
// WHY: Test/SCRIPTING-API-TEST.js covers runInTab/captureTab/setClipboard only on a SINGLE-frame page
// and has no runInFrames case, while the case 4 / case 5 hardening touched exactly the multi-frame paths
// (per-frame dedup keys, frameIds routing, the offscreen/sandbox relay). This driver runs one
// runInFrames per frame filter over the ac_frames.html fixture and judges every returned value
// against Chrome's own Page.getFrameTree, so "returned normally" means one entry per frame, each
// reporting its own DOM tag - plus the SW console must stay silent on "mismatch dropped" /
// "[AC-DUP]" / "STUCK". The calls go through the real Run Script transport (SW chrome.tabs.sendMessage
// {scriptId,funcCode} -> file42 scriptId branch), never through chrome.* from the page.
//
// Usage:
//   node Test/cdp_api_surface_test.js [cdpPort] [serverPort] [--ext-dir DIR] [--ac-id ID] [--reload] [--timeout SECONDS] [--no-close]
// Requires: Chrome Dev already running with --remote-debugging-port (never launched or killed by the tool), the extension loaded from mv3-build/, "Allow user scripts" ON, Test/ served (the tool starts ac_test_server.js itself when the port is closed).
// Exit: [PASS]/[FAIL]/[GAP ] lines per case plus an "API SURFACE: N pass, M fail" verdict; 0 with 0 FAIL, 1 otherwise. Writes nothing in the repo; it DOES overwrite the clipboard (AC-SURFACE marker) and screenshots the fixture tab.
'use strict';
/* ============================================================================
 * cdp_api_surface_test.js — live check that the tab/frame-facing ACtl surfaces
 * RETURN NORMALLY on the build under test: ACtl.runInFrames (multi-frame page),
 * ACtl.captureTab and ACtl.setClipboard/getClipboard.
 *
 * WHY a separate tool: Test/SCRIPTING-API-TEST.js covers runInTab/captureTab/
 * setClipboard on a SINGLE-frame host page and has no runInFrames case, while the
 * The case 4 / case 5 hardening touched exactly the paths a multi-frame page exercises (per-frame
 * dedup keys, frameIds routing, the offscreen/sandbox relay). So this tool drives
 * one runInFrames per frame filter over a fixture with a KNOWN frame tree, plus the
 * screenshot and clipboard calls, and judges the RETURNED VALUES.
 *
 * Method (measured, not assumed):
 *   - the frame tree is read from Chrome itself (Page.getFrameTree) and is the
 *     expected set; every runInFrames result is compared against it, so "returned
 *     normally" means "one entry per frame, each from the frame it claims";
 *   - the calls run in the USER_SCRIPT world through the REAL Run Script transport
 *     (SW → chrome.tabs.sendMessage {scriptId,funcCode,...} → file42 scriptId
 *     branch), the same leg the runScript action uses — no chrome.* from the page,
 *     no emulated ACtl;
 *   - each case reports its raw value/error as a [AC-SURFACE] line; this driver, not
 *     the injected code, decides pass/fail;
 *   - console capture is proven by an AC-CANARY line first, and the SW console is
 *     scanned for "mismatch dropped" / "[AC-DUP]" / "STUCK" (they must stay silent).
 *
 * usage: node Test/cdp_api_surface_test.js [cdpPort] [serverPort]
 *            [--ext-dir DIR] [--ac-id ID] [--reload] [--timeout SECONDS] [--no-close]
 * Requires: Chrome Dev already running with --remote-debugging-port, the extension
 * loaded from mv3-build/, "Allow user scripts" ON, Test/ served (started by the tool
 * when the port is closed). Writes: nothing in the repo. Exit 0 with 0 FAIL.
 * Side effects, stated: it overwrites the clipboard with an AC-SURFACE marker and
 * takes a screenshot of the fixture tab (captureTab).
 * ========================================================================== */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SERVER = path.join(__dirname, 'ac_test_server.js');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const FIXTURE = 'ac_frames.html';

const args = process.argv.slice(2);
const opts = {
  port: '9223', serverPort: '18777', extDir: path.join(REPO, 'mv3-build'),
  acId: DEFAULT_EXT_ID, reload: false, close: true, timeout: 120,
};
let pos = 0;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ext-dir') opts.extDir = args[++i];
  else if (a === '--ac-id') opts.acId = args[++i];
  else if (a === '--reload') opts.reload = true;
  else if (a === '--no-close') opts.close = false;
  else if (a === '--timeout') opts.timeout = Math.max(30, Number(args[++i]) || 120);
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
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE, r => {
      let d = ''; r.on('data', c => d += c); r.on('end', () => res(r.statusCode === 200 && /runInFrames fixture/.test(d)));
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

// What the injected code must produce, and what each verdict means. The EXPECTED
// frame set is read from Chrome's frame tree (Page.getFrameTree), never hardcoded.
// MEASURED (2026-12-29): a runInFrames func is serialized, so it may NOT reference a
// helper from the calling script — `() => __href()` failed in every frame with
// "ACtl.runInFrames: __href is not defined.". Every func below is therefore fully
// self-contained (MV2 semantics, same as ACtl.runInTab). It also reads its tag from the
// DOM, not from a window property: runInFrames code lands in the USER_SCRIPT (isolated)
// world, where a MAIN-world window expando is invisible (both facts are documented in
// Docs/SCRIPTING-API-SUMMARY.md; the winTag field below keeps the contrast visible).
const CASES = [
  'runInFrames:all', 'runInFrames:minDepth1', 'runInFrames:depth0', 'runInFrames:depth2',
  'runInFrames:pathname', 'captureTab', 'setClipboard',
];
const FRAME_FN = '() => ({ href: location.href, ' +
  'tag: document.documentElement ? document.documentElement.getAttribute("data-ac-tag") : null, ' +
  'winTag: (typeof window.__acFrameTag === "string" ? window.__acFrameTag : null) })';
const injected = `
const __rep = (name, o) => { try { console.log('[AC-SURFACE] ' + JSON.stringify(Object.assign({case:name}, o))); } catch (e) { console.log('[AC-SURFACE] ' + JSON.stringify({case:name, error:'report failed: ' + String(e && e.message || e)})); } };
const __run = async (name, fn) => { try { __rep(name, {value: await fn()}); } catch (e) { __rep(name, {error: String((e && (e.message || e)) || e)}); } };
await __run('runInFrames:all', () => ACtl.runInFrames('#currentTab', {}, ${FRAME_FN}));
await __run('runInFrames:minDepth1', () => ACtl.runInFrames('#currentTab', { minDepth: 1 }, ${FRAME_FN}));
await __run('runInFrames:depth0', () => ACtl.runInFrames('#currentTab', { depth: 0 }, ${FRAME_FN}));
await __run('runInFrames:depth2', () => ACtl.runInFrames('#currentTab', { depth: 2 }, ${FRAME_FN}));
await __run('runInFrames:pathname', () => ACtl.runInFrames('#currentTab', { pathname: '/ac_frame_child.html' }, ${FRAME_FN}));
await __run('captureTab', async () => { const r = await ACtl.captureTab(ACtl.TAB_ID); const uri = r && r[0] && r[0][1]; return { type: Object.prototype.toString.call(r), isArray: Array.isArray(r), prefix: String(uri || '').slice(0, 22), len: String(uri || '').length }; });
await __run('setClipboard', async () => { const m = 'AC-SURFACE-' + Date.now(); const ok = await ACtl.setClipboard(m); const fmt = await ACtl.getClipboard('format'); const txt = await ACtl.getClipboard('text'); return { marker: m, setReturned: ok, format: fmt, roundTrip: txt === m, got: String(txt).slice(0, 40) }; });
return { done: true };
`;

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  if (!fs.existsSync(opts.extDir)) throw new Error('no such --ext-dir: ' + opts.extDir);
  info('run', 'fixture=' + FIXTURE + ' build=' + opts.extDir + ' cdp=' + opts.port +
    ' browser=' + ver.Browser + ' timeout=' + opts.timeout + 's');
  const browser = await connect(ver.webSocketDebuggerUrl);

  if (!await serverUp()) {
    info('server', 'starting ' + SERVER + ' root=' + __dirname + ' port=' + opts.serverPort);
    spawn(process.execPath, [SERVER, __dirname, String(opts.serverPort)], { stdio: 'ignore' });
    for (let i = 0; i < 30 && !await serverUp(); i++) await sleep(300);
    if (!await serverUp()) throw new Error('test server never served /' + FIXTURE + ' on ' + opts.serverPort);
  }

  // Optional fresh load so the bytes tested are the bytes on disk.
  if (opts.reload) {
    info('extension', 'unload + loadUnpacked ' + opts.extDir);
    try { await browser.send('Extensions.unload', { extensionId: opts.acId }); } catch (e) { /* not loaded */ }
    await sleep(1200);
    const r = await browser.send('Extensions.loadUnpacked', { path: opts.extDir });
    if (r.error) throw new Error('loadUnpacked: ' + JSON.stringify(r.error));
    await sleep(2000);
  }

  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + FIXTURE;
  for (const t of (await listTargets()).filter(x => x.type === 'page' && x.url === url)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(500);
  const ct = await browser.send('Target.createTarget', { url });
  await sleep(3000);
  const pageT = (await listTargets()).find(x => x.id === ct.result.targetId);
  if (!pageT) throw new Error('fixture tab did not open');
  const page = await connect(pageT.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  await page.send('Page.enable', {}).catch(() => {});
  const got = await page.ev('({href:location.href,title:document.title,frames:document.querySelectorAll("iframe").length})', 8000);
  check('precondition — the tab loaded the multi-frame fixture', !!got && String(got.href) === url, str(got));

  // Chrome's own frame tree = the expected frame set (independent of the extension).
  const tree = await page.send('Page.getFrameTree', {});
  const flat = [];
  (function walk(node, depth) {
    const f = node && node.frame; if (!f) return;
    flat.push({ id: f.id, url: f.url, depth, tag: (/[?&]tag=([^&]*)/.exec(f.url) || [])[1] || (depth === 0 ? 'top' : null) });
    (node.childFrames || []).forEach(c => walk(c, depth + 1));
  })(tree.result && tree.result.frameTree, 0);
  const pathOf = u => { try { return new URL(u).pathname; } catch (e) { return null; } };
  // Expected sets come from Chrome's own frame tree (ground truth, independent of the
  // extension). Comparing HREFS (not counts/tags) is what makes a partial or misrouted
  // run visible: a run that executed twice in the top frame would count correctly and
  // read the wrong frames.
  const sortA = a => a.slice().sort();
  const urlsOf = arr => str(sortA(arr.map(f => f.url)));
  const expect = {
    all: flat,
    minDepth1: flat.filter(f => f.depth >= 1),
    depth0: flat.filter(f => f.depth === 0),
    depth2: flat.filter(f => f.depth === 2),
    pathname: flat.filter(f => pathOf(f.url) === '/ac_frame_child.html'),
  };
  info('Chrome frame tree (expected)', str(flat.map(f => ({ d: f.depth, tag: f.tag, url: String(f.url).slice(-34) }))));
  check('precondition — the fixture really has >= 3 frames across 3 depths',
    flat.length >= 3 && Math.max.apply(null, flat.map(f => f.depth)) >= 2,
    'frames=' + flat.length + ' depths=' + str(flat.map(f => f.depth)));

  const canary = 'AC-CANARY-SURFACE-' + Math.random().toString(36).slice(2);
  await page.ev('console.warn("' + canary + '")', 6000);
  await sleep(400);
  const canarySeen = page.logs.some(l => l.includes(canary));
  check('precondition — page console capture is live (canary seen)', canarySeen,
    'canary=' + canary + ' capturedLines=' + page.logs.length);

  const swT = (await listTargets()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
  if (!swT) throw new Error('no SW target for ' + opts.acId);
  const sw = await connect(swT.webSocketDebuggerUrl);
  await sw.send('Runtime.enable', {});
  const tabInfo = await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(url) +
    '});return ts.length?{id:ts[ts.length-1].id}:null})()');
  const tab = tabInfo && tabInfo.id;
  if (!tab) throw new Error('could not resolve the fixture tab id');
  info('targets', 'page=' + pageT.id + ' sw=' + swT.id + ' tabId=' + tab);

  sw.logs.length = 0;
  const nonce = 'surface' + Math.random().toString(36).slice(2);
  const funcCode = 'async()=>{' + injected + '}';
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

  const deadline = Date.now() + opts.timeout * 1000;
  let reports = [];
  while (Date.now() < deadline) {
    await sleep(400);
    reports = page.logs.filter(l => l.startsWith('[AC-SURFACE] ')).map(l => {
      try { return JSON.parse(l.slice('[AC-SURFACE] '.length)); } catch (e) { return { case: '<unparsable>', error: l.slice(0, 120) }; }
    });
    if (CASES.every(c => reports.some(r => r.case === c))) break;
  }
  const byCase = {};
  reports.forEach(r => { byCase[r.case] = r; });
  const seen = CASES.filter(c => byCase[c]);
  info('returned verbatim', str(reports.map(r => ({ case: r.case, err: r.error || null, value: r.error ? null : r.value }))));
  check('every case reported (nothing hung silently)', seen.length === CASES.length,
    'seen=' + str(seen) + ' missing=' + str(CASES.filter(c => !byCase[c])));

  const val = c => (byCase[c] || {}).value;
  const okArr = c => Array.isArray(val(c));
  const gotUrls = c => okArr(c) ? val(c).map(v => String((v && v.href) || '')) : null;
  // Verdict = returned href set EQUALS Chrome's frame set for that filter, and every
  // entry's self-reported tag matches the tag in that frame's URL (the tag is written
  // by the frame's OWN script, so it cannot be supplied by the caller).
  const frameCheck = (name, c, want) => {
    const got = gotUrls(c);
    const setOk = !!got && str(sortA(got)) === urlsOf(want);
    const tagOk = setOk && val(c).every(v => {
      const f = want.find(w => w.url === String(v.href));
      return !!f && (f.tag === null ? true : f.tag === v.tag);
    });
    check(name, setOk && tagOk,
      'got=' + str(got) + ' expected=' + urlsOf(want) +
      ' tags=' + str(okArr(c) ? val(c).map(v => v && v.tag) : null) +
      (setOk && !tagOk ? ' (set matched but a frame mis-reported its tag)' : '') +
      ' raw=' + str(byCase[c]).slice(0, 220));
    return setOk;
  };
  const allOk = frameCheck('ACtl.runInFrames {} (all frames) returned one entry per frame in Chrome\'s tree',
    'runInFrames:all', expect.all);
  frameCheck('runInFrames {minDepth:1} ran in subframes only (top frame excluded)',
    'runInFrames:minDepth1', expect.minDepth1);
  frameCheck('runInFrames {depth:0} ran in the top frame only', 'runInFrames:depth0', expect.depth0);
  frameCheck('runInFrames {depth:2} ran only in the nested (depth-2) frame', 'runInFrames:depth2', expect.depth2);
  frameCheck('runInFrames {pathname} ran in the child-frame documents only',
    'runInFrames:pathname', expect.pathname);
  const topTag = okArr('runInFrames:depth0') ? String((val('runInFrames:depth0')[0] || {}).tag) : null;
  check('each result came from the frame it claims (top frame reports its own tag, no frame answered twice)',
    allOk && topTag === 'top' && new Set(gotUrls('runInFrames:all') || []).size === expect.all.length,
    'topTag=' + topTag + ' unique=' + str(new Set(gotUrls('runInFrames:all') || []).size) +
    ' frames=' + expect.all.length);
  const cap = val('captureTab');
  check('ACtl.captureTab returned a PNG data URI (returned normally)',
    !!cap && cap.isArray === true && /^data:image\/png/.test(cap.prefix || '') && cap.len > 1000,
    str(byCase['captureTab']));
  const clp = val('setClipboard');
  check('ACtl.setClipboard returned true and getClipboard read the marker back',
    !!clp && clp.setReturned === true && clp.roundTrip === true &&
      (clp.format === 'text' || clp.format === 'html'),
    str(byCase['setClipboard']));

  const mismatch = sw.logs.filter(l => /mismatch dropped/i.test(l));
  const dup = sw.logs.filter(l => /\[AC-DUP\]/.test(l));
  const stuck = sw.logs.filter(l => /STUCK|stuck/i.test(l));
  check('no "execResult … mismatch dropped" line in the SW console', mismatch.length === 0,
    mismatch.length ? str(mismatch.slice(0, 5)) : '0 occurrences');
  check('no "[AC-DUP]" line in the SW console', dup.length === 0,
    dup.length ? str(dup.slice(0, 5)) : '0 occurrences');
  check('no 120 s stall / stuck action queue', stuck.length === 0 && roundTripMs < 120000,
    'roundTrip=' + roundTripMs + 'ms stuck=' + str(stuck.slice(0, 3)));
  const rcvd = sw.logs.filter(l => /execUserFunc rcvd/.test(l));
  info('SW execUserFunc activity', 'lines=' + rcvd.length + ' first=' + str(rcvd.slice(0, 1)).slice(0, 260));
  if (!sw.logs.length) gap('the SW console produced no lines at all this run',
    'the three guard checks above are then vacuous');

  console.log('================ VERDICT ================');
  console.log('API SURFACE: ' + passN + ' pass, ' + failN + ' fail' + (gapN ? ', ' + gapN + ' gap' : ''));
  if (opts.close) { try { await browser.send('Target.closeTarget', { targetId: ct.result.targetId }); } catch (e) {} }
  sw.ws.close(); page.ws.close(); browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.log('================ VERDICT ================');
  console.log('API SURFACE: ' + passN + ' pass, ' + failN + ' fail — FATAL ' + (e && e.stack || e));
  process.exit(1);
});
