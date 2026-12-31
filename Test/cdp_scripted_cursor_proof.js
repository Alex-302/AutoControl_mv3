// cdp_scripted_cursor_proof.js - Live proof that a SCRIPTED cursor (SetCursorPos + native 330) drives the case 6 element chain per target, and what advOpts.ignInjInp decides for wheel triggers; DPI and >=2 s cache rules enforced, [GAP ] never a pass.
//
//  ============================================================================
// cdp_scripted_cursor_proof.js — MEASURE whether a SCRIPTED cursor can replace a
// hand for the hover-element tests, and what advOpts.ignInjInp really buys.
//
// WHY: every hover test in this repo ends in `[GAP ]` because "the engine DROPS
// synthetic input, a real hand is needed". That sentence mixes up three different
// things, and only one of them is a real limit:
//   (1) the CURSOR POSITION. `SetCursorPos` moves the OS cursor; the element chain
//       (_3e in file70) reads the position from the engine (native type 330) and the
//       chain itself comes from the PAGE (file43 document.elementsFromPoint), so a
//       scripted position can be enough. That is measured here, not assumed.
//   (2) the ENGINE'S OWN INPUT DECISIONS (triggers, region classification) — these
//       use the low-level hook and look at LLMHF_INJECTED. `ignInjInp` decides
//       whether injected input is dropped at all; its engine default is DO NOT
//       IGNORE (only FUN_004291a0 writes the two flags, and nothing initialises
//       them), so "the engine drops synthetic input" is a property of a CONFIG,
//       not of the engine.
//   (3) the zone/hover CACHE — see the rules below.
//
// HARD RULES this tool obeys (Docs/GOTCHAS.md):
//   DPI      — every cursor move goes through Test/_probe_mouse.ps1, which calls
//              SetProcessDPIAware. Without it SetCursorPos takes LOGICAL pixels and
//              lands at 1.5x the requested point on this 150% display.
//   CACHE    — the engine caches the hovered element/region: settle >= 2000 ms
//              between a move and any read (--settle, default 2200).
//   INPUT    — the wheel/key presses are mouse_event/keybd_event, i.e. EXACTLY the
//              input the engine may drop, which is what section E is for.
//
// WHAT THIS TOOL CAN REPLACE (measured 2026-12-31, Chrome Dev 162.0.8222.0, 150% DPI,
// pristine HEAD copy run through --launch; verdicts below are from THAT run):
//   - YES, the "hold the cursor on <element>" step of the case 6 element-chain tests: all
//     four sweep targets (two top-doc anchors, one anchor in a child frame answered by
//     the CHILD document, one no-target control with an EMPTY chain) produced distinct,
//     per-target chains through the shipped _3e/file43 path, and native 330 followed
//     every scripted SetCursorPos 1:1 (physical/engine px 1.000/1.000 — the engine
//     speaks OS physical pixels; CSS px = (mouse - win)/devicePixelRatio, win from 330);
//   - the cursor positioning of the zone probes (the answers still come from the
//     browser-spawned helper through __acTest.zoneAsk) and the foreign-window check
//     (a Notepad under the cursor reads as no-zone: zoneAsk [0], no probe emitted);
//   - wheel/click TRIGGER tests — but only with advOpts.ignInjInp absent (the shipped
//     default, "Don't ignore") or "no": the SAME injected mouse_event wheel fired the
//     wheel trigger (750 → triggerId) in that config and did NOT fire it with 'all',
//     where the page visibly scrolled instead. Set it through the REAL settings page.
// WHAT IT CANNOT REPLACE:
//   - the default-config question "does a real hand feel/produce this" — with 'all'
//     stored the scripted wheel is invisible to the engine, exactly as the Test/README
//     physical rule describes: that rule holds for THAT config, not universally;
//   - the end-to-end of a trigger ACTION (the reload action of the test trigger was
//     not observed to execute in the measured window — action execution stays a
//     physical-hand check);
//   - a physical gesture/hotkey test, and any judgement of "felt responsive".
//   A missing measurement is [GAP ], never a pass.
//
// OPERATIONAL PRECONDITIONS (all measured, all enforced by this driver):
//   - a dev-mode extension LEFT UNUSED gets auto-DISABLED by Chrome
//     (disableReasons.unsupportedDeveloperExtension, no SW target, chrome undefined on
//     its own pages): prove state=ENABLED via chrome.developerPrivate and the SW target
//     before ANY section measures anything — "the run did not start" is not "it passed";
//   - on a FRESH profile advOpts is empty and this port then sets console.warn to
//     function(){}: the SW console is SILENT BY DESIGN until advOpts.logSw is on. The
//     driver proves worker liveness by Runtime.evaluate (never by logs) and turns the
//     product switch on itself, restoring the snapshot byte-exactly at the end;
//   - a wheel trigger must be registered at event 512 (sw.js: "512=down/1536=up");
//     the wheel-down comment in Test/zone_add_test.js' header was the opposite way round
//     (that is how this driver passes 512 explicitly) — corrected in Test/zone_add_test.js
//     on 2026-12-31, its default EVENT is still 1536 = up, so never rely on the default;
//   - the Options panel renders Advanced Options LAZILY on <advOpts> click (file30) —
//     query select[name=ignInjInp] only after that click.
//
// usage:
//   node Test/cdp_scripted_cursor_proof.js [cdpPort] [serverPort]
//          [--ac-id ID] [--settle 2200] [--rounds 2] [--label LIVE]
//          [--no-input] [--no-foreign] [--keep-server] [--selftest]
//   node Test/cdp_scripted_cursor_proof.js --status [cdpPort]      (what is loaded?)
//   node Test/cdp_scripted_cursor_proof.js --launch --cdp 9224 --ext-dir <dir>
//          [--profile <newDirUnderTemp>] [--chrome <chrome.exe>] [--reuse] [--keep-probe]
//   --launch starts a SEPARATE Chrome Dev with its own --user-data-dir and installs
//   --ext-dir with Extensions.loadUnpacked, so the operator's instance is never touched
//   (--load-extension registers nothing in a disposable profile: measured).
// requires:
//   Chrome with --remote-debugging-port and the AutoControl MV3 build ENABLED (the
//   driver refuses to reload it — it only reads and drives); Test/ served (started
//   automatically unless --keep-server says you did it).
// exit: 0 with 0 FAIL, 1 on a FAIL, 2 when the browser/extension is not measurable.
//

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_AC_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const FIX_TOP = 'ac_cursor_sweep.html';
const FIX_CHILD = 'ac_cursor_sweep_child.html';
const TEST_TRIGGER_ID = '9611';          // wheel-down over the page, action reload
const argv = process.argv.slice(2);
const opts = {
  cdp: '9223', serverPort: '18791', acId: DEFAULT_AC_ID, settle: 2200, rounds: 2,
  input: true, foreign: true, selftest: false, status: false, keepServer: false, label: 'LIVE',
  launch: false, reuse: false, keepProbe: false, chrome: 'C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe',
};
{
  let pos = 0;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cdp') opts.cdp = String(argv[++i]);
    else if (a === '--ac-id') opts.acId = argv[++i];
    else if (a === '--settle') opts.settle = Number(argv[++i]);
    else if (a === '--rounds') opts.rounds = Number(argv[++i]);
    else if (a === '--label') opts.label = argv[++i];
    else if (a === '--no-input') opts.input = false;
    else if (a === '--no-foreign') opts.foreign = false;
    else if (a === '--keep-server') opts.keepServer = true;
    else if (a === '--launch') opts.launch = true;
    else if (a === '--ext-dir') opts.extDir = path.resolve(argv[++i]);
    else if (a === '--profile') opts.profile = path.resolve(argv[++i]);
    else if (a === '--chrome') opts.chrome = argv[++i];
    else if (a === '--reuse') opts.reuse = true;
    else if (a === '--keep-probe') opts.keepProbe = true;
    else if (a === '--selftest') opts.selftest = true;
    else if (a === '--status') opts.status = true;
    else if (!a.startsWith('--')) { if (pos++ === 0) opts.cdp = a; else opts.serverPort = a; }
  }
}
const URL_TOP = 'http://127.0.0.1:' + opts.serverPort + '/' + FIX_TOP;
const LOG = path.join(process.env.TEMP || ROOT, 'ac_scripted_cursor_' + opts.label + '.log');
const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:' + opts.cdp + p, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }).on('error', rej));
const listTargets = async () => JSON.parse(await get('/json/list'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const str = v => { try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return '<unstr>'; } };
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16).toUpperCase();
let passN = 0, failN = 0, gapN = 0;
let spawnedProbe = null;   // a --launch instance we own and must close
function out(s) { const l = new Date().toISOString().slice(11, 23) + ' ' + s; console.log(l); try { fs.appendFileSync(LOG, l + '\n'); } catch (e) {} }
function verdict(n, ok, d) { (ok ? passN++ : failN++); out((ok ? '[PASS] ' : '[FAIL] ') + n + (d ? ' — ' + d : '')); }
function gap(n, d) { gapN++; out('[GAP ] ' + n + (d ? ' — ' + d : '')); }
function fail(n, d) { failN++; out('[FAIL] ' + n + (d ? ' — ' + d : '')); }

// Every expression is parsed by Node first: a harness typo must never be read as a
// product finding (the lesson of Test/cdp_frameid_probe.js).
const INJECTED = [];
function expr(src) {
  INJECTED.push(src);
  try { new Function('return (' + src + ')'); }
  catch (e) { throw new Error('harness expression does not parse: ' + e.message + ' :: ' + src.slice(0, 160)); }
  return src;
}
const j = v => JSON.stringify(v);

// chrome://extensions is the ONLY place that answers whether an item is ENABLED: a dead
// service worker simply has no CDP target, and an extension Chrome disabled itself
// (disableReasons.unsupportedDeveloperExtension) looks identical from /json/list. Measured
// 2026-12-31: the 9223 dev instance had no sw target, `chrome` was undefined on its OWN
// pages, and the item was state=DISABLED — "the run did not start" is not "the run passed".
async function ensureWindow() {
  // Chrome QUITS when its last tab closes, and this driver opens/closes extension pages
  // constantly — a browser that exits mid-run shows up as a silent SW target, which is
  // otherwise read as "the worker is dead". Keep exactly one spare page around.
  try {
    const list = await listTargets();
    if (list.some(t => t.type === 'page' || t.type === 'tab')) return 'exists';
    const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'keeper');
    const r = await b.send('Target.createTarget', { url: 'about:blank' }).catch(() => null);
    b.close();
    return r && r.result ? 'created ' + r.result.targetId : 'failed';
  } catch (e) { return 'err ' + e.message; }
}

async function getExtensionInfoViaUi(id) {
  let created = null;
  let t = (await listTargets()).find(x => x.type === 'page' && (x.url || '').startsWith('chrome://extensions'));
  if (!t) {
    const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'ui-probe');
    created = await b.send('Target.createTarget', { url: 'chrome://extensions/', background: true }).catch(() => null);
    await sleep(2500);
    b.close();
    t = (await listTargets()).find(x => (created && created.result && x.id === created.result.targetId) ||
      (x.type === 'page' && (x.url || '').startsWith('chrome://extensions')));
  }
  if (!t) return { err: 'no chrome://extensions target could be opened' };
  const dp = await connect(t.webSocketDebuggerUrl, 'extensions');
  await dp.send('Runtime.enable', {});
  const r = await dp.ev('new Promise(res=>{try{chrome.developerPrivate.getExtensionInfo(' + j(id) +
    ',x=>res(x&&{name:x.name,version:x.version,state:x.state,enabled:x.enabled,path:x.path,' +
    'userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,disableReasons:x.disableReasons}))}catch(e){res({err:String(e&&e.message||e)})}})', 9000);
  dp.close();
  if (created && created.result) {
    const b2 = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'ui-close');
    await b2.send('Target.closeTarget', { targetId: created.result.targetId }).catch(() => {});
    b2.close();
    await ensureWindow();
  }
  return r;
}

async function enableUserScriptsOn(id) {
  const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'us-toggle');
  const ct = await b.send('Target.createTarget', { url: 'chrome://extensions/', background: true }).catch(() => null);
  await sleep(2500);
  const tgt = (await listTargets()).find(x => (ct && ct.result && x.id === ct.result.targetId) ||
    (x.type === 'page' && (x.url || '').startsWith('chrome://extensions')));
  const dp = await connect(tgt && tgt.webSocketDebuggerUrl, 'us');
  await dp.send('Runtime.enable', {});
  const infoExpr = 'new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + j(id) +
    ',x=>r(x&&{state:x.state,enabled:x.enabled,userScriptsAccess:x.userScriptsAccess})))';
  let st = await dp.ev(infoExpr);
  const on = s => !!(s && s.userScriptsAccess && s.userScriptsAccess.isActive);
  const tried = [];
  const once = async label => {
    const call = await dp.ev('new Promise(res=>{try{chrome.developerPrivate.updateExtensionConfiguration({extensionId:' + j(id) +
      ',userScriptsAccess:true},()=>res({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})');
    for (let i = 0; i < 30 && !on(st); i++) { await sleep(300); st = await dp.ev(infoExpr); }
    tried.push({ label, call, st });
    return st;
  };
  if (!on(st)) st = await once('updateExtensionConfiguration');
  if (!on(st)) {
    // a brand-new profile has Developer mode OFF, and then the per-extension toggle is not
    // settable at all: turn the pref on the same way the extensions page switch does
    const pref = await dp.ev('new Promise(r=>{try{chrome.settingsPrivate.setPref("extensions.ui.developer_mode",true,()=>r({ok:1}))}catch(e){r({throw:String(e&&e.message||e)})}})');
    await sleep(1500);
    st = await once('after developer_mode=' + str(pref));
  }
  if (ct && ct.result) await b.send('Target.closeTarget', { targetId: ct.result.targetId }).catch(() => {});
  dp.close(); b.close();
  await ensureWindow();
  return { before: tried.length ? tried[0].st : st, after: st, attempts: tried.length };
}

async function wakeSw(id) {
  const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'wake');
  for (const page of ['main.html', 'offscreen.html']) {
    const t = await b.send('Target.createTarget', { url: 'chrome-extension://' + id + '/' + page }).catch(() => null);
    await sleep(1800);
    if (t && t.result) await b.send('Target.closeTarget', { targetId: t.result.targetId }).catch(() => {});
  }
  b.close();
  await ensureWindow();
}

// Proves the instance this driver is about to measure is the one we installed: prints and
// VERIFIES id, path, state and the "Allow user scripts" access.
async function proveInstance(id, expectPath) {
  const info = await getExtensionInfoViaUi(id);
  out('instance under test: id=' + id + ' ' + str(info));
  const enabled = !!(info && /ENABLED/i.test(String(info.state)) && info.enabled !== false);
  verdict('precondition — the extension is ENABLED (state read from chrome://extensions)', enabled,
    info && info.disableReasons && info.disableReasons.unsupportedDeveloperExtension
      ? 'Chrome disabled this developer extension by itself; live runs measured nothing until it is turned on'
      : 'state=' + str(info && info.state));
  if (expectPath) {
    const same = !!(info && info.path && path.resolve(String(info.path)) === path.resolve(expectPath));
    verdict('precondition — the installed item IS the directory under test', same, 'reported path=' + str(info && info.path) + ' expected=' + expectPath);
  }
  const us = !!(info && info.userScriptsAccess && info.userScriptsAccess.isActive);
  verdict('precondition — "Allow user scripts" is ON for this instance', us, 'userScriptsAccess=' + str(info && info.userScriptsAccess) +
    ' (injected page code needs it; a fresh profile starts with it OFF)');
  return { info, enabled, us };
}

// --launch: a SEPARATE probe browser, its own profile, an untouched operator instance.
async function launchProbe() {
  if (!opts.extDir || !fs.existsSync(opts.extDir)) { out('LAUNCH FAIL — --ext-dir missing: ' + str(opts.extDir)); process.exit(2); }
  if (!fs.existsSync(opts.chrome)) { out('LAUNCH FAIL — chrome not found: ' + opts.chrome); process.exit(2); }
  let up = false;
  try { await get('/json/version'); up = true; } catch (e) {}
  if (up && !opts.reuse) {
    out('LAUNCH FAIL — port ' + opts.cdp + ' already serves CDP. Pass --reuse to use it, close it (Browser.close), or choose another port.');
    process.exit(2);
  }
  if (!opts.profile) opts.profile = path.join(process.env.TEMP || ROOT, 'ac-probe-profile-' + Date.now());
  const args = ['--remote-debugging-port=' + opts.cdp, '--user-data-dir=' + opts.profile,
    '--no-first-run', '--no-default-browser-check', '--lang=en-US', 'about:blank'];
  out('[launch] ' + opts.chrome + '\n         ' + args.join(' '));
  const p = spawn(opts.chrome, args, { detached: true, stdio: 'ignore' });
  p.unref();
  for (let i = 0; i < 60 && !up; i++) { await sleep(500); try { await get('/json/version'); up = true; } catch (e) {} }
  if (!up) { out('LAUNCH FAIL — CDP never came up on ' + opts.cdp); process.exit(1); }
  out('[launch] browser up on ' + opts.cdp + ' (pid ' + p.pid + ', profile ' + opts.profile + ')');
  const b = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'install');
  const r = await b.send('Extensions.loadUnpacked', { path: opts.extDir }).catch(e => ({ err: String(e) }));
  const id = r && r.result && r.result.id;
  out('[launch] Extensions.loadUnpacked(' + opts.extDir + ') -> ' + str(r).slice(0, 200));
  b.close();
  if (!id) return null;
  for (let i = 0; i < 20; i++) {
    const inf = await getExtensionInfoViaUi(id);
    if (inf && inf.path && /ENABLED/i.test(String(inf.state))) break;
    await sleep(700);
  }
  await wakeSw(id);
  await sleep(1200);
  return { id, pid: p.pid, proc: p };
}

async function connect(url, tag) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map(); const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push('[' + (m.params.type || 'log') + '] ' + (m.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || '')).join(' '));
    }
  };
  const send = (method, params, sessionId) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  return {
    ws, logs, send, tag: tag || 'conn',
    async ev(expression, ms, contextId) {
      const cap = ms || 15000;
      const params = { expression: expr(expression), awaitPromise: true, returnByValue: true, timeout: cap };
      if (contextId !== undefined && contextId !== null) params.contextId = contextId;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', params); const rr = r.result || {};
          if (rr.exceptionDetails) {
            const d = str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 240);
            // a SyntaxError inside the page is almost always OUR string, not the product
            if (/SyntaxError/.test(d)) out('[HARNESS] expression did not parse in the page: ' + d + ' :: ' + expression.slice(0, 120));
            return { __exc: d };
          }
          return rr.result ? rr.result.value : undefined;
        })(),
        sleep(cap + 1500).then(() => ({ __cdpTimeout: cap + 1500 })),
      ]);
    },
    close() { try { ws.close(); } catch (e) {} },
  };
}

// --------------------------------------------------------------- PS helpers ----
function ps(args) {
  try { return execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass'].concat(args), { encoding: 'utf8', maxBuffer: 8 << 20 }); }
  catch (e) { return 'PS ERR ' + String(e.message).slice(0, 300); }
}
function moveCursor(x, y) {
  const o = ps(['-File', path.join(__dirname, '_probe_mouse.ps1'), '-Action', 'move', '-X', String(x), '-Y', String(y)]);
  return String(o).trim().split('\n').pop();
}
function readCursor() {
  const o = String(ps(['-File', path.join(__dirname, '_probe_mouse.ps1'), '-Action', 'pos']));
  const m = /cursor\s+(-?\d+),\s*(-?\d+)/.exec(o);
  return m ? { x: Number(m[1]), y: Number(m[2]), raw: o.trim() } : { err: o.trim().slice(0, 160) };
}
function injectWheel(x, y, ticks) {
  return String(ps(['-File', path.join(__dirname, '_probe_mouse.ps1'), '-Action', 'wheel', '-X', String(x), '-Y', String(y), '-Ticks', String(ticks), '-Delta', '-120'])).trim();
}

// ------------------------------------------------------------------ targets ----
// Expected content is data, never a belief: each target names the string that must
// appear in its chain entry and the document that must own it.
const TARGETS = [
  { id: 'top-link-alpha', expectInChain: '__TOP_ALPHA__', owner: FIX_TOP, doc: 'top', label: 'anchor TOP ALPHA in the top document' },
  { id: 'top-link-beta', expectInChain: '__TOP_BETA__', owner: FIX_TOP, doc: 'top', label: 'anchor TOP BETA in the top document' },
  { id: 'child-link-gamma', expectInChain: '__CHILD_GAMMA__', owner: FIX_CHILD, doc: 'child', label: 'anchor CHILD GAMMA inside the child frame' },
  { id: 'plain-no-target', expectInChain: null, owner: FIX_TOP, doc: 'top', label: 'plain block: the chain must be EMPTY', control: true },
];

(async () => {
  fs.writeFileSync(LOG, '');
  out('=== SCRIPTED-CURSOR PROOF (' + opts.label + ') ===');
  if (opts.selftest) {
    // parse-check without touching any browser: a harness typo must never be read as a
    // product finding, and a missing browser must never block this check
    out('SELFTEST — the expression builder must reject a mis-parenthesized string');
    verdict('selftest — expression builder rejects broken source', (() => {
      try { expr('(()=>{return 1})()'); } catch (e) { return false; }
      try { expr('(()=>{return 1}'); return false; } catch (e) { return /does not parse/.test(e.message); }
    })(), 'a mis-parenthesized string would look like a dead product path');
    out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL');
    process.exit(failN ? 1 : 0);
  }

  if (opts.launch && !opts.status) {
    const l = await launchProbe();
    if (!l) { out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL — the probe instance never installed'); process.exit(2); }
    opts.acId = l.id;
    spawnedProbe = l;
    out('user-scripts access for the probe copy: ' + str(await enableUserScriptsOn(opts.acId)));
  }

  let ver;
  try { ver = JSON.parse(await get('/json/version')); }
  catch (e) { out('FATAL — no CDP on port ' + opts.cdp + ' (' + e.message + '). Launch the browser per Docs/CDP-DEBUGGING.md.'); process.exit(2); }
  out('browser=' + ver.Browser + '  os=' + (ver['User-Agent'] || '').replace(/^.*\((Windows NT [0-9.]+)[^)]*\).*$/, '$1') + '  extension=' + opts.acId);

  if (opts.status) {
    const list = await listTargets();
    const swT0 = list.find(t => t.type === 'service_worker' && (t.url || '').includes(opts.acId + '/sw.js'));
    console.log('SW target: ' + (swT0 ? 'PRESENT ' + swT0.url : 'ABSENT'));
    console.log('developerPrivate: ' + str(await getExtensionInfoViaUi(opts.acId)));
    console.log('other extension pages: ' + str(list.filter(t => (t.url || '').includes(opts.acId)).map(t => t.type + ' ' + t.url)));
    process.exit(0);
  }

  // ---- the instance and its service worker must be PROVEN, never assumed --------
  const identity = await proveInstance(opts.acId, opts.extDir);
  if (!identity.enabled) {
    out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL — the extension is not ENABLED, so no');
    out('measurement below could mean anything (this driver never reloads or re-enables it: that is the operator\'s click)');
    process.exit(2);
  }
  let sw = null, swTargetId = null, canaryN = 0;
  let consoleOk = false, advSnapshot = null, advTouched = false;
  // Liveness is proved by CODE EXECUTION, never by logs: a fresh profile has no advOpts,
  // and this port replaces the console methods with no-ops until advOpts.logSw is on
  // (measured 2026-12-31: console.warn === function(){} and no Runtime.consoleAPICalled
  // ever arrives, while Runtime.evaluate returns 2 for 1+1). An empty log is therefore
  // NOT evidence of a dead worker.
  async function evalProof() {
    const tok = 'AC-EVAL-' + (++canaryN) + '-' + Math.random().toString(36).slice(2);
    const r = await sw.ev('(()=>({ok:' + j(tok) + ',href:self.location.href,t3e:typeof _3e,lk:typeof window._Lk}))()', 9000);
    if (!r || r.__cdpTimeout) return { ok: false, why: 'Runtime.evaluate did not answer: ' + str(r) };
    if (r.__exc) return { ok: false, why: 'evaluate threw: ' + r.__exc };
    if (r.ok !== tok) return { ok: false, why: 'evaluate returned ' + str(r) };
    return { ok: true, why: 'eval ' + str(r) };
  }
  async function consoleProof() {
    const c = 'AC-CANARY-SC-' + (++canaryN) + '-' + Math.random().toString(36).slice(2);
    sw.logs.length = 0;
    await sw.ev('console.warn(' + j(c) + ')', 8000);
    await sleep(500);
    return sw.logs.some(l => l.includes(c));
  }
  async function enableSwLog() {
    if (advSnapshot === null) advSnapshot = await sw.ev('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
    await sw.ev('chrome.storage.local.get("advOpts").then(a=>{const o=Object.assign({},a.advOpts||{});o.logSw=!0;o.logPage=!0;' +
      'return chrome.storage.local.set({advOpts:o})})', 9000);
    await sleep(1400);
    advTouched = true;
    return await sw.ev('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
  }
  async function restoreSwLog() {
    if (!advTouched) return 'console was never enabled (nothing to restore)';
    const snap = (() => { try { return JSON.parse(String(advSnapshot)); } catch (e) { return null; } })();
    // chrome.storage.local.set({}) is a NO-OP: when the key was absent at startup it must
    // be REMOVED to restore, otherwise the run's logSw would silently survive.
    const needRemove = !snap || !Object.prototype.hasOwnProperty.call(snap, 'advOpts');
    const r = needRemove
      ? await sw.ev('chrome.storage.local.remove("advOpts").then(()=>"removed")', 9000)
      : await sw.ev('chrome.storage.local.set(' + j(snap) + ').then(()=>"restored")', 9000);
    const back = await sw.ev('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
    const wantStr = needRemove ? '{}' : JSON.stringify(snap);
    return r + ' snapshot-sha=' + sha(wantStr) + ' now=' + str(back) + ' match=' + (sha(String(back)) === sha(wantStr));
  }
  async function ensureSw(label) {
    const find = async () => (await listTargets()).find(x => x.type === 'service_worker' && (x.url || '').includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
    let t = await find();
    if (!t) {
      const inf = await getExtensionInfoViaUi(opts.acId);
      out('[' + label + '] PRECONDITION FAILED — no service_worker target for ' + opts.acId + '; chrome://extensions says ' + str(inf));
      return false;
    }
    if (!sw || sw.ws.readyState > 1 || swTargetId !== t.id) {
      if (sw) { try { sw.close(); } catch (e) {} }
      sw = await connect(t.webSocketDebuggerUrl, 'sw');
      await sw.send('Runtime.enable', {});
      await sleep(600);
      swTargetId = t.id;
    }
    let p = await evalProof();
    for (let i = 0; i < 3 && !p.ok; i++) {
      out('[' + label + '] worker does not execute code (' + p.why + ') — waking it by opening its own page, attempt ' + (i + 1));
      await wakeSw(opts.acId);
      await sleep(1500);
      const t2 = await find();
      if (!t2) break;
      if (sw) { try { sw.close(); } catch (e) {} }
      sw = await connect(t2.webSocketDebuggerUrl, 'sw');
      await sw.send('Runtime.enable', {});
      await sleep(1000);
      swTargetId = t2.id;
      p = await evalProof();
    }
    if (!p.ok) { out('[' + label + '] PRECONDITION FAILED — ' + p.why); return false; }
    consoleOk = await consoleProof();
    if (!consoleOk) {
      const st = await enableSwLog();
      consoleOk = await consoleProof();
      out('[' + label + '] SW console was SILENT (advOpts.logSw off = console.warn is function(){}); ' +
        'turned the product switch on: ' + str(st) + ' → console delivered=' + consoleOk);
    }
    return true;
  }
  async function sectionGate(label) {
    const ok = await ensureSw(label);
    verdict('precondition — service worker still live before ' + label, ok,
      're-proved per section: an evicted or disabled worker makes every later reading empty, which is not a pass');
    return ok;
  }
  const sw0 = await ensureSw('startup');  verdict('precondition — service-worker target PRESENT and its console PROVEN alive (canary)', sw0,
    'a missing/disabled extension and an evicted worker both leave /json/list silent: "the run did not start" is never a pass');
  if (!sw0) {
    out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL — nothing measurable');
    process.exit(2);
  }

  const caps = await sw.ev(expr('JSON.stringify({Lk:typeof window._Lk,e3:typeof _3e,test:typeof window.__acTest,or:typeof _Or,cd:typeof _cd})'));
  out('SW surface: ' + caps);

  // ---- the fixture server + the fixture tab ------------------------------------
  // NOTE (measured): request.setTimeout() returns a Timeout on modern Node, NOT the
  // request, so the fluent `.setTimeout().unref()` form throws "unref is not a function"
  // and reads as "server never bound". Keep the probe explicit.
  const serverUp = ms => new Promise((res, rej) => {
    const r = http.get('http://127.0.0.1:' + opts.serverPort + '/__ac_hits', rsp => { rsp.resume(); rsp.on('end', res); rsp.on('error', res); });
    r.on('error', rej);
    r.setTimeout(ms, () => { r.destroy(new Error('probe timeout')); });
  });
  let serverProc = null;
  if (!opts.keepServer) {
    try { await serverUp(1200); out('Test server already up on ' + opts.serverPort + ' (reused, not ours)'); }
    catch (e) {
      serverProc = spawn(process.execPath, [path.join(__dirname, 'ac_test_server.js'), __dirname, String(opts.serverPort)], { stdio: 'ignore', detached: true });
      serverProc.unref();
      let up = false;
      for (let i = 0; i < 25 && !up; i++) { await sleep(400); try { await serverUp(800); up = true; } catch (e) {} }
      verdict('the Test/ fixture server is up on ' + opts.serverPort, up, up ? 'ac_test_server.js bound' : 'the child never bound — every page below would be a chrome-error page');
      if (!up) { out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL'); process.exit(1); }
    }
  }
  for (const f of [FIX_TOP, FIX_CHILD]) {
    out('fixture ' + f + ' sha256=' + sha(fs.readFileSync(path.join(__dirname, f))) + ' bytes=' + fs.statSync(path.join(__dirname, f)).size);
  }
  const p43 = path.join(opts.extDir || path.join(ROOT, 'mv3-build'), 'file43.js');
  out('file43.js under test: ' + p43 + ' sha256=' + sha(fs.readFileSync(p43)) + ' bytes=' + fs.statSync(p43).size + ' mtime=' + fs.statSync(p43).mtime.toISOString());

  const browser = await connect(ver.webSocketDebuggerUrl, 'browser');
  const ct = await browser.send('Target.createTarget', { url: URL_TOP, background: false });
  await sleep(2500);
  let pageT = (await listTargets()).find(x => x.type === 'page' && (x.url || '') === URL_TOP && x.webSocketDebuggerUrl);
  if (!pageT) { out('FATAL — the fixture never opened at ' + URL_TOP); process.exit(2); }
  const page = await connect(pageT.webSocketDebuggerUrl, 'page');
  const ctxs = [];
  // Install the listener BEFORE Runtime.enable: enabling is what replays the contexts that
  // already exist (top + iframe). Installed after enable, the list stays empty and every
  // later page-side evaluate silently targets nothing — read as "the fixture is blind".
  page.ws.onmessage = (() => { const prev = page.ws.onmessage; return e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.executionContextCreated') ctxs.push(m.params.context); if (prev) prev(e); }; })();
  await page.send('Runtime.enable', {});
  await sleep(800);
  out('execution contexts seen: ' + ctxs.length + ' (' + ctxs.map(c => (c.origin || '?').replace(/^https?:\/\//, '').slice(0, 30) + (c.auxData && c.auxData.isDefault ? '*' : '')).join(', ') + ')');

  // make the fixture the ACTIVE tab: _3e probes the active tab of the window under the
  // cursor, so an inactive tab measures the wrong page.
  const act = await sw.ev(expr('(async()=>{const ts=await chrome.tabs.query({url:' + j(URL_TOP) + '});' +
    'if(!ts.length)return{noTab:true};const t=ts[ts.length-1];await chrome.tabs.update(t.id,{active:true});' +
    'let w={};try{await chrome.windows.update(t.windowId,{focused:true});w.focused=1}catch(e){w.focErr=String(e)}' +
    'return{tab:t.id,win:t.windowId}})()'), 12000);
  out('tab activation: ' + str(act));
  await sleep(900);

  // ---- map the top and the child document context ------------------------------
  // Newest context FIRST: a trigger action may reload the fixture tab, and the old context
  // id then answers nothing — the live check (reading location.href in it) is what filters.
  const ctxFor = async urlPart => {
    for (const c of ctxs.slice().reverse()) {
      const s = await page.ev('(()=>{try{return location.href}catch(e){return null}})()', 6000, c.id);
      if (typeof s === 'string' && s.includes(urlPart) && !String(c.name || '').includes(opts.acId)) return c.id;
    }
    return null;
  };
  let topCid = await ctxFor(FIX_TOP);
  const childCid = await ctxFor(FIX_CHILD);
  out('contexts: top=' + str(topCid) + ' child=' + str(childCid));
  verdict('both documents of the fixture are observable through CDP', !!(topCid && childCid),
    'without the child context the child target can only be judged by its chain');
  if (!topCid) { out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL'); process.exit(2); }

  const dpr = await page.ev(expr('window.devicePixelRatio'), 6000, topCid);
  const geom = await page.ev(expr('(()=>({ox:window.outerWidth,oh:window.outerHeight,iw:window.innerWidth,ih:window.innerHeight,sx:window.screenX,sy:window.screenY,dpr:window.devicePixelRatio}))()'), 6000, topCid);
  out('page geometry (CSS px): ' + str(geom) + '  (outerHeight-innerHeight = browser chrome above the viewport)');
  if (childCid) {
    const cg = await page.ev(expr('(()=>{const f=document.getElementById("child-frame");const r=f.getBoundingClientRect();const cs=getComputedStyle(f);' +
      'return{ifr:{l:r.left,t:r.top,w:r.width,h:r.height},bl:parseFloat(cs.borderLeftWidth),bt:parseFloat(cs.borderTopWidth),pl:parseFloat(cs.paddingLeft),pt:parseFloat(cs.paddingTop)}})()'), 6000, topCid);
    out('iframe box: ' + str(cg));
  }

  // target CSS point in TOP-document coordinates, read from the shipped layout
  async function targetCss(t) {
    if (t.doc === 'top') {
      return await page.ev(expr('(()=>{const e=document.getElementById(' + j(t.id) + ');if(!e)return{err:"no element"};' +
        'const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,tag:e.tagName,w:r.width,h:r.height}})()'), 8000, topCid);
    }
    return await page.ev(expr('(()=>{const f=document.getElementById("child-frame");const ir=f.getBoundingClientRect();const cs=getComputedStyle(f);' +
      'const cd=f.contentDocument;if(!cd)return{err:"no child document"};const e=cd.getElementById(' + j(t.id) + ');if(!e)return{err:"no child element"};' +
      'const r=e.getBoundingClientRect();const ox=ir.left+parseFloat(cs.borderLeftWidth)+parseFloat(cs.paddingLeft);' +
      'const oy=ir.top+parseFloat(cs.borderTopWidth)+parseFloat(cs.paddingTop);' +
      'return{x:ox+r.left+r.width/2,y:oy+r.top+r.height/2,tag:e.tagName,w:r.width,h:r.height,inChild:1}})()'), 8000, topCid);
  }

  // what the BROWSER says is at the position the engine reports (no assumption: the
  // engine numbers are converted exactly the way file43 converts them, /devicePixelRatio)
  async function hitAtEnginePoint() {
    return await page.ev(expr('(()=>{const m=window.__acLastEng;if(!m)return{noEng:1};' +
      'const cx=(m.mouse.x-m.win.x)/window.devicePixelRatio, cy=(m.mouse.y-m.win.y)/window.devicePixelRatio;' +
      'const e=document.elementFromPoint(cx,cy);if(!e)return{cx:cx,cy:cy,hit:null};' +
      'let child=null;if(e.id==="child-frame"&&e.contentDocument){const ir=e.getBoundingClientRect();const cs=getComputedStyle(e);' +
      'const ox=ir.left+parseFloat(cs.borderLeftWidth)+parseFloat(cs.paddingLeft),oy=ir.top+parseFloat(cs.borderTopWidth)+parseFloat(cs.paddingTop);' +
      'const ce=e.contentDocument.elementFromPoint(cx-ox,cy-oy);child=ce?{id:ce.id,tag:ce.tagName}:null;}' +
      'return{cx:cx,cy:cy,hit:{id:e.id,tag:e.tagName},child:child}})()'), 8000, topCid);
  }

  // ---- the shipped paths we drive (no mv3-build edits, no reload) --------------
  const engineCursor = async () => {
    const r = await sw.ev(expr('new Promise(res=>{try{window._Lk(330,8,x=>res({eng:x}),"",3000)}catch(e){res({err:String(e&&e.message||e)})}})'), 9000);
    return r;
  };
  const engineWindow = async () => sw.ev(expr('new Promise(res=>{try{window._Lk(340,{usePrvMsPos:false},x=>{const Or=(typeof _Or!=="undefined")?_Or:null;' +
    'const cd=(typeof _cd!=="undefined")?_cd:null;const wid=Or?Or[x]:null;res({hWnd:x,winId:wid,inCache:!!(wid&&cd&&cd[wid])})},"",3000)}catch(e){res({err:String(e&&e.message||e)})}})'), 9000);
  const storeGet = keys => sw.ev(expr('chrome.storage.local.get(' + j(keys) + ').then(a=>JSON.stringify(a))'), 12000);
  const storeSet = obj => sw.ev(expr('chrome.storage.local.set(' + j(obj) + ').then(()=>"set")'), 12000);

  // wire capture: the same convention as Test/cdp_v6_nested_test.js — probesEmitted is
  // counted on the WIRE (a {viewportPoint} post), not on a return value.
  const wrapped = await sw.ev(expr('(()=>{globalThis.__acCurCap={posts:[],n:0,tab:' + j((act && act.tab) || -1) + '};' +
    'if(chrome.tabs.sendMessage.__acCurW)return "already";const orig=chrome.tabs.sendMessage;' +
    'chrome.tabs.sendMessage=function(tabId,msg,op,cb){try{if(msg&&(msg.viewportPoint||typeof msg.acProbeTok==="string")){' +
    'const rec={i:++globalThis.__acCurCap.n,t:Date.now(),kind:msg.viewportPoint?"probe":"token",vp:msg.viewportPoint,' +
    'token:typeof msg.token==="string"?msg.token:null,frameId:op&&op.frameId,allFrames:!!(op&&op.allFrames),tab:tabId};' +
    'globalThis.__acCurCap.posts.push(rec);if(globalThis.__acCurCap.posts.length>900)globalThis.__acCurCap.posts.shift();}}catch(e){}' +
    'return orig.apply(chrome.tabs,arguments)};chrome.tabs.sendMessage.__acCurW=1;return 1})()'));
  out('wire capture installed: ' + str(wrapped));
  const capCount = async () => sw.ev(expr('(()=>globalThis.__acCurCap.posts.filter(p=>p.kind==="probe").length)("")'), 6000);
  const lastProbe = async () => sw.ev(expr('(()=>{const p=globalThis.__acCurCap.posts;for(let i=p.length-1;i>=0;--i)if(p[i].kind==="probe")return p[i];return null})()'), 6000);

  async function probeOnce() {
    await sw.ev(expr('(()=>{window.__acLastEng=null;return 1})()'), 4000);
    const eng = await engineCursor();
    if (eng && eng.eng) await page.ev(expr('window.__acLastEng=' + j(eng.eng)), 6000, topCid);
    return await sw.ev(expr('new Promise(res=>{try{if(typeof _3e!=="function"){res({noFn:true});return;}' +
      'const f=_3e(true,false);let once=!1;const to=setTimeout(()=>{if(!once){once=!0;res({timeout:3500})}},3500);' +
      'f(arr=>{if(once)return;once=!0;clearTimeout(to);res({chain:arr})})}catch(e){res({err:String(e&&e.message||e)})}})'), 9000);
  }

  // ---- SECTION A: does a scripted cursor reach the engine? --------------------
  out('');
  out('--- A. SCRIPTED CURSOR POSITION (native type 330 must follow SetCursorPos) ---');
  const gateA = await sectionGate('A (scripted cursor position)');
  const samples = [];
  for (const p of [[520, 420], [760, 520]]) {
    moveCursor(p[0], p[1]);
    await sleep(opts.settle);
    const os = readCursor();
    const eng = await engineCursor();
    samples.push({ asked: p, os, eng });
    out('  move->(' + p[0] + ',' + p[1] + ')  OS=' + str(os) + '  engine330=' + str(eng));
  }
  let scaleGuess = 1.5;
  {
    const a = samples[0] || {}, b = samples[1] || {};
    const okAll = gateA && a.eng && a.eng.eng && b.eng && b.eng.eng && a.eng.eng.mouse && b.eng.eng.mouse;
    if (okAll) {
      const dx = Math.abs(b.asked[0] - a.asked[0]), dxe = Math.abs(b.eng.eng.mouse.x - a.eng.eng.mouse.x);
      const dy = Math.abs(b.asked[1] - a.asked[1]), dye = Math.abs(b.eng.eng.mouse.y - a.eng.eng.mouse.y);
      const sx = dxe ? dx / dxe : 0, sy = dye ? dy / dye : 0;
      scaleGuess = (sx + sy) / 2 || 1.5;
      verdict('a scripted SetCursorPos move IS the position the engine reports (native 330)',
        dxe > 0 && dye > 0 && Math.abs(sx - dy / dye) < 0.2,
        'physical/engine px per axis: x=' + sx.toFixed(3) + ' y=' + sy.toFixed(3) +
        ' (a DPI-unaware engine reports physical/1.5 on this 150% display); engine=' + str(b.eng.eng));
      const osMatch = samples.every(s => s.os && Math.abs(s.os.x - s.asked[0]) <= 2 && Math.abs(s.os.y - s.asked[1]) <= 2);
      verdict('the OS cursor really is where the script asked (DPI-aware read-back)', osMatch,
        'without SetProcessDPIAware the cursor lands at 1.5x the point and every probe measures a different spot');
    } else {
      gap('the engine position query could not be measured', 'type 330 answered ' + str(samples.map(s => s.eng)) +
        ' — without it "a scripted cursor is visible to the engine" is unproven');
    }
  }

  // ---- SECTION B/C: the SWEEP -------------------------------------------------
  out('');
  out('--- B/C. ELEMENT-CHAIN SWEEP: ' + TARGETS.length + ' targets, chain must change per target ---');
  const win = await browser.send('Browser.getWindowForTarget', { targetId: pageT.id }).catch(() => null);
  const wb = win && win.result && win.result.bounds ? win.result.bounds : null;
  out('browser window (DIP): ' + str(wb) + '   chrome-above-viewport (CSS px): ' + ((geom.oh - geom.ih) || 'unknown'));
  const gateBC = await sectionGate('B/C (element-chain sweep)');
  const results = [];
  for (const t of (gateBC ? TARGETS : [])) {
    const want = await targetCss(t);
    if (!want || want.err) { fail('target ' + t.id + ' is not in the fixture', str(want)); continue; }
    // Aiming reads the LIVE position every iteration (native 330) and hit-tests with the
    // SAME mapping file43 uses: cx=(mouse.x-win.x)/devicePixelRatio. A cached position from
    // the previous probe froze cx/cy and made the loop chase its own tail (measured
    // 2026-12-31: hit cx/cy stayed at the alpha point while the cursor walked away).
    let px = null, hit = null, ok = false, iters = 0;
    const eng0 = await engineCursor();
    const ew = eng0 && eng0.eng && eng0.eng.win ? eng0.eng.win : null;
    if (ew) px = [Math.round(ew.x + want.x * dpr), Math.round(ew.y + want.y * dpr)];
    else if (wb) {
      const chrome = (geom.oh - geom.ih) || 0;
      px = [Math.round(wb.left * scaleGuess + want.x * dpr * scaleGuess),
        Math.round(wb.top * scaleGuess + (chrome + want.y) * dpr * scaleGuess)];
      out('  ' + t.id + ': native 330 gave no window origin (' + str(eng0) + ') - fell back to Browser.getWindowForTarget');
    }
    for (let i = 0; i < 4 && px; i++) {
      iters++;
      moveCursor(px[0], px[1]);
      await sleep(opts.settle);
      const osP = readCursor();
      const live = await engineCursor();
      const m = live && live.eng;
      if (!m || !m.mouse || !m.win) { hit = { noEng: str(live) }; break; }
      await page.ev(expr('window.__acLastEng=' + j(m)), 6000, topCid);
      hit = await hitAtEnginePoint();
      out('  ' + t.id + ' #' + iters + ' want=(' + Math.round(want.x) + ',' + Math.round(want.y) + ') css  physical=(' + px[0] + ',' + px[1] + ')' +
        ' engine330=' + str(m.mouse) + ' os=' + str(osP) + ' hit=' + str(hit));
      const hitId = hit && hit.child ? hit.child.id : (hit && hit.hit ? hit.hit.id : null);
      if (hitId === t.id) { ok = true; break; }
      if (!hit || hit.cx === undefined) break;
      const dxC = want.x - hit.cx, dyC = want.y - hit.cy;
      if (Math.abs(dxC) < 2 && Math.abs(dyC) < 2) continue;
      px = [px[0] + Math.round(dxC * dpr * scaleGuess), px[1] + Math.round(dyC * dpr * scaleGuess)];
    }
    const rounds = [];
    const before = await capCount();
    for (let r = 0; r < opts.rounds; r++) {
      await sw.ev(expr('"warm"'), 3000);
      const res = await probeOnce();
      const wire = await lastProbe();
      rounds.push({ res, wire });
      out('    _3e round ' + (r + 1) + ' chain=' + str(res).slice(0, 300) + '  wire.vp=' + str(wire && wire.vp) + ' token=' + (wire && wire.token ? 'yes' : 'no'));
      await sleep(600);
    }
    const after = await capCount();
    const chains = rounds.map(r => (r.res && r.res.chain) || []);
    const nonEmpty = chains.filter(c => Array.isArray(c) && c.length).length;
    const matched = t.control ? chains.filter(c => Array.isArray(c) && c.length === 0).length
      : chains.filter(c => Array.isArray(c) && c.some(e => Array.isArray(e) && String(e[1] || '').includes(t.expectInChain))).length;
    const ownerOk = t.control ? null : chains.some(c => Array.isArray(c) && c.some(e => Array.isArray(e) && String(e[2] || '').includes(t.owner)));
    results.push({ t, ok, rounds, emitted: after - before, nonEmpty, matched, ownerOk, chains });
    out('  RESULT ' + t.id + ' aimed=' + ok + ' probesEmitted=' + (after - before) + '/' + opts.rounds +
      ' nonEmptyChains=' + nonEmpty + ' chainCarries(' + str(t.expectInChain) + ')=' + matched + '/' + opts.rounds + ' ownerDocument=' + str(ownerOk));
  }
  if (gateBC && results.length) {
    verdict('a scripted cursor produces the ELEMENT CHAIN from the shipped _3e/file43 path',
      results.length >= 3 && results.filter(r => r.ok && r.matched === r.rounds.length && r.emitted === r.rounds.length).length >= 3,
      'targets fully proven by a scripted cursor=' + results.filter(r => r.ok && r.matched === r.rounds.length && r.emitted === r.rounds.length).map(r => r.t.id).join(',') +
      ' (a chain that came from the page under the scripted point, per target)');
    const byTarget = new Set(results.map(r => JSON.stringify(r.chains[0] || null)));
    verdict('the chain CHANGES per target (one constant chain would prove nothing)',
      byTarget.size >= 3, 'distinct first-chains=' + byTarget.size + ' of ' + results.length + ' targets');
    const ctl = results.find(r => r.t.control);
    if (ctl) {
      verdict('the no-target control returns an EMPTY chain (the probe is not fabricating)',
        ctl.nonEmpty === 0, 'non-empty=' + ctl.nonEmpty + '/' + ctl.rounds.length + ' sample=' + str(ctl.chains[0]));
    }
    const child = results.find(r => r.t.doc === 'child');
    if (child) {
      if (child.matched === child.rounds.length && child.ownerOk) {
        verdict('the child-frame target is answered by the CHILD document (chain carries its URL)', true,
          'chain=' + str(child.chains[0]).slice(0, 240));
      } else {
        gap('the child-frame target could not be answered by the child document',
          'matched=' + child.matched + '/' + child.rounds.length + ' ownerOk=' + str(child.ownerOk) +
          ' — needed: the scripted point inside ac_cursor_sweep_child.html#child-link-gamma; the relay path is in file43');
      }
    }
  } else {
    gap('the element-chain sweep was not measured', gateBC ? 'no target produced a result (the fixture documents or the probe path are unavailable)'
      : 'the service worker died before the sweep, so any chain read below would have been an empty one');
  }
  {
    const emitted = results.reduce((a, r) => a + r.emitted, 0);
    const total = results.reduce((a, r) => a + r.rounds.length, 0);
    out('probesEmitted=' + emitted + '/' + total + ' cursorInView(chain resolved to the owning document)=' +
      results.filter(r => r.nonEmpty > 0).length + '/' + results.length + ' targets  (same convention as Test/cdp_v6_nested_test.js)');
    if (gateBC && !emitted) gap('no hover was measured at all', 'probesEmitted=0 — _3e posts only when the engine reports a window under the cursor that the extension knows, so the scripted cursor never got inside the tested tab');
  }

  // ---- SECTION D: negative control — a foreign window is NOT our browser ------
  if (opts.foreign && (await sectionGate('D (foreign-window negative control)'))) {
    out('');
    out('--- D. NEGATIVE CONTROL: a FOREIGN window must not read as our browser region ---');
    const spawnOut = ps(['-Command', '$p=Start-Process notepad -PassThru; Start-Sleep -Seconds 2; "PID " + $p.Id']);
    const pm = /PID\s+(\d+)/.exec(String(spawnOut));
    if (!pm) {
      gap('the foreign-window control could not be taken', 'notepad did not start: ' + String(spawnOut).slice(0, 200));
    } else {
      const pid = Number(pm[1]);
      const wl = ps(['-File', path.join(__dirname, '_probe_winlist.ps1'), '-ProcId', String(pid)]);
      out('  notepad windows:\n    ' + String(wl).trim().split('\n').join('\n    '));
      const rm = /\[(\d+),(\d+)\s+(\d+)x(\d+)\]/.exec(String(wl));
      if (!rm) {
        gap('the foreign window has no usable rect', 'notepad must be visible; winlist said ' + String(wl).slice(0, 200));
        ps(['-Command', 'Stop-Process -Id ' + pid + ' -ErrorAction SilentlyContinue']);
      } else {
        const cx = Number(rm[1]) + Math.round(Number(rm[3]) / 2), cy = Number(rm[2]) + Math.round(Number(rm[4]) / 2);
        ps(['-Command', '$w=(Get-Process -Id ' + pid + ').MainWindowHandle; (Add-Type -MemberDefinition "[DllImport(\\"user32.dll\\")] public static extern bool SetForegroundWindow(IntPtr h);" -Name Fg -Namespace W) :: SetForegroundWindow($w) | Out-Null']);
        await sleep(900);
        moveCursor(cx, cy);
        await sleep(opts.settle);
        const osP = readCursor();
        const wp = ps(['-File', path.join(__dirname, 'window_at_point.ps1'), '-Point', cx + ',' + cy]);
        out('  window_at_point(' + cx + ',' + cy + '):\n    ' + String(wp).trim().split('\n').slice(0, 8).join('\n    '));
        const engWin = await engineWindow();
        const zone = await sw.ev(expr('__acTest.zoneAsk(1500).then(a=>JSON.stringify(a))'), 12000);
        const before = await capCount();
        const res = await probeOnce();
        const after = await capCount();
        ps(['-Command', 'Stop-Process -Id ' + pid + ' -ErrorAction SilentlyContinue']);
        const isForeign = /notepad|Notepad/.test(String(wp)) && !new RegExp(opts.acId).test(String(wp));
        const noZones = (() => { try { const a = JSON.parse(String(zone)); return Array.isArray(a) && a.every(z => z === 0 || z === -3); } catch (e) { return false; } })();
        out('  engine window under cursor=' + str(engWin) + '  zoneAsk=' + str(zone) + '  _3e=' + str(res) + ' probesEmitted=' + (after - before));
        verdict('a foreign window is NOT read as our browser region (helper zones, window map, probe)',
          isForeign && noZones && (after - before) === 0,
          'windowAtPoint says foreign=' + isForeign + ', helper zones=' + str(zone) + ' (must be [0]), _3e emitted ' + (after - before) +
          ' probe(s) for our fixture tab; OS cursor=' + str(osP));
        // give the browser the foreground back for the sections that follow
        await sw.ev(expr('(async()=>{const ts=await chrome.tabs.query({url:' + j(URL_TOP) + '});' +
          'if(ts.length){await chrome.tabs.update(ts[ts.length-1].id,{active:true});try{await chrome.windows.update(ts[ts.length-1].windowId,{focused:true})}catch(e){}return 1}})()'), 12000);
        await sleep(800);
      }
    }
  }

  // ---- SECTION E: what advOpts.ignInjInp buys ---------------------------------
  if (opts.input && (await sectionGate('E (advOpts.ignInjInp)'))) {
    out('');
    out('--- E. advOpts.ignInjInp: does a SCRIPTED wheel/click ever fire a trigger? ---');
    const adv0 = await storeGet(['advOpts']);
    out('advOpts as stored: ' + str(adv0));
    const trig0raw = await storeGet(['trigActList']);
    const h0 = sha(trig0raw);
    out('trigActList snapshot sha256=' + h0 + ' bytes=' + Buffer.byteLength(String(trig0raw)));
    let added = false;
    try {
      const addOut = execFileSync(process.execPath, [path.join(__dirname, 'zone_add_test.js'), opts.cdp, 'add', TEST_TRIGGER_ID, '3', '512', 'reload'], { encoding: 'utf8' });
      added = true;
      out('test trigger ' + TEST_TRIGGER_ID + ' added (region 3 = Web page, event 512 = Vert. Wheel DOWN per sw.js' +
        ' "512=down/1536=up" — NOT the up-event zone_add_test\'s header comment claims, action reload): ' + String(addOut).trim());
      // the engine only learns a new trigger when the config chain runs, and that runs on
      // the settings page: opening it is the shipped path (no reload of the extension).
      sw.logs.length = 0;
      const wake = await browser.send('Target.createTarget', { url: 'chrome-extension://' + opts.acId + '/main.html' }).catch(e => ({ err: String(e) }));
      await sleep(4500);
      if (wake && wake.result) await browser.send('Target.closeTarget', { targetId: wake.result.targetId }).catch(() => {});
      const push = sw.logs.filter(l => /type 60|_Gf|config/i.test(l));
      out('config push: opened and closed the settings page (that is what runs _lr/_Gf -> type 60). SW evidence: ' +
        (push.length ? push.slice(-2).join(' | ').slice(0, 300) : 'NO type-60 log line — the config may never have reached the engine'));

      async function wheelTrial(label) {
        const t = TARGETS[0];
        const want0 = await targetCss(t);
        if (!want0 || want0.err || want0.x === undefined) {
          const nc = await ctxFor(FIX_TOP);
          if (nc) { topCid = nc; }
        }
        const want = await targetCss(t);
        if (!want || want.err || want.x === undefined) { gap('wheel trial ' + label + ' — no target', str(want)); return null; }
        await sw.ev(expr('(async()=>{const ts=await chrome.tabs.query({url:' + j(URL_TOP) + '});const t=ts[ts.length-1];' +
          'await chrome.tabs.update(t.id,{active:true});try{await chrome.windows.update(t.windowId,{focused:true})}catch(e){}return 1})()'), 12000);
        await sleep(700);
        // The settings-page write rewrites the WHOLE advOpts, so the logSw we turned on
        // for this run can be dropped mid-experiment — and TRIG detection is log-based.
        // Re-arm it (merged, so the tested ignInjInp value survives) and say so.
        if (!(await consoleProof())) {
          await enableSwLog();
          out('  [log] logSw re-armed before the trial (the settings write had dropped it)');
        }
        // Aim with the LIVE 330 (same mapping the sweep proved) so the wheel really lands
        // inside the viewport; the old window-rect guess landed at coordinates nothing
        // could confirm, and a wheel outside the viewport is not a negative result.
        const e0 = await engineCursor();
        const w0 = e0 && e0.eng && e0.eng.win ? e0.eng.win : null;
        const chrome2 = (geom.oh - geom.ih) || 0;
        const px = w0 ? [Math.round(w0.x + want.x * dpr), Math.round(w0.y + want.y * dpr)]
          : (wb ? [Math.round((wb.left + want.x * dpr) * scaleGuess), Math.round((wb.top + (chrome2 + want.y) * dpr) * scaleGuess)] : null);
        if (!px) { gap('wheel trial ' + label + ' — no aim', 'no 330 window origin and no Browser window rect'); return null; }
        moveCursor(px[0], px[1]);
        await sleep(opts.settle);
        const osP = readCursor();
        const zones = await sw.ev(expr('__acTest.zoneAsk(1500).then(a=>JSON.stringify(a))'), 12000);
        const tok = 'WHEEL-' + Date.now();
        await page.ev(expr('(()=>{try{sessionStorage.setItem("acBoot",' + j(tok) + ')}catch(e){}return 1})()'), 6000, topCid);
        const stateExpr = expr('(()=>({y:window.scrollY,w:window.__AC_OBS?window.__AC_OBS.wheel:-1,boot:window.__AC_BOOT}))()');
        let st0 = await page.ev(stateExpr, 6000, topCid);
        if (!st0) { const nc = await ctxFor(FIX_TOP); if (nc) { topCid = nc; st0 = await page.ev(stateExpr, 6000, topCid); } }
        sw.logs.length = 0;
        const outStr = injectWheel(px[0], px[1], 3);
        await sleep(2600);
        let st1 = await page.ev(stateExpr, 6000, topCid);
        let reloaded = false;
        if (!st1) {
          // the context died = the tab navigated. Re-resolve and let the boot token confirm
          // it was OUR reload (the fixture re-ran its script after we wrote the token).
          const nc = await ctxFor(FIX_TOP);
          if (nc) { topCid = nc; st1 = await page.ev(stateExpr, 6000, topCid); }
          reloaded = !!(st1 && String(st1.boot) === tok);
        } else {
          reloaded = String(st1.boot) === tok && !(st0 && String(st0.boot) === tok);
        }
        const lines = sw.logs.slice();
        const trig = lines.filter(l => l.includes('TRIG trigger=' + TEST_TRIGGER_ID) || l.includes('#' + TEST_TRIGGER_ID));
        const wheelSeen = (st0 && st1 && !reloaded && st1.w > st0.w) ? st1.w - st0.w : 0;
        out('  [' + label + '] ' + outStr + ' at ' + str(px) + ' os=' + str(osP) + ' zoneAsk=' + str(zones) +
          ' pageWheelEvents=' + wheelSeen + ' scrollY ' + str(st0 && st0.y) + '->' + str(st1 && st1.y) +
          ' tabReloaded=' + reloaded + ' TRIG(' + TEST_TRIGGER_ID + ')=' + trig.length + ' newSWlines=' + lines.length);
        if (lines.length) out('    SW log: ' + lines.slice(0, 8).join(' | ').slice(0, 400));
        return { aimed: !!w0, wheelSeen, scrolled: !!(st0 && st1 && st1.y !== st0.y), reloaded, fired: trig.length > 0 || reloaded, zones, lines: lines.slice(0, 12) };
      }

      const asStored = (() => { try { return JSON.parse(String(adv0)).advOpts || {}; } catch (e) { return {}; } })();
      const found = Object.prototype.hasOwnProperty.call(asStored, 'ignInjInp') ? asStored.ignInjInp : '(absent -> the UI shows "Don\'t ignore")';
      out('measured setting: advOpts.ignInjInp = ' + str(found));
      const def = await wheelTrial('as-stored');
      if (def) {
        out('  with the setting AS STORED (' + str(found) + '): the page saw ' + def.wheelSeen + ' wheel event(s), scroll moved=' + def.scrolled +
          ', trigger fired=' + def.fired + '. The decompiled engine (Test/native-disasm/decomp/00413cd0: the injected-input branch' +
          ' needs DAT_004a2424/25 != 0 to skip) says the DEFAULT (flag 0) does NOT drop injected input — this line is the live check.');
      }

      // the real settings UI path: the shipped delegated change handler writes storage
      // and re-sends the advOpts config. Not chrome.storage.local.set behind its back.
      async function setViaSettingsUi(value, label) {
        const tgt = await browser.send('Target.createTarget', { url: 'chrome-extension://' + opts.acId + '/main.html#options', background: false }).catch(e => ({ err: String(e) }));
        if (!tgt || !tgt.result) { gap('settings UI (' + label + ') could not open', str(tgt)); return null; }
        await sleep(4000);
        const pt = (await listTargets()).find(x => x.id === tgt.result.targetId && x.webSocketDebuggerUrl);
        if (!pt) { gap('settings UI (' + label + ') target gone', ''); return null; }
        const ui = await connect(pt.webSocketDebuggerUrl, 'ui');
        await ui.send('Runtime.enable', {});
        let sel = null;
        // The Advanced Options block is a LAZY placeholder: the shipped UI replaces the
        // <advOpts> element with the section (select included) only on click (file30
        // .on("click","advOpts") -> _pa()). Querying without the click never finds it.
        const clicked = await ui.ev(expr('(()=>{const a=document.querySelector("advOpts");if(a){a.click();return "clicked"}return "no-placeholder"})()'), 8000);
        out('  [settings] advOpts placeholder: ' + str(clicked));
        for (let i = 0; i < 12 && !sel; i++) {
          sel = await ui.ev(expr('(()=>{const s=document.querySelector("select[name=ignInjInp]");if(!s)return null;' +
            'const sec=s.closest("section");return{found:1,value:s.value,options:Array.from(s.options).map(o=>o.value),collapsed:sec?sec.className:null}})()'), 8000);
          if (!sel) { await sleep(1000); }
        }
        if (!sel) {
          out('  the Advanced Options section never rendered: ' + str(await ui.ev(expr('JSON.stringify({sections:document.querySelectorAll("section").length,body:(document.body?document.body.innerText||"":"" ).slice(0,120)})'))));
          ui.close();
          try { await browser.send('Target.closeTarget', { targetId: tgt.result.targetId }); } catch (e) {}
          gap('settings UI path for ignInjInp is unavailable (' + label + ')', 'no select[name=ignInjInp] after 12 s');
          return null;
        }
        out('  [settings] control found: ' + str(sel));
        const set = await ui.ev(expr('(()=>{const s=document.querySelector("select[name=ignInjInp]");s.value=' + j(value) + ';' +
          's.dispatchEvent(new Event("change",{bubbles:true}));return{now:s.value,changed:1}})()'), 8000);
        out('  [settings] set to ' + j(value) + ' through the shipped change handler: ' + str(set));
        await sleep(1500);
        ui.close();
        try { await browser.send('Target.closeTarget', { targetId: tgt.result.targetId }); } catch (e) {}
        const back = await storeGet(['advOpts']);
        out('  read back from chrome.storage.local: ' + str(back));
        return back;
      }

      const uiNo = await setViaSettingsUi('no', "don't ignore");
      const tNo = await wheelTrial("ignInjInp='no' (Don't ignore)");
      const uiAll = await setViaSettingsUi('all', 'ignore all');
      const tAll = await wheelTrial("ignInjInp='all' (Ignore all)");
      if (tNo && tAll && uiNo && uiAll) {
        verdict('ignInjInp is the switch that decides whether a SCRIPTED wheel reaches a trigger',
          tNo.fired === true && tAll.fired === false,
          "fired with 'no'=" + tNo.fired + '(wheelEvents=' + tNo.wheelSeen + ' scrolled=' + tNo.scrolled + ' reloaded=' + tNo.reloaded +
          ') , fired with \'all\'=' + tAll.fired + '(wheelEvents=' + tAll.wheelSeen + ' scrolled=' + tAll.scrolled + ' reloaded=' + tAll.reloaded +
          ') — the SAME mouse_event wheel at the SAME proven point; the page-side wheel counter, the scroll and the tab reload are independent evidence');
        if (!tNo.fired) {
          // the UI path may not have reached the engine: prove the engine-side path too
          const sent = await sw.ev(expr('(()=>{try{if(typeof _9j!=="undefined"&&_9j._Jf){_9j._Jf({ignInjInp:"no"});return "_Jf sent"}return "no _9j._Jf"}catch(e){return "throw "+e}})()'), 8000);
          out('  fallback: ' + str(sent) + ' (native type 65) — if the UI change never reaches the engine, this line says so');
          const t2 = await wheelTrial("after _Jf({ignInjInp:'no'})");
          if (t2) out('  retried with the config sent by the SW: fired=' + t2.fired);
        }
      } else if (tNo && tAll) {
        gap('the ignInjInp A/B never ran through the REAL settings UI',
          'select[name=ignInjInp] was unreachable (uiNo=' + str(uiNo) + ' uiAll=' + str(uiAll) + ') - both trials used the SAME stored value,' +
          ' so their equality says nothing about the switch; fix the settings path before trusting this section');
      }

      // RESTORE: exact snapshot back, and prove it. The UI can only ADD the key, so a
      // snapshot without advOpts is restored by REMOVE, not by set.
      const snap = (() => { try { return JSON.parse(String(adv0)); } catch (e) { return null; } })();
      let restore = 'no-snapshot';
      if (snap) {
        restore = Object.prototype.hasOwnProperty.call(snap, 'advOpts')
          ? await storeSet(snap)
          : await sw.ev(expr('chrome.storage.local.remove("advOpts").then(()=>"removed")'), 12000);
      }
      const advBack = await storeGet(['advOpts']);
      verdict('advOpts RESTORED to the byte-exact snapshot', sha(advBack) === sha(adv0),
        str(restore) + ' before=' + sha(adv0) + ' after=' + sha(advBack) + ' value=' + str(advBack));
      const rm = execFileSync(process.execPath, [path.join(__dirname, 'zone_add_test.js'), String(opts.cdp), 'remove', TEST_TRIGGER_ID], { encoding: 'utf8' }).trim();
      out('test trigger removed: ' + rm);
      // Byte-exact restore again: a fresh profile has NO trigActList key at all, and
      // set({trigActList:{}}) would leave the key behind. Absent-at-start means REMOVE.
      const snapT = (() => { try { return JSON.parse(String(trig0raw)); } catch (e) { return null; } })();
      const needRemoveT = !snapT || !Object.prototype.hasOwnProperty.call(snapT, 'trigActList');
      const trigFix = needRemoveT
        ? await sw.ev(expr('chrome.storage.local.remove("trigActList").then(()=>"removed")'), 12000)
        : await storeSet({ trigActList: (snapT && snapT.trigActList) || {} });
      const trigBack = await storeGet(['trigActList']);
      verdict('trigActList RESTORED to the byte-exact snapshot (no leftover test trigger)',
        sha(trigBack) === h0, str(trigFix) + ' before=' + h0 + ' after=' + sha(trigBack) + ' value=' + str(trigBack));
    } catch (e) {
      gap('the ignInjInp experiment could not be completed', String(e && e.message || e).slice(0, 200) +
        (added ? ' — the test trigger ' + TEST_TRIGGER_ID + ' may be left in storage: run node Test/zone_add_test.js ' + opts.cdp + ' remove ' + TEST_TRIGGER_ID : ''));
    }
  }

  // ---- restore the console switch we turned on (measured: a fresh profile has NO
  // advOpts and the port sets console.warn = function(){} until advOpts.logSw is on) ----
  if (advTouched) {
    const r = await restoreSwLog();
    out('advOpts restored to the startup snapshot (logSw/logPage were turned on for this run): ' + r);
    verdict('advOpts restore PROVEN - the log switch this run turned on is gone again',
      /match=true/.test(String(r)), String(r));
  }

  // ---- teardown ---------------------------------------------------------------
  await sw.ev(expr('(()=>{try{if(chrome.tabs.sendMessage.__acCurW){delete chrome.tabs.sendMessage.__acCurW;globalThis.__acCurCap=null;return 1}}catch(e){}return 0})()'), 6000);
  try { await browser.send('Target.closeTarget', { targetId: pageT.id }); } catch (e) {}
  sw.close(); page.close(); browser.close();
  if (spawnedProbe && !opts.keepProbe) {
    try {
      const b2 = await connect((JSON.parse(await get('/json/version'))).webSocketDebuggerUrl, 'close-probe');
      await b2.send('Browser.close', {}).catch(() => {});
      await sleep(1200);
      b2.close();
      out('probe instance CLOSED (port ' + opts.cdp + ', pid ' + spawnedProbe.pid + ')');
    } catch (e) { out('probe close: ' + String(e.message).slice(0, 120) + ' — close it by hand (pid ' + spawnedProbe.pid + ')'); }
  } else if (spawnedProbe) {
    out('probe instance LEFT RUNNING on port ' + opts.cdp + ' (pid ' + spawnedProbe.pid + ', profile ' + opts.profile + ')');
  }
  if (serverProc) { try { process.kill(-serverProc.pid); } catch (e) {} }
  out('');
  out('SUMMARY: ' + passN + ' pass, ' + gapN + ' known gaps, ' + failN + ' FAIL');
  out('log: ' + LOG);
  process.exit(failN ? 1 : 0);
})().catch(async e => {
  out('FATAL ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
  out('SUMMARY: ' + passN + ' pass, ' + gapN + ' gaps, ' + failN + ' FAIL (aborted)');
  process.exit(1);
});
