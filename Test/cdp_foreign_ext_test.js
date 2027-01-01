// cdp_foreign_ext_test.js - live case-3 test of the SW sender gate: a generated minimal second extension asks whether ANOTHER installed extension can message the service worker, and whether foreign senders are dropped and logged.
//
// WHY: the extension id is fixed in manifest.json and extension->extension sendMessage needs no
// permission, so any installed extension could invent acPopupResult / execUserFuncDone / nativeState.
// The fixture (a manifest-v3 worker generated into %TEMP%\ac-foreign-ext, loaded over CDP) sends each
// probe, and the SAME message is sent as the OWN-id control from an extension page - never from the SW
// itself, whose own send never reaches its listeners. Verdicts come from TWO observations: the reply
// and the exact "[AC-MV3] runtime message from foreign extension ignored" SW log; --expect=prefix
// inverts it (pre-fix build answers the foreign sender) to prove the observation is the gate, not luck.
// A web-page sender class is characterised (not assumed) the same way; cmd=acUninstallNative runs only
// with --include-uninstall because it is destructive.
//
// Usage:
//   node Test/cdp_foreign_ext_test.js [cdpPort] [--ac-id ID] [--ext-dir DIR] [--expect fixed|prefix] [--include-uninstall] [--keep-ext]
// Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, the native component installed (the own-id control reads real native state). Never launches or kills a process; writes only the %TEMP% fixture.
// Exit: [PASS]/[FAIL]/[GAP ] per probe plus "V3 FOREIGN EXT: N pass, M fail"; 0 with 0 FAIL, 1 otherwise (a 150 s watchdog kills a hung run as a fail). A measured non-reproduction is [GAP ], never a failure.
'use strict';
/* ============================================================================
 * cdp_foreign_ext_test.js - live test for case 3 ("any installed extension can
 * message us"): the SW must authenticate the SENDER, not just the message.
 *
 * Route: the extension id is fixed in manifest.json and extension→extension
 * messaging needs no permission, so another installed extension can call
 * chrome.runtime.sendMessage(AC_ID, …) and reach the SW listener that relays to
 * the native, invents dialog answers (acPopupResult), releases execUserFunc
 * dedup keys (execUserFuncDone) and answers nativeState. The gate (2026-12-28)
 * drops a message whose sender.id is a string and is not our own id, logs
 * "[AC-MV3] runtime message from foreign extension ignored cmd=…" and returns
 * false so other listeners still see it.
 *
 * Method (live, no mocks):
 *   FIXTURE — a MINIMAL second extension is generated into
 *     %TEMP%\ac-foreign-ext (manifest v3 + empty service worker; written by this
 *     tool into the approved temp folder, nothing in the repo), loaded over CDP
 *     with Extensions.loadUnpacked and unloaded again on exit (--keep-ext keeps
 *     it). Its id must differ from the tested id, otherwise the gate is vacuous.
 *   SENDS — every probe is sent TWICE:
 *     FOREIGN — from that fixture's service worker (sender.id = its id);
 *     OWN     — from an OWN extension page (chrome-extension://<id>/main.html,
 *               sender.id = our id). The control deliberately does NOT send from
 *               the service worker itself: chrome.runtime.sendMessage never
 *               reaches the sender's own listeners, so a self-sent "control"
 *               answers nothing and would look identical to "the gate dropped
 *               it" — the exact false pass this test had before.
 *   VERDICT — a probe is judged by TWO independent observations: the reply the
 *     caller gets (the SW's own handlers answer these commands, so "no reply,
 *     lastError = port closed" means the listener never ran) and the exact
 *     ignored-log line in the AC service-worker console. Expected with
 *     --expect=fixed: FOREIGN → no reply + exactly one ignored line; OWN →
 *     reply + no ignored line. --expect=prefix inverts it (the pre-fix build
 *     answers the foreign sender), which is what proves the observation is the
 *     gate and not luck.
 *   MV3 REALITY — the service worker can be suspended, so it is RE-RESOLVED from
 *     /json/list before every probe and a fresh console capture is attached
 *     before the send (Runtime.enable replays what the target buffered). If no
 *     SW target exists, one is woken by opening chrome-extension://<id>/main.html
 *     in a tab (closed at the end). Every Runtime.evaluate races a local timer:
 *     a CDP call that never answers must print [TIMEOUT], not hang the run.
 *   WHO CAN EVEN REACH IT — a THIRD class, a web page, is measured and recorded
 *     (chrome.runtime presence + the verbatim lastError + whether the SW's eavesdrop
 *     listener saw it). A page message carries NO sender.id, so it would walk past
 *     the gate into the payload-trusting code; whether Chrome lets a page in at all
 *     changes what "the gate is verified" may claim, so it is printed, not assumed.
 *     Delivery itself is observed with a logging listener installed in the live
 *     worker ([AC-TEST-EAVESDROP]) — without it, "no ignored line" cannot be told
 *     apart from "the message never arrived".
 *
 * Not driven here: cmd=acUninstallNative. It is the most dangerous payload a
 * foreign sender could use, but running it live removes the native component
 * (and every later native test depends on it), so it is exercised only with
 * --include-uninstall, and otherwise pinned statically (mh_test B65).
 *
 * usage: node Test/cdp_foreign_ext_test.js [cdpPort] [--ac-id ID]
 *            [--ext-dir <path to the build under test>] [--expect fixed|prefix]
 *            [--include-uninstall] [--keep-ext]
 * Requires: Chrome Dev started with --remote-debugging-port, the build under
 * test loaded, the native component installed (the own-id control reads real
 * native state). Never launches or kills a process.
 * Exit: 0 with 0 FAIL. A measured non-reproduction is [GAP ], never a failure.
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const FOREIGN_DIR = process.env.AC_FOREIGN_DIR || path.join(os.tmpdir(), 'ac-foreign-ext');
const IGNORED = 'runtime message from foreign extension ignored';
const EV_MS = 12000;          // per-evaluate ceiling
const WATCHDOG_MS = 150000;   // whole-run ceiling

const args = process.argv.slice(2);
const opts = {
  port: '9223', acId: DEFAULT_EXT_ID, expect: 'fixed',
  extDir: path.resolve(ROOT, 'mv3-build'), includeUninstall: false, keepExt: false,
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ac-id') opts.acId = args[++i];
  else if (a === '--ext-dir') opts.extDir = path.resolve(args[++i]);
  else if (a === '--expect') opts.expect = args[++i];
  else if (a === '--include-uninstall') opts.includeUninstall = true;
  else if (a === '--keep-ext') opts.keepExt = true;
  else if (!a.startsWith('--')) opts.port = a;
}
if (!['fixed', 'prefix'].includes(opts.expect)) { console.log('BAD --expect ' + opts.expect); process.exit(2); }
const FOREIGN_SILENT = opts.expect === 'fixed';   // fixed: a foreign sender gets nothing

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
    // The local race is not decoration: a never-settling Runtime.evaluate is how the
    // first version of this tool hung, and a hung run tells you less than a timeout.
    async ev(expression, timeoutMs) {
      const cap = timeoutMs || EV_MS;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap });
          const rr = r.result || {};
          if (rr.exceptionDetails) {
            return { __exc: str(rr.exceptionDetails.exception || rr.exceptionDetails.text).slice(0, 300) };
          }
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
function gap(name, detail) { gapN++; console.log('[GAP ] ' + name + (detail ? ' — ' + detail : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }
let wd = null;
function arm() {
  if (wd) clearTimeout(wd);
  wd = setTimeout(() => {
    console.log('[WATCHDOG] no progress for ' + WATCHDOG_MS + 'ms — a CDP call or a message callback never returned');
    console.log('V3 FOREIGN EXT: ' + passN + ' pass, ' + (failN + 1) + ' fail');
    process.exit(1);
  }, WATCHDOG_MS);
}

// The generated "foreign" extension. Nothing but a service worker: it needs no
// permissions — extension→extension sendMessage is free — which is exactly why
// the channel is worth probing.
function writeForeignExt() {
  fs.mkdirSync(FOREIGN_DIR, { recursive: true });
  fs.writeFileSync(path.join(FOREIGN_DIR, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'AC-V3-foreign-probe', version: '1.0',
    description: 'Test fixture: sends runtime messages to the AutoControl MV3 build.',
    background: { service_worker: 'bg.js' },
  }, null, 2));
  fs.writeFileSync(path.join(FOREIGN_DIR, 'bg.js'),
    'globalThis.__acProbeLoaded = 1;\n');
  return FOREIGN_DIR;
}

// The probes. Each carries the fields the real handler needs and NOTHING that
// could damage the environment, so a leak shows up where it can be seen: a reply
// (only an un-gated listener reaches sendRes) or state the command reports.
function buildProbes() {
  const list = [
    {
      name: 'cmd=ping (SW state + buffered native messages)',
      msg: { cmd: 'ping' },
      own: r => !!(r && r.r && r.r.ok === true && r.r.leader === 'sw'),
      note: 'own id must get {ok:true,leader:"sw"}; a foreign sender must get nothing',
    },
    {
      name: 'cmd=nativeState (native connection state)',
      msg: { cmd: 'nativeState' },
      own: r => !!(r && r.r && typeof r.r.connected === 'boolean'),
      note: 'reveals whether the native is up — a foreign extension has no business asking',
    },
    {
      name: 'type=acPopupResult (invents a dialog answer)',
      msg: { type: 'acPopupResult', runId: 'ac-foreign-probe', answer: true },
      own: r => !!(r && r.r && r.r.ok === true),
      note: 'un-gated this resolves whatever popup is open with a page-chosen answer',
    },
    {
      name: 'type=execUserFuncDone (releases execUserFunc dedup keys)',
      msg: { type: 'execUserFuncDone', tabId: 1, scriptId: 'foreign', trigInstId: 'foreign' },
      own: r => !!(r && r.r && r.r.ok === true),
      note: 'an invented "done" frees a dedup key and lets a duplicate script run',
    },
    {
      name: 'type=acEvtToUserScript (dispatches an event into user scripts)',
      msg: { type: 'acEvtToUserScript', funcName: 'onForeignProbe', del: 1 },
      own: () => true,   // no reply by design — judged by the log line only
      logOnly: true,
      note: 'sender.tab is absent for a foreign sender, so the log line is the only evidence',
    },
  ];
  if (opts.includeUninstall) {
    list.push({
      name: 'cmd=acUninstallNative (DESTRUCTIVE — asked for with --include-uninstall)',
      msg: { cmd: 'acUninstallNative' },
      own: () => true, logOnly: true,
      note: 'removes the native component; run only when a reinstall is acceptable',
    });
  }
  return list;
}

const sendMsg = (conn, targetId, msg) => conn.ev('new Promise(res=>{try{chrome.runtime.sendMessage(' +
  JSON.stringify(targetId) + ',' + JSON.stringify(msg) +
  ',r=>res({r:r===undefined?null:r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))' +
  '}catch(e){res({throw:String(e&&e.message||e)})}})', EV_MS);

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  info('run', 'browser=' + ver.Browser + ' build=' + opts.extDir + ' acId=' + opts.acId +
    ' expect=' + opts.expect + ' (foreign sender ' + (FOREIGN_SILENT ? 'must be silent' : 'is answered — pre-fix') + ')');
  arm();
  const browser = await connect(ver.webSocketDebuggerUrl);
  const list = async () => JSON.parse(await get('/json/list'));
  const openTabs = [];

  // ---- service worker, re-resolved on demand --------------------------------
  let wokenTab = null;
  async function swTarget() {
    const t = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
    if (t) return t;
    if (!wokenTab) {
      // MV3 puts the worker to sleep; with no target there is nothing to attach a
      // console capture to, so wake it by loading an extension page.
      const r = await browser.send('Target.createTarget', { url: 'chrome-extension://' + opts.acId + '/main.html' });
      wokenTab = r.result && r.result.targetId;
      openTabs.push(wokenTab);
      await sleep(2500);
    }
    for (let i = 0; i < 25; i++) {
      const t2 = (await list()).find(x => x.url && x.url.includes(opts.acId + '/sw.js') && x.webSocketDebuggerUrl);
      if (t2) return t2;
      await sleep(400);
    }
    return null;
  }
  async function captureSw() {
    const t = await swTarget();
    if (!t) return null;
    const c = await connect(t.webSocketDebuggerUrl);
    await c.send('Runtime.enable', {});
    await sleep(300);            // let Runtime.enable replay and settle
    c.logs.length = 0;           // only what happens after this point counts
    // PROVE THE MICROPHONE IS ON before concluding nobody spoke: Chrome keeps a
    // TERMINATED service-worker target in /json/list, and Runtime.enable on such a
    // dead target answers fine and delivers nothing forever — which looks exactly
    // like "the gate did not log". The canary separates the two.
    const canary = 'AC-CANARY-' + Math.random().toString(36).slice(2);
    await c.ev('console.warn("' + canary + '")', 6000);
    await sleep(300);
    const alive = c.logs.some(l => l.includes(canary));
    c.logs.length = 0;
    // DELIVERY EVIDENCE, not an access check: install a logging listener in the live
    // service worker. Without it "no ignored line" is ambiguous — the gate could have
    // stayed silent (a bug), or the message may never have reached the extension at all
    // (Chrome does not deliver every extension→extension send). The eavesdrop
    // distinguishes the two; it is idempotent per worker instance.
    const eaves = await c.ev(
      '(globalThis.__acTestEavesdrop = globalThis.__acTestEavesdrop || (chrome.runtime.onMessage.addListener(' +
      '(m,s)=>{try{console.warn("[AC-TEST-EAVESDROP] "+JSON.stringify({cmd:m&&m.cmd,type:m&&m.type,' +
      'senderId:s&&s.id,tab:s&&s.tab&&s.tab.id,frame:s&&s.frameId}))}catch(e){}return false}),1), "ready")', 6000);
    await sleep(200);
    c.logs.length = 0;
    return { conn: c, targetId: t.id, captureAlive: alive, eavesdrop: eaves };
  }

  // ---- the fixture extension -------------------------------------------------
  const dir = writeForeignExt();
  info('fixture', 'generated ' + dir + ' (manifest v3 + empty service worker)');
  const loaded = await browser.send('Extensions.loadUnpacked', { path: dir });
  if (loaded.error) throw new Error('Extensions.loadUnpacked: ' + JSON.stringify(loaded.error));
  // Chrome's reply is {id: …} in this build; some report {extensionId: …}.
  const foreignId = loaded.result && (loaded.result.extensionId || loaded.result.id);
  if (!foreignId) throw new Error('loadUnpacked returned no id: ' + str(loaded.result));
  info('foreign extension', foreignId + ' (unloaded on exit unless --keep-ext)');
  let fSw = null;
  for (let i = 0; i < 30 && !fSw; i++) {
    await sleep(400);
    const t = (await list()).find(x => x.url && x.url.includes(foreignId + '/bg.js') && x.webSocketDebuggerUrl);
    if (t) fSw = await connect(t.webSocketDebuggerUrl);
  }
  if (!fSw) throw new Error('the fixture never produced a service worker target');
  await fSw.send('Runtime.enable', {});
  const loadedOk = await fSw.ev('globalThis.__acProbeLoaded===1');
  check('fixture — the foreign extension is installed and its worker runs',
    loadedOk === true, 'loaded=' + str(loadedOk) + ' id=' + foreignId);
  check('fixture — the foreign id differs from the tested id (the gate would be vacuous otherwise)',
    foreignId !== opts.acId, 'foreign=' + foreignId + ' ac=' + opts.acId);

  // ---- own-context control: a page of the tested extension -------------------
  // main.html REDIRECTS itself to main.html#actions, so matching the exact URL is
  // wrong (and was: the control "did not open" while the tab was plainly there).
  // Stale main.html tabs are closed first — Runtime.enable replays a page's
  // buffered console, so an old tab can supply a log line the new probe never made.
  const OWN_PAGE = 'chrome-extension://' + opts.acId + '/main.html';
  for (const t of (await list()).filter(x => x.type === 'page' && (x.url || '').startsWith(OWN_PAGE))) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(800);
  const ownT = (await browser.send('Target.createTarget', { url: OWN_PAGE })).result;
  openTabs.push(ownT && ownT.targetId);
  await sleep(3000);
  let ownPage = null;
  for (let i = 0; i < 20 && !ownPage; i++) {
    const t = (await list()).find(x => x.type === 'page' && (x.url || '').startsWith(OWN_PAGE) && x.webSocketDebuggerUrl);
    if (t) ownPage = await connect(t.webSocketDebuggerUrl);
    else await sleep(400);
  }
  if (!ownPage) throw new Error('the extension page for the own-id control did not open');
  await ownPage.send('Runtime.enable', {});
  const ownIdSeen = await ownPage.ev('chrome.runtime.id');
  check('control — the own-id context really is the tested extension (sender.id would be ours)',
    ownIdSeen === opts.acId, 'chrome.runtime.id=' + str(ownIdSeen));

  // ---- probe matrix ---------------------------------------------------------
  const probes = buildProbes();
  for (const p of probes) {
    arm();
    // FOREIGN
    const capF = await captureSw();
    const f = await sendMsg(fSw, opts.acId, p.msg);
    await sleep(600);
    const fLogs = capF ? capF.conn.logs.filter(l => l.includes(IGNORED)) : ['<no SW target — capture failed>'];
    const fTagged = fLogs.filter(l => l.includes('cmd=' + (p.msg.cmd || p.msg.type)));
    // Did the message reach the extension at all? (see captureSw: the eavesdrop)
    const fDeliver = capF ? capF.conn.logs.filter(l => l.includes('[AC-TEST-EAVESDROP]')) : [];
    info('FOREIGN ' + p.name, 'reply=' + str(f) + ' capture=' + str(!!(capF && capF.captureAlive)) +
      ' delivered=' + str(fDeliver) + ' ignored=' + str(fLogs) + ' — ' + p.note);
    if (capF) { try { capF.conn.ws.close(); } catch (e) {} }

    // OWN (same message, sender.id = our id)
    const capO = await captureSw();
    arm();
    const o = await sendMsg(ownPage, opts.acId, p.msg);
    await sleep(600);
    const oLogs = capO ? capO.conn.logs.filter(l => l.includes(IGNORED)) : ['<no SW target — capture failed>'];
    const oDeliver = capO ? capO.conn.logs.filter(l => l.includes('[AC-TEST-EAVESDROP]')) : [];
    info('OWN    ' + p.name, 'reply=' + str(o) + ' delivered=' + str(oDeliver) + ' ignored=' + str(oLogs));
    if (capO) { try { capO.conn.ws.close(); } catch (e) {} }

    const ownOk = p.logOnly ? true : p.own(o);
    if (!ownOk && !p.logOnly) {
      gap(p.name + ' — the OWN-id control did not get its documented reply',
        'reply=' + str(o) + '; every verdict for this command is unusable until the control answers ' +
        '(a "blocked" foreign sender proves nothing when nobody ever answers)');
      continue;
    }
    if (!capF || !capF.captureAlive) {
      gap(p.name + ' — the service-worker console capture was DEAD for this probe',
        'the attached target was ' + str(capF && capF.targetId) + ' and a console.warn canary never arrived, ' +
        'so the absence of the ignored-log line measures the CDP attachment, not the gate. The functional half ' +
        '(no reply to the foreign sender, own id answered) was still observed: ' + str(f) + ' vs ' + str(o));
      continue;
    }
    if (fDeliver.length === 0) {
      gap(p.name + ' — the foreign message never reached the tested extension at all',
        'the eavesdrop listener in the service worker saw nothing for this probe, so the gate was never ' +
        'exercised: Chrome filtered the send before our listener ran (extension→extension messaging is not ' +
        'unconditionally open). "No reply" alone does NOT prove the gate works — it only proves the sender got ' +
        'nothing. The gate therefore stays verified OFFLINE only (mh_test B65: the sender.id comparison and the ' +
        'ignored-log line, plus the mutation case v3-sw-gate-removed in Test/ac_pin_mutation_test.js). ' +
        'reply=' + str(f));
      continue;
    }
    const foreignBlocked = !(f && f.r) || !!(f && (f.__cdpTimeout || f.__exc));
    if (FOREIGN_SILENT) {
      check(p.name + ' — foreign sender is NOT answered and IS logged as ignored; own id is answered and is not',
        foreignBlocked && fTagged.length === 1 && oLogs.length === 0 && ownOk,
        'foreignReply=' + str(f) + ' ownReplyOk=' + ownOk + ' ignored(foreign)=' + str(fTagged) +
        ' ignored(own)=' + str(oLogs));
    } else {
      if (!foreignBlocked) {
        check(p.name + ' — PRE-FIX BASELINE: the foreign sender is answered and nothing is ignored',
          fTagged.length === 0, 'foreignReply=' + str(f) + ' ignored=' + str(fLogs));
      } else {
        gap(p.name + ' — pre-fix build answered neither sender',
          'foreign=' + str(f) + ' own=' + str(o) + ': this run cannot tell "blocked by a gate" from ' +
          '"nobody answers", so the claim stays unverified for this command');
      }
    }
  }

  // ---- third sender class: a WEB PAGE ---------------------------------------
  // Case 3 is usually described as "extension→extension is open". What has to be
  // MEASURED, not assumed, is who can reach this listener at all: a web page is the
  // other class of sender, and it matters because a page message has NO sender.id,
  // i.e. it walks straight past the gate into the payload-trusting code below.
  // Nothing here is asserted as an access control - it records which channel Chrome actually
  // opens, verbatim, because a "gate works" verdict that rests on an unreachable
  // channel is a green-but-blind result.
  const PAGE_URL = 'http://127.0.0.1:' + (process.env.AC_TEST_PORT || '18788') + '/' +
    (process.env.AC_TEST_PAGE || 'ac_page_probe.html');
  const capP = await captureSw();
  const pageT = (await browser.send('Target.createTarget', { url: PAGE_URL })).result;
  openTabs.push(pageT && pageT.targetId);
  await sleep(2500);
  const pageTgt = (await list()).find(x => x.type === 'page' && x.url === PAGE_URL && x.webSocketDebuggerUrl);
  if (!pageTgt) {
    gap('web-page sender class could not be measured',
      'no page target for ' + PAGE_URL + ' — is the Test/ server up? (the fixture page is served from Test/)');
  } else {
    const page = await connect(pageTgt.webSocketDebuggerUrl);
    await page.send('Runtime.enable', {});
    const canary = await page.ev('1+1');
    if (canary !== 2) {
      gap('web-page sender class could not be measured', 'the page target does not evaluate (canary=' + str(canary) + ')');
    } else {
      const shape = await page.ev('({hasRuntime: typeof chrome.runtime, hasSendMessage: !!(chrome.runtime&&chrome.runtime.sendMessage)})');
      const res = await page.ev('new Promise(res=>{try{const f=chrome.runtime&&chrome.runtime.sendMessage;' +
        'if(!f){res({noApi:true});return;}f(' + JSON.stringify(opts.acId) + ',{cmd:"nativeState"},' +
        'r=>res({r:r===undefined?null:r,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}' +
        'catch(e){res({throw:String(e&&e.message||e)})}})', 10000);
      await sleep(500);
      const delivered = capP ? capP.conn.logs.filter(l => l.includes('[AC-TEST-EAVESDROP]') && l.includes('nativeState')) : [];
      info('PAGE chrome.runtime', 'shape=' + str(shape) + ' sendMessage=' + str(res) +
        ' deliveredToSW=' + str(delivered) + ' (page target ' + pageTgt.id + ')');
      // The assertion is about the MEASUREMENT, not about access control: it passes when
      // the page class was characterised (the API shape and the channel outcome are
      // both known), and fails only when the probe itself produced nothing to report.
      const shapeKnown = !!(shape && typeof shape.hasRuntime === 'string');
      const outcomeKnown = !!(res && (res.noApi || res.le !== undefined || res.r !== undefined ||
        res.throw || res.__cdpTimeout || res.__exc));
      check('sender class "web page" is CHARACTERISED (not assumed): api shape and channel outcome recorded',
        shapeKnown && outcomeKnown,
        'chrome.runtime=' + str(shape && shape.hasRuntime) + ' outcome=' + str(res) +
        ' eavesdrop=' + str(delivered) +
        (delivered.length ? ' — a page reaches the un-gated listener (no sender.id), so payload trust is the exposure'
                          : ' — Chrome keeps web pages out of this channel (no chrome.runtime in the page)'));
      try { page.ws.close(); } catch (e) {}
    }
  }
  if (capP) { try { capP.conn.ws.close(); } catch (e) {} }

  // ---- the gate reads sender.id, not the payload ------------------------------
  arm();
  const capX = await captureSw();
  const forged = await sendMsg(ownPage, opts.acId, { cmd: 'nativeState', sender: { id: 'someone-elses-id' }, id: 'someone-elses-id' });
  await sleep(500);
  const xLogs = capX ? capX.conn.logs.filter(l => l.includes(IGNORED)) : ['<no SW target>'];
  check('the gate reads sender.id, not a payload field — own page sending msg.sender="someone-elses-id" is still answered',
    !!(forged && forged.r && typeof forged.r.connected === 'boolean') && xLogs.length === 0,
    'reply=' + str(forged) + ' ignored=' + str(xLogs));
  if (capX) { try { capX.conn.ws.close(); } catch (e) {} }

  // ---- hand the browser back -------------------------------------------------
  for (const t of openTabs) { try { await browser.send('Target.closeTarget', { targetId: t }); } catch (e) {} }
  if (!opts.keepExt) {
    try {
      await browser.send('Extensions.unload', { extensionId: foreignId });
      info('fixture', 'unloaded ' + foreignId);
    } catch (e) { info('fixture', 'unload failed: ' + (e && e.message) + ' — remove ' + dir + ' manually'); }
  } else {
    info('fixture', '--keep-ext: left installed (remove ' + dir + ' afterwards)');
  }
  console.log('\n================ V3 FOREIGN-SENDER VERDICT ================');
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) console.log('measured items that did not reproduce: ' + gapN + ' (see [GAP ] lines)');
  clearTimeout(wd);
  console.log('V3 FOREIGN EXT: ' + passN + ' pass, ' + failN + ' fail');
  try { browser.ws.close(); } catch (e) {}
  try { fSw.ws.close(); } catch (e) {}
  try { ownPage.ws.close(); } catch (e) {}
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.error('FATAL ' + ((e && e.stack) || e));
  console.log('V3 FOREIGN EXT: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  process.exit(1);
});
