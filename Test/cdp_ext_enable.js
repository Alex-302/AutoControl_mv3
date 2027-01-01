// cdp_ext_enable.js - report the extension's real state, and re-enable it after a tool left it DISABLED.
// The recovery is the one measured to work on Chrome Dev 162: the developer-mode profile pref
// (chrome.developerPrivate.updateProfileConfiguration), then CDP Extensions.loadUnpacked.
//
// WHY THIS EXISTS (measured 2026-12-31, Chrome Dev 162.0.8222.0): a run of Test/cdp_ext_reload.js
// ended with the item state:"DISABLED", disableReasons.unsupportedDeveloperExtension:true and no
// service_worker target, which every later probe reads as "the extension does not answer". /json/list
// cannot tell that apart from an evicted worker, so this tool reads the state from
// chrome.developerPrivate (the only API that can) and, when the item is not running, applies the
// recovery that was measured to work: updateProfileConfiguration({inDeveloperMode:true}) from a
// chrome://extensions target, then the browser-level CDP Extensions.loadUnpacked with mv3-build/.
// Symptom, the dead ends that were proven and the working path: Docs/GOTCHAS.md, "Debug browser &
// extension state (CDP)".
//
// WHAT IT NEVER DOES: it never launches or kills a browser, never touches the native engine, never
// reloads the extension when the state already says ENABLED (that is what --check-only is for, and
// the default run does the same when nothing is wrong).
//
// Usage:
//   node Test/cdp_ext_enable.js                       # report the state; recover only if it is not ENABLED
//   node Test/cdp_ext_enable.js 9223 --check-only     # report only, write nothing
//   node Test/cdp_ext_enable.js 9223 --force          # run the recovery even on a healthy item
//   node Test/cdp_ext_enable.js --ac-id <id> --ext-dir <dir> --timeout 60
// Exit: 0 when the end state is ENABLED with a service_worker target, 1 when it is not,
//       2 when the port does not answer or the build directory is missing.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');

const DEFAULT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const argv = process.argv.slice(2);
const opts = {
  port: '9223',
  acId: DEFAULT_ID,
  extDir: path.resolve(__dirname, '..', 'mv3-build'),
  checkOnly: false,
  force: false,
  keepTab: false,
  timeoutSec: 40,
};
const NEEDS_VALUE = { '--ac-id': 'acId', '--ext-dir': 'extDir', '--timeout': 'timeoutSec' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (NEEDS_VALUE[a]) { opts[NEEDS_VALUE[a]] = argv[++i]; } else if (a === '--check-only') opts.checkOnly = true;
  else if (a === '--force') opts.force = true;
  else if (a === '--keep-tab') opts.keepTab = true;
  else if (!a.startsWith('--') && opts.port === '9223') opts.port = a;
}
opts.extDir = path.resolve(String(opts.extDir));
opts.timeoutSec = Math.max(5, Number(opts.timeoutSec) || 40);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v) => { try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return '<unstringifiable>'; } };
const j = (s) => JSON.stringify(s);
const get = (p) => new Promise((res, rej) => {
  const rq = http.get('http://127.0.0.1:' + opts.port + p, (r) => {
    let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => res(d));
  });
  rq.on('error', rej);
  rq.setTimeout(8000, () => rq.destroy(new Error('timeout ' + p)));
});
const listTargets = async () => JSON.parse(await get('/json/list'));

// One CDP connection with a DEADLINE on every step: an untimed WebSocket send on a target Chrome
// is not serving never throws, it just hangs the run (Docs/CDP-DEBUGGING.md).
async function connect(url, label) {
  const ws = new WebSocket(url);
  await Promise.race([
    new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
    sleep(6000).then(() => { throw new Error('open timeout ' + label); }),
  ]);
  let id = 1;
  const pend = new Map();
  const s = { label, ws };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  s.send = (method, params, ms) => new Promise((res) => {
    const i = id++;
    const cap = ms || 8000;
    const timer = setTimeout(() => { pend.delete(i); res({ __cdpTimeout: method, ms: cap }); }, cap);
    pend.set(i, (m) => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });
  s.ev = (expression, ms) => {
    const cap = ms || 12000;
    return Promise.race([
      (async () => {
        const r = await s.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap }, cap + 2000);
        if (r.__cdpTimeout) return { __cdpTimeout: 'Runtime.evaluate' };
        const rr = (r && r.result) || {};
        if (rr.exceptionDetails) return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 300) };
        return rr.result ? rr.result.value : undefined;
      })(),
      sleep(cap + 1500).then(() => ({ __cdpTimeout: cap + 1500 })),
    ]);
  };
  return s;
}

// chrome.developerPrivate is the only thing that distinguishes a disabled item from an evicted
// service worker, and it only exists on chrome://* pages - hence the extensions tab below.
const INFO_EXPR = (id) => 'new Promise(r=>{try{chrome.developerPrivate.getExtensionInfo(' + j(id) +
  ',x=>r(x&&{name:x.name,version:x.version,state:x.state,enabled:x.enabled,type:x.type,path:x.path,' +
  'userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,disableReasons:x.disableReasons}))' +
  '}catch(e){r({err:String((e&&e.message)||e)})}})';

async function swTarget() {
  const ts = await listTargets().catch(() => []);
  return ts.find((t) => t.type === 'service_worker' && String(t.url || '').startsWith('chrome-extension://' + opts.acId)) || null;
}

async function main() {
  let ver;
  try { ver = JSON.parse(await get('/json/version')); }
  catch (e) { console.log('EXT ENABLE: FAIL - no CDP on port ' + opts.port + ' (' + (e && e.message) + ')'); process.exit(2); }
  console.log('[info] browser ' + str(ver.Browser) + ' on ' + opts.port + ' (nothing is launched or killed by this tool)');

  const sw = await swTarget();
  console.log('[info] service_worker target: ' + (sw ? 'present - ' + sw.url : 'ABSENT for ' + opts.acId));

  const browser = await connect(ver.webSocketDebuggerUrl, 'browser');
  let ui = null, uiTarget = null;
  try {
    const created = await browser.send('Target.createTarget', { url: 'chrome://extensions/', background: true }, 8000);
    const tid = created && created.result && created.result.targetId;
    for (let i = 0; i < 20 && !ui; i++) {
      await sleep(400);
      const ts = await listTargets().catch(() => []);
      const t = ts.find((x) => (tid && x.id === tid) || (x.type === 'page' && /^chrome:\/\/extensions/.test(String(x.url || ''))));
      if (t) { ui = await connect(t.webSocketDebuggerUrl, 'extensions'); uiTarget = tid || t.id; await ui.send('Runtime.enable', {}, 8000); }
    }
    if (!ui) { console.log('EXT ENABLE: FAIL - no chrome://extensions target could be opened, so developerPrivate is unreachable'); process.exit(1); }

    let info = null;
    for (let i = 0; i < 20; i++) {
      info = await ui.ev(INFO_EXPR(opts.acId), 9000);
      if (info && (info.state || info.err)) break;
      await sleep(700);
    }
    console.log('STATE: ' + str(info));
    const state = String((info && info.state) || '');
    const healthy = /ENABLED/i.test(state) && !!sw;
    console.log('HEALTHY: ' + (healthy ? 'yes (state ENABLED + service worker target present)' : 'no'));
    if (healthy && !opts.force) {
      console.log('EXT ENABLE: PASS - nothing to do (pass --force to re-run the recovery anyway)');
      return 0;
    }
    if (opts.checkOnly) {
      console.log('EXT ENABLE: FAIL (check-only, nothing was written) - run without --check-only to apply the recovery');
      return 1;
    }

    // The recovery, exactly as measured 2026-12-31. updateProfileConfiguration accepts ONLY
    // inDeveloperMode; the per-item enable keys were all rejected, and the card's #toggle did nothing.
    const pref = await ui.ev('new Promise(r=>{try{chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true},' +
      '()=>r({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){r({throw:String((e&&e.message)||e)})}})', 12000);
    console.log('RECOVER 1 updateProfileConfiguration({inDeveloperMode:true}) -> ' + str(pref));

    const swPath = path.join(opts.extDir, 'sw.js');
    if (!fs.existsSync(swPath)) {
      console.log('EXT ENABLE: FAIL - no ' + swPath + ', refusing to hand Extensions.loadUnpacked a directory that is not the build');
      return 2;
    }
    const loaded = await browser.send('Extensions.loadUnpacked', { path: opts.extDir }, 30000);
    console.log('RECOVER 2 Extensions.loadUnpacked(' + opts.extDir + ') -> ' + str(loaded).slice(0, 300));
    if (loaded && loaded.error) {
      console.log('EXT ENABLE: FAIL - loadUnpacked was refused: ' + str(loaded.error));
      return 1;
    }

    const deadline = Date.now() + opts.timeoutSec * 1000;
    let final = null, finalSw = null;
    const trace = [];
    while (Date.now() < deadline) {
      final = await ui.ev(INFO_EXPR(opts.acId), 9000);
      finalSw = await swTarget();
      trace.push({ s: final && final.state, sw: !!finalSw });
      if (final && /ENABLED/i.test(String(final.state)) && finalSw) break;
      await sleep(1000);
    }
    console.log('STATE AFTER: ' + str(final));
    console.log('SW TARGET AFTER: ' + (finalSw ? 'present - ' + finalSw.url : 'still ABSENT'));
    if (trace.length > 8) console.log('[info] readiness trace (first 8): ' + str(trace.slice(0, 8)));
    if (final && /ENABLED/i.test(String(final.state)) && finalSw) {
      console.log('EXT ENABLE: PASS - item ENABLED and the service worker answers as a CDP target again');
      return 0;
    }
    console.log('EXT ENABLE: FAIL - still not running after ' + opts.timeoutSec + ' s; check STATE AFTER above against Docs/GOTCHAS.md');
    return 1;
  } finally {
    if (ui && !opts.keepTab && uiTarget) { try { await browser.send('Target.closeTarget', { targetId: uiTarget }, 5000); } catch (e) {} }
    try { if (ui) ui.ws.close(); } catch (e) {}
    try { browser.ws.close(); } catch (e) {}
  }
}

main().then((code) => process.exit(code || 0))
  .catch((e) => { console.error('FATAL:', (e && e.message) || e); process.exit(1); });
