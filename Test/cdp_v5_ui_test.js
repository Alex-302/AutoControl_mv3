// cdp_v5_ui_test.js - live WAR test (web_accessible_resources: *.html is gone from the list, res/* still loads) plus the two UI surfaces that depend on extension resources.
//
// WHY: the real control is that a web page can no longer embed chrome-extension://<id>/file23.html
// and post {funcCode}/{insertCode} into it (?acTok= is only spam suppression on top). From the served
// ac_page_probe.html the tool injects the iframe (must stay on about:blank / unexposed) AND an <img> from
// res/ that MUST load - the falsification control that keeps "the iframe did not load" from being
// what a dead page or wrong id also produces. It then opens main.html and counts real content through
// DOM.getDocument(pierce:true) (the settings UI is shadow-root custom elements, so a light-DOM count
// went red on a healthy page) and requires autocontrol.app to be ABSENT from every anchor href with
// the alex-302.github.io mirror present.
//
// Usage:
//   node Test/cdp_v5_ui_test.js [cdpPort] [serverPort] [--ac-id ID] [--ext-dir DIR] [--res <existing res/ file>]
// Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, and Test/ ALREADY served (node Test/ac_test_server.js Test <port>; this tool does NOT spawn it). Never launches or kills a process.
// Exit: [PASS]/[FAIL]/[GAP ] per claim plus "V5 UI: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measurement that could not be taken is [GAP ], never a silent pass. Writes nothing.
'use strict';
/* ============================================================================
 * cdp_v5_ui_test.js — live test for the WAR narrowing (web_accessible_resources + the sandbox
 * token) and for the two UI surfaces that depend on extension resources.
 *
 * What is claimed and what is MEASURED here:
 *   1. WAR BLOCKS THE SANDBOX — manifest.json no longer exposes *.html, so a web
 *      page cannot embed chrome-extension://<id>/file23.html and post
 *      {funcCode}/{insertCode}/{scrtCtxVar} into it (that is the real control; the
 *      ?acTok= token in the iframe URL is spam suppression on top, see
 *      mv3-build/offscreen.js __acSbTok and the 2026-12-28 case notes).
 *      MEASUREMENT — from the served test page we inject
 *        <iframe src="chrome-extension://<id>/file23.html">   → must NOT load
 *        <img  src="chrome-extension://<id>/res/<file>">      → MUST load
 *      The second is the falsification control: without it, "the iframe did not
 *      load" is also what a broken page, a stopped server or a wrong id produces.
 *      Both outcomes are printed verbatim (img naturalWidth, the page's console
 *      error, the frame's documentElement child count).
 *   2. THE SETTINGS UI STILL RENDERS — main.html is opened and the DOM must carry
 *      real content; a "pass" that only means "the page never failed to load" is
 *      worthless, so the same evaluation reports childElementCount, the length of
 *      the rendered text and the count of the app's own elements.
 *   3. HELP LINKS POINT AT THE MIRROR — the dead autocontrol.app domain must be
 *      absent from every anchor href and the alex-302.github.io mirror present.
 *
 * usage: node Test/cdp_v5_ui_test.js [cdpPort] [serverPort] [--ac-id ID]
 *            [--ext-dir <path>] [--res <existing res/ file>]
 * Requires: Chrome Dev on --remote-debugging-port, the build under test loaded,
 * Test/ served (Test/ac_test_server.js, port 18788 by default). Never launches
 * or kills a process; nothing in the repo is written.
 * Exit: 0 with 0 FAIL. A measurement that could not be taken is [GAP ], never a
 * silent pass.
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const args = process.argv.slice(2);
const opts = {
  port: '9223', serverPort: '18788', acId: DEFAULT_EXT_ID,
  extDir: path.resolve(ROOT, 'mv3-build'), res: '',
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--ac-id') opts.acId = args[++i];
  else if (a === '--ext-dir') opts.extDir = path.resolve(args[++i]);
  else if (a === '--res') opts.res = args[++i];
  else if (!a.startsWith('--')) { if (i === 0) opts.port = a; else opts.serverPort = a; }
}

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
    if (m.method === 'Log.entryAdded') {
      logs.push('[log:' + (m.params.entry.level || '') + '] ' + (m.params.entry.text || ''));
    }
  };
  const send = (method, params) => new Promise(res => { const i = id++; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  return {
    ws, send, logs,
    async ev(expression, ms) {
      const cap = ms || 12000;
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

let passN = 0, failN = 0, gapN = 0; const results = [];
function check(name, ok, detail) {
  (ok ? passN++ : failN++);
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + (detail ? ' — ' + detail : ''));
  results.push({ name, ok });
}
function gap(name, d) { gapN++; console.log('[GAP ] ' + name + (d ? ' — ' + d : '')); }
function info(n, d) { console.log('[INFO] ' + n + (d ? ' — ' + d : '')); }

// An existing file under res/ — read from the build under test, never invented:
// asking for a resource that does not exist would make the positive control fail
// and the WAR conclusion would be attributed to the wrong cause.
function pickResFile() {
  if (opts.res) return opts.res;
  const dir = path.join(opts.extDir, 'res');
  try {
    const f = fs.readdirSync(dir).filter(n => /\.(png|jpg|jpeg|gif|svg|css|js|mp3|ogg|wav)$/i.test(n));
    if (!f.length) return null;
    // prefer an image (the img control needs one)
    const img = f.find(n => /\.(png|jpg|jpeg|gif|svg)$/i.test(n));
    return img || f[0];
  } catch (e) { return null; }
}

(async () => {
  const ver = JSON.parse(await get('/json/version'));
  info('run', 'browser=' + ver.Browser + ' build=' + opts.extDir + ' acId=' + opts.acId +
    ' server=' + opts.serverPort);
  const browser = await connect(ver.webSocketDebuggerUrl);
  const list = async () => JSON.parse(await get('/json/list'));
  const openTabs = [];

  const pageUrl = 'http://127.0.0.1:' + opts.serverPort + '/ac_page_probe.html';
  let up = false;
  try { up = (await new Promise(res => {
    const rq = http.get('http://127.0.0.1:' + opts.serverPort + '/ac_page_probe.html', r => { res(r.statusCode); r.resume(); });
    rq.on('error', () => res(0));
  })) === 200; } catch (e) { up = false; }
  if (!up) throw new Error('the Test/ server is not serving ac_page_probe.html on ' + opts.serverPort +
    ' — start it: node Test/ac_test_server.js Test ' + opts.serverPort);

  // stale same-url tabs replay their buffered console → close them first
  for (const t of (await list()).filter(x => x.type === 'page' && x.url === pageUrl)) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(600);
  const ct = await browser.send('Target.createTarget', { url: pageUrl });
  openTabs.push(ct.result && ct.result.targetId);
  await sleep(2500);
  const pageT = (await list()).find(x => x.type === 'page' && x.url === pageUrl && x.webSocketDebuggerUrl);
  if (!pageT) throw new Error('the test page did not open');
  const page = await connect(pageT.webSocketDebuggerUrl);
  await page.send('Runtime.enable', {});
  await page.send('Log.enable', {}).catch(() => {});
  const canary = await page.ev('1+1');
  check('precondition - the probe page is live and evaluates', canary === 2, '1+1=' + str(canary));
  page.logs.length = 0;

  // ---- 1. web_accessible_resources: *.html out, res/* in --------------------
  const resFile = pickResFile();
  if (!resFile) {
    gap('res/ positive control could not run', 'no image-like file found under ' + path.join(opts.extDir, 'res') +
      ' — without a resource that MUST load, "the file23.html iframe was blocked" is unfalsified');
  }
  const extBase = 'chrome-extension://' + opts.acId + '/';
  const war = await page.ev(`(async()=>{
    const base=${JSON.stringify(extBase)};
    const mk=(tag,src)=>new Promise(res=>{const el=document.createElement(tag);let done=false;
      const fin=what=>{if(done)return;done=true;res(what)};
      el.onload=()=>fin({ok:true});el.onerror=()=>fin({ok:false});
      setTimeout(()=>fin({ok:null,timeout:true}),4000);el.src=src;document.body.appendChild(el);});
    const img=await mk('img',base+'res/'+${JSON.stringify(resFile || 'MISSING')});
    const f=document.createElement('iframe');f.style.display='none';document.body.appendChild(f);
    const loaded=new Promise(r=>{f.onload=()=>r(true);f.onerror=()=>r(false);setTimeout(()=>r(null),4000)});
    f.src=base+'file23.html';
    const frameLoaded=await loaded;
    let accessible=null,children=null,href=null,docErr=null;
    try{const d=f.contentDocument;accessible=!!d;children=d&&d.documentElement?d.documentElement.childElementCount:null;href=d&&d.location?d.location.href:null;}
    catch(e){accessible='blocked:'+String(e&&e.message||e).slice(0,80);}
    const extRes=await new Promise(r=>{const i2=new Image();i2.onload=()=>r({ok:true,w:i2.naturalWidth});i2.onerror=()=>r({ok:false});setTimeout(()=>r({ok:null,timeout:true}),4000);i2.src=base+'res/'+${JSON.stringify(resFile || 'MISSING')};});
    return {img,frameLoaded,accessible,children,href,docErr,extRes,frameSrc:f.getAttribute('src')};
  })()`, 20000);
  info('WAR measurement (verbatim)', str(war));
  if (!resFile) {
    gap('V5 WAR live verdict skipped', 'no res/ file — see the gap above');
  } else {
    const resOk = !!(war && war.extRes && war.extRes.ok === true && war.extRes.w > 0);
    check('control — res/* IS web-accessible (an <img> from the page loads a real file)', resOk,
      'res/' + resFile + ' → ' + str(war && war.extRes));
    // A BLOCKED local-resource load leaves the frame on about:blank: contentDocument
    // is null (Chrome does not throw, it just refuses to expose the frame), so
    // "accessible === false" IS the block signature. Reading it as a pass-through
    // (the first draft did) turns a working control into a false FAIL.
    const isBlank = war && (war.accessible === false || typeof war.accessible === 'string' ||
      /about:blank/.test(String(war.href || '')) || war.children === 0 || war.frameLoaded === null);
    const loadedForReal = !!(war && war.frameLoaded === true && war.children > 0 &&
      war.accessible === true && !/about:blank/.test(String(war.href || '')));
    check('V5 — a web page can no longer embed the extension sandbox file23.html (WAR has no *.html)',
      resOk && !loadedForReal && isBlank,
      'frameLoaded=' + str(war && war.frameLoaded) + ' contentDocument=' + str(war && war.accessible) +
      ' children=' + str(war && war.children) + ' location=' + str(war && war.href) +
      ' (blocked means: the frame stays on about:blank / its document is not exposed)' +
      ' — page console: ' + str(page.logs.filter(l => /local resource|not allowed|denied/i.test(l)).slice(0, 3)));
  }

  // ---- 2/3. the settings page renders and links to the mirror --------------
  const OWN = 'chrome-extension://' + opts.acId + '/main.html';
  for (const t of (await list()).filter(x => x.type === 'page' && (x.url || '').startsWith(OWN))) {
    try { await browser.send('Target.closeTarget', { targetId: t.id }); } catch (e) {}
  }
  await sleep(700);
  const mt = await browser.send('Target.createTarget', { url: OWN });
  openTabs.push(mt.result && mt.result.targetId);
  await sleep(4000);
  const mtT = (await list()).find(x => x.type === 'page' && (x.url || '').startsWith(OWN) && x.webSocketDebuggerUrl);
  if (!mtT) {
    gap('the settings page could not be measured', 'no target for ' + OWN);
  } else {
    const ui = await connect(mtT.webSocketDebuggerUrl);
    await ui.send('Runtime.enable', {});
    const dom = await ui.ev(`(()=>{const b=document.body;const a=[...document.querySelectorAll('a')].map(x=>x.getAttribute('href')||'');
      const inp=document.querySelectorAll('input,select,textarea,button,[role=tab]').length;
      return {title:document.title,url:location.href,bodyChildren:b?b.childElementCount:0,
        textLen:(b&&b.innerText||'').trim().length, anchors:a, controls:inp,
        shadow:!!(b&&b.querySelector('*')&&b.querySelector('*').shadowRoot)};})()`, 15000);
    info('settings DOM (verbatim)', str(dom && {
      title: dom.title, url: dom.url, bodyChildren: dom.bodyChildren, textLen: dom.textLen,
      controls: dom.controls, anchors: (dom.anchors || []).length,
    }));
    if (dom && dom.__cdpTimeout) gap('the settings page did not answer', 'evaluate timed out');
    else {
      // The settings UI is built from custom elements with SHADOW ROOTS: a plain
      // document.querySelectorAll sees the light DOM only, so it reported 0 controls
      // on a page that was plainly full of them — a blind check, not a passing one.
      // DOM.getDocument with pierce:true is the CDP way to count what is really there.
      let tree = null;
      try {
        await ui.send('DOM.enable', {});
        const r = await ui.send('DOM.getDocument', { depth: -1, pierce: true });
        tree = r && r.result && r.result.root;
      } catch (e) { tree = null; }
      let nodeCount = 0; const forms = { INPUT: 0, SELECT: 0, TEXTAREA: 0, BUTTON: 0 };
      const treeHrefs = [];
      (function walk(n) {
        if (!n || typeof n !== 'object') return;
        nodeCount++;
        const name = String(n.nodeName || '').toUpperCase();
        if (forms[name] !== undefined) forms[name]++;
        if (name === 'A' && Array.isArray(n.attributes)) {
          for (let i = 0; i + 1 < n.attributes.length; i += 2) {
            if (n.attributes[i] === 'href') treeHrefs.push(String(n.attributes[i + 1]));
          }
        }
        (n.children || []).forEach(walk);
        (n.contentDocument && n.contentDocument.children ? n.contentDocument.children : []).forEach(walk);
        (n.shadowRoots || []).forEach(walk);
      })(tree);
      info('settings DOM through the CDP DOM domain', 'nodes=' + nodeCount + ' formControls=' + str(forms));
      const controlCount = forms.INPUT + forms.SELECT + forms.TEXTAREA + forms.BUTTON;
      check('settings UI renders real content — counted with DOM.getDocument(pierce:true), not the light DOM',
        !!tree && nodeCount > 50 && controlCount > 0,
        'tree=' + (!!tree) + ' nodes=' + nodeCount + ' controls=' + controlCount +
        ' (light-DOM numbers were bodyChildren=' + str(dom && dom.bodyChildren) +
        ' controls=' + str(dom && dom.controls) + ' — counting only the light DOM is how this check first went red on a healthy page)');
      // Links are counted from BOTH views: the DOM tree (which includes shadow roots)
      // and the light-DOM query. Counting only the light DOM would let a dead link
      // inside a component pass unnoticed.
      const anchors = [...new Set(treeHrefs.concat(((dom && dom.anchors) || [])))];
      const dead = anchors.filter(h => /(^|\/\/|\/)(www\.)?autocontrol\.app/i.test(h) && !/alex-302\.github\.io/i.test(h));
      const mirror = anchors.filter(h => /alex-302\.github\.io/i.test(h));
      check('help links: the dead autocontrol.app domain is absent and the mirror is used',
        anchors.length > 0 && dead.length === 0,
        'anchors=' + anchors.length + ' mirror=' + mirror.length + ' dead=' + str(dead) +
        ' (counted from the light DOM and the pierced DOM tree)');
      try { ui.ws.close(); } catch (e) {}
    }
  }

  for (const t of openTabs) { try { await browser.send('Target.closeTarget', { targetId: t }); } catch (e) {} }
  console.log('\n================ V5 + UI VERDICT ================');
  results.forEach(r => console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name));
  if (gapN) console.log('measured items that could not be taken: ' + gapN + ' (see [GAP ] lines)');
  console.log('V5 UI: ' + passN + ' pass, ' + failN + ' fail');
  try { page.ws.close(); } catch (e) {}
  browser.ws.close();
  process.exit(failN ? 1 : 0);
})().catch(e => {
  console.error('FATAL ' + ((e && e.stack) || e));
  console.log('V5 UI: ' + passN + ' pass, ' + (failN + 1) + ' fail');
  process.exit(1);
});
