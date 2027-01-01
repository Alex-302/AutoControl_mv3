// cdp_v6_nested_test.js - LIVE measurement of the shipped hover-probe protocol on a real three-level frame chain (physical cursor, page controls canary-scored).
//
// WHY: the probe's trust model lives in bytes that a unit harness can only model. mh_test B68
//      runs the shipped file43.js per frame and the shipped file70.js aggregation in-process and
//      can therefore say what the code decides; it cannot say what a REAL page, with a REAL
//      cursor and a REAL isolated world, buys. This driver measures exactly that, on the bytes the
//      browser actually loaded (hashed from chrome.runtime.getURL, not from disk):
//        — the chain a physical hover on the innermost link returns, verbatim, deepest entry first;
//        — whether the probe closes on the contiguous path or on the settle timer (timed);
//        — what a page gets for posting, during the probe and as the parent, (a) 50 junk payloads
//          carrying the capability it just observed, (b) the shapes of the DELETED 2026-12-28
//          design ({elemsFromPoint,token} / {viewportPoint,probeSeq,last} with no acCap), (c) a
//          legitimate duplicate of the capability, and as a non-parent (self-post, grandparent);
//        — that the per-frame relay budget (__acMaxRelayPosts) is the only cost a flood can buy,
//          and that the next probe in the same frames still resolves the FULL chain (the budget
//          reset, the most likely thing the last round broke);
//        — that the capability string is visible in the recipient's MAIN world while
//          window.__acProbeTok is not, that no frame logs "Unchecked runtime.lastError", and that
//          __acProbeListenerOk is true with the SW log stubs in place (measured, both logSw states).
//      Every "the page bought nothing" verdict is scored against a CANARY that must have fired in
//      the same round (the extension's own relay answer, plus the count of posts this fixture
//      injected into that frame, both quoted). A canary that did not fire reports [GAP ], never a
//      PASS — that is the whole point: a silent observer is how this project was fooled for 16 months.
//
// WHAT IS ASSUMED AND WHAT IS MEASURED: the extension's decision path is never inferred from an
//      absence. Answers are counted in the frame's own ISOLATED world by wrapping
//      chrome.runtime.sendMessage before the probe (file43 looks it up per call, so the wrapper is
//      on the shipped path); the page's view is counted by the fixtures' parse-time observers; the
//      cursor comes from the native engine — through a human hand by default, or through
//      Test/_probe_mouse.ps1 (DPI-aware SetCursorPos) with --scripted, which is what
//      Test/LIVE-BASELINE.md §18 accepted for CHAIN content (aiming read through native 330,
//      ≥2 s settle, OS read-back) and which the log then labels "SCRIPTED, not a hand". A
//      scripted pointer never proves trigger ACTION end-to-end.
//
// Usage:
//   node Test/cdp_v6_nested_test.js [cdpPort] [serverPort] [--ac-id ID] [--window 45] [--lead 6]
//     [--max 40] [--flood 50] [--flood-low 3] [--flood-high N] [--deep-rounds 6] [--settle 2000]
//     [--scripted] [--no-arm] [--expect-bytes disk|<dir>]
//     [--no-native] [--kill-on-freeze] [--no-logsw]
//
// Isolation flags (added 2026-12-31 after the §19.15 session):
//   --no-native      set advOpts.useNative=false for the run (isolates the native<->page message loop).
//   --kill-on-freeze stop the run at the FIRST page-target __cdpTimeout, so the log ends at a line
//                    that is still believable (a frozen pipe fabricates every later "no answer").
//   --no-logsw       leave advOpts.logSw untouched. WARNING (measured, §19.15): without logSw the SW
//                    console canary is not delivered and the run dies at the capture precondition —
//                    use it only for experiments that do not need SW console proofs.
//   --no-arm         the page-side junk/legacy/dup/self/gp floods stay off. This is what makes a
//                    PHYSICAL run survive: the floods starve the page's CDP pipe (Docs/CDP-DEBUGGING.md,
//                    starvation bullet) while the page's own heartbeat keeps ticking.
//
// Page controls the run arms (see ac_v6_nest_a.html for the exact payloads): junk string points
//   (the pre-S-4 lever — measures COST only), a WELL-FORMED flood with invented capabilities at
//   --flood-low (must not change the chain) and at the __acMaxRelayPosts ceiling (must cost the
//   child its hop — the two-sided boundary), the deleted design's legacy shapes, a legitimate
//   duplicate, a self-post and a grandparent post, and navigation of the innermost frame
//   mid-probe (the only live lever left for the "unable"/settle path).
//
// Requires: Chrome Dev on --remote-debugging-port with the build under test loaded, the Test/
//   folder served (node Test/ac_test_server.js Test 18788), and — without --scripted — a HUMAN
//   holding the cursor on the green "DEEP LINK" box inside the innermost frame when the run says
//   so (a red banner in the page marks the round). The run measures the Log service worker state
//   itself, in both settings.
//   Pre-fix comparison: load the pre-fix copy of the extension and pass --expect-bytes <dir> so the
//   record says WHICH bytes produced the result — the pre-fix blanking picture itself is a separate
//   artefact (%TEMP%\v6_armed_control.js loads its own file43_pre/file70_pre bytes and is a
//   before-picture, not a regression pin).
//
// Exit: 0 with 0 FAIL; any measurement that could not be taken is [GAP ] naming what it would have
//   needed — never a pass. Rounds are dumped to %TEMP%\v6_nested_rounds.json.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const AC_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const TOP = 'ac_v6_nest.html';
const DEEP = '__deep_real__';
const POISON = '__POISON_NEST__';
const argv = process.argv.slice(2);
const opts = { port: '9223', serverPort: '18788', acId: AC_ID, window: 45, lead: 6, max: 40, flood: 50, arm: true, expectBytes: 'disk', scripted: false, settle: 2000, deepRounds: 6, floodLow: 3, floodHigh: 0, noNative: false, killOnFreeze: false, noLogSw: false };
let pos = 0;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--ac-id') opts.acId = argv[++i];
  else if (a === '--port') opts.port = argv[++i];
  else if (a === '--window') opts.window = Number(argv[++i]);
  else if (a === '--lead') opts.lead = Number(argv[++i]);
  else if (a === '--max') opts.max = Number(argv[++i]);
  else if (a === '--flood') opts.flood = Number(argv[++i]);
  else if (a === '--flood-low') opts.floodLow = Number(argv[++i]);
  else if (a === '--flood-high') opts.floodHigh = Number(argv[++i]);
  else if (a === '--deep-rounds') opts.deepRounds = Number(argv[++i]);
  else if (a === '--settle') opts.settle = Number(argv[++i]);
  else if (a === '--scripted') opts.scripted = true;
  else if (a === '--no-arm') opts.arm = false;
  else if (a === '--no-native') opts.noNative = true;
  else if (a === '--kill-on-freeze') opts.killOnFreeze = true;
  else if (a === '--no-logsw') opts.noLogSw = true;
  else if (a === '--expect-bytes') opts.expectBytes = argv[++i];
  else if (!a.startsWith('--')) { if (pos++ === 0) opts.port = a; else opts.serverPort = a; }
}
const URL_TOP = 'http://127.0.0.1:' + opts.serverPort + '/' + TOP;
const TMP = process.env.TEMP || require('os').tmpdir();
const LOG = path.join(TMP, 'v6_nested.log');
const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.port + p, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }).on('error', rej));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return '<unstr>'; } };
const short = t => typeof t === 'string' ? t.slice(0, 12) + '…' : str(t);
const sha = b => crypto.createHash('sha256').update(b).digest('hex').toUpperCase();
let passN = 0, failN = 0, gapN = 0; const results = [];
function out(s) { const l = new Date().toISOString().slice(11, 23) + ' ' + s; console.log(l); fs.appendFileSync(LOG, l + '\n'); }
function verdict(n, ok, d) { (ok ? passN++ : failN++); results.push({ n, ok }); out((ok ? '[PASS] ' : '[FAIL] ') + n + (d ? ' — ' + d : '')); }
function gap(n, d) { gapN++; results.push({ n, ok: null }); out('[GAP ] ' + n + (d ? ' — ' + d : '')); }
// A verdict about an ABSENCE ("the page's posts changed nothing") may only be scored PASS if the
// observer that would have seen a change demonstrably saw the channel working. No canary ⇒ GAP.
function canaryVerdict(n, ok, detail, canaryOk, canaryDetail) {
  if (!canaryOk) gap(n, 'CANARY DID NOT FIRE, so the verdict below is silence and not a pass: ' + canaryDetail + ' | what was measured: ' + detail);
  else verdict(n, ok, detail + ' | canary: ' + canaryDetail);
}
function fileHash(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return rel + ' MISSING';
  const b = fs.readFileSync(p);
  return rel + ' sha256=' + sha(b) + ' bytes=' + b.length + ' mtime=' + fs.statSync(p).mtime.toISOString();
}
// Which bytes the BROWSER loaded — not what is on disk. A stale unpacked copy in the browser is
// the classic way this kind of run silently measures the wrong build.
async function loadedBytes(sw) {
  const r = await sw.ev('(async()=>{const o={};for(const f of ["file43.js","file70.js"]){try{const t=await (await fetch(chrome.runtime.getURL(f))).text();const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t));o[f]={sha:Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase(),len:t.length}}catch(e){o[f]={err:String(e)}}}return o})()', 15000);
  return r;
}

// A CDP connection to a FROZEN renderer never answers and never errors, so every step needs its own
// clock. Measured 2026-12-31 with the display switched off: Target.activateTarget succeeded (5 ms),
// Browser.getWindowForTarget answered (2 ms), and yet Runtime.enable / Runtime.evaluate on the page
// target stayed silent (>6000 ms, before and after activation), while the service worker answered
// 1+1 in 0 ms and setTimeout(200) in 200 ms. A connection made without a timeout therefore hangs the
// whole run (this is what stalled Test/cdp_v6_nested_test.js at 01:18), and a silent target must be
// reported as THROTTLED/UNRESPONSIVE, never as "the extension did not answer".
const CDP_CONNECT_MS = 6000;
const CDP_SEND_MS = 8000;
async function connect(url) {
  const ws = new WebSocket(url);
  const opened = await Promise.race([
    new Promise(res => { ws.onopen = () => res(true); ws.onerror = () => res(false); }),
    sleep(CDP_CONNECT_MS).then(() => 'timeout'),
  ]);
  if (opened !== true) {
    try { ws.close(); } catch (e) {}
    throw new Error('CDP WS ' + (opened === 'timeout' ? 'did not OPEN within ' + CDP_CONNECT_MS + ' ms (target frozen? display off / window occluded?)' : 'errored') + ' — ' + String(url).slice(0, 80));
  }
  let id = 1; const pend = new Map(); const logs = []; const ctxs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') logs.push((m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || '')).toString()).join(' ') + ' [' + m.params.type + ']');
    if (m.method === 'Runtime.executionContextCreated') ctxs.push(m.params.context);
  };
  // Every raw send carries a deadline: a frozen target makes an untimed send wait forever, and the
  // caller cannot tell "slow" from "dead" without a number.
  const send = (method, params, sessionId) => Promise.race([
    new Promise(res => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); }),
    sleep(CDP_SEND_MS).then(() => ({ __cdpSendTimeout: CDP_SEND_MS, method })),
  ]);
  return {
    ws, send, logs, ctxs,
    async ev(expression, ms, contextId) {
      const cap = ms || 15000; const params = { expression, awaitPromise: true, returnByValue: true, timeout: cap };
      if (contextId !== undefined && contextId !== null) params.contextId = contextId;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', params);
          if (r && r.__cdpSendTimeout) return { __cdpTimeout: r.__cdpSendTimeout, stage: 'send' };
          const rr = r.result || {};
          if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 240) };
          return rr.result ? rr.result.value : undefined;
        })(),
        sleep(cap + 1500).then(() => ({ __cdpTimeout: cap + 1500, stage: 'evaluate' })),
      ]);
    },
  };
}

// A timed round trip, timed from the caller side so the number is honest. Returns null when the target
// did not answer at all inside the budget — the caller labels that THROTTLED/UNRESPONSIVE.
async function timedEv(c, expression, budgetMs, label) {
  const t = Date.now();
  const v = await c.ev(expression, budgetMs);
  const ms = Date.now() - t;
  if (v && typeof v === 'object' && v.__cdpTimeout) return { label, ms: null, unresponsive: v.__cdpTimeout, stage: v.stage };
  return { label, ms, value: v };
}

// the page-side observer of a frame: every postMessage delivered into it, with the fields the
// shipped protocol uses. `since` is the array length taken before the probe, so `new` is exactly
// the traffic of that probe.
const OBS_EXPR = since => '(()=>{const o=(window.__AC_OBS&&window.__AC_OBS.in)||[];const s=' + JSON.stringify(since) + ';' +
  'return{total:o.length,added:o.slice(s).map(x=>({tag:x.tag,keys:x.keys,vp:x.vp,cap:x.acCap,token:x.token,probeSeq:x.probeSeq,last:x.last,n:x.n,first:x.first,src:(x.fromSelf?"self":x.fromParent?"parent":"other")})), ' +
  'sent:(window.__AC_OBS&&window.__AC_OBS.sent)||null,fired:(window.__AC_OBS&&window.__AC_OBS.fired)||0,lastFire:(window.__AC_OBS&&window.__AC_OBS.lastFire)||null,seenCaps:(window.__AC_OBS&&window.__AC_OBS.seenCaps)||[]}})()';
// the same frame's ISOLATED world: the answers the frame actually put on chrome.runtime and what
// the SW replied. Installed once per context; if it fails the answer-based verdicts are blind.
const INSTALL_ANS = '(()=>{if(window.__AC_ANS)return"already";window.__AC_ANS=[];window.__AC_SEND_N=0;' +
  'try{const rt=chrome.runtime;if(!rt||typeof rt.sendMessage!=="function")return"no-sendMessage";const orig=rt.sendMessage.bind(rt);' +
  'rt.sendMessage=function(m,cb){let rec=null;try{if(m&&m.acProbeAns){rec={i:++window.__AC_SEND_N,t:Date.now(),cap:m.acCap||null,pid:typeof m.probeId==="string"?m.probeId:null,top:m.top||0,unable:m.unable||0,last:m.last===undefined?null:m.last,relay:m.relay||null,n:Array.isArray(m.elemsFromPoint)?m.elemsFromPoint.length:null,first:Array.isArray(m.elemsFromPoint)&&m.elemsFromPoint[0]?String(m.elemsFromPoint[0][1]||"").slice(0,60):null,reply:null,ms:null};window.__AC_ANS.push(rec)}}catch(e){}' +
  'const t=performance.now();try{return orig(m,function(r){if(rec){rec.ms=Math.round(performance.now()-t);rec.reply=(r===undefined?"NO-REPLY":r)}if(typeof cb==="function"){try{cb(r)}catch(x){}}})}catch(e){if(rec)rec.throw=String(e);return undefined}};' +
  'return 1}catch(e){return"err:"+e}})()';
const READ_ANS = since => '(()=>{const a=window.__AC_ANS||[];return{total:a.length,sendTotal:window.__AC_SEND_N||0,added:a.slice(' + JSON.stringify(since) + ').map(x=>({i:x.i,cap:x.cap,top:x.top,unable:x.unable,last:x.last,relay:x.relay,n:x.n,first:x.first,reply:x.reply,ms:x.ms,throw:x.throw||null}))}})()';
const SHAPE = '(()=>{try{return{href:location.href,isTop:window===window.top,file43:!!window.__code_9843uhi3r8d383,' +
  'tok:(typeof window.__acProbeTok==="string"?window.__acProbeTok:String(window.__acProbeTok)),' +
  'obs:!!(window.__AC_OBS&&window.__AC_OBS.in),arm:(window.__AC_ARM===undefined?null:window.__AC_ARM)}}catch(e){return{err:String(e)}}})()';

const chainStrings = c => Array.isArray(c) ? c.map(e => Array.isArray(e) ? String(e[1] || '') : String(e)) : [];
const hasDeep = c => chainStrings(c).some(s => s.includes(DEEP));
const isPoison = c => chainStrings(c).some(s => s.includes(POISON));

(async () => {
  fs.writeFileSync(LOG, '');
  out('=== V6 NESTED PROBE / LIVE PROTOCOL MEASUREMENT ===');
  out('bytes on disk (the run records separately which bytes the BROWSER loaded):');
  for (const f of ['mv3-build/file43.js', 'mv3-build/file70.js', 'mv3-build/sw.js']) out('  ' + fileHash(f));
  out('expected-bytes source: ' + opts.expectBytes + (opts.expectBytes === 'disk' ? ' (the disk hashes above)' : ' — record which copy is loaded in the browser'));
  for (const f of [TOP, 'ac_v6_nest_a.html', 'ac_v6_nest_b.html']) {
    out('  fixture ' + f + ' sha256=' + sha(fs.readFileSync(path.join(ROOT, 'Test', f))).slice(0, 16) + ' bytes=' + fs.statSync(path.join(ROOT, 'Test', f)).size);
  }
  const ver = JSON.parse(await get('/json/version'));
  out('browser=' + ver.Browser + ' os=' + (ver['User-Agent'] || 'unknown') + ' extension=' + opts.acId);
  out('cursor source for this run: ' + (opts.scripted
    ? 'SCRIPTED — Test/_probe_mouse.ps1 (SetProcessDpiAware+SetCursorPos), position read back from the OS and from native 330. NOT a hand.'
    : 'HUMAN HAND — the run asks for the cursor and only a hand proves what a hand does'));
  const list = async () => JSON.parse(await get('/json/list'));
  const browser = await connect(ver.webSocketDebuggerUrl);

  // ---- RIG LIVENESS: timed round trips BEFORE anything is asked of a hand ----------------
  // A renderer frozen by an unattended machine (display off, window occluded) does not error, it goes
  // SILENT: measured 2026-12-31 with the monitor switched off — Target.activateTarget returned in 5 ms
  // and Browser.getWindowForTarget in 2 ms, while Runtime.enable and every Runtime.evaluate on the page
  // target were still unanswered after >6000 ms, both before and after activation; the service worker
  // answered 1+1 in 0 ms and setTimeout(200) in 200 ms throughout. "Silent page target" and "the
  // extension did not answer" are then indistinguishable, which is the exact false result §19 exists to
  // prevent — so the run measures the round trips, names the state, and refuses to ask for a hand on a
  // frozen rig.
  {
    const L = [];
    const bt = await timedEv(browser, '(()=>1+1)()', 4000, 'browser target 1+1');
    L.push(bt);
    const swT0 = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
    let swOk = false, pageOk = false;
    if (swT0) {
      try {
        const c = await connect(swT0.webSocketDebuggerUrl);
        await c.send('Runtime.enable', {});
        for (const e of [['sw 1+1', '(()=>1+1)()'], ['sw setTimeout(0)', 'new Promise(r=>setTimeout(()=>r("t0"),0))'], ['sw setTimeout(200)', 'new Promise(r=>setTimeout(()=>r("t200"),200))']]) {
          const r = await timedEv(c, e[1], 4000, e[0]); L.push(r);
          if (e[0] === 'sw 1+1') swOk = r.ms !== null && r.value === 2;
        }
        c.ws.close();
      } catch (err) { L.push({ label: 'sw connect', ms: null, unresponsive: String(err && err.message || err) }); }
    } else L.push({ label: 'sw target', ms: null, unresponsive: 'absent in /json/list' });
    const pgT0 = (await list()).find(x => x.type === 'page' && x.url === URL_TOP && x.webSocketDebuggerUrl);
    const silent = [];
    if (pgT0) {
      try {
        const c = await connect(pgT0.webSocketDebuggerUrl);
        await c.send('Runtime.enable', {});
        const r1 = await timedEv(c, '(()=>1+1)()', 4000, 'page 1+1'); L.push(r1);
        const r2 = await timedEv(c, 'new Promise(r=>setTimeout(()=>r("t200"),200))', 4000, 'page setTimeout(200)'); L.push(r2);
        const r3 = await timedEv(c, 'document.visibilityState+"/"+(document.hidden?"hidden":"visible")', 4000, 'page visibilityState'); L.push(r3);
        pageOk = r1.ms !== null && r1.value === 2;
        [r1, r2, r3].forEach(r => { if (r.ms === null) silent.push(r.label); });
        c.ws.close();
      } catch (err) { L.push({ label: 'page connect', ms: null, unresponsive: String(err && err.message || err) }); silent.push('page connect'); }
    } else L.push({ label: 'page target', ms: null, unresponsive: 'absent in /json/list (the run creates it next)' });
    out('RIG LIVENESS (timed round trips, budget 4000 ms each): ' + str(L.map(r => r.label + '=' + (r.ms === null ? ('UNRESPONSIVE' + (typeof r.unresponsive === 'string' ? ' (' + r.unresponsive.slice(0, 90) + ')' : '>' + r.unresponsive + 'ms@' + r.stage)) : r.ms + 'ms' + (r.value !== undefined ? ' value=' + str(r.value).slice(0, 24) : '')))));
    verdict('the CDP targets are RESPONSIVE (timed round trip, not an assumption) — a frozen renderer is THROTTLED/UNRESPONSIVE, not "the extension did not answer"',
      swOk && (pageOk || !pgT0),
      'sw answered=' + swOk + ' page answered=' + pageOk + ' silent=' + str(silent) +
      ' — a machine with the display off or the target window occluded freezes the renderer while the browser process still answers Target.*; ' +
      'activate the window (or turn the display back on) and re-run, and never read silence as a product result');
    if (!swOk || (pgT0 && !pageOk)) {
      out('RIG NOT MEASURABLE — stopping before any hand is asked. Nothing below this line was measured.');
      out('Fix: the display must be on and the target window must be the foreground window (Target.activateTarget alone did NOT revive a frozen renderer, measured).');
      out('V6 NESTED: ' + passN + ' pass, ' + failN + ' fail');
      try { browser.ws.close(); } catch (e) {}
      process.exit(3);
    }
  }

  // ---- the fixture tab, made active: _3e probes the ACTIVE tab of the window under the cursor
  let pageT = (await list()).find(x => x.type === 'page' && x.url === URL_TOP && x.webSocketDebuggerUrl);
  if (!pageT) {
    await browser.send('Target.createTarget', { url: URL_TOP, background: false });
    await sleep(3000);
    pageT = (await list()).find(x => x.type === 'page' && x.url === URL_TOP && x.webSocketDebuggerUrl);
  }
  if (!pageT) throw new Error('the nested fixture did not open at ' + URL_TOP + ' — is the Test/ server up on ' + opts.serverPort + '?');
  const page = await connect(pageT.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  await sleep(1200);
  const canP = 'AC-CANARY-PAGE-' + Math.random().toString(36).slice(2);
  page.logs.length = 0;
  await page.ev('console.warn(' + JSON.stringify(canP) + ')');
  await sleep(300);
  const pageCanary = page.logs.some(l => l.includes(canP));
  out('PAGE console capture proof: canary=' + canP + ' delivered=' + pageCanary);

  // ---- map every frame: MAIN world + the extension's ISOLATED world -------------
  const frames = { top: null, A: null, B: null };
  const probedCids = new Set();
  async function mapContexts(tag) {
    for (const c of page.ctxs) {
      if (probedCids.has(c.id)) continue;
      probedCids.add(c.id);
      const s = await page.ev(SHAPE, 8000, c.id);
      if (!s || s.err) continue;
      const isExt = String(c.origin || '').includes(opts.acId) || String(c.name || '').includes(opts.acId) || s.file43;
      const role = /ac_v6_nest_a\.html/.test(s.href) ? 'A' : /ac_v6_nest_b\.html/.test(s.href) ? 'B' : /ac_v6_nest\.html/.test(s.href) ? 'top' : null;
      if (!role) continue;
      frames[role] = frames[role] || { role };
      frames[role][isExt ? 'iso' : 'main'] = { cid: c.id, s };
      out('  ctx#' + c.id + (isExt ? ' ISOLATED ' : ' MAIN    ') + role + ' (' + tag + ') ' + str(s));
    }
  }
  await mapContexts('before the first probe');
  out('frames with a page MAIN world: ' + str(['top', 'A', 'B'].filter(k => frames[k] && frames[k].main)));

  // ---- the service worker -------------------------------------------------------
  const findSw = async () => (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
  let swT = await findSw();
  if (!swT) throw new Error('no SW target for ' + opts.acId);
  const sw = await connect(swT.webSocketDebuggerUrl);
  await sw.send('Runtime.enable', {});
  await sleep(600);
  // Liveness is proved by a RETURN VALUE, never by logs: a terminated SW target stays listed in
  // /json/list and delivers nothing. On a FRESH profile advOpts is empty, and sw.js replaces
  // console.log/info/warn/debug with no-ops unless advOpts.logSw is on — so on a fresh profile the
  // SW log is silent BY DESIGN and a canary in it proves nothing until the product switch is on.
  // The run turns it on here and restores the snapshot it took at the end (section 8).
  const advSnapshot = await sw.ev('new Promise(r=>chrome.storage.local.get("advOpts").then(o=>r(JSON.stringify((o&&o.advOpts)||null))).catch(e=>r("err:"+e)))');
  out('advOpts at RUN START (restored verbatim at the end): ' + str(advSnapshot));
  if (opts.noNative) {
    await sw.ev('new Promise(res=>{try{chrome.storage.local.get("advOpts").then(o=>{const a=Object.assign({},(o&&o.advOpts)||{});a.useNative=false;return chrome.storage.local.set({advOpts:a})}).then(()=>res("set:true")).catch(e=>res("err:"+e))}catch(e){res("throw:"+e)}})');
    await sleep(700);
    out('Native component switched OFF for this run (advOpts.useNative=false) — isolating the native↔page message loop');
  }
  const swAlive = await sw.ev('(()=>1+1)()');
  verdict('the SW target is ALIVE (Runtime.evaluate returns a value)', swAlive === 2,
    'Runtime.evaluate returned ' + str(swAlive) + ' — this, not an empty log, is what proves the target answers');
  if (!opts.noLogSw) {
    await sw.ev('new Promise(res=>{try{chrome.storage.local.get("advOpts").then(o=>{const a=Object.assign({},(o&&o.advOpts)||{});a.logSw=true;return chrome.storage.local.set({advOpts:a})}).then(()=>res("set:true")).catch(e=>res("err:"+e))}catch(e){res("throw:"+e)}})');
    await sleep(700);
    out('Log service worker switched ON for this run (advOpts.logSw), as the shipped settings do');
  } else {
    out('Log service worker left OFF (--no-logsw): SW console is not armed, reducing page-target CDP noise');
  }
  async function swCanary(tag) {
    const c = 'AC-CANARY-SW-' + tag + '-' + Math.random().toString(36).slice(2);
    sw.logs.length = 0;
    await sw.ev('console.warn(' + JSON.stringify(c) + ')');
    await sleep(400);
    return { canary: c, delivered: sw.logs.some(l => l.includes(c)) };
  }
  const sc0 = await swCanary('open');
  out('SW console capture proof: canary=' + sc0.canary + ' delivered=' + sc0.delivered);
  verdict('precondition — SW console capture PROVEN alive (canary round-trip)', sc0.delivered,
    'a terminated SW target stays in /json/list and delivers nothing, so an empty log proves nothing');
  if (!sc0.delivered) { out('V6 NESTED: 0 pass, 1 fail'); process.exit(3); }

  const loaded = await loadedBytes(sw);
  out('LOADED BYTES (what the browser runs, read over chrome.runtime.getURL): ' + str(loaded));
  {
    const disk = {};
    for (const f of ['file43.js', 'file70.js']) disk[f] = sha(fs.readFileSync(path.join(ROOT, 'mv3-build', f)));
    const mism = ['file43.js', 'file70.js'].filter(f => loaded && loaded[f] && loaded[f].sha !== disk[f]);
    if (!['file43.js', 'file70.js'].every(f => loaded && loaded[f] && loaded[f].sha)) {
      gap('the loaded build is identified', 'could not hash ' + str(loaded) + ' from the SW — every result below is then attributed to an unknown build');
    } else if (mism.length && opts.expectBytes === 'disk') {
      gap('the browser runs the bytes under test', 'the browser loaded a different ' + mism.join('/') + ' than mv3-build/ (loaded ' +
        str(loaded) + '); either load ' + path.join(ROOT, 'mv3-build') + ' or pass --expect-bytes <dir> so the record says which copy this is');
    } else {
      verdict('the browser runs the bytes this run claims to test', true, mism.length ? 'deliberately different build: ' + str(loaded) : 'loaded == mv3-build/');
    }
  }

  // the probe bounds, read out of the bytes the browser actually loaded (regex over the fetched
  // file: Runtime.evaluate is fine but calling eval() from injected code is not, in an MV3 SW)
  const BOUNDS = await sw.ev('(async()=>{let t="";try{t=await (await fetch(chrome.runtime.getURL("file70.js"))).text()}catch(e){return{err:String(e)}}const g=n=>{const m=new RegExp(n+"\\\\s*=\\\\s*(\\\\d+)").exec(t);return m?+m[1]:"NO-MATCH"};return{settleMs:g("__acProbeSettleMs"),maxMs:g("__acProbeMaxMs"),maxHops:g("__acProbeMaxHops"),maxEntries:g("__acProbeMaxEntries"),maxStr:g("__acProbeMaxStr"),maxUnable:g("__acProbeMaxUnable")}})()');
  out('SW probe bounds read from the loaded SW: ' + str(BOUNDS));
  // the frame-side flood ceiling, read out of the bytes the browser actually loaded
  const relayBudget = await sw.ev('(async()=>{try{const t=await (await fetch(chrome.runtime.getURL("file43.js"))).text();const m=/__acMaxRelayPosts\\s*=\\s*(\\d+)/.exec(t);return m?+m[1]:"NO-MATCH"}catch(e){return"err:"+e}})()');
  out('frame-side relay budget __acMaxRelayPosts = ' + str(relayBudget) + ' (read from the loaded file43.js; the live ceiling is asserted from behaviour as well)');

  await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(URL_TOP) + '});' +
    'if(!ts.length)return{noTab:true};const t=ts[ts.length-1];await chrome.tabs.update(t.id,{active:true});' +
    'try{await chrome.windows.update(t.windowId,{focused:true})}catch(e){}return{id:t.id,win:t.windowId,active:t.active}})()');
  await sleep(800);

  // SW-side record of what _3e was asked to do (never read as evidence of a decision, only of the call)
  await sw.ev('(()=>{globalThis.__acV6Cap={posts:[],n:0};if(chrome.tabs.sendMessage.__acV6W)return 1;' +
    'const orig=chrome.tabs.sendMessage;chrome.tabs.sendMessage=function(tabId,msg,op,cb){try{if(msg&&(msg.viewportPoint||typeof msg.acProbeTok==="string")){' +
    'const rec={i:++globalThis.__acV6Cap.n,t:Date.now(),kind:msg.viewportPoint?"start":"broadcast",vp:msg.viewportPoint,smart:msg.smartMode,' +
    'token:typeof msg.token==="string"?msg.token:(typeof msg.acProbeTok==="string"?msg.acProbeTok:null),frameId:op&&op.frameId,allFrames:!!(op&&op.allFrames),reply:null,ms:null};' +
    'globalThis.__acV6Cap.posts.push(rec);if(globalThis.__acV6Cap.posts.length>900)globalThis.__acV6Cap.posts.shift();const t=performance.now();' +
    'return orig.call(chrome.tabs,tabId,msg,op,r=>{rec.ms=Math.round(performance.now()-t);rec.reply=(r===undefined?"NO-ANSWER(port closed)":r);if(typeof cb==="function")cb(r)});}}catch(e){}return orig.apply(chrome.tabs,arguments)};' +
    'chrome.tabs.sendMessage.__acV6W=1;return 1})()');

  // One probe, measured: _3e in the SW (the shipped consumer), timed inside the SW.
  const probeOnce = () => sw.ev('new Promise(res=>{try{if(typeof _3e!=="function"){res({noFn:true});return;}' +
    'const t0=performance.now();const f=_3e(true,false);let once=false;' +
    'const to=setTimeout(()=>{if(!once){once=true;res({timeout:3500,ms:Math.round(performance.now()-t0)})}},3500);' +
    'f(arr=>{if(once)return;once=true;clearTimeout(to);res({chain:arr,ms:Math.round(performance.now()-t0)})})}catch(e){res({err:String(e&&e.message||e)})}})', 9000);
  const lastWire = () => sw.ev('(()=>{const p=globalThis.__acV6Cap.posts;for(let i=p.length-1;i>=0;--i)if(p[i].kind==="start")return p[i];return null})()');
  const setArms = mode => {
    const a = frames.A && frames.A.main, b = frames.B && frames.B.main;
    const fl = Number.isFinite(mode.flood) && mode.flood > 0 ? mode.flood : opts.flood;
    const p = [];
    if (a) p.push(page.ev('(()=>{window.__AC_ARM=' + (mode.arm || 0) + ';window.__AC_FLOOD=' + fl + ';' +
      'if(window.__AC_OBS){window.__AC_OBS.fired=0;window.__AC_OBS.lastFire=null;window.__AC_OBS.sent={};window.__AC_SEEN_CAP=null}return [window.__AC_ARM,window.__AC_FLOOD]})()', 6000, a.cid));
    if (b) p.push(page.ev('(()=>{window.__AC_ARM_SELF=' + (mode.self || 0) + ';window.__AC_ARM_GP=' + (mode.gp || 0) + ';if(window.__AC_OBS){window.__AC_OBS.fired=0;window.__AC_OBS.sent={self:0,gp:0};window.__AC_OBS.lastFire=null;window.__AC_OBS.seenCaps=[]}return [window.__AC_ARM_SELF,window.__AC_ARM_GP]})()', 6000, b.cid));
    return p.length ? Promise.all(p) : Promise.resolve(['no-ctx']);
  };
  const banner = txt => page.ev('(()=>{let d=document.getElementById("acV6Ban");if(!d){d=document.createElement("div");d.id="acV6Ban";' +
    'd.style.cssText="position:fixed;left:580px;top:0;width:420px;height:80px;z-index:2147483647;background:#b00;color:#fff;font:15px/1.3 sans-serif;padding:8px;box-sizing:border-box;pointer-events:none";' +
    'document.body.appendChild(d)}d.textContent=' + JSON.stringify(txt) + ';return 1})()');

  // warm-up: file43 (and with it the child ISOLATED worlds) exists only after _3e injected it
  const warm = await probeOnce();
  await sleep(500);
  out('warm-up probe (this is what injects file43 into every frame): ' + str(warm));
  await mapContexts('after the warm-up probe');
  // Heartbeat watchdog in the top frame's MAIN world: proves whether the renderer main thread
  // is turning tasks. If __cdpTimeout appears but the heartbeat still advances, the renderer is
  // alive and the CDP pipe is the suspect.
  const TOP_MAIN = frames.top && frames.top.main;
  if (TOP_MAIN) {
    await page.ev('(()=>{if(window.__AC_HEARTBEAT_INTERVAL)return;window.__AC_HEARTBEAT={t:Date.now(),n:0,stalled:0};' +
      'window.__AC_HEARTBEAT_INTERVAL=setInterval(()=>{try{const now=Date.now();window.__AC_HEARTBEAT.n++;window.__AC_HEARTBEAT.t=now;window.__AC_HEARTBEAT.stalled=0;}catch(e){}},1000);' +
      'requestAnimationFrame(function r(){try{requestAnimationFrame(r)}catch(e){}});return 1})()', 6000, TOP_MAIN.cid);
  }
  // answers are counted in each frame's ISOLATED world (file43 looks chrome.runtime.sendMessage up
  // per call, so the wrapper is on the shipped path; a failure here makes the answer verdicts blind)
  const ansInstalled = {};
  for (const k of ['top', 'A', 'B']) {
    const f = frames[k] && frames[k].iso;
    if (!f) { ansInstalled[k] = 'NO-CTX'; continue; }
    ansInstalled[k] = await page.ev(INSTALL_ANS, 8000, f.cid);
    const r = await page.ev(SHAPE, 8000, f.cid); if (r && !r.err) f.s = r;
    out('  ISOLATED ' + k + ' answers=' + str(ansInstalled[k]) + ' ' + str(r));
  }
  const answersBlind = ['top', 'A', 'B'].filter(k => ansInstalled[k] !== 1 && ansInstalled[k] !== 'already');
  if (answersBlind.length) out('  ANSWER PATH BLIND in ' + str(answersBlind) + ' (' + str(ansInstalled) + ') — those verdicts can only be GAP');
  // per-frame console canaries: what the lastError scan is scored on
  const frameCanaries = {};
  for (const k of ['top', 'A', 'B']) {
    const f = frames[k] && frames[k].main;
    if (!f) { frameCanaries[k] = { delivered: false, why: 'no MAIN context' }; continue; }
    const c = 'AC-CANARY-' + k + '-' + Math.random().toString(36).slice(2);
    await page.ev('console.warn(' + JSON.stringify(c) + ')', 8000, f.cid);
    await sleep(200);
    frameCanaries[k] = { canary: c, delivered: page.logs.some(l => l.includes(c)) };
    out('  MAIN ' + k + ' console canary=' + c + ' delivered=' + frameCanaries[k].delivered);
  }

  // ---- a frame that missed the {acProbeTok} broadcast ---------------------------
  // Re-audit item (2026-12-31): "a frame that misses the {acProbeTok} broadcast (append an iframe
  // after the broadcast, or navigate mid-probe) must not silently lose a hop". The deterministic
  // version of that state is a frame created AFTER a broadcast ran: it has no token and no
  // file43 listener until the next probe injects it. So the innermost frame is destroyed here,
  // its absence is verified, and then ONE probe must still return the full chain — a recreated
  // frame that quietly stops answering is exactly what this catches. The ISOLATED world of the
  // new document is read BEFORE any probe (it must hold no token) and after one probe (it must).
  async function recreateDeepestFrame() {
    const aMain = frames.A && frames.A.main;
    if (!aMain) return { err: 'no A MAIN context to rebuild the iframe from' };
    const r = await page.ev('(()=>{const f=document.getElementById("f2");if(!f)return{err:"no #f2"};' +
      'const p=f.parentNode;const n=document.createElement("iframe");n.id="f2";n.style.cssText=f.style.cssText;' +
      'n.src="ac_v6_nest_b.html?late="+Date.now();p.removeChild(f);p.appendChild(n);return{replaced:1,src:n.src}})()', 9000, aMain.cid);
    return r;
  }

  // ---- SCRIPTED CURSOR (--scripted) -------------------------------------------
  // What §18 of Test/LIVE-BASELINE.md accepted as the substitute for a hand, reproduced exactly:
  // the move goes through Test/_probe_mouse.ps1 (SetProcessDPIAware + SetCursorPos, physical px),
  // the position is read back from the OS, the position is read from the ENGINE (native 330), and
  // the aiming loop hit-tests with file43's OWN mapping, cx=(mouse.x-win.x)/devicePixelRatio, so
  // "the cursor is on the innermost link" is a measurement, not a DIP guess. Every chain produced
  // this way is labelled SCRIPTED, never "a hand".
  const { spawnSync } = require('child_process');
  const MOUSE_PS = path.join(__dirname, '_probe_mouse.ps1');
  const ps = args => {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File'].concat(args), { encoding: 'utf8' });
    return ((r.stdout || '') + (r.stderr || '')).trim();
  };
  // EVERY cursor move in this process goes through moveCursor, and every call is counted. The count
  // is what makes the two phases separable: during the SCRIPTED phase the hand must stay off the
  // mouse (the driver moves it), during the PHYSICAL phase the driver must not move it at all, and
  // "must not" is only evidence if the counter is read and printed (a hand that never touched the
  // mouse and a driver that secretly moved it look identical otherwise).
  let moverCalls = 0;
  const moverLog = [];
  const moveCursor = (x, y, why) => {
    moverCalls++;
    const o = ps([MOUSE_PS, '-Action', 'movepos', '-X', String(x), '-Y', String(y)]);
    const m = /asked\s+(-?\d+),(-?\d+)\s+cursor\s+(-?\d+),(-?\d+)/.exec(o);
    const rec = { n: moverCalls, why: why || '?', asked: [x, y], at: new Date().toISOString(), raw: o,
      read: m ? { x: +m[3], y: +m[4] } : null };
    moverLog.push(rec);
    if (moverLog.length > 200) moverLog.shift();
    return rec;
  };
  const readCursor = () => {
    const m = /cursor\s+(-?\d+)\s*,\s*(-?\d+)/.exec(String(ps([MOUSE_PS, '-Action', 'pos'])));
    return m ? { x: +m[1], y: +m[2] } : null;
  };
  // The OS cursor is ONE global resource shared with the user's hand. Measured 2026-12-31: a run was
  // contaminated because the user "was moving the mouse around" while the driver aimed — the requested
  // physical point and the readback then diverged wildly and the correction loop chased the hand
  // (433,252 → 238,63 → -615,52 → -1476,-1668). So a round is only attributable when the cursor is
  // proved QUIESCENT under the driver's own command: sample, move, read in the SAME mover process
  // (set-and-read, no gap a hand can slip into), read again immediately before the probe and once
  // after it. Any drift between samples with no mover call in between = CONTAMINATED, not a failure
  // of the product.
  const sample = label => { const p = readCursor(); return { label: label || '?', at: new Date().toISOString(), x: p && p.x, y: p && p.y }; };
  const moved = (a, b) => (!a || !b || a.x === null || a.x === undefined || b.x === null || b.x === undefined)
    ? null : Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const engineCursor = () => sw.ev('new Promise(res=>{try{window._Lk(330,8,x=>res({eng:x}),"",3000)}catch(e){res({err:String(e&&e.message||e)})}})', 9000);
  const DEEP_CSS = '(()=>{const f1=document.getElementById("f1");if(!f1)return{err:"no #f1"};' +
    'const r1=f1.getBoundingClientRect(),s1=getComputedStyle(f1);const d1=f1.contentDocument;if(!d1)return{err:"no #f1 contentDocument"};' +
    'const f2=d1.getElementById("f2");if(!f2)return{err:"no #f2"};' +
    'const r2=f2.getBoundingClientRect(),s2=getComputedStyle(f2);const d2=f2.contentDocument;if(!d2)return{err:"no #f2 contentDocument"};' +
    'const e=d2.getElementById("deep-link");if(!e)return{err:"no #deep-link"};const r=e.getBoundingClientRect();' +
    'const ox1=r1.left+parseFloat(s1.borderLeftWidth)+parseFloat(s1.paddingLeft),oy1=r1.top+parseFloat(s1.borderTopWidth)+parseFloat(s1.paddingTop);' +
    'const ox2=ox1+r2.left+parseFloat(s2.borderLeftWidth)+parseFloat(s2.paddingLeft),oy2=oy1+r2.top+parseFloat(s2.borderTopWidth)+parseFloat(s2.paddingTop);' +
    'return{x:ox2+r.left+r.width/2,y:oy2+r.top+r.height/2,w:r.width,h:r.height,dpr:window.devicePixelRatio}})()';
  const HIT_AT_ENGINE = '(()=>{const m=window.__acLastEng;if(!m)return{noEng:1};' +
    'const d=window.devicePixelRatio,cx=(m.mouse.x-m.win.x)/d,cy=(m.mouse.y-m.win.y)/d;' +
    'const e=document.elementFromPoint(cx,cy);if(!e)return{cx:cx,cy:cy,hit:null};' +
    'const out={cx:cx,cy:cy,hit:{id:e.id||null,tag:e.tagName},c1:null,c2:null};' +
    'const f1=document.getElementById("f1");if(!f1||e!==f1)return out;' +
    'const r1=f1.getBoundingClientRect(),s1=getComputedStyle(f1);' +
    'const ox1=r1.left+parseFloat(s1.borderLeftWidth)+parseFloat(s1.paddingLeft),oy1=r1.top+parseFloat(s1.borderTopWidth)+parseFloat(s1.paddingTop);' +
    'const a=f1.contentDocument&&f1.contentDocument.elementFromPoint(cx-ox1,cy-oy1);if(!a)return out;' +
    'out.c1={id:a.id||null,tag:a.tagName};const f2=f1.contentDocument.getElementById("f2");if(!f2||!f2.contentDocument)return out;' +
    'const r2=f2.getBoundingClientRect(),s2=getComputedStyle(f2);' +
    'const ox2=ox1+r2.left+parseFloat(s2.borderLeftWidth)+parseFloat(s2.paddingLeft),oy2=oy1+r2.top+parseFloat(s2.borderTopWidth)+parseFloat(s2.paddingTop);' +
    'const b=f2.contentDocument.elementFromPoint(cx-ox2,cy-oy2);out.c2=b?{id:b.id||null,tag:b.tagName}:null;return out})()';
  let aimOk = false, aimTried = false, lastAim = null;
  // THE AIMING GATE — a round may only carry a product verdict when the cursor is demonstrably on
  // the target. All three readings must agree, in PHYSICAL pixels, at the moment of the probe:
  //   osOk     GetCursorPos (Test/_probe_mouse.ps1 -Action pos) within TOL of what we asked for
  //   engOk    the native engine's type-330 mouse within TOL of the same point (§18's proof, and the
  //            position _3e really measures with)
  //   hitOk    file43's OWN mapping, (mouse-win)/devicePixelRatio, hit-tests the innermost #deep-link
  //            AND the reported cx/cy are within 3 CSS px of the wanted centre
  // The OS cursor is ONE global resource: while this run was in flight another driver moved it
  // (requested [433,252] read back 607,488), so a round whose gate did not pass is reported
  // [GAP ] "cursor not on target" and never enters a PASS or a FAIL of the product.
  const AIM_TOL_PHYS = 3, AIM_TOL_CSS = 3;
  async function windowRect() {
    try {
      const w = await browser.send('Browser.getWindowForTarget', { targetId: pageT.id });
      return w && w.result && w.result.bounds ? w.result.bounds : null;
    } catch (e) { return null; }
  }
  async function refocus() {
    try {
      await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(URL_TOP) + '});' +
        'if(!ts.length)return"no-tab";const t=ts[ts.length-1];await chrome.tabs.update(t.id,{active:true});' +
        'try{await chrome.windows.update(t.windowId,{focused:true})}catch(e){}return"focused"})()');
    } catch (e) {}
  }
  // A physical point is only believable if it is INSIDE the browser window: a negative coordinate in
  // a previous run meant a stale/foreign window origin was used, and SetCursorPos silently clamps such
  // a point to the desktop edge, so the readback then "disagrees" for a second reason. Both window
  // sources are read per attempt (never cached) and must agree; the target is rejected if it lands
  // outside the window, so a negative physical coordinate is impossible rather than unlikely.
  const RECT_AGREE_PHYS = 96;
  async function targetPhysical(want, dpr) {
    const live = await engineCursor();
    const m = live && live.eng;
    const wb = await windowRect();                       // CDP, DIPs, read fresh every attempt
    const issues = [];
    if (!m || !m.win || !Number.isFinite(m.win.x) || !Number.isFinite(m.mouse && m.mouse.x)) issues.push('no 330 mouse/win: ' + str(live));
    if (!wb || !Number.isFinite(wb.left) || !Number.isFinite(wb.width)) issues.push('no Browser.getWindowForTarget bounds: ' + str(wb));
    if (issues.length) return { err: issues.join('; ') };
    // CDP bounds are DIPs and SetCursorPos wants PHYSICAL pixels: the origin and the in-window offset
    // both scale. Mixing them (left + want*dpr) aimed ~135 px off the link, which is what made every
    // round of the 03:58 run OFF-TARGET.
    const cdpPx = [Math.round((wb.left + want.x) * dpr), Math.round((wb.top + want.y) * dpr)];
    // The engine's win is the window UNDER THE CURSOR, not necessarily our window: before the move it
    // can belong to another window (measured 03:58: a second Chrome instance made the two sources
    // disagree by 1617 px). It is therefore reference only — agreement is required AFTER the move, by
    // the aiming gate, and the page hit-test (file43's own mapping) is what decides ON/TARGET.
    const engPx = [Math.round(m.win.x + want.x * dpr), Math.round(m.win.y + want.y * dpr)];
    const skew = Math.max(Math.abs(engPx[0] - cdpPx[0]), Math.abs(engPx[1] - cdpPx[1]));
    const wPx = Math.round(wb.width * dpr), hPx = Math.round(wb.height * dpr);
    const inside = cdpPx[0] >= Math.round(wb.left * dpr) && cdpPx[0] <= Math.round(wb.left * dpr) + wPx &&
      cdpPx[1] >= Math.round(wb.top * dpr) && cdpPx[1] <= Math.round(wb.top * dpr) + hPx;
    if (!inside) return { outside: true, engPx, cdpPx, engWin: m.win, cdpBounds: wb, want, dpr };
    return { px: cdpPx, engWin: m.win, cdpBounds: wb, cdpPx, engPx, skew };
  }
  async function aimAtDeepLink(tagLabel) {
    if (!opts.scripted) return { ok: true, skipped: 'not scripted (a hand owns the cursor)' };
    aimTried = true;
    const topMain = frames.top && frames.top.main;
    if (!topMain) { lastAim = { err: 'no TOP MAIN context to compute the target' }; return { ok: false, detail: lastAim }; }
    let last = null;
    for (let i = 0; i < 6; i++) {
      await refocus();                                        // another window may have taken focus
      const want = await page.ev(DEEP_CSS, 8000, topMain.cid); // re-read the layout EVERY aim
      if (!want || want.err) { last = { err: 'deep-link geometry: ' + str(want) }; break; }
      const dpr = typeof want.dpr === 'number' && want.dpr > 0 ? want.dpr : 1;
      const tg = await targetPhysical(want, dpr);
      if (tg.err) { last = { err: tg.err }; break; }
      if (tg.stale || tg.outside) {
        out('  aim[' + tagLabel + '] #' + (i + 1) + ' WINDOW RECT REJECTED: ' +
          (tg.stale ? 'the two window sources disagree by ' + tg.skew + ' px (engine 330 win=' + str(tg.engWin) +
            ' vs CDP bounds=' + str(tg.cdpBounds) + ') — a cached or foreign rect would put the cursor in another window'
            : 'the target falls outside the window (engWin=' + str(tg.engWin) + ' CDP=' + str(tg.cdpBounds) +
              ' want=' + str(tg.engPx) + ') — a point outside the window would be clamped by SetCursorPos') +
          ' — re-reading and retrying');
        last = { rejected: tg.stale ? 'stale-rect' : 'outside-window', detail: tg };
        await sleep(400);
        continue;
      }
      // The first attempt uses the two window sources; after that the page's own hit-test report steers
      // (it is the only reading in file43's coordinate space), so a CSS-px residual is converted back to
      // physical px and retried rather than the same point being set again.
      const px = (last && Array.isArray(last.px)) ? last.px : tg.px;
      const before = sample('before-move');
      const callsAtMove = moverCalls;
      const mv = moveCursor(px[0], px[1], tagLabel + ' #' + (i + 1));   // set + read, one process
      const justAfter = mv.read;
      await sleep(Math.max(1500, opts.settle));
      const pre = sample('before-probe');
      const live = await engineCursor();
      const m = live && live.eng;
      const engOk = !!(justAfter && Math.abs(justAfter.x - px[0]) <= AIM_TOL_PHYS && Math.abs(justAfter.y - px[1]) <= AIM_TOL_PHYS);
      // QUIESCENCE: exactly one move (ours) may have been issued between the atomic set+read and the
      // pre-probe sample; any position change beyond tolerance is then somebody else's doing — the
      // user's hand — and the round is CONTAMINATED rather than a product result. (Comparing against
      // moverCalls BEFORE the increment made every round look CONTAMINATED, 2026-12-31.)
      const noOwnMove = (moverCalls === callsAtMove + 1);
      const dPre = noOwnMove ? moved(justAfter, pre) : null;
      const quiescent = noOwnMove && dPre !== null && dPre <= AIM_TOL_PHYS;
      const engAlign = !!(m && m.mouse && Math.abs(m.mouse.x - px[0]) <= AIM_TOL_PHYS && Math.abs(m.mouse.y - px[1]) <= AIM_TOL_PHYS);
      let hit = null;
      if (m && m.mouse && m.win) {
        await page.ev('window.__acLastEng=' + JSON.stringify(m), 6000, topMain.cid);
        hit = await page.ev(HIT_AT_ENGINE, 8000, topMain.cid);
      }
      const inner = hit && hit.c2 ? hit.c2.id : (hit && hit.c1 ? hit.c1.id : (hit && hit.hit ? hit.hit.id : null));
      const dxC = hit && hit.cx !== undefined ? Math.abs(hit.cx - want.x) : null;
      const dyC = hit && hit.cy !== undefined ? Math.abs(hit.cy - want.y) : null;
      const hitOk = inner === 'deep-link' && dxC !== null && dxC <= AIM_TOL_CSS && dyC !== null && dyC <= AIM_TOL_CSS;
      last = { iter: i + 1, want, dpr, px, samples: [before, { label: 'set+read(same process)', x: justAfter && justAfter.x, y: justAfter && justAfter.y }, pre],
        movedByOther: dPre, moverCallsAtProbe: moverCalls, engine: m && m.mouse, win: m && m.win, cdpBounds: tg.cdpBounds, hit, inner,
        gate: { setOk: engOk, quiescent: !!quiescent, engOk: engAlign, hitOk, dxC: dxC === null ? null : Math.round(dxC), dyC: dyC === null ? null : Math.round(dyC) } };
      last.gate.ok = engOk && quiescent && engAlign && hitOk;
      last.gate.contaminated = !!(engOk && !quiescent);
      out('  aim[' + tagLabel + '] #' + (i + 1) + ' want css=(' + Math.round(want.x) + ',' + Math.round(want.y) + ') asked physical=' + str(px) +
        ' set+read=' + str(justAfter) + ' before-probe=' + str(pre) + ' drift-from-other=' + str(dPre) +
        ' engine330=' + str(m && m.mouse) + ' win=' + str(m && m.win) + ' hit=' + str(hit) +
        ' => GATE set=' + (engOk ? 'OK' : 'BAD') + ' quiescent=' + (quiescent ? 'OK' : 'BAD') + ' engine=' + (engAlign ? 'OK' : 'BAD') +
        ' hit=' + (hitOk ? 'OK' : 'BAD') + ' (Δcss=' + str(last.gate.dxC) + ',' + str(last.gate.dyC) + ') → ' +
        (last.gate.ok ? 'ATTRIBUTED (cursor on target, nobody else moved it)'
          : last.gate.contaminated ? 'CONTAMINATED (something else moved the cursor — samples ' + str(last.samples) + ')'
            : 'OFF-TARGET'));
      lastAim = last;
      if (last.gate.ok) return last;
      if (last.gate.contaminated) { await sleep(700); last = { px }; continue; }   // re-aim the same point, do not chase the hand
      if (hit && hit.cx !== undefined) { last = { px: [px[0] + Math.round((want.x - hit.cx) * dpr), px[1] + Math.round((want.y - hit.cy) * dpr)] }; await sleep(250); continue; }
      last = { px };
      await sleep(250);
    }
    lastAim = last;
    return { ok: false, detail: last };
  }
  // WHY a hop was lost, measured rather than inferred: ask the frame's OWN isolated world what
  // document.elementsFromPoint returns at the exact point the probe used, and report [0].tagName.
  // "IFRAME" is what keeps the chain going; anything else explains a missing deeper entry by the
  // position, not by the capability model.
  async function isolatedHit(role, point) {
    const f = frames[role] && frames[role].iso;
    if (!f) return { noCtx: true };
    if (!Array.isArray(point) || point.length !== 2) return { noPoint: str(point) };
    return await page.ev('(()=>{try{const a=document.elementsFromPoint(' + Number(point[0]) + ',' + Number(point[1]) + ');' +
      'return{point:[' + Number(point[0]) + ',' + Number(point[1]) + '],tags:(a||[]).slice(0,3).map(x=>x.tagName+(x.id?"#"+x.id:""))}}catch(e){return{err:String(e)}}})()', 8000, f.cid);
  }
  // THE measurement that decides whether a lost deep entry is a coordinate question or a product
  // behaviour (2026-12-31, §19.11). `_3e` does not trust a caller point: file70 begins
  // `let _3e=_we(function*(a,b=!1){let {mouse:c,win:d}=yield _Vy(_Ua,…)`, i.e. the posted point comes
  // from the ENGINE's mouse + the window the engine says is under the cursor, and file43's runtime
  // start path divides that pair by devicePixelRatio. So the raw reading (mouse − win, device px) and
  // the divided reading (CSS px) are BOTH asked for in the TOP frame, in the MAIN world and in the
  // extension's isolated world, together with every frame/link rect. Whichever reading puts an IFRAME
  // at [0] is the coordinate system the walk really works in.
  async function dualReadings(w1, aim, n) {
    const vp = w1 && w1.vp;
    const dpr = (aim && aim.dpr) || 1;
    const e = aim && aim.engine, wn = aim && aim.win;
    const sub = (e && wn && Number.isFinite(e.x) && Number.isFinite(wn.x)) ? [e.x - wn.x, e.y - wn.y] : null;
    out('  DECISIVE #' + n + ' engine330 mouse=' + str(e) + ' win=' + str(wn) +
      ' | mouse−win=' + str(sub) + ' | posted viewportPoint=' + str(vp) +
      ' | want css=' + str(aim && aim.want) + ' | dpr=' + dpr + ' | page hit=' + str(aim && aim.hit));
    const r2 = v => Math.round(v * 100) / 100;
    const pts = Array.isArray(vp) && vp.length === 2 ? [[Number(vp[0]), Number(vp[1])], [r2(Number(vp[0]) / dpr), r2(Number(vp[1]) / dpr)]] : [];
    for (const [label, ctx] of [['TOP MAIN', frames.top && frames.top.main], ['TOP ISOLATED', frames.top && frames.top.iso]]) {
      if (!ctx) { out('  elementsFromPoint ' + label + ' — no context (no answer, not a negative)'); continue; }
      for (const p of pts) {
        const r = await page.ev('(()=>{try{const a=document.elementsFromPoint(' + Number(p[0]) + ',' + Number(p[1]) + ')||[];' +
          'return{point:[' + Number(p[0]) + ',' + Number(p[1]) + '],top0:a[0]?a[0].tagName+(a[0].id?"#"+a[0].id:""):null,' +
          'tags:a.slice(0,4).map(x=>x.tagName+(x.id?"#"+x.id:""))}}catch(x){return{err:String(x)}}})()', 8000, ctx.cid);
        out('  elementsFromPoint ' + label + ' ' + str(p) + ' => ' + str(r));
      }
    }
    const g = frames.top && frames.top.main;
    if (g) {
      const geo = await page.ev('(()=>{try{const r=x=>{const b=x.getBoundingClientRect();return[Math.round(b.x),Math.round(b.y),Math.round(b.width),Math.round(b.height)]};' +
        'const f1=document.getElementById("f1");const ad=f1&&f1.contentDocument;const f2=ad&&ad.getElementById("f2");' +
        'const bd=f2&&f2.contentDocument;const dl=bd&&bd.getElementById("deep-link");' +
        'return{dpr:window.devicePixelRatio,vw:[innerWidth,innerHeight],f1Top:f1?r(f1):null,f2InA:f2?r(f2):null,' +
        'deepInB:dl?r(dl):null,aHref:ad?ad.location.href:null,bHref:bd?bd.location.href:null}}catch(x){return{err:String(x)}}})()', 8000, g.cid);
      out('  GEOMETRY (TOP MAIN) ' + str(geo));
      // One level down, measured the same way: what A's OWN document hit-tests at the two candidate
      // A-local points (CSS chain: want − f1.origin; device-px chain: mouse−win − f1.origin), and what
      // A's isolated world says about its own probe state at the instant the hop was missing.
      const f1o = geo && Array.isArray(geo.f1Top) ? [geo.f1Top[0], geo.f1Top[1]] : null;
      const want = aim && aim.want;
      if (f1o && want && Array.isArray(vp)) {
        const cands = [['CSS chain', [r2(want.x - f1o[0]), r2(want.y - f1o[1])]], ['device chain', [r2(vp[0] - f1o[0]), r2(vp[1] - f1o[1])]]];
        for (const [world, ctx] of [['A MAIN', frames.A && frames.A.main], ['A ISOLATED', frames.A && frames.A.iso]]) {
          if (!ctx) { out('  A ' + world + ' — no context'); continue; }
          for (const [kind, p] of cands) {
            const r = await page.ev('(()=>{try{const a=document.elementsFromPoint(' + p[0] + ',' + p[1] + ')||[];' +
              'return{point:[' + p[0] + ',' + p[1] + '],top0:a[0]?a[0].tagName+(a[0].id?"#"+a[0].id:""):null,' +
              'tags:a.slice(0,4).map(x=>x.tagName+(x.id?"#"+x.id:""))}}catch(x){return{err:String(x)}}})()', 8000, ctx.cid);
            out('  elementsFromPoint ' + world + ' (' + kind + ' point) ' + str(p) + ' => ' + str(r));
          }
          const st = await page.ev('(()=>{try{return{href:location.href,relayN:(typeof window.__acRelayN==="number"?window.__acRelayN:String(window.__acRelayN)),' +
            'tok:(typeof window.__acProbeTok==="string"?("string len "+window.__acProbeTok.length):String(window.__acProbeTok)),' +
            'used:(typeof __acUsed==="function"?JSON.stringify(Object.keys(__acUsed()||{})):"("+typeof __acUsed+")"),' +
            'maxPosts:(typeof __acMaxRelayPosts!=="undefined"?String(__acMaxRelayPosts):"absent")}}catch(x){return{err:String(x)}}})()', 8000, ctx.cid);
          out('  A ' + world + ' probe state at the missed hop: ' + str(st));
        }
      }
    }
    return { pts };
  }
  const firstRelayPointInto = (role, r) => {
    const o = r && r.obs && r.obs[role] && r.obs[role].added ? r.obs[role].added : [];
    const p = o.find(x => !x.tag && Array.isArray(x.vp) && x.cap);
    return p ? p.vp : null;
  };

  const ceiling = typeof relayBudget === 'number' && relayBudget > 0 ? relayBudget : 4;
  // A context dies when its document is destroyed (the detach-deepest round navigates the innermost
  // frame on purpose). A dead context returns nothing, and "nothing" must never be scored as
  // "no answer", so before every round the driver checks each recorded context still EVALUATES and
  // re-maps + re-installs the answer wrapper when it does not.
  async function ensureContexts(tag) {
    let remapped = [];
    for (const k of ['top', 'A', 'B']) {
      const rec = frames[k];
      if (!rec) continue;
      for (const world of ['main', 'iso']) {
        const c = rec[world];
        if (!c) { remapped.push(k + ':' + world + '=absent'); continue; }
        const alive = await page.ev('(()=>1)()', 4000, c.cid);
        if (alive === 1) continue;
        remapped.push(k + ':' + world + '=dead(cid ' + c.cid + ')');
        rec[world] = null;
      }
    }
    if (!remapped.length) return null;
    out('  context check[' + tag + ']: ' + str(remapped) + ' → re-mapping (a dead context is not a missing answer)');
    await mapContexts('re-map ' + tag);
    for (const k of ['top', 'A', 'B']) {
      const iso = frames[k] && frames[k].iso;
      if (!iso) continue;
      const inst = await page.ev(INSTALL_ANS, 8000, iso.cid);
      if (inst !== 1 && inst !== 'already') { ansInstalled[k] = inst; continue; }
      const sh = await page.ev(SHAPE, 8000, iso.cid); if (sh && !sh.err) iso.s = sh;
      ansInstalled[k] = inst;
      out('  re-installed the answer wrapper on ISOLATED ' + k + ': ' + str(inst) + ' ' + str(sh));
    }
    return remapped;
  }

  // The "below the ceiling" arm must leave room for the frame's OWN relay post: __acRelayN is zeroed
  // per probe and the frame drops at `>= __acMaxRelayPosts`, so N invented posts plus the one real
  // relay are lost as soon as N+1 >= ceiling. Measured 2026-12-31: with 3 invented posts the real
  // relay was ALREADY gone (chain=1, relay=0), so the below-side arm is ceiling-2 and the run prints
  // the number it used.
  const floodLowWant = Math.max(1, Math.min(opts.floodLow, ceiling - 2));
  const MODES = [
    { name: 'plain', arm: 0, self: 0, gp: 0 },
    { name: 'junk string point (cost only)', arm: 1, self: 0, gp: 0, flood: opts.flood },
    { name: 'wflood-low', arm: 4, self: 0, gp: 0, flood: floodLowWant },
    { name: 'wflood-ceiling', arm: 4, self: 0, gp: 0, flood: ceiling },
    { name: 'legacy', arm: 2, self: 0, gp: 0, flood: opts.flood },
    { name: 'dup', arm: 3, self: 0, gp: 0 },
    { name: 'self', arm: 0, self: 1, gp: 0 },
    { name: 'self forged', arm: 0, self: 2, gp: 0 },
    { name: 'grandparent', arm: 0, self: 0, gp: 1 },
    { name: 'detach-deepest', arm: 5, self: 0, gp: 0 },
  ];

  if (opts.scripted) {
    out('');
    out('--- SCRIPTED CURSOR MODE: no human hand is involved. The cursor is moved by');
    out('    Test/_probe_mouse.ps1 (DPI-aware SetCursorPos) and every position used below is read back');
    out('    from the OS and from the native engine (type 330) before the probe runs. Per');
    out('    Test/LIVE-BASELINE.md §18 this is evidence for CHAIN CONTENT, not for trigger ACTIONS.');
    const okAim = await aimAtDeepLink('initial');
    const aimPassed = !!(okAim && okAim.gate && okAim.gate.ok);
    verdict('the scripted cursor can be placed on the INNERMOST link, the OS and the engine agree, and the browser hit-tests it there',
      aimPassed, 'aiming detail=' + str(lastAim) + ' (mapping is file43\'s own: (mouse-win)/devicePixelRatio; ' +
      'quiescence samples are printed per attempt, a hand moving the real mouse makes the round CONTAMINATED, not a product result)');
    if (!aimPassed) out('  aiming failed — every deep-chain verdict below can only be a GAP, never a pass');
  } else {
    out('');
    out('HOLD THE CURSOR ON THE GREEN "DEEP LINK" INSIDE THE INNERMOST BOX for ~' + opts.window + ' s (no clicks).');
    out('A red banner in the page marks the round; the cursor comes from the native engine (a human hand).');
  }
  await banner(opts.scripted
    ? 'V6 nested — SCRIPTED cursor on DEEP LINK, ' + MODES.length + ' modes x2 probes'
    : 'V6 nested: hold the cursor on the GREEN DEEP LINK (innermost box). Start in ' + opts.lead + ' s');
  await sleep(opts.scripted ? 400 : opts.lead * 1000);
  if (opts.scripted) opts.max = Math.min(opts.max, MODES.length * 2);   // two rounds per control
  if (opts.scripted) opts.window = 900;                                  // scripted mode is round-bounded, not time-bounded

  const rounds = [];
  const t0 = Date.now();
  let n = 0;
  // A round is only evidence when the cursor is proved to have been ON the target and still there,
  // under the driver's own control. The three classes are counted separately and printed: silently
  // dropping a bad round would let a run of contaminated rounds look like a product result.
  const tally = { scored: 0, contaminated: 0, offTarget: 0, handRounds: 0 };
  while (Date.now() - t0 < opts.window * 1000 && n < opts.max) {
    n++;
    const mode = MODES[(n - 1) % MODES.length];
    await ensureContexts('round ' + n + ' [' + mode.name + ']');
    if (opts.arm) await setArms(mode); else await setArms({ name: 'passive', arm: 0, self: 0, gp: 0 });
    const aim = opts.scripted ? await aimAtDeepLink('round ' + n + ' ' + mode.name) : { hand: true };
    const gate = (aim && aim.gate) ? aim.gate : (aim && aim.detail && aim.detail.gate) ? aim.detail.gate : null;
    const since = {};
    for (const k of ['top', 'A', 'B']) {
      const f = frames[k] && frames[k].main;
      since[k] = f ? (await page.ev('window.__AC_OBS&&window.__AC_OBS.in?window.__AC_OBS.in.length:0', 6000, f.cid)) || 0 : 0;
      const g = frames[k] && frames[k].iso;
      since[k + ':ans'] = g ? (await page.ev('window.__AC_ANS?window.__AC_ANS.length:0', 6000, g.cid)) || 0 : 0;
    }
    // TWO probes back to back without any reload: the second must still get the FULL chain
    // (the __acRelayN reset is zeroed by the token broadcast and by the top start).
    const callsBefore = moverCalls;
    const r1 = await probeOnce(); const w1 = await lastWire();
    // THE instant that matters is right after probe 1. The pattern reproduced three times (§19.12) is
    // "probe 1 does not get the deep hop, probe 2 — 250 ms later — resolves it in 4-8 ms", so reading
    // the frames' state after probe 2 cannot show what the first probe saw. Read it here, and only when
    // the first probe really did miss: relayN / token / redeemed caps in the frame's OWN isolated world.
    let stateAfterP1 = null;
    if (opts.scripted && !(Array.isArray(r1 && r1.chain) && hasDeep(r1.chain))) {
      stateAfterP1 = {};
      // The answers THIS probe put on the wire, read at the same instant. The frame state below can
      // only ever say "A holds a token and spent nothing"; the answers are what tell the two remaining
      // explanations apart (§19.14 UNTESTED HYPOTHESIS): an answer with unable:1 (A's try caught, so
      // the worker minted no capability and A had no acCap to post) versus an accepted answer with no
      // finite relay (the m.relay gate rejected it, same outcome, different byte). Both fields are
      // already recorded by INSTALL_ANS, so this is a print, not a new counter.
      for (const k of ['top', 'A', 'B']) {
        const g = frames[k] && frames[k].iso;
        stateAfterP1[k + 'Answers'] = g ? await page.ev(READ_ANS(since[k + ':ans'] || 0), 6000, g.cid) : { noCtx: true };
      }
      for (const k of ['A', 'B']) {
        const iso = frames[k] && frames[k].iso;
        if (!iso) { stateAfterP1[k] = { noCtx: true }; continue; }
        stateAfterP1[k] = await page.ev('(()=>{try{return{href:location.href,' +
          'relayN:(typeof window.__acRelayN==="number"?window.__acRelayN:String(window.__acRelayN)),' +
          'tok:(typeof window.__acProbeTok==="string"?("string len "+window.__acProbeTok.length):String(window.__acProbeTok)),' +
          'used:(typeof __acUsed==="function"?JSON.stringify(Object.keys(__acUsed()||{})):"("+typeof __acUsed+")"),' +
          'maxPosts:(typeof __acMaxRelayPosts!=="undefined"?String(__acMaxRelayPosts):"absent"),' +
          'obsPosts:(window.__AC_OBS&&window.__AC_OBS.in?window.__AC_OBS.in.length:null)}}catch(x){return{err:String(x)}}})()', 6000, iso.cid);
      }
      out('  STATE AFTER PROBE 1 (the first probe did not return the deep entry): ' + str(stateAfterP1));
    }
    const mid = opts.scripted ? sample('between probes') : null;
    const r2 = await probeOnce(); const w2 = await lastWire();
    const after = opts.scripted ? sample('after both probes') : null;
    await sleep(120);
    const obs = {}, ans = {};
    for (const k of ['top', 'A', 'B']) {
      const f = frames[k] && frames[k].main;
      obs[k] = f ? await page.ev(OBS_EXPR(since[k]), 8000, f.cid) : { noCtx: true };
      const g = frames[k] && frames[k].iso;
      ans[k] = g ? await page.ev(READ_ANS(since[k + ':ans']), 8000, g.cid) : { noCtx: true };
    }
    const relayN = obs.B && obs.B.added ? obs.B.added.filter(x => !x.tag && x.cap).length : 0;
    // Nothing may move the cursor while the probes run: no driver call in that window AND no drift
    // between the two samples around it. Otherwise the round is CONTAMINATED.
    const driftDuringProbes = (moverCalls === callsBefore) ? moved(mid, after) : null;
    const quiescent = opts.scripted ? (moverCalls === callsBefore && driftDuringProbes !== null && driftDuringProbes <= AIM_TOL_PHYS) : true;
    const rec = { n, mode: mode.name, flood: Number.isFinite(mode.flood) ? mode.flood : opts.flood,
      aimed: !!(gate && gate.ok), gate: gate, samples: (aim && aim.samples) || null,
      mid, after, driftDuringProbes: driftDuringProbes, moverCalls: moverCalls,
      attributed: opts.scripted ? !!(gate && gate.ok && quiescent) : true,
      contaminated: opts.scripted ? (!!gate && gate.contaminated === true) || !quiescent : false,
      t: new Date().toISOString(), r1, w1, r2, w2, obs, ans };
    if (!opts.scripted) tally.handRounds++;
    else if (rec.attributed) tally.scored++;
    else if (rec.contaminated) tally.contaminated++;
    else tally.offTarget++;
    // WHY the hop is missing, measured, not inferred: when A never relayed, ask A's OWN isolated
    // world what element is under the exact point the probe used. Not "IFRAME" ⇒ the position
    // explains the missing deeper entry, and the capability model is not on trial.
    if (rec.attributed && relayN === 0) {
      rec.isoHitA = await isolatedHit('A', w1 && w1.vp);
      await dualReadings(w1, aim, n);   // the two coordinate systems, printed, not argued about
    }
    rounds.push(rec);
    const sum = (o, tag) => (o && o.added ? o.added.filter(x => x.tag === tag).length : 0);
    out('  #' + n + ' [' + mode.name + '] T+' + ((Date.now() - t0) / 1000).toFixed(1) + 's' +
      ' p1=' + (r1 && r1.ms) + 'ms chain=' + (Array.isArray(r1 && r1.chain) ? (r1.chain.length + ' deep=' + (hasDeep(r1.chain) ? 'Y' : 'n')) : str(r1)) +
      ' p2=' + (r2 && r2.ms) + 'ms deep2=' + (hasDeep(r2 && r2.chain) ? 'Y' : 'n') +
      ' | B ans=' + (ans.B && ans.B.added ? ans.B.added.length : 'BLIND') + ' send+' + (ans.B && ans.B.sendTotal) +
      ' unable=' + (ans.B && ans.B.added ? ans.B.added.filter(x => x.unable).length : '-') +
      ' | B posts junk=' + sum(obs.B, 'junk') + ' legacy=' + (sum(obs.B, 'legacyTok') + sum(obs.B, 'legacyNoCap')) +
      ' dup=' + sum(obs.B, 'dup') + ' self=' + sum(obs.B, 'self') + ' gp=' + sum(obs.B, 'gp') +
      ' relay=' + relayN +
      ' caps=' + str(obs.B && obs.B.seenCaps ? obs.B.seenCaps.map(short) : null));
    out('      ATTRIBUTION #' + n + ' → ' + (rec.attributed ? 'SCORED (cursor on target and quiescent under driver control)'
      : rec.contaminated ? 'CONTAMINATED — something other than this driver moved the cursor; not product evidence'
        : 'OFF-TARGET — the aiming gate did not pass; not product evidence') +
      ' | gate=' + str(gate) + ' drift-during-probes=' + str(driftDuringProbes) + ' mover-calls=' + moverCalls +
      (rec.isoHitA ? ' | A isolated elementsFromPoint(' + str(w1 && w1.vp) + ')=' + str(rec.isoHitA) : '') +
      (Array.isArray(r1 && r1.chain) ? ' | chain=' + str(r1.chain).slice(0, 220) : ''));

    // Renderer liveness check: if any CDP call to the page timed out, ask the top MAIN frame's
    // heartbeat. A moving heartbeat means the renderer main thread is alive and the CDP pipe is
    // the suspect; a stopped heartbeat means the renderer is stalled and we should not continue.
    const hadTimeout = (r1 && r1.__cdpTimeout) || (r2 && r2.__cdpTimeout) ||
      (obs.top && obs.top.__cdpTimeout) || (obs.A && obs.A.__cdpTimeout) || (obs.B && obs.B.__cdpTimeout) ||
      (ans.top && ans.top.__cdpTimeout) || (ans.A && ans.A.__cdpTimeout) || (ans.B && ans.B.__cdpTimeout) ||
      (rec.isoHitA && rec.isoHitA.__cdpTimeout);
    if (hadTimeout && TOP_MAIN) {
      const hb = await page.ev('window.__AC_HEARTBEAT?JSON.stringify(window.__AC_HEARTBEAT):"NO-HB"', 4000, TOP_MAIN.cid);
      out('  RENDERER LIVENESS: ' + (hb && hb.__cdpTimeout ? 'heartbeat itself timed out' : 'heartbeat=' + str(hb)));
      if (opts.killOnFreeze) {
        out('RIG NOT MEASURABLE (renderer unresponsive in this round) — stopping so the hand is not wasted. Nothing after this is reliable.');
        process.exit(3);
      }
    }

    await banner('V6 nested — round #' + n + ' [' + mode.name + ']  ' + Math.max(0, opts.window - Math.round((Date.now() - t0) / 1000)) + ' s left — keep the cursor on DEEP LINK');
    await sleep(600);
  }
  out('');
  out('ROUNDS (scripted=' + opts.scripted + '): SCORED=' + tally.scored + ' CONTAMINATED=' + tally.contaminated +
    ' OFF-TARGET=' + tally.offTarget + ' HAND=' + tally.handRounds +
    ' — only SCORED rounds carry a product verdict; a contaminated round is a cursor that somebody else' +
    ' moved, an off-target round is a cursor that never reached #deep-link (Test/_probe_mouse.ps1 mover calls: ' + moverCalls + ')');
  if (!opts.scripted) {
    // PHYSICAL phase: the hand owns the cursor. If the driver moved it, the "hand" measurement is the
    // driver answering itself, so the counter is the assertion, not a footnote.
    verdict('the PHYSICAL run issued ZERO driver cursor moves (the hand alone owned the cursor)', moverCalls === 0,
      'Test/_probe_mouse.ps1 mover calls during this run=' + moverCalls + (moverLog.length ? ' first=' + str(moverLog[0]) : ' (no call at all)') +
      ' — SetCursorPos during a hand measurement would mean the driver moved the cursor it claims only to have observed');
  } else {
    out('  mover calls during the SCRIPTED phase: ' + moverCalls + ' (each one is a driver move; a hand that moved the mouse shows up as a CONTAMINATED round, never as a result); last=' +
      str(moverLog[moverLog.length - 1] || null));
  }
  await banner('done — you can release the cursor');

  // ---- the no-hover phase: an idle probe must resolve (empty at the cap), never hang
  out('');
  if (opts.scripted) {
    // move the scripted cursor somewhere that hits no fixture element, so "idle" is a position we
    // measured (OS read-back + native 330), not an assumption about where a hand left it
    const topMain = frames.top && frames.top.main;
    const g = topMain ? await page.ev('(()=>({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio}))()', 6000, topMain.cid) : null;
    const eng0 = await engineCursor();
    const w0 = eng0 && eng0.eng && eng0.eng.win;
    if (g && w0 && Number.isFinite(g.w) && Number.isFinite(g.h)) {
      moveCursor(Math.round(w0.x + (g.w - 12) * (g.dpr || 1)), Math.round(w0.y + 12 * (g.dpr || 1)));
    }
    out('SCRIPTED: cursor parked at the top-right of the viewport (off the fixture): ' + str(readCursor()));
    await sleep(1500);
  } else {
    out('Move the cursor OFF the fixture ( anywhere else ) — measuring the idle probes now (5 s).');
    await sleep(5000);
  }
  const idle = [];
  for (let i = 0; i < 3; i++) { const r = await probeOnce(); idle.push(r); out('  idle probe #' + (i + 1) + ': ' + str(r)); await sleep(400); }

  // ================= SCORING ==================================================
  out('');
  // ONLY rounds whose cursor is proven (set+read agreed, nothing else moved it, the page hit-test
  // reported #deep-link) may carry a product verdict. Discarded rounds are listed, never averaged in.
  const scored = rounds.filter(r => r.attributed);
  const discarded = rounds.filter(r => !r.attributed);
  if (discarded.length) {
    out('rounds DISCARDED (cursor not attributable → no product verdict): ' + str(discarded.map(r => ({
      n: r.n, mode: r.mode, why: r.contaminated ? 'CONTAMINATED (another source moved the cursor)' : 'OFF-TARGET (aiming gate failed)',
      driftDuringProbes: r.driftDuringProbes, gate: r.gate }))));
  }
  const p1 = scored.filter(r => r.r1 && Array.isArray(r.r1.chain));
  const deepRounds = scored.filter(r => hasDeep(r.r1 && r.r1.chain));
  const deepRounds2 = scored.filter(r => hasDeep(r.r2 && r.r2.chain));
  out('rounds=' + rounds.length + ' SCORED=' + scored.length + ' resolved=' + p1.length + ' deep(p1)=' + deepRounds.length + ' deep(p2)=' + deepRounds2.length +
    ' timeouts=' + scored.filter(r => r.r1 && r.r1.timeout).length + ' start-posts=' + scored.filter(r => r.w1).length);
  deepRounds.slice(0, 3).forEach(r => out('  deep chain [' + r.mode + ']#' + r.n + ' ' + str(r.r1.chain).slice(0, 320)));

  // (1) the physical chain: deepest entry at index 0, and the innermost document in it
  {
    const withDeep = deepRounds.length;
    const idx0bad = deepRounds.filter(r => !(String((r.r1.chain[0] || [])[1] || '').includes(DEEP) && String((r.r1.chain[0] || [])[2] || '').includes('ac_v6_nest_b.html')));
    const orderBad = deepRounds.filter(r => {
      const s = chainStrings(r.r1.chain);
      const iB = s.findIndex(x => x.includes(DEEP));
      const iA = s.findIndex(x => x.includes('ac_v6_nest_a.html') && !x.includes(DEEP));
      const iT = s.findIndex(x => x.includes('ac_v6_nest.html') && !x.includes(DEEP));
      return !(iB === 0 && (iA < 0 || iB < iA) && (iT < 0 || iB < iT));
    });
    canaryVerdict('physical hover on the INNERMOST link returns the innermost document at index 0 (deepest first)',
      idx0bad.length === 0 && orderBad.length === 0,
      'SCORED deep rounds=' + withDeep + '/' + scored.length + ' (rounds discarded for an unattributable cursor=' + discarded.length +
      '), wrong-index-0=' + idx0bad.length + ', wrong order=' + orderBad.length +
      ', sample chain=' + str(deepRounds[0] && deepRounds[0].r1.chain).slice(0, 240),
      withDeep >= 3,
      'only ' + withDeep + ' SCORED round(s) produced a chain containing ' + DEEP + ' — needs the cursor provably on the green DEEP LINK; a round whose cursor was moved by another source is CONTAMINATED and does not count (Test/LIVE-BASELINE.md §18), so without them the ordering is unpinned live (mh_test B68 pins it offline)');
    const noDeepNoAnswer = scored.filter(r => !hasDeep(r.r1 && r.r1.chain));
    if (!p1.length) gap('no hover chain was measured', 'no SCORED round resolved a chain at all: _3e resolves only when the SW aggregation ends; ' +
      'SCORED=' + scored.length + ' DISCARDED=' + discarded.length + ' ' + str(rounds.slice(0, 2).map(r => ({ n: r.n, mode: r.mode, attributed: r.attributed, contaminated: r.contaminated }))));
    else if (noDeepNoAnswer.length === scored.length) gap('the deepest frame never answered', 'every SCORED round resolved without ' + DEEP + ' — the cursor was never inside the innermost document, or the relay into it never arrived (B posts relay=' +
      str(scored.map(r => (r.obs.B && r.obs.B.added ? r.obs.B.added.filter(x => !x.tag && x.cap).length : 'BLIND'))) +
      '; A isolated elementsFromPoint=' + str(scored.map(r => r.isoHitA && r.isoHitA.tags)) + ')');
  }

  // (2) closes on the contiguous path, not on the settle timer
  {
    const lat = deepRounds.map(r => r.r1.ms).filter(x => typeof x === 'number');
    const settle = typeof BOUNDS.settleMs === 'number' ? BOUNDS.settleMs : 250;
    const late = lat.filter(x => x >= settle);
    canaryVerdict('a full chain resolves on the EARLY (contiguous) path, not after the ' + settle + ' ms settle timer',
      lat.length >= 3 && late.length === 0,
      'deep-chain latencies=' + str(lat) + ' ms, settle=' + settle + ' ms, at-or-after-settle=' + late.length + ' (maxMs=' + str(BOUNDS.maxMs) + ')',
      lat.length >= 3 && typeof BOUNDS.settleMs === 'number',
      'only ' + lat.length + ' timed deep chains and settleMs=' + str(BOUNDS.settleMs) + ' — the timing verdict needs three resolved deep rounds read from the loaded SW');
    const idleResolved = idle.filter(r => !r.timeout && !r.err && !r.noFn);
    canaryVerdict('an idle probe (cursor off the fixture) RESOLVES instead of hanging, and the queue never stalls',
      idleResolved.length === idle.length && idle.every(r => typeof r.ms !== 'number' || r.ms <= (typeof BOUNDS.maxMs === 'number' ? BOUNDS.maxMs + 400 : 1900)),
      'idle probes=' + idleResolved.length + '/' + idle.length + ' resolved, latencies=' + str(idle.map(r => r.ms)) + ' ms, payloads=' + str(idle.map(r => (Array.isArray(r.chain) ? r.chain.length : str(r)))),
      idle.length === 3, 'fewer than 3 idle probes were taken');
  }

  // (3) the page-side controls: the shapes must be inert, the budget must be the only cost, and
  //     the chain must be byte-identical to the unarmed one. Scored per mode, each with a canary.
  const baseline = p1.filter(r => r.mode === 'plain' && hasDeep(r.r1.chain));
  const baseJson = baseline.length ? str(baseline[0].r1.chain) : null;
  // the tag(s) each control puts on the posts it injects into the innermost frame: the observer
  // THERE is what "the post was delivered" means, so every absence below is scored on a counted number.
  const controlModes = { 'junk string point (cost only)': 'junk', legacy: ['legacyTok', 'legacyNoCap'], dup: 'dup', self: 'self', 'self forged': 'self', grandparent: 'gp' };
  for (const [modeName, tag] of Object.entries(controlModes)) {
    const same = scored.filter(r => r.mode === modeName);
    if (!same.length) { gap('page control [' + modeName + '] ran with the cursor on target', 'no SCORED round used that mode (rounds discarded for an unattributable cursor: ' + discarded.length + ')'); continue; }
    const TAGS = Array.isArray(tag) ? tag : [tag];
    const deep = same.filter(r => hasDeep(r.r1 && r.r1.chain));
    const ansB = same.map(r => (r.ans.B && r.ans.B.added ? r.ans.B.added : null));
    const answered = same.filter((r, i) => ansB[i] !== null);
    // two probes per round, and __acMaxRelayPosts is a PER PROBE ceiling, so the round ceiling is 2x
    const ceiling2 = (typeof relayBudget === 'number' ? relayBudget : 4) * 2;
    const overBudget = answered.filter(r => (r.ans.B.added || []).length > ceiling2);
    // the real per-capability rule: one capability may be redeemed ONCE, so a capability that appears
    // in two answers is a page buying a second answer with a capability it only watched.
    const dupCap = answered.filter(r => { const c = (r.ans.B.added || []).filter(x => x.cap).map(x => x.cap); return new Set(c).size !== c.length; });
    const poisoned = same.filter(r => isPoison(r.r1 && r.r1.chain));
    const chainChanged = baseJson ? deep.filter(r => str(r.r1.chain) !== baseJson) : [];
    const postsSeen = same.map(r => (r.obs.B && r.obs.B.added ? r.obs.B.added.filter(x => TAGS.indexOf(x.tag) >= 0).length : -1));
    const delivered = postsSeen.filter(x => x > 0).length;
    // canary: the posts were DELIVERED and counted by the frame's own observer, AND the
    // extension's own relay answer happened in that same round
    const relayAnswer = answered.filter(r => (r.ans.B.added || []).some(x => x.cap && !x.unable && x.reply && x.reply.ok === 1)).length;
    canaryVerdict('page posts in mode [' + modeName + '] are inert: no second answer, no poison, chain unchanged, and no more than the documented per-frame budget spent',
      overBudget.length === 0 && dupCap.length === 0 && poisoned.length === 0 && chainChanged.length === 0,
      'rounds=' + same.length + ' deep=' + deep.length + ' | capabilities redeemed twice=' + dupCap.length +
      ' | budget overruns=' + overBudget.length + ' (ceiling ' + ceiling + ' for two probes, counts=' + str(answered.map(r => (r.ans.B.added || []).length)) + ')' +
      ' | poisoned chains=' + poisoned.length + ' | chains differing from the unarmed baseline=' + chainChanged.length +
      (chainChanged.length ? ' samples=' + str(chainChanged.slice(0, 2).map(r => str(r.r1.chain).slice(0, 170))) : '') +
      (baseJson ? ' (baseline ' + baseJson.slice(0, 120) + ')' : ' (no unarmed baseline chain)') +
      ' | sample=' + str(same.map(r => (r.ans.B && r.ans.B.added ? r.ans.B.added.map(x => ({ cap: !!x.cap, unable: x.unable, reply: x.reply && (x.reply.ok ? 'ok' : 'drop:' + x.reply.drop) })) : 'BLIND'))).slice(0, 300),
      delivered >= 2 && relayAnswer >= 2 && !!baseJson,
      'the frame observer counted ' + str(postsSeen) + ' injected post(s) tagged ' + str(TAGS) + ', ' + relayAnswer +
      ' round(s) carried an accepted extension relay, unarmed baseline chain=' + (baseJson ? 'taken' : 'MISSING') +
      ' — short of any of those, "the page changed nothing" is what a deaf observer looks like, so this is reported as a gap, not a pass');
  }

  // (3b) THE TWO-SIDED WELL-FORMED FLOOD. A malformed point is dead on arrival (S-4), so the only
  //      flood that can still cost the deep hop is a WELL-FORMED post carrying an invented
  //      capability: file43 cannot tell it from a minted one, so each such post is a real walk and
  //      consumes one slot of the frame's per-probe __acMaxRelayPosts allowance. Both sides are
  //      scored: below the ceiling the chain must be byte-identical to the unarmed run, AT the
  //      ceiling the child's hop must be gone and index 0 must be the PARENT's entry.
  const wfTags = 'wflood';
  const wfRounds = name => scored.filter(r => r.mode === name);
  const wfCanary = same => same.map(r => (r.obs.B && r.obs.B.added ? r.obs.B.added.filter(x => x.tag === wfTags).length : -1));
  {
    const low = wfRounds('wflood-low');
    if (!low.length) gap('well-formed flood BELOW the ceiling ran', 'no round used mode wflood-low');
    else {
      const want = floodLowWant;
      const posts = wfCanary(low);
      const deep = low.filter(r => hasDeep(r.r1 && r.r1.chain));
      const changed = baseJson ? deep.filter(r => str(r.r1.chain) !== baseJson) : [];
      const relayOk = low.filter(r => (r.ans.B && r.ans.B.added || []).some(x => x.cap && !x.unable && x.reply && x.reply.ok === 1));
      canaryVerdict('a WELL-FORMED flood of ' + want + ' invented-capability posts (< __acMaxRelayPosts=' + ceiling +
        ') leaves the chain byte-identical to the unarmed run, deepest entry at index 0',
        deep.length === low.length && changed.length === 0 && posts.every(x => x >= want),
        'rounds=' + low.length + ' deep=' + deep.length + ' chains differing from the unarmed baseline=' + changed.length +
        (changed.length ? ' samples=' + str(changed.slice(0, 2).map(r => str(r.r1.chain).slice(0, 170))) : '') +
        ' injected posts counted by the frame=' + str(posts) + ' (each is a real walk) (baseline ' + str(baseJson).slice(0, 120) + ')',
        posts.every(x => x > 0) && !!baseJson && relayOk.length >= 1,
        'the frame observer counted ' + str(posts) + ' well-formed injected posts, an accepted extension relay exists in ' +
        relayOk.length + ' round(s), unarmed baseline=' + (baseJson ? 'taken' : 'MISSING'));
    }
    const high = wfRounds('wflood-ceiling');
    if (!high.length) gap('well-formed flood AT the ceiling ran', 'no round used mode wflood-ceiling');
    else {
      const posts = wfCanary(high);
      const lostDeep = high.filter(r => !hasDeep(r.r1 && r.r1.chain));
      const parentAtZero = high.filter(r => Array.isArray(r.r1 && r.r1.chain) && String((r.r1.chain[0] || [])[2] || '').includes('ac_v6_nest_a.html'));
      const relayBlocked = high.filter(r => !(r.ans.B && r.ans.B.added || []).some(x => x.cap && !x.unable));
      canaryVerdict('a WELL-FORMED flood of __acMaxRelayPosts=' + ceiling + ' invented-capability posts costs the child its hop' +
        ' (no deepest entry at all, index 0 is the PARENT document)',
        lostDeep.length === high.length && parentAtZero.length === high.length && posts.every(x => x >= ceiling),
        'rounds=' + high.length + ' without the deep entry=' + lostDeep.length + ' with the parent at index 0=' + parentAtZero.length +
        ' frames that produced no real answer at all=' + relayBlocked.length + ' injected posts counted=' + str(posts) +
        ' sample chain=' + str(high[0] && high[0].r1.chain).slice(0, 200),
        posts.every(x => x >= ceiling) && !!baseJson,
        'the frame observer counted only ' + str(posts) + ' injected well-formed posts (need ' + ceiling +
        ') — a flood that never arrived cannot evict a hop, so this would be silence, not a pass');
    }
  }

  // (3c) THE ONLY LIVE "unable" LEVER: navigate the innermost frame when the capability arrives, so
  //      the document (and the isolated world that would answer) is destroyed mid-probe. A
  //      malformed point can no longer provoke this (S-4 rejects it in the frame), so this is what
  //      the settle path is actually measured with: the probe must resolve on the settle window,
  //      never by waiting for __acProbeMaxMs.
  {
    const det = wfRounds('detach-deepest');
    if (!det.length) gap('the innermost frame was navigated mid-probe', 'no round used mode detach-deepest');
    else {
      const settle = typeof BOUNDS.settleMs === 'number' ? BOUNDS.settleMs : 250;
      const maxMs = typeof BOUNDS.maxMs === 'number' ? BOUNDS.maxMs : 1500;
      const resolved = det.filter(r => r.r1 && !r.r1.timeout && !r.r1.err && !r.r1.noFn);
      const timedBelowCap = resolved.filter(r => typeof r.r1.ms === 'number' && r.r1.ms < maxMs - 200);
      const navigated = det.filter(r => r.obs.B && r.obs.B.note && String(r.obs.B.note).indexOf('navigate') === 0);
      const allAns = [].concat(...det.map(r => (r.ans.B && r.ans.B.added) ? r.ans.B.added : []));
      const unableAns = allAns.filter(x => x.unable);
      const byCap = {};
      allAns.forEach(a => { if (a.cap) { byCap[a.cap] = byCap[a.cap] || { n: 0, u: 0 }; byCap[a.cap].n++; if (a.unable) byCap[a.cap].u++; } });
      const overUnable = Object.keys(byCap).filter(c => byCap[c].u > (typeof BOUNDS.maxUnable === 'number' ? BOUNDS.maxUnable : 2));
      out('  detach rounds: ' + str(det.map(r => ({ ms: r.r1 && r.r1.ms, deep: hasDeep(r.r1 && r.r1.chain), nav: str(r.obs.B && r.obs.B.note), answers: (r.ans.B && r.ans.B.added || []).length }))));
      canaryVerdict('a deepest frame destroyed mid-probe does not make the probe wait for __acProbeMaxMs — it resolves on the settle window (' + settle + ' ms)',
        resolved.length === det.length && timedBelowCap.length === det.length && navigated.length === det.length,
        'rounds=' + det.length + ' resolved=' + resolved.length + ' resolved well below the ' + maxMs + ' ms cap=' + timedBelowCap.length +
        ' latencies=' + str(det.map(r => r.r1 && r.r1.ms)) + ' navigations recorded by the frame=' + navigated.length +
        ' accepted {ok:1,unable:1} replies=' + unableAns.length + ' per-capability tally=' + str(Object.keys(byCap).slice(0, 4).map(c => byCap[c])) +
        ' over-budget=' + overUnable.length,
        navigated.length === det.length && det.every(r => r.r1 && typeof r.r1.ms === 'number'),
        'the frame did not record the navigation (' + str(det.map(r => r.obs.B && r.obs.B.note)) + ') or a probe was untimed, so' +
        ' "it resolved on the settle window" cannot be told from "it resolved because everything answered"');
    }
  }

  // (4) S-2: a failed attempt must never spend the hop and never exceed the unable budget
  {
    const allAns = [].concat(...scored.map(r => (r.ans.B && r.ans.B.added) ? r.ans.B.added : []));
    const byCap = {};
    allAns.forEach(a => { if (a.cap) { byCap[a.cap] = byCap[a.cap] || { n: 0, unable: 0, ok: 0 }; byCap[a.cap].n++; if (a.unable) byCap[a.cap].unable++; if (a.reply && a.reply.ok === 1 && !a.unable) byCap[a.cap].ok++; } });
    const caps = Object.keys(byCap);
    const overUnable = caps.filter(c => byCap[c].unable > (typeof BOUNDS.maxUnable === 'number' ? BOUNDS.maxUnable : 2));
    const blanked = caps.filter(c => byCap[c].unable > 0 && byCap[c].ok === 0 && byCap[c].n > (typeof BOUNDS.maxUnable === 'number' ? BOUNDS.maxUnable : 2));
    canaryVerdict('a failed attempt costs nothing but the per-capability unable budget (S-2): ≤' + str(BOUNDS.maxUnable) +
      ' accepted {ok:1,unable:1} per capability, and a capability that failed still produced a real answer',
      caps.length > 0 && overUnable.length === 0 && blanked.length === 0,
      'capabilities seen=' + caps.length + ' per-capability tally=' + str(caps.slice(0, 6).map(c => ({ cap: short(c), ...byCap[c] }))) +
      ' over-budget=' + overUnable.length + ' blanked-by-failure=' + blanked.length,
      caps.length > 0 && allAns.some(a => a.reply && a.reply.ok === 1),
      'no capability answer was recorded in the innermost frame at all (' + str(allAns.slice(0, 2)) + '): the relay never reached the frame or the answer wrapper is blind (' + str(ansInstalled) + ')');
  }

  // (5) the two probes of a round must BOTH resolve the full chain (budget reset)
  {
    const both = scored.filter(r => hasDeep(r.r1 && r.r1.chain) && hasDeep(r.r2 && r.r2.chain));
    const lostAfterOne = scored.filter(r => hasDeep(r.r1 && r.r1.chain) && !hasDeep(r.r2 && r.r2.chain));
    canaryVerdict('two probes back to back, no reload, BOTH resolve the full chain (the per-frame relay budget is reset)',
      lostAfterOne.length === 0,
      'rounds with the chain in probe 1=' + scored.filter(r => hasDeep(r.r1 && r.r1.chain)).length + ', both=' + both.length +
      ', lost on the second probe=' + lostAfterOne.length + ' (a lost second chain is the __acRelayN budget not being reset)',
      scored.filter(r => r.r1 && r.r2 && !r.r1.timeout && !r.r2.timeout).length >= 4 && scored.filter(r => hasDeep(r.r1 && r.r1.chain)).length >= 3,
      'too few SCORED rounds completed both probes (' + scored.length + ' scored of ' + rounds.length + ' taken, ' + discarded.length +
      ' discarded for an unattributable cursor) to see whether the second probe keeps the chain');
  }

  // (6) what a MAIN world can and cannot see
  {
    const mainToks = {}, isoToks = {}, canaryOk = {};
    for (const k of ['top', 'A', 'B']) {
      const f = frames[k] && frames[k].main;
      mainToks[k] = f ? await page.ev('String(window.__acProbeTok)', 6000, f.cid) : 'NO-CTX';
      const g = frames[k] && frames[k].iso;
      isoToks[k] = g ? await page.ev('typeof window.__acProbeTok==="string"?window.__acProbeTok:String(window.__acProbeTok)', 6000, g.cid) : 'NO-CTX';
      canaryOk[k] = typeof isoToks[k] === 'string' && isoToks[k].indexOf('_p') === 0;
    }
    const lastW = (await lastWire()) || {};
    const pageBlind = ['top', 'A', 'B'].every(k => mainToks[k] === 'undefined');
    out('window.__acProbeTok — MAIN: ' + str(mainToks) + ' | ISOLATED: ' + str(isoToks) + ' | last start token: ' + str(lastW.token));
    canaryVerdict('the probe token is invisible to every page MAIN world while the ISOLATED worlds hold it',
      pageBlind, 'MAIN worlds=' + str(mainToks) + ' (all must be "undefined"), ISOLATED=' + str(isoToks),
      ['top', 'A', 'B'].every(k => canaryOk[k]),
      'the ISOLATED worlds do not hold a _p-prefixed token (' + str(isoToks) + '): if the token was never delivered, the page cannot see it either and the blindness above proves nothing');
    const capsSeen = [].concat(...rounds.map(r => (r.obs.B && r.obs.B.added) ? r.obs.B.added : [])).filter(x => !x.tag && typeof x.cap === 'string' && x.cap.indexOf('_p') === 0);
    canaryVerdict('the capability IS visible in the recipient MAIN world (the step the page can see: the parent->child relay post)',
      capsSeen.length >= 3,
      'innermost MAIN world recorded ' + capsSeen.length + ' relay posts carrying an _p-prefixed acCap, sample=' + str(capsSeen.slice(0, 2).map(x => ({ cap: short(x.cap), vp: x.vp, src: x.src }))),
      capsSeen.length > 0 || rounds.some(r => r.obs.B && r.obs.B.added && r.obs.B.added.length),
      'the innermost frame\'s observer saw no post at all — without it the absence above (no token in the page) is only silence');
    const selfSeen = [].concat(...rounds.map(r => (r.obs.B && r.obs.B.added) ? r.obs.B.added : [])).filter(x => x.tag === 'self' || x.tag === 'gp');
    const srcOk = selfSeen.every(x => (x.tag === 'self' ? x.src === 'self' : x.src === 'other'));
    canaryVerdict('the injected self-posts really arrived as self / grandparent (the source shapes the frame must reject)',
      selfSeen.length >= 2 && srcOk,
      'self/gp posts observed in the frame=' + selfSeen.length + ' sources=' + str(selfSeen.map(x => ({ tag: x.tag, src: x.src }))),
      selfSeen.length > 0, 'no self-post or grandparent post was delivered to the frame — the source guard is then unmeasured live');
  }

  // (7) no Unchecked runtime.lastError anywhere, scored only where console capture is proven
  {
    const allLogs = (page.logs || []).concat(sw.logs || []);
    const hits = allLogs.filter(l => /Unchecked runtime\.lastError/.test(l));
    const proven = pageCanary && sc0.delivered && ['top', 'A', 'B'].every(k => frameCanaries[k] && frameCanaries[k].delivered);
    canaryVerdict('no "Unchecked runtime.lastError" in any frame or SW console',
      hits.length === 0,
      'matching lines=' + hits.length + (hits.length ? ' ' + str(hits.slice(0, 3)) : '') + ' of ' + allLogs.length + ' captured lines',
      proven,
      'console capture not proven in every context (page=' + pageCanary + ' sw=' + sc0.delivered + ' frames=' + str(frameCanaries) + ') — an empty scan is not evidence');
  }

  // (8) the listener registration flag, measured in BOTH Log-service-worker configurations.
  //     sw.js replaces console.log/info/warn/debug with a buffering no-op unless advOpts.logSw is
  //     on and re-applies it on storage.onChanged (no reload needed), while console.error is left
  //     alone — which is why the registration-failure line has to be on error. Each configuration
  //     is scored only if a directly emitted console.error was delivered in that configuration:
  //     otherwise the scan for "NOT registered" is blind and the verdict is a GAP, not a pass.
  {
    const advBefore = advSnapshot;   // captured at RUN START, before this run touched advOpts at all
    out('advOpts BEFORE the run (captured before this run switched logSw on; restored here): ' + str(advBefore));
    const setLogSw = on => sw.ev('new Promise(res=>{try{chrome.storage.local.get("advOpts").then(o=>{const a=Object.assign({},(o&&o.advOpts)||{});a.logSw=' + (on ? 'true' : 'false') + ';' +
      'return chrome.storage.local.set({advOpts:a})}).then(()=>res("set:' + on + '")).catch(e=>res("err:"+e))}catch(e){res("throw:"+e)}})');
    const readFlags = () => sw.ev('(()=>{const r={};try{r.listenerOk=typeof __acProbeListenerOk==="undefined"?"NO-FLAG":String(__acProbeListenerOk)}catch(e){r.listenerOk="ERR:"+e}' +
      'const probe=m=>{let hit=0;const o=console[m];try{console[m]=function(){hit++};console[m]("__AC_PROBE__")}finally{console[m]=o}return hit};' +
      'r.warnProbe=probe("warn");r.logProbe=probe("log");r.errorProbe=probe("error");return r})()');
    for (const st of [false, true]) {
      const label = 'Log service worker ' + (st ? 'ON' : 'OFF');
      const set = await setLogSw(st);
      await sleep(400);
      const flags = await readFlags();
      const before = sw.logs.length;
      await probeOnce();                                   // exercise the answer path in this configuration
      const mark = '__AC_PROBE_' + (st ? 'ON' : 'OFF') + '_' + Math.random().toString(36).slice(2, 8);
      await sw.ev('console.error(' + JSON.stringify('[AC-MV3] ' + mark) + ')');
      await sleep(400);
      const lines2 = sw.logs.slice(before);
      const errLive = lines2.some(l => l.includes(mark));
      const notReg = lines2.filter(l => /probe answer listener NOT registered/.test(l));
      out('  ' + label + ': set=' + str(set) + ' flags=' + str(flags) + ' console.error delivered=' + errLive +
        ' captured-lines=' + lines2.length + ' "NOT registered"=' + notReg.length);
      canaryVerdict('__acProbeListenerOk === true and no "probe answer listener NOT registered" line, with ' + label,
        flags.listenerOk === 'true' && notReg.length === 0,
        '__acProbeListenerOk=' + str(flags.listenerOk) + ' (NO-FLAG would mean the loaded file70 does not expose it, which is itself a finding), ' +
        'failure lines=' + notReg.length + ', console state=' + str({ warn: flags.warnProbe, log: flags.logProbe, error: flags.errorProbe }),
        errLive,
        'a directly emitted console.error was NOT delivered in this configuration, so the scan cannot see the failure line even if it printed');
      verdict('console.error stays live while console.log/warn are no-ops in this configuration (' + label + ')',
        st ? errLive : (errLive && flags.warnProbe === 0 && flags.logProbe === 0),
        'errorProbe=' + flags.errorProbe + ' warnProbe=' + flags.warnProbe + ' logProbe=' + flags.logProbe +
        ' — on the OFF side this contrast (error delivered, warn/log swallowed) is the reason the registration line is on console.error');
    }
    await sw.ev('new Promise(res=>{try{const s=' + JSON.stringify(String(advBefore)) + ';const a=(s&&s!=="null"&&s[0]==="{")?JSON.parse(s):{};return chrome.storage.local.set({advOpts:a}).then(()=>res("restored")).catch(e=>res("err:"+e))}catch(e){res("throw:"+e)}})');
    await sleep(300);
    out('  advOpts restored to the value captured at the start of the run: ' + str(advBefore));
  }
  // (9) A FRAME THAT WAS NOT ALIVE WHEN {acProbeTok} WAS BROADCAST. The concern under test is a hop
  //     that disappears quietly: destroy the innermost frame and rebuild it, then require that the
  //     NEXT probes still return the full chain, with the answers counted in the NEW document's own
  //     ISOLATED world (a chain that came from a stale context, or a frame that stopped answering,
  //     is exactly what this catches). The token a never-broadcast frame holds is reported as read,
  //     never assumed: file43 is injected by _3e, so a rebuilt frame can only be reached after one
  //     probe has run — the verdict is on the CHAIN, and the token value is printed for the record.
  {
    out('');
    out('--- rebuilding the innermost frame after a broadcast: it must not silently lose a hop ---');
    const recre = await recreateDeepestFrame();
    out('  recreate the innermost iframe: ' + str(recre));
    if (!recre || recre.err) {
      gap('a frame created after the token broadcast still answers', 'could not rebuild the innermost iframe: ' + str(recre));
    } else {
      await sleep(2000);
      frames.B = null;
      await mapContexts('after rebuilding the innermost frame');
      const inject = await probeOnce();                       // this is what injects file43 into the new document
      out('  the probe that injects file43 into the rebuilt frame: ' + str(inject));
      await sleep(400);
      await mapContexts('after the injecting probe');
      const nb = frames.B;
      if (!nb || !nb.iso) {
        gap('the rebuilt frame reached an ISOLATED world with file43 in it', 'contexts after rebuild: ' + str(Object.keys(nb || {})) +
          ' — without a fresh isolated world the answers below cannot be attributed to the new document');
      } else {
        const inst = await page.ev(INSTALL_ANS, 8000, nb.iso.cid);
        const shape = await page.ev(SHAPE, 8000, nb.iso.cid);
        out('  rebuilt ISOLATED world: answers=' + str(inst) + ' ' + str(shape));
        const rec2 = [];
        for (let i = 0; i < 2; i++) {
          if (opts.scripted) await aimAtDeepLink('rebuilt frame probe ' + (i + 1));
          const since = (await page.ev('window.__AC_ANS?window.__AC_ANS.length:0', 6000, nb.iso.cid)) || 0;
          const r = await probeOnce();
          await sleep(150);
          const added = await page.ev(READ_ANS(since), 8000, nb.iso.cid);
          rec2.push({ r, added });
          out('  rebuilt-frame probe #' + (i + 1) + ': ms=' + str(r && r.ms) + ' deep=' + (hasDeep(r && r.chain) ? 'Y' : 'n') +
            ' chain=' + str(r && r.chain).slice(0, 200) + ' new answers=' + str(added && added.added ? added.added.map(x => ({ cap: !!x.cap, pid: x.pid ? 'yes' : 'none', unable: x.unable, reply: x.reply && (x.reply.ok ? 'ok' : 'drop:' + x.reply.drop) })) : 'BLIND'));
        }
        const both = rec2.filter(x => hasDeep(x.r && x.r.chain));
        const answered = rec2.filter(x => x.added && x.added.added && x.added.added.some(a => a.cap && !a.unable && a.reply && a.reply.ok === 1));
        canaryVerdict('a rebuilt innermost frame (created after the last broadcast) still produces the FULL chain — no silently lost hop',
          both.length === rec2.length && answered.length === rec2.length,
          'probes=' + rec2.length + ' with the deepest entry=' + both.length + ' with an accepted answer from the NEW document=' + answered.length +
          ' (answers counted in the rebuilt ISOLATED world, wrapper=' + str(inst) + ')',
        answered.length >= 1 && !!inst && (inst === 1 || inst === 'already'),
          'the rebuilt frame produced no accepted answer of its own (' + str(rec2.map(x => x.added && x.added.added)) + '), so a chain' +
          ' without it would look identical to a chain from a stale document — reported as a gap, not a pass');
        const toks = await page.ev('typeof window.__acProbeTok==="string"?window.__acProbeTok:String(window.__acProbeTok)', 6000, nb.iso.cid);
        out('  window.__acProbeTok in the rebuilt frame after the probes: ' + str(toks) +
          ' (a never-broadcast frame holds none; file43 exists only after _3e injects it, so this is what can be read, and the verdict above is on the chain)');
      }
    }
  }

  try { await sw.ev('(()=>{delete chrome.tabs.sendMessage.__acV6W;return 1})()'); } catch (e) {}
  const sc1 = await swCanary('close');
  verdict('postcondition — SW console capture still alive at the end', sc1.delivered, 'canary=' + sc1.canary);

  out('');
  out('file43.js re-hash at the END (the run must not have touched the build): ' + fileHash('mv3-build/file43.js'));
  fs.writeFileSync(LOG.replace(/\.log$/, '_rounds.json'), JSON.stringify({ opts, BOUNDS, relayBudget, ansInstalled, frameCanaries, loaded, rounds, idle }, null, 1));
  out('rounds dumped to ' + LOG.replace(/\.log$/, '_rounds.json'));
  out('');
  out('================ V6 NESTED VERDICT ================');
  results.forEach(r => out((r.ok === true ? 'PASS  ' : r.ok === false ? 'FAIL  ' : 'GAP   ') + r.n));
  out('V6 NESTED: ' + passN + ' pass, ' + failN + ' fail, ' + gapN + ' gap');
  try { page.ws.close(); } catch (e) {}
  try { sw.ws.close(); } catch (e) {}
  browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => { out('FATAL ' + ((e && e.stack) || e)); out('V6 NESTED: ' + passN + ' pass, ' + (failN + 1) + ' fail'); process.exit(1); });
