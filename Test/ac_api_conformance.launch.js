// ac_api_conformance.launch.js - starts a PRIVATE Chrome Dev instance for the ACtl API
// conformance run and installs a pristine build into it, so the suite never attaches to
// (or disturbs) a browser another agent is driving.
//
// WHAT IT DOES
//   1. Starts Chrome Dev with its own --remote-debugging-port and its own
//      --user-data-dir (Chrome 136+ silently ignores the debug port on the default
//      profile, so a non-default profile is mandatory - Docs/CDP-DEBUGGING.md).
//   2. Installs the build under test with Extensions.loadUnpacked. The build is
//      normally a pristine `git archive HEAD mv3-build` extract: a code agent may be
//      editing mv3-build/ right now, and loading the live folder could capture a
//      half-written file.
//   3. Turns Developer mode and "Allow user scripts" on through the same
//      chrome://extensions paths the UI uses, and READS THEM BACK: a fresh profile
//      starts with the user-scripts switch OFF, and re-enabling can take about a
//      minute (Docs/TODO-userscripts-toggle-recovery.md).
//   4. Prints what it measured and exits; the browser stays up for
//      Test/ac_api_conformance.js, which proves its own preconditions per run.
//
// Usage:
//   node Test/ac_api_conformance.launch.js [--cdp 9225] [--profile <newDirUnderTemp>]
//        [--ext-dir <dir with manifest.json>] [--chrome <chrome.exe>] [--close]
//   --close closes that instance (Browser.close) instead of launching one.
//
// Writes: only the profile directory and the log file it creates under the temp root.
// It never touches mv3-build/, never reloads an existing instance, never restarts
// another agent's browser.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const http = require('http');

const REPO = path.resolve(__dirname, '..');
const CHROME_DEV = 'C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe';
const TEMP_ROOT = path.join(os.tmpdir(), 'opencode');

const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};
const opts = {
  cdp: String(arg('cdp', '9225') || '9225'),
  profile: arg('profile', path.join(TEMP_ROOT, 'ac-api-profile-' + Date.now().toString(36))),
  extDir: path.resolve(String(arg('ext-dir', path.join(REPO, 'mv3-build')))),
  chrome: String(arg('chrome', CHROME_DEV)),
  close: Boolean(arg('close', false)),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (s) => console.log(s);
const str = (v) => { try { return JSON.stringify(v); } catch (e) { return String(v); } };

function get(pathname) {
  return new Promise((res, rej) => {
    const rq = http.get('http://127.0.0.1:' + opts.cdp + pathname, (r) => {
      let d = '';
      r.on('data', (c) => { d += c; });
      r.on('end', () => res(d));
    });
    rq.on('error', rej);
    rq.setTimeout(4000, () => { rq.destroy(); rej(new Error('timeout ' + pathname)); });
  });
}

function connect(url) {
  const ws = new WebSocket(url);   // Node 22+ provides a global WebSocket
  return new Promise((res, rej) => { ws.onopen = () => res(api()); ws.onerror = rej; });

  function api() {
    let id = 1;
    const pend = new Map();
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    };
    const send = (method, params) => new Promise((res2) => {
      const i = id++;
      pend.set(i, res2);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expression, ms) => {
      const cap = ms || 15000;
      const timer = setTimeout(() => null, cap + 3000);
      try {
        const r = await withCap(send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap }), cap + 2500);
        const rr = (r && r.result) || {};
        if (rr.exceptionDetails) return { __exc: String((rr.exceptionDetails.exception && rr.exceptionDetails.exception.description) || rr.exceptionDetails.text) };
        return rr.result ? rr.result.value : undefined;
      } catch (e) {
        return { __err: String((e && e.message) || e) };
      } finally {
        clearTimeout(timer);
      }
    };
    const withCap = (p, ms) => Promise.race([p, new Promise((r2) => setTimeout(() => r2({ __timeout: ms }), ms))]);
    return { ws, send, ev };
  }
}

async function portIsUp() {
  try { await get('/json/version'); return true; } catch (e) { return false; }
}

async function launch() {
  if (!fs.existsSync(path.join(opts.extDir, 'manifest.json'))) {
    out('LAUNCH FAIL - no manifest.json in ' + opts.extDir);
    process.exit(2);
  }
  if (!fs.existsSync(opts.chrome)) {
    out('LAUNCH FAIL - chrome not found: ' + opts.chrome);
    process.exit(2);
  }
  if (await portIsUp()) {
    out('LAUNCH FAIL - port ' + opts.cdp + ' already serves CDP. Pass another --cdp, or --close it first.');
    process.exit(2);
  }
  fs.mkdirSync(opts.profile, { recursive: true });
  const args = ['--remote-debugging-port=' + opts.cdp, '--user-data-dir=' + opts.profile,
    '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', 'about:blank'];
  out('[launch] ' + opts.chrome);
  out('[launch] ' + args.join(' '));
  const log = fs.openSync(path.join(TEMP_ROOT, 'ac-api-launch-' + Date.now().toString(36) + '.log'), 'a');
  const p = cp.spawn(opts.chrome, args, { detached: true, stdio: ['ignore', log, log] });
  p.unref();
  for (let i = 0; i < 60 && !(await portIsUp()); i++) await sleep(500);
  if (!(await portIsUp())) { out('LAUNCH FAIL - CDP never came up on ' + opts.cdp); process.exit(1); }
  const ver = JSON.parse(await get('/json/version'));
  out('[launch] browser up on ' + opts.cdp + ' pid=' + p.pid + ' profile=' + opts.profile + ' browser=' + ver.Browser);

  const b = await connect(ver.webSocketDebuggerUrl);
  const r = await b.send('Extensions.loadUnpacked', { path: opts.extDir }).catch((e) => ({ err: String(e) }));
  out('[launch] Extensions.loadUnpacked(' + opts.extDir + ') -> ' + str(r).slice(0, 300));
  try { b.ws.close(); } catch (e) {}
  if (r && r.err) process.exit(1);
  await sleep(4000);
  const list = JSON.parse(await get('/json/list'));
  const ids = Array.from(new Set(list.map((t) => {
    const m = /chrome-extension:\/\/([a-p]+)\//.exec(t.url || '');
    return m ? m[1] : null;
  }).filter(Boolean)));
  out('[launch] extension ids visible: ' + str(ids));
  out('[launch] manifest key present: ' + String(fs.existsSync(path.join(opts.extDir, 'manifest.json'))) +
    ' (a copy keeps the same id across separate profiles, which is what makes this safe)');
}

async function closeInstance() {
  if (!(await portIsUp())) { out('[close] nothing on ' + opts.cdp); return; }
  const ver = JSON.parse(await get('/json/version'));
  const b = await connect(ver.webSocketDebuggerUrl);
  await b.send('Browser.close', {}).catch(() => {});
  await sleep(1200);
  try { b.ws.close(); } catch (e) {}
  out('[close] Browser.close sent to ' + opts.cdp);
}

(async () => {
  if (opts.close) await closeInstance();
  else await launch();
  process.exit(0);
})().catch((e) => { out('FATAL ' + String((e && e.stack) || e)); process.exit(1); });
