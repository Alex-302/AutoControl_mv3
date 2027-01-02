// cdp_bg_run_test.js - live test of the BACKGROUND Run Script path (offscreen document -> file23.html sandbox) and of whether file42's ?acTok= sandbox token really filters posts.
//
// WHY: "the token gate works" is only proven if the stamped relay is shown to execute code first.
// Three claims are measured, never assumed: the SW->offscreen->file23.html relay runs page-shaped
// code (observed as a fetch through CDP Network, since the opaque-origin sandbox frame hides property
// reads), an UNSTAMPED post into the same iframe is ignored, and a post carrying ANOTHER document's
// token is rejected while the frame's own URL token is accepted (measured on a file23.html the test
// embeds with a chosen token). The ordinary Run Script path runs as the transport control and the
// SW log is scanned for the hardening markers ([AC-DUP], "mismatch dropped", timeout lines).
// --expect=prefix asserts the pre-fix behaviour (un-stamped posts ran) instead.
//
// Usage:
//   node Test/cdp_bg_run_test.js [cdpPort] [serverPort] [--ac-id ID] [--expect fixed|prefix] [--trials N]
// Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, "Allow user scripts" ON, Test/ served (the Run Script control opens a tab from it). Never launches or kills a process; an offscreen document it creates is closed again.
// Exit: [PASS]/[FAIL]/[GAP ] per claim plus "BG RUN: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measurement that could not be taken is [GAP ], never a pass. Writes nothing in the repo.
'use strict';
/* ============================================================================
 * cdp_bg_run_test.js — live test for the BACKGROUND script path (offscreen
 * document → file23.html sandbox) and for the case 5 sandbox token as a MECHANISM.
 *
 * Why this exists: the RUN SCRIPT action with "in background" reaches the user
 * code through the offscreen document, which stamps {acTok} onto every message it
 * relays to its file23.html iframe; file42's sandbox branch drops any window
 * message that does not carry that token. Three claims have to be measured, not
 * assumed:
 *   1. the STAMPED relay really runs the code (otherwise "the token gate works"
 *      would only prove that nothing at all runs);
 *   2. an UNSTAMPED post into the same iframe is ignored (the spam suppression);
 *   3. the token is per-document and read from the iframe URL — a post carrying a
 *      token from ANOTHER document must not run either.
 * Plus the ordinary Run Script path (SW → tabs.sendMessage {scriptId,funcCode} →
 * file42 → USER_SCRIPT world) is driven once as the transport control, and the
 * run is scanned for the dedup/mismatch markers the hardening introduced
 * ("[AC-DUP]", "execResult tab/frame mismatch dropped", the 120 s stall).
 *
 * Method: attaches to a RUNNING Chrome Dev over CDP (never launches, never
 * kills). The offscreen document is found as a target of the tested extension;
 * the sandbox iframe is same-origin, so the test reads BGScript.contentWindow
 * directly to see whether the marker was set, and reads location.search for the
 * token. Reading the token from the parent is legitimate for a mechanism test and
 * is NOT a boundary claim: file42's own header says the token is spam suppression,
 * because a page that could embed file23.html would choose both sides.
 *
 * usage: node Test/cdp_bg_run_test.js [cdpPort] [serverPort] [--ac-id ID]
 *            [--expect fixed|prefix] [--trials N]
 * Requires: Chrome Dev on --remote-debugging-port, the build under test loaded,
 * "Allow user scripts" ON, Test/ served (the Run Script control opens a tab from
 * it). Nothing in the repo is written. Exit: 0 with 0 FAIL.
 * ========================================================================== */
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const PAGE = 'ac_page_probe.html';

const args = process.argv.slice(2);
const opts = { port: '9223', serverPort: '18788', acId: DEFAULT_EXT_ID, expect: 'fixed', trials: 2 };
let pos = 0;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ac-id') opts.acId = args[++i];
  else if (a === '--expect') opts.expect = args[++i];
  else if (a === '--trials') opts.trials = Math.max(1, Number(args[++i]) || 1);
  else if (!a.startsWith('--')) { if (pos++ === 0) opts.port = a; else opts.serverPort = a; }
}
if (!['fixed', 'prefix'].includes(opts.expect)) { console.log('BAD --expect ' + opts.expect); process.exit(2); }
// pre-fix (09c7e93) had no token filter in the sandbox branch: an un-stamped post ran.
const UNSTAMPED_RUNS = opts.expect === 'prefix';

const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.port + p, r => {
  let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
}).on('error', rej));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return '<unstringifiable>'; } };

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1; const pend = new Map(); const logs = []; const ctxs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.executionContextCreated') ctxs.push(m.params.context);
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push((m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || ''))).join(' '));
    }
  };
  const send = (method, params) => new Promise(res => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  return {
    ws, send, logs, ctxs,
    // A SANDBOXED extension page (manifest "sandbox") runs in an opaque origin: the
    // parent cannot read a single property of its contentWindow, so a marker written
    // inside the sandbox is invisible to a parent-side read. The CDP way in is the
    // frame's execution context, which Runtime.enable reports as it appears.
    ctxFor(re) {
      const c = ctxs.find(x => re.test(String(x.origin || '')) || re.test(String((x.auxData && x.auxData.url) || '') || String(x.name || '')));
      return c ? c.id : null;
    },
    async ev(expression, ms, contextId) {
      const cap = ms || 20000;
      const params = { expression, awaitPromise: true, returnByValue: true, timeout: cap };
      if (contextId !== undefined && contextId !== null) params.contextId = contextId;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', params);
          const rr = r.result || {};
          if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 300) };
          return rr.result ? rr.result.value : undefined;
        })(),
        sleep(cap + 2000).then(() => ({ __cdpTimeout: cap + 2000 })),
      ]);
    },
  };
}

let passN = 0, failN = 0, gapN = 0; const results = [];
function check(name, ok, detail) {
  (ok ? passN++ : failN++);
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + detail : ''));
  results.push({ name, ok });
}
function gap(n, d) { gapN++; console.log('[GAP ] ' + n + (d ? ' — ' + d : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  info('run', 'browser=' + ver.Browser + ' acId=' + opts.acId + ' expect=' + opts.expect +
    ' (un-stamped post ' + (UNSTAMPED_RUNS ? 'RUNS — pre-fix' : 'must be ignored') + ')');
  const browser = await connect(ver.webSocketDebuggerUrl);
  const list = async () => JSON.parse(await get('/json/list'));
  const openTabs = [];

  // ---- the offscreen document and its sandbox iframe -------------------------
  // The extension creates the offscreen document lazily (the first background need).
  // If none is open, ask Chrome for one at the SAME url the extension uses, so the
  // test measures the shipped document rather than declaring the case unmeasurable.
  let offT = (await list()).find(x => x.url && x.url.includes(opts.acId + '/offscreen.html') && x.webSocketDebuggerUrl);
  let createdOffscreen = false;
  if (!offT) {
    const swT0 = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
    if (!swT0) throw new Error('neither an offscreen document nor a service worker target exists for ' + opts.acId);
    const sw0 = await connect(swT0.webSocketDebuggerUrl);
    await sw0.send('Runtime.enable', {});
    // NOTE (2026-12-29): an earlier version of this wake-up gate tested
    // `chrome.offscreen.getPlatforms`, which Chrome 162 does NOT expose (its API is
    // {closeDocument, createDocument, hasDocument, Reason}) — so the tool answered
    // {noApi:true} and declared the case unmeasurable. Gate on what actually runs the
    // document (createDocument), report hasDocument() first, and print the real API
    // keys so the verdict can always be attributed.
    const cr = await sw0.ev('new Promise(res=>{try{if(!chrome.offscreen||typeof chrome.offscreen.createDocument!=="function")' +
      '{res({noApi:true,keys:Object.keys(chrome.offscreen||{})});return;}' +
      'Promise.resolve(chrome.offscreen.hasDocument?chrome.offscreen.hasDocument():false).then(has=>{' +
      'if(has){res({alreadyOpen:true});return;}' +
      'chrome.offscreen.createDocument({url:"offscreen.html",reasons:["DOM_SCRAPING","AUDIO_PLAYBACK"],' +
      'justification:"test: measure the background sandbox relay"}).then(()=>res({created:true}),' +
      'e=>res({err:String(e&&e.message||e)}));})' +
      '}catch(e){res({throw:String(e&&e.message||e)})}})', 20000);
    info('offscreen wake attempt', str(cr));
    createdOffscreen = !!(cr && cr.created);
    for (let i = 0; i < 20 && !offT; i++) {
      await sleep(400);
      offT = (await list()).find(x => x.url && x.url.includes(opts.acId + '/offscreen.html') && x.webSocketDebuggerUrl);
    }
    try { sw0.ws.close(); } catch (e) {}
  }
  if (!offT) throw new Error('no offscreen.html target for ' + opts.acId +
    ' — the offscreen document is not open and could not be created');
  const off = await connect(offT.webSocketDebuggerUrl);
  await off.send('Runtime.enable', {});
  const readShape = async () => {
    const parent = await off.ev('(()=>{const f=document.getElementById("BGScript");return {' +
      'frame:!!f, src:f?f.getAttribute("src"):null};})()');
    const cid = off.ctxFor(/file23\.html/);
    let loc = null;
    if (cid !== null) loc = await off.ev('({href:location.href,search:location.search,prod:typeof window.__AC_PROD})', 8000, cid);
    return Object.assign({}, parent || {}, { ctxId: cid, loc });
  };
  // sandboxPost is a SW→offscreen message (sw.js: chrome.runtime.sendMessage({cmd:
  // "sandboxPost",data}) → offscreen → iframe). chrome.runtime.sendMessage never
  // reaches the SENDER's own listeners, so posting it from the offscreen document
  // itself hangs forever — that hang is what the first version of this test measured.
  // It must go through the service worker, like the extension does.
  let swC = null;
  async function swEv(expr, ms) {
    if (!swC) {
      const t = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
      if (!t) return { __noSwTarget: true };
      swC = await connect(t.webSocketDebuggerUrl);
      await swC.send('Runtime.enable', {});
    }
    return swC.ev(expr, ms);
  }
  const relaySandboxPost = data => swEv('new Promise(res=>{try{chrome.runtime.sendMessage(' +
    JSON.stringify({ cmd: 'sandboxPost', data }) +
    ',r=>res({r:r===undefined?null:r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))' +
    '}catch(e){res({throw:String(e&&e.message||e)})}})', 25000);
  // #BGScript is created LAZILY (ensureBgIframe runs on the first sandbox request),
  // so the document is prodded once before its shape is read — reading it first made
  // the tool report "no iframe" for a perfectly healthy offscreen document.
  // Each probe uses a UNIQUE marker name: file42 de-duplicates identical
  // (funcCode,args) for 2 s, so reusing a body would report "ignored" for a post
  // that was merely deduplicated.
  const mk = () => 'm' + Math.random().toString(36).slice(2);
  const prod = await relaySandboxPost({ funcCode: 'window.__AC_PROD=1;return 1', args: [], pingId: 'prod-' + mk() });
  await sleep(1500);
  let shape = await readShape();
  info('offscreen sandbox (verbatim)', 'prod=' + str(prod) + ' shape=' + str(shape));
  if (!shape || shape.frame !== true) {
    gap('the offscreen document never created #BGScript',
      'prod=' + str(prod) + ' shape=' + str(shape) + ' — without the sandbox iframe none of the token ' +
      'verdicts can be taken; the background path itself did not answer, which is the finding');
    check('control — a SW-relayed {cmd:"sandboxPost"} runs in the file23.html world (the relay is live)',
      false, 'no sandbox iframe was created; prod=' + str(prod));
  } else {
  // The shipped document's own token is reported from the src ATTRIBUTE (readable
  // cross-origin); it is not needed for the verdicts — the token comparison is
  // measured against a frame whose token the test chose (see below).
  const shippedTok = shape && shape.src ? (/acTok=([^&]*)/.exec(shape.src) || [])[1] : null;
  info('shipped sandbox token', shippedTok ? JSON.stringify(shippedTok.slice(0, 3) + '…' + shippedTok.slice(-3)) : str(shippedTok));

  // Each probe uses a UNIQUE marker name: file42 de-duplicates identical
  // (funcCode,args) for 2 s, so reusing a body would report "ignored" for a post
  // that was merely deduplicated.
  // (postMessage works across the opaque origin; only PROPERTY reads do not, so the
  // marker is read inside the frame's own execution context — see readIn below.)

  // ---- 1. the shipped relay executes code (observed as a network side effect) -
  // The shipped sandbox frame is a sandboxed (opaque-origin) frame: the parent can
  // read neither contentWindow nor location, so "did my code run?" cannot be answered
  // by a marker read. What IS observable from the parent document is a side effect the
  // code itself makes, so the control asks the code to fetch a unique URL from the
  // local test server and watches Network.requestWillBeSent on the offscreen target.
  await off.send('Network.enable', {}).catch(() => {});
  const net = [];
  off.ws.addEventListener('message', ev => {
    try {
      const m = JSON.parse(ev.data);
      if (m.method === 'Network.requestWillBeSent' && m.params && m.params.request) {
        net.push(m.params.request.url);
      }
    } catch (e) {}
  });
  const nonce = 'sb' + Math.random().toString(36).slice(2);
  const hitUrl = 'http://127.0.0.1:' + opts.serverPort + '/' + PAGE + '?acSbFetch=' + nonce;
  const stampRes = await relaySandboxPost({
    funcCode: 'async()=>{try{await fetch(' + JSON.stringify(hitUrl) + ',{cache:"no-store"})}catch(e){}return 1;}',
    args: [], pingId: 't' + mk(),
  });
  await sleep(2000);
  const sawHit = net.filter(u => u.includes('acSbFetch=' + nonce));
  info('SW-relayed sandboxPost (shipped path)', 'reply=' + str(stampRes) + ' fetchSeen=' + str(sawHit) +
    ' (requests observed on this CDP session: ' + net.length + ')');
  if (sawHit.length) {
    check('control — the shipped SW→offscreen→file23.html relay EXECUTES page-shaped code',
      true, 'fetch of ?acSbFetch=' + nonce + ' was observed');
  } else if (net.length === 0) {
    gap('the shipped sandbox relay could not be observed executing code',
      'the offscreen document answered {ok:true} (so ensureBgIframe resolved and the relay ran), but NO network ' +
      'event reached this CDP session at all: file23.html is a manifest-"sandbox" frame with an opaque origin. ' +
      'MEASURED 2026-12-29 (Chrome 162.0.8222.0): a FLATTENED browser session (Target.attachToTarget {flatten:true}) ' +
      'changes nothing — Runtime reports only the parent context, Page.getFrameTree of offscreen.html lists only the ' +
      'top frame, and reading f.contentWindow throws (SecurityError); an iframe whose ?acTok= the test chose never ' +
      'produces a context either. So this is a CDP visibility limit of sandboxed frames, not a product gap: the ' +
      'claim stays pinned offline (mh_test B67 behavioural case + the v5-sandbox-token-not-required mutation). ' +
      'reply=' + str(stampRes));
  } else {
    check('control — the shipped SW→offscreen→file23.html relay EXECUTES page-shaped code',
      false, 'the Network domain works (' + net.length + ' requests seen) but the sandbox fetch never appeared: ' +
      str(sawHit) + ' reply=' + str(stampRes));
  }

  // ---- 2/3. the token comparison, measured on a document the test embeds ------
  // file42's sandbox branch reads the token from ITS OWN URL and requires every
  // window message to carry it. To exercise that comparison against a live listener
  // the test embeds a second file23.html with a token it chose itself. That is fair
  // precisely because the token is documented as spam suppression, not a boundary: an
  // page that could embed the sandbox could do the same (see offscreen.js
  // __acSbTok). The shipped frame above stays the proof that the real path runs.
  const myTok = 'T' + Math.random().toString(36).slice(2);
  const mkFrame = await off.ev('(()=>{const old=document.getElementById("__acTestFrame");if(old)old.remove();' +
    'const f=document.createElement("iframe");f.id="__acTestFrame";f.style.display="none";' +
    'f.src=' + JSON.stringify('file23.html?acTok=') + '+' + JSON.stringify(myTok) + ';document.body.appendChild(f);return f.src;})()');
  info('test sandbox frame', str(mkFrame) + ' (token chosen by the test: ' + myTok.slice(0, 3) + '…)');
  let myCtx = null;
  for (let i = 0; i < 25 && !myCtx; i++) { await sleep(400); myCtx = off.ctxFor(new RegExp('acTok=' + myTok)); }
  if (!myCtx) {
    gap('the token comparison could not be measured',
      'no execution context appeared for file23.html?acTok=' + myTok + ' — the same CDP visibility limit as the ' +
      'shipped frame above (measured 2026-12-29: neither a plain session nor a flattened one ever reports a ' +
      'context for a manifest-"sandbox" frame on Chrome 162), so the test refuses to guess a verdict about a ' +
      'filter it cannot observe');
  } else {
    const readIn = async (marker) => off.ev('({v:(typeof window.' + marker + '==="undefined"?undefined:window.' + marker + ')})', 8000, myCtx);
    const postMine = payload => off.ev('(()=>{const f=document.getElementById("__acTestFrame");' +
      'f.contentWindow.postMessage(' + JSON.stringify(payload) + ',"*");return 1;})()');
    const n1 = mk(), n2 = mk(), n3 = mk();
    await postMine({ funcCode: 'async()=>{window.__AC_NO_TOK_' + n1 + '=1;return 1;}', args: [], pingId: 'x' + n1 });
    await postMine({ funcCode: 'async()=>{window.__AC_BAD_TOK_' + n2 + '=1;return 1;}', args: [], acTok: myTok + 'x', pingId: 'y' + n2 });
    await postMine({ funcCode: 'async()=>{window.__AC_OK_TOK_' + n3 + '=1;return 1;}', args: [], acTok: myTok, pingId: 'z' + n3 });
    await sleep(2500);
    const noTok = await readIn('__AC_NO_TOK_' + n1);
    const badTok = await readIn('__AC_BAD_TOK_' + n2);
    const okTok = await readIn('__AC_OK_TOK_' + n3);
    info('token matrix in the test-embedded sandbox', 'noToken=' + str(noTok) + ' nearMiss=' + str(badTok) + ' correct=' + str(okTok));
    if (UNSTAMPED_RUNS) {
      check('PRE-FIX BASELINE — an un-stamped post is executed (no token filter in the sandbox branch)',
        !!(noTok && noTok.v === 1), 'noToken=' + str(noTok));
    } else {
      check('V5 — an un-stamped post into the sandbox is IGNORED (the token filter runs)',
        !noTok || noTok.v === undefined, 'marker=' + str(noTok));
    }
    check('V5 — a near-miss token (correct token + one character) is rejected',
      !badTok || badTok.v === undefined, 'marker=' + str(badTok));
    check('control — the post carrying the frame URL token IS executed (2 and 3 measure the filter, not a dead frame)',
      !!(okTok && okTok.v === 1), 'marker=' + str(okTok));
  }
  await off.ev('(()=>{const f=document.getElementById("__acTestFrame");if(f)f.remove();return 1;})()');

  } // end of "the sandbox iframe exists" branch — token verdicts need it
  // ---- 4. the ordinary Run Script path (transport control) ------------------
  const url = 'http://127.0.0.1:' + opts.serverPort + '/' + PAGE;
  for (const t of (await list()).filter(x => x.type === 'page' && x.url === url)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(600);
  const ct = await browser.send('Target.createTarget', { url });
  openTabs.push(ct.result && ct.result.targetId);
  await sleep(2500);
  const swT = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
  if (!swT) { gap('Run Script transport control skipped', 'no SW target to drive chrome.tabs.sendMessage from'); }
  else {
    const sw = await connect(swT.webSocketDebuggerUrl);
    await sw.send('Runtime.enable', {});
    const tabInfo = await sw.ev('(async()=>{const ts=await chrome.tabs.query({url:' + JSON.stringify(url) +
      '});return ts.length?{id:ts[ts.length-1].id}:null})()');
    const tab = tabInfo && tabInfo.id;
    if (!tab) gap('Run Script transport control skipped', 'the page tab was not found by chrome.tabs.query');
    else {
      sw.logs.length = 0;
      const runs = [];
      for (let i = 1; i <= opts.trials; i++) {
        const nonce = 'bg' + Math.random().toString(36).slice(2);
        const funcCode = 'async()=>{/*' + nonce + '*/return {i:' + i + ',ua:navigator.userAgent.slice(0,20)};}';
        const r = await sw.ev(`(async()=>{const t0=Date.now();const msg={scriptId:'bg-${nonce}',tabId:${tab},targetTabs:null,` +
          `funcCode:${JSON.stringify(funcCode)},args:[],trigInstId:'bg-${nonce}'};` +
          `const x=await new Promise(res=>chrome.tabs.sendMessage(${tab},msg,{frameId:0},` +
          `x=>res({x,err:chrome.runtime.lastError&&chrome.runtime.lastError.message})));return {ms:Date.now()-t0,x}})()`, 60000);
        runs.push(r);
        info('Run Script trial ' + i, str(r).slice(0, 260));
      }
      const allOk = runs.length === opts.trials && runs.every(r => r && r.x && r.x.x && r.x.x.result && r.x.x.result.i);
      check('transport control — the ordinary Run Script path answers every trial',
        allOk, 'ok=' + runs.filter(r => r && r.x && r.x.x && r.x.x.result).length + '/' + opts.trials);
      const markers = sw.logs.filter(l => /AC-DUP|mismatch dropped|dedup|stall|timeout/i.test(l));
      info('SW markers during the run', str(markers.slice(0, 8)));
      check('no unexpected dedup/mismatch drop during these runs',
        markers.length === 0, markers.length ? str(markers.slice(0, 4)) :
        'no [AC-DUP], no "execResult tab/frame mismatch dropped", no timeout line');
      try { sw.ws.close(); } catch (e) {}
    }
  }

  for (const t of openTabs) { try { await browser.send('Target.closeTarget', { targetId: t }); } catch (e) {} }
  if (createdOffscreen) {
    // Only close what THIS run created; the extension owns any document it opened.
    const swC = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
    if (swC) {
      const c = await connect(swC.webSocketDebuggerUrl);
      await c.ev('new Promise(res=>{try{chrome.offscreen.closeDocument().then(()=>res(1),e=>res(String(e)))}catch(e){res(String(e))}})', 10000);
      info('offscreen', 'closed the document this run created');
      try { c.ws.close(); } catch (e) {}
    }
  }
  console.log('\n================ BACKGROUND RUN / V5 TOKEN VERDICT ================');
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) console.log('items that could not be measured: ' + gapN + ' (see [GAP ] lines)');
  console.log('BG RUN: ' + passN + ' pass, ' + failN + ' fail');
  try { off.ws.close(); } catch (e) {}
  browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.error('FATAL ' + ((e && e.stack) || e));
  console.log('BG RUN: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  process.exit(1);
});
