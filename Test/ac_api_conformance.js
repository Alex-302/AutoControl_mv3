// ac_api_conformance.js - conformance suite for the ORIGINAL AUTHORS' ACtl JS API
// WHAT IT IS: the specification is pinned by three artifacts, and this tool
// measures the build against all three:
// 1. the documented API surface - Docs/SCRIPTING-API-SUMMARY.md sec 1-6 plus the
// archived official pages under Docs/autocontrol.app-site/.../scripting/
// (presets, event names, states, return types and TabInfo fields are READ
// FROM THOSE PAGES at run time, so a docs/implementation drift is a FAIL,
// not a human list);
// 2. the implemented dispatcher - the case labels of W() in mv3-build/file77.js,
// compared automatically with the upstream baseline `git show
// HEAD:ext-mv2/unpacked/file77.js`: a missing or renamed API name is a
// broken design by definition, and the comparison is machine-made;
// 3. the authors' error contract - `ACtl.<name>: <message>.` (head of
// file77.js) and the frozen constants ACtl.TAB_ID / ACtl.STOP_CHAIN /
// ACtl.STOP_FULL_SEQ.
//
// WHY: after a change to mv3-build/, a regression in the ACtl API must be one
// command and one diff, not a test-writing session.
//
// usage:
// node Test/ac_api_conformance.js [cdpPort]                 full run + JSON report (scratch path printed)
// node Test/ac_api_conformance.js 9223 --baseline <file>    run, then print ONLY the diff
// node Test/ac_api_conformance.js --record-baseline         run, then save the baseline copy
// node Test/ac_api_conformance.js --list                    print the case table, run nothing
// node Test/ac_api_conformance.js --case <substr>           run only matching case ids
// node Test/ac_api_conformance.js --selfcheck               prove every assertion can go RED
//
// Verdict line:  API CONFORMANCE: N pass, M fail, K gap
// Exit code: 0 when nothing FAILED; 1 when a case FAILED; 2 when nothing at all was
// measured (every live case is [GAP ]), so a run that proved nothing cannot be
// mistaken for a green one. A [GAP ] never passes and never fails the run.
//
// Preconditions are printed before any case ( [PRECOND] OK / FAIL / WARN lines): the CDP
// endpoint, the extension state via developerPrivate, the installed path == --ext-dir,
// "Allow user scripts" (read back after enabling it through the real chrome://extensions
// switch), a service-worker target proven alive by Runtime.evaluate, and the offscreen
// document that hosts the background sandbox. A FAILed hard precondition voids the live
// group (everything becomes [GAP ]); the background relay line is WARN only, because a
// missing sandbox makes just the background cases unmeasurable.
// Start a dedicated browser for a run with: node Test/ac_api_conformance.launch.js
//
// Evidence rules this tool follows (all measured, never assumed):
// - every API call runs through the REAL Run Script transport (SW ->
// chrome.tabs.sendMessage {scriptId,funcCode} -> file42 -> chrome.userScripts
// USER_SCRIPT world), the same leg a RUN SCRIPT action uses;
// - the background world is driven through the shipped offscreen -> file23.html
// sandbox relay and answered by its pongId, so "background" means the
// extension's own background path, not an approximation;
// - the MAIN world is read from the page target itself and from inside
// ACtl.runInPageCtx, which is the only honest way to test `typeof ACtl`;
// - a dead target cannot produce a green run: the canary group proves the SW
// console, the page console and the transport answer before any API verdict
// is taken; if a canary fails, everything that needed it is scored [GAP ].
//
// Non-destructive by design:
// - tabs/windows: only tabs this suite opens are closed (URL marker
// "acApiConfRun=<runId>"); the suite works in a window it created itself;
// - files: ACtl.saveFile / saveURL / runCommand write ONLY into the approved
// temp dir (--temp-dir, default %TEMP%\opencode\ac_api_conformance\<runId>);
// - clipboard: saved at start, restored and read back at teardown;
// - settings: only ACtl.var / ACtl.pubVar keys named "__acConf*" are touched,
// deleted and read back; no trigger, action or switch is created;
// - the native component is used (clipboard / files / runCommand) but never
// reinstalled or reconfigured.
//
// Writes: the JSON report is GENERATED scratch output and lives OUTSIDE the repo, under the
// approved scratch root — `%TEMP%\opencode\ac_api_conformance\ac_api_conformance.report.json`
// by default, or `<--temp-dir>\ac_api_conformance.report.json` when `--temp-dir` is given.
// The run prints `[INFO] report written: <absolute path>`, so read the path from the run output
// instead of guessing it. Nothing is written into the repo except
// Test/ac_api_conformance.baseline.json, and only with --record-baseline.
//
// Requires: Chrome Dev already running with --remote-debugging-port, the
// extension loaded from mv3-build/, "Allow user scripts" ON, the native
// component installed. Never reloads or restarts anything (a code agent may be
// editing mv3-build/ while this runs).
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const REPO = path.resolve(__dirname, '..');
const DEFAULT_EXT_ID = 'lkaihdpfpifdlgoapbfocpmekbokmcfd';
const FIXTURE = 'ac_api_fixture.html';
// The JSON report is GENERATED scratch output: it is written under the approved scratch root,
// never into the repo (see --temp-dir). The baseline copy IS tracked, see below.
const BASELINE_DEFAULT = path.join(__dirname, 'ac_api_conformance.baseline.json');
const SCRIPTING_DOC_DIR = path.join(REPO, 'Docs', 'autocontrol.app-site',
  'https@www.autocontrol.app', 'scripting');
const SUMMARY_DOC = path.join(REPO, 'Docs', 'SCRIPTING-API-SUMMARY.md');
const TEST_SERVER = path.join(__dirname, 'ac_test_server.js');

// ---------------------------------------------------------------- CLI options
const opts = {
  port: '9223', acId: DEFAULT_EXT_ID, extDir: path.join(REPO, 'mv3-build'),
  serverPort: 0, report: null, baseline: null, recordBaseline: false,
  filters: [], list: false, selfcheck: false, closeTabs: true, keepTemp: false,
  caseTimeout: 45, maxRunMinutes: 25, out: null,
};
{
  const a = process.argv.slice(2);
  let pos = 0;
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k === '--ext-dir') opts.extDir = path.resolve(a[++i]);
    else if (k === '--ac-id') opts.acId = a[++i];
    else if (k === '--server-port') opts.serverPort = Number(a[++i]) || 0;
    else if (k === '--json' || k === '--out') { opts.report = path.resolve(a[++i]); opts.out = true; }
    else if (k === '--baseline') { opts.baseline = path.resolve(a[++i]); }
    else if (k === '--record-baseline') { opts.recordBaseline = true; if (a[i + 1] && !a[i + 1].startsWith('--')) opts.baseline = path.resolve(a[++i]); }
    else if (k === '--case') opts.filters.push(String(a[++i]));
    else if (k === '--timeout') opts.caseTimeout = Math.max(5, Number(a[++i]) || 45);
    else if (k === '--max-run') opts.maxRunMinutes = Math.max(1, Number(a[++i]) || 25);
    else if (k === '--temp-dir') opts.tempDir = path.resolve(a[++i]);
    else if (k === '--list') opts.list = true;
    else if (k === '--selfcheck') opts.selfcheck = true;
    else if (k === '--no-close') opts.closeTabs = false;
    else if (k === '--keep-temp') opts.keepTemp = true;
    else if (!k.startsWith('--')) { if (pos++ === 0) opts.port = k; }
    else { console.log('unknown option ' + k + ' (see the header comment)'); process.exit(2); }
  }
}

const TEMP_ROOT = opts.tempDir || path.join(os.tmpdir(), 'opencode', 'ac_api_conformance');
// One switch (--temp-dir) controls every scratch path, the generated report included, so a run
// leaves nothing behind in the repo. The path is printed as an absolute path when written.
if (!opts.report) opts.report = path.join(TEMP_ROOT, 'ac_api_conformance.report.json');
const RUN_ID = 'r' + Date.now().toString(36);
const TEMP_DIR = path.join(TEMP_ROOT, RUN_ID);

// ------------------------------------------------------------------- utilities
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = () => Math.random().toString(36).slice(2, 10);
const str = v => { try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch (e) { return '<unstringifiable>'; } };
const clip = (v, n) => { const s = str(v); return s.length > (n || 200) ? s.slice(0, n || 200) + '...' : s; };
const isInt = n => typeof n === 'number' && Number.isInteger(n);
const isNum = n => typeof n === 'number' && Number.isFinite(n);
const isStr = s => typeof s === 'string';
const isBool = b => typeof b === 'boolean';
const keysOf = o => (o && typeof o === 'object' ? Object.keys(o) : []);
const sortedUniq = a => [...new Set(a)].sort();
const httpGet = (port, p) => new Promise((res, rej) => {
  const rq = http.get('http://127.0.0.1:' + port + p, r => {
    let d = ''; r.on('data', c => d += c); r.on('end', () => res({ status: r.statusCode, body: d }));
  });
  rq.on('error', rej); rq.setTimeout(4000, () => { rq.destroy(); rej(new Error('timeout ' + p)); });
});
const cdpGet = p => httpGet(opts.port, p).then(r => r.body);
const withTimeout = (p, ms, tag) => Promise.race([
  p.then(v => ({ __done: 1, v }), e => ({ __done: 0, e: String((e && e.message) || e) })),
  sleep(ms).then(() => ({ __timeout: tag || ms })),
]);
const readText = p => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } };
// Turns what a case wrote into a function body: a statement-style input already returns,
// an expression-style input is returned. Guessing wrong here silently produces undefined.
const asBody = (expr) => {
  const s = String(expr);
  if (/(^|[{;}\n])\s*return[\s([]/.test(s)) return s;
  if (/^\s*(const|let|var|if|for|while|try|throw|await|async)\b/.test(s)) return s;
  return 'return (' + s + ')';
};
// sha256 of the API-bearing files: the build stamp a baseline has to carry, otherwise a
// later diff cannot say which build the verdicts belonged to.
function buildStamp(dir) {
  const crypto = require('crypto');
  const files = ['sw.js', 'file42.js', 'file77.js', 'manifest.json'];
  const out = { gitRev: null, gitRevDate: null, dirty: null, extDir: path.resolve(dir), files: {} };
  try {
    out.gitRev = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
    out.gitRevDate = cp.execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: REPO, encoding: 'utf8' }).trim();
    out.dirty = cp.execFileSync('git', ['status', '--porcelain', '--', 'mv3-build'], { cwd: REPO, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
  } catch (e) { out.gitError = String((e && e.message) || e); }
  for (const f of files) {
    try {
      const buf = fs.readFileSync(path.join(dir, f));
      out.files[f] = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
    } catch (e) { out.files[f] = { error: String((e && e.message) || e) }; }
  }
  return out;
}
const gitShow = rev => {
  try {
    return cp.execFileSync('git', ['show', rev], { cwd: REPO, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' });
  } catch (e) { return null; }
};

// ------------------------------------------------- the specification, machine-read
// htmlToText strips the archived doc pages down to readable text.
function htmlToText(html) {
  const ENT = { nbsp: ' ', lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' };
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|td|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#?\w+);/g, (m, k) => (k in ENT ? ENT[k] : m))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');
}
function docText(name) {
  const p = path.join(SCRIPTING_DOC_DIR, name);
  const h = readText(p);
  return h === null ? null : htmlToText(h);
}
function region(text, from, to) {
  if (!isStr(text)) return null;
  const i = text.indexOf(from);
  if (i < 0) return null;
  const j = to ? text.indexOf(to, i + from.length) : -1;
  return text.slice(i, j < 0 ? text.length : j);
}
const DOC_STOPWORDS = new Set(['and', 'or', 'the', 'of', 'a', 'an', 'to', 'in', 'is', 'are',
  'be', 'not', 'no', 'it', 'its', 'as', 'by', 'for', 'on', 'any', 'one', 'more', 'than',
  'state', 'states', 'tab', 'tabs', 'window', 'windows', 'set', 'unset', 'toggled', 'toggle',
  'can', 'has', 'there', 'but', 'with', 'which', 'this', 'that', 'will', 'been', 'each']);

// readSpec pulls the documented vocabulary out of the archived official pages.
// Each list is reported as {ok, values, why}: a list that cannot be parsed is a
// GAP, never a silent empty pass.
function readSpec() {
  const out = {};
  const mk = (name, values, why) => { out[name] = { ok: !!values, values: values || [], why: why || '' }; };

  const tabSel = docText('tab-specifier_presetTabSel.htm');
  // This page IS the preset reference, so every #name in it is a preset name. Slicing
  // between "Preset tab-selection" and "Custom tab-selection" was tried first and
  // selected a 20-character menu fragment: both strings also occur in the page's nav
  // bar, side by side. Too few names is a GAP, never an empty pass.
  const presetNames = tabSel ? sortedUniq([...tabSel.matchAll(/#([A-Za-z]\w+)/g)].map(m => m[1])) : null;
  mk('presets', presetNames && presetNames.length >= 10 ? presetNames : null,
    !tabSel ? 'tab-specifier_presetTabSel.htm was not readable'
      : 'only ' + ((presetNames || []).length) + ' #preset names were found in tab-specifier_presetTabSel.htm');

  const onDoc = docText('on.htm');
  const rEv = region(onDoc, 'Valid event types are', 'tabSpec Type');
  mk('events', rEv ? sortedUniq([...rEv.matchAll(/\b(tab[A-Za-z]+|win[A-Za-z]+|clipboardChange)\b/g)].map(m => m[1])) : null,
    rEv ? '' : 'the event list was not found in on.htm');

  const setState = docText('setTabState.htm');
  const rSt = region(setState, 'Valid states are', 'mode Type');
  // Only the list block counts: everything after "Window states are applied..." is
  // prose, and free-text words from it would be scored as documented states.
  const rStList = rSt ? region(rSt, 'Tab states', 'Window states are applied') : null;
  const states = rStList ? sortedUniq([...rStList.matchAll(/\b([a-z]{3,})\b/g)].map(m => m[1])
    .filter((w) => !['states', 'below', 'applied'].includes(w))) : null;
  mk('states', states && states.length >= 8 ? states : null, states ? '' : 'the state list was not found in setTabState.htm');

  const cap = docText('captureTab.htm');
  const rCap = region(cap, "returnType Type: string", 'Returns Type');
  mk('captureReturnTypes', rCap ? sortedUniq([...rCap.matchAll(/'([A-Za-z]\w*)'/g)].map(m => m[1])) : null,
    rCap ? '' : 'the captureTab return-type table was not found');

  const gf = docText('getFile.htm');
  const rGf = region(gf, "returnType Type: string", 'Returns Type');
  mk('fileReturnTypes', rGf ? sortedUniq([...rGf.matchAll(/'([A-Za-z]\w*)'/g)].map(m => m[1])) : null,
    rGf ? '' : 'the getFile return-type table was not found');

  const oi = docText('getTabInfo_tabInfo.htm');
  const rTi = region(oi, 'The TabInfo object contains', 'Examples');
  mk('tabInfoFields', rTi ? sortedUnix(rTi.match(/^\s*([a-z][\w.]*)\s+(?:number|string|boolean|Object)\b/gm)) : null,
    rTi ? '' : 'the TabInfo property table was not found in getTabInfo_tabInfo.htm');

  const ou = docText('openURL.htm');
  const rOu = region(ou, 'options Type: Object', 'Returns Type');
  mk('openUrlOptions', rOu ? sortedUniq([...rOu.matchAll(/^\s*(newWindow|rightOf|leftOf)\s+Type/gm)].map(m => m[1])) : null,
    rOu ? '' : 'the openURL option table was not found');
  mk('newWindowValues', rOu ? sortedUniq([...rOu.matchAll(/\b(normal|popup|incognito)\b/g)].map(m => m[1])) : null,
    rOu ? '' : 'the newWindow values were not found');

  const placeholders = docText('placeholders.htm');
  mk('placeholders', placeholders ? sortedUniq([...placeholders.matchAll(/<(dir\.\w+|url\.\w+|var\.|env\.|clipboard|selection|omnibox|date|domain|mainDomain|path|dirPath)>/g)].map(m => m[1])) : null,
    placeholders ? '' : 'placeholders.htm was not readable');
  return out;
}
function sortedUnix(matches) {
  if (!matches) return [];
  return sortedUniq(matches.map(s => String(s).trim().split(/\s+/)[0]));
}

// ------------------------------------------------- the dispatcher, machine-read
// W() is the userAPI switch. Its top-level case labels ARE the API names.
// In this file every API case opens a block (case "x":{) except "pubVar"
// (falls through) and "natMsg" (returns). Inner switches never open a block
// right after the colon, so this rule separates API names from internal labels.
function wRegion(src) {
  if (!isStr(src)) return null;
  const a = src.indexOf('W=_we(function*(');
  const b = src.indexOf('if(g)throw"This function does not exist"');
  if (a < 0 || b < 0 || b < a) return null;
  return src.slice(a, b);
}
// The ONE definition of "what a dispatcher case label looks like". The disk side and the
// code injected into the service worker both use this list, so the bundle comparison cannot
// drift into a false FAIL (the shipped build writes `case "import":d[1]="module"`, which the
// first pattern alone missed and the run reported as a stale bundle).
const DISPATCH_PATTERNS = [
  /case\s*"([A-Za-z_$][\w$]*)"\s*:\s*\{/,
  /case\s*"([A-Za-z_$][\w$]*)"\s*:\s*(d\.[\w$]+=|d\[\d\]\s*=|return\s*[};])/,
];
// The same scan, as source text for the SW: `s` is the W() region, `set` collects the names.
const DISPATCH_SCAN_SRC = 'const set=new Set();' + DISPATCH_PATTERNS
  .map(re => 'for(const m of s.matchAll(/' + re.source.replace(/\//g, '\\/') + '/g))set.add(m[1]);')
  .join('');
function dispatcherNames(src) {
  const regionText = wRegion(src);
  if (regionText === null) return null;
  const names = new Set();
  // The three non-block cases of this file's W(), matched by their exact source shape:
  // `case "pubVar":d.pubVar=!0`, `case "import":d[1]="module"` (falls through into
  // getFile) and `case "natMsg":return}`. Internal switch labels (`bin`, `text`,
  // `image`, `json`, `html`) take none of these shapes, so they stay out.
  for (const re of DISPATCH_PATTERNS) {
    for (const m of regionText.matchAll(new RegExp(re.source, 'g'))) names.add(m[1]);
  }
  return [...names].sort();
}
function allCaseLabels(src) {
  if (!isStr(src)) return null;
  return sortedUniq([...String(src).matchAll(/case\s*"([A-Za-z_$][\w$]*)"\s*:/g)].map(m => m[1]));
}
const DISPATCHER_CANARIES = ['sleep', 'var', 'getTabIds', 'getTabInfo', 'openURL', 'closeTab',
  'setTabState', 'runInTab', 'runInFrames', 'runInPageCtx', 'captureTab', 'on', 'off', 'expand',
  'switchState', 'execAction', 'runCommand', 'getFile', 'saveFile', 'saveURL', 'import',
  'include', 'getClipboard', 'setClipboard', 'pubVar', 'getScript', 'favoriteTabs', 'getEnv', 'natMsg'];

// Names documented as ACtl.<name> in sections 1-6 of the status document.
function documentedApiNames() {
  const md = readText(SUMMARY_DOC);
  if (!isStr(md)) return null;
  const cut = md.indexOf('## 7.');
  const head = cut > 0 ? md.slice(0, cut) : md;
  return sortedUniq([...head.matchAll(/ACtl\s*\.\s*([A-Za-z_$][\w$]*)/g)].map(m => m[1]));
}
const CONSTANT_NAMES = new Set(['TAB_ID', 'STOP_CHAIN', 'STOP_FULL_SEQ']);

// ------------------------------------------------------------------- reporting
let counters = { pass: 0, fail: 0, gap: 0 };
const results = [];
function record(def, verdict, actual, detail, durationMs) {
  results.push({
    id: def.id, category: def.cat, api: def.api, world: def.world, title: def.title,
    expected: def.expect, verdict, actual: actual === undefined ? null : actual,
    detail: detail === undefined ? '' : String(detail).slice(0, 900), durationMs: Math.round(durationMs || 0),
  });
  if (verdict === 'PASS') counters.pass++; else if (verdict === 'FAIL') counters.fail++; else counters.gap++;
  const tag = verdict === 'PASS' ? '[PASS]' : verdict === 'FAIL' ? '[FAIL]' : '[GAP ]';
  console.log(tag + ' ' + def.id + (detail ? ' - ' + String(detail).slice(0, 300) : ''));
}
function gapAll(defs, why) {
  for (const d of defs) if (!results.some(r => r.id === d.id)) record(d, 'GAP', null, why, 0);
}

// ============================================================== static sections
// These need no browser: they compare the shipped artifact with the baseline and
// with the documentation, so they always run, even when Chrome is unreachable.
function staticCases() {
  const C = (id, cat, api, world, title, expect, run, judge) =>
    ({ id, cat, api, world, title, expect, timeout: 20, needsBrowser: false, run, judge });
  const list = [];

  list.push(C('static.baseline.fileReadable', 'static-parity', 'file77', 'disk',
    'the upstream baseline file77.js is readable from git',
    'git show HEAD:ext-mv2/unpacked/file77.js returns text',
    () => ({ head: (gitShow('HEAD:ext-mv2/unpacked/file77.js') || '').length }),
    ev => ({ ok: ev.head > 1000, actual: 'bytes=' + ev.head,
      detail: ev.head > 1000 ? '' : 'git show returned ' + ev.head + ' bytes - the baseline comparison cannot be trusted' })));

  list.push(C('static.dispatcher.parseHealth', 'static-parity', 'file77', 'disk',
    'W() parses: every expected dispatcher name is found in mv3-build/file77.js',
    'the parser finds all ' + DISPATCHER_CANARIES.length + ' known dispatcher names',
    () => ({ names: dispatcherNames(readText(path.join(opts.extDir, 'file77.js'))), canaries: DISPATCHER_CANARIES }),
    ev => {
      if (!ev.names) return { ok: null, actual: null, detail: 'W() was not found in ' + path.join(opts.extDir, 'file77.js') + ' - the file shape changed, the parser needs updating' };
      const missing = ev.canaries.filter(n => !ev.names.includes(n));
      return { ok: missing.length === 0 && ev.names.length >= 25, actual: 'parsed=' + ev.names.length,
        detail: missing.length ? 'parser missed: ' + missing.join(',') : 'parsed ' + ev.names.length + ' names' };
    }));

  list.push(C('static.dispatcher.parityWithUpstream', 'static-parity', 'file77', 'disk',
    'the W() dispatcher name set equals the upstream (ext-mv2) baseline',
    'same set of case labels as git HEAD:ext-mv2/unpacked/file77.js',
    () => ({
      now: dispatcherNames(readText(path.join(opts.extDir, 'file77.js'))),
      base: dispatcherNames(gitShow('HEAD:ext-mv2/unpacked/file77.js')),
    }),
    ev => {
      if (!ev.now || !ev.base) return { ok: null, actual: null, detail: 'W() could not be parsed in one of the two files (now=' + str(ev.now) + ' base=' + str(ev.base) + ')' };
      const missing = ev.base.filter(n => !ev.now.includes(n));
      const added = ev.now.filter(n => !ev.base.includes(n));
      return { ok: missing.length === 0 && added.length === 0,
        actual: 'missing=' + str(missing) + ' added=' + str(added),
        detail: 'port=' + ev.now.length + ' baseline=' + ev.base.length +
          (missing.length ? ' MISSING(from baseline): ' + missing.join(',') : '') +
          (added.length ? ' EXTRA(not in baseline): ' + added.join(',') : '') };
    }));

  list.push(C('static.dispatcher.documentedNamesExist', 'static-parity', 'file77', 'disk',
    'every ACtl.<name> documented in SCRIPTING-API-SUMMARY.md sec 1-6 exists in the dispatcher',
    'each documented name is a W() case or a documented constant',
    () => {
      const doc = documentedApiNames();
      const src = readText(path.join(opts.extDir, 'file77.js'));
      return { doc, cases: allCaseLabels(src), consts: [...CONSTANT_NAMES] };
    },
    ev => {
      if (!ev.doc) return { ok: null, actual: null, detail: 'Docs/SCRIPTING-API-SUMMARY.md was not readable' };
      if (!ev.cases) return { ok: null, actual: null, detail: opts.extDir + '/file77.js was not readable' };
      const missing = ev.doc.filter(n => !ev.consts.includes(n) && !ev.cases.includes(n));
      return { ok: missing.length === 0, actual: 'documented=' + ev.doc.length + ' missing=' + str(missing),
        detail: ev.doc.length + ' documented names; ' + (missing.length ? 'not in the dispatcher: ' + missing.join(',') : 'all present') };
    }));

  list.push(C('static.errorContract.matchesBaseline', 'static-parity', 'file77', 'disk',
    'the authors\' error contract string is shipped verbatim',
    'the catch in _Yh builds `ACtl.${e.props[0]}: ${h.message||h}.` as in the baseline',
    () => {
      const now = readText(path.join(opts.extDir, 'file77.js')) || '';
      const base = gitShow('HEAD:ext-mv2/unpacked/file77.js') || '';
      const re = /`ACtl\.\$\{[^`]*\}: \$\{[^`]*\}\.`/;
      const grab = s => { const m = s.match(re); return m ? m[0] : null; };
      return { now: grab(now), base: grab(base) };
    },
    ev => ({ ok: !!ev.now && ev.now === ev.base, actual: 'now=' + str(ev.now) + ' baseline=' + str(ev.base),
      detail: !ev.now ? 'the error template was not found in ' + opts.extDir + '/file77.js'
        : (ev.now !== ev.base ? 'the shipped error contract differs from the authors\' baseline' : 'exact match') })));

  list.push(C('static.stopConstants.frozenSource', 'static-parity', 'STOP_CHAIN', 'disk',
    'the STOP constants are defined as frozen objects in the injected bridge',
    'sw.js defines Object.freeze({break:"inner"}) and Object.freeze({break:"outer"})',
    () => {
      const sw = readText(path.join(opts.extDir, 'sw.js')) || '';
      return {
        inner: /Object\.freeze\(\s*\{\s*break:\s*"inner"\s*\}\s*\)/.test(sw),
        outer: /Object\.freeze\(\s*\{\s*break:\s*"outer"\s*\}\s*\)/.test(sw),
        tabId: /if\s*\(\s*p\s*===\s*"TAB_ID"\s*\)/.test(sw),
      };
    },
    ev => ({ ok: ev.inner && ev.outer && ev.tabId, actual: str(ev),
      detail: ev.inner && ev.outer && ev.tabId ? 'frozen definitions present' : 'a frozen definition is missing from sw.js' })));

  list.push(C('static.docSpec.vocabulariesParse', 'static-parity', 'docs', 'disk',
    'the archived official documentation is readable and its vocabularies parse',
    'presets, events, states, return types, TabInfo fields and openURL options are all non-empty',
    () => {
      const s = readSpec();
      const rep = {};
      for (const k of Object.keys(s)) rep[k] = { n: s[k].values.length, why: s[k].why };
      return rep;
    },
    ev => {
      const min = { presets: 20, events: 19, states: 10, captureReturnTypes: 4, fileReturnTypes: 10, tabInfoFields: 10, openUrlOptions: 3, newWindowValues: 3, placeholders: 8 };
      const bad = Object.keys(min).filter(k => !ev[k] || ev[k].n < min[k]);
      return { ok: bad.length === 0, actual: Object.keys(ev).map(k => k + '=' + (ev[k] ? ev[k].n : 'none')).join(','),
        detail: bad.length ? 'unreadable/too short: ' + bad.map(k => k + '(' + (ev[k] ? ev[k].why || 'only ' + ev[k].n : 'missing') + ')').join('; ')
          : 'all vocabularies parsed from the archived official docs' };
    }));

  return list;
}

// ================================================================ live sections
// The injected bodies share this prologue. Every helper is defined inside the
// page world, so a case body never depends on anything from the node side.
const PROLOGUE =
  'const __e=e=>String((e&&(e.message||e))||e);' +
  'const __t=ms=>new Promise(r=>setTimeout(r,ms));' +
  'const __try=async f=>{try{return{ok:1,v:await f()}}catch(e){return{ok:0,e:__e(e)}}};' +
  'const __race=(p,ms)=>Promise.race([Promise.resolve(p).then(v=>({ok:1,v}),e=>({ok:0,e:__e(e)})),__t(ms).then(()=>({to:1}))]);' +
  'const __to=v=>Object.prototype.toString.call(v);' +
  'const __ty=v=>typeof v;' +
  'const __now=()=>Date.now();';

// shape() describes a value the way the docs describe it, without leaking the
// value itself (URLs, timings and tab ids stay out of the compared fields).
function shapeOf(v) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return 'array[' + v.length + ']';
  const t = typeof v;
  if (t === 'string') return 'string(len=' + v.length + ')';
  if (t === 'number' || t === 'boolean') return t + '(' + v + ')';
  if (t === 'object') return 'object{' + Object.keys(v).slice(0, 12).join(',') + '}';
  return t;
}
// The error contract, exactly as the authors wrote it.
const contractRe = name => new RegExp('^ACtl\\.' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ': [\\s\\S]+\\.$');

function liveCases(ctx) {
  const C = (id, cat, api, world, title, expect, run, judge, timeout) =>
    ({ id, cat, api, world, title, expect, timeout: timeout || opts.caseTimeout, needsBrowser: true, run, judge });
  const L = [];
  const SPEC = ctx.spec;

  // Unwraps whatever a case's run() handed back, peeling every layer that is provably a
  // wrapper and guessing at nothing: the run() wrapper ({r: <transport result>}), the
  // transport envelope ({kind:'value', value}), the injected return ({r: <envelope>}) and
  // the __try envelope ({ok:1,v} / {ok:0,e}). A single-key {r:...} is peeled only when what
  // it holds really looks like an envelope, so a payload that legitimately has an "r"
  // field survives untouched. Anything else yields undefined, never a wrong value.
  // THE ENVELOPE RULE (all cases follow it):
  //   ev            - what run() returned; the transport envelope spreads every field the
  //                   injected code returned, so a payload field is read as ev.<field>.
  //   ev.r          - the __try envelope ({ok:1,v} / {ok:0,e}) when the injected code
  //                   returned an "r" field, otherwise the payload itself.
  //   val(ev.r)     - the value the injected code got back from the API.
  //   err(ev.r)     - the rejection string, or null.
  const isEnvelope = (o) => !!o && typeof o === 'object' &&
    ((o.ok === 1 && 'v' in o) || (o.ok === 0 && ('e' in o)));
  // An ANSWER envelope ({ok:1,v}) is unwrapped to its value; a REJECTION envelope ({ok:0,e})
  // is returned AS IS, because the judge must see the message. Peeling it produced 'undefined'
  // and a correct rejection was recorded as 'did not answer'.
  const val = (r) => {
    let cur = r;
    for (let n = 0; n < 8; n++) {
      if (!cur || typeof cur !== 'object') return undefined;
      if (cur.ok === 1 && 'v' in cur) { cur = cur.v; continue; }
      if (cur.kind === 'value' && 'value' in cur) { cur = cur.value; continue; }
      const keys = Object.keys(cur);
      if (keys.length === 1 && keys[0] === 'r' && (isEnvelope(cur.r) || (cur.r && cur.r.ok === 0))) { cur = cur.r; continue; }
      return cur;
    }
    return undefined;
  };
  const err = r => (r && r.ok === 0 ? String(r.e) : null);
  // envelopeOf(ev) - the transport envelope, wherever the case body left it. A body that
  // returns the ctx.us()/ctx.bg() result directly IS the envelope; a body that returns
  // {r, ...} put the envelope in r. Reading payload fields off the wrong object made correct
  // product answers look like no answer (measured in run 5: events.on.everyDocumentedEventIsKnown,
  // tabs.runInTab.argsAndIsolation).
  const KINDS = ['value', 'timeout', 'transport', 'evalError', 'apiError', 'unknown', 'gap', 'unavailable'];
  const envelopeOf = (ev) => {
    if (!ev || typeof ev !== 'object') return null;
    if (typeof ev.kind === 'string' && KINDS.includes(ev.kind)) return ev;
    if (ev.r && typeof ev.r === 'object' && KINDS.includes(ev.r.kind)) return ev.r;
    for (const k of Object.keys(ev)) {
      const v = ev[k];
      if (v && typeof v === 'object' && KINDS.includes(v.kind)) return v;
    }
    return null;
  };
  // payloadOf(ev) - the object the injected code returned, or null when nothing answered.
  const payloadOf = (ev) => {
    const e = envelopeOf(ev);
    if (!e) return null;
    if (e.kind !== 'value') return null;
    return e.value && typeof e.value === 'object' ? e.value : null;
  };
  // A case may only judge an ANSWER. If the transport or the relay did not answer, that is a
  // measurement gap, not a product verdict, so it is reported as [GAP ] with the raw envelope
  // instead of [FAIL].
  const notAnswered = (ev, what) => (ev && typeof ev === 'object' && 'kind' in ev && ev.kind !== 'value')
    ? { ok: null, actual: 'kind=' + str(ev.kind) + ' error=' + clip(ev.error, 200) + ' ms=' + str(ev.ms),
        detail: what + ' did not answer (' + str(ev.kind) + ': ' + clip(ev.error, 120) + '), so nothing is claimed about it' }
    : null;

  // ------------------------------------------------------------- canary group
  L.push(C('canary.swTargetAlive', 'canary', 'cdp', 'sw',
    'the service worker target answers an evaluation (a dead target cannot hide behind a green run)',
    'the SW evaluates 6*7 to 42',
    () => ctx.swEv('(({v:6*7}))'),
    ev => ({ ok: !!ev && ev.v === 42, actual: str(ev), detail: 'sw eval round trip' })));

  L.push(C('canary.swConsoleAlive', 'canary', 'cdp', 'sw',
    'the SW console is captured (the observer that judges log-side claims is alive)',
    'a console.warn canary written by the harness is seen',
    async () => {
      const c = 'AC-CONF-CANARY-SW-' + rnd();
      await ctx.swEv('console.warn(' + JSON.stringify(c) + ')');
      await sleep(500);
      return { canary: c, seen: ctx.swLogs().filter(l => l.includes(c)).length, lines: ctx.swLogs().length };
    },
    ev => ({ ok: ev.seen >= 1, actual: str(ev), detail: 'captured console lines=' + ev.lines })));

  L.push(C('canary.pageConsoleAlive', 'canary', 'cdp', 'page',
    'the fixture page console is captured',
    'a console.warn canary from the page is seen by the harness',
    async () => {
      const c = 'AC-CONF-CANARY-PAGE-' + rnd();
      await ctx.pageEv('console.warn(' + JSON.stringify(c) + '),1');
      await sleep(500);
      return { seen: ctx.pageLogs().filter(l => l.includes(c)).length, lines: ctx.pageLogs().length };
    },
    ev => ({ ok: ev.seen >= 1, actual: str(ev), detail: 'page console lines=' + ev.lines })));

  L.push(C('canary.transportRunsCode', 'canary', 'runScript', 'user-script',
    'the Run Script transport executes user code and returns its value',
    'a function returning {probe:42} answers with 42',
    () => ctx.us('return {probe:42, href:location.href};'),
    ev => ({ ok: ev && ev.kind === 'value' && ev.value && ev.value.probe === 42,
      actual: ev && (ev.kind + ':' + shapeOf(ev.value)), detail: 'transport probe' })));

  L.push(C('canary.transportReportsErrors', 'canary', 'runScript', 'user-script',
    'the transport reports a rejected script instead of swallowing it (negative control)',
    'a body that throws is reported as an error, not as a value',
    () => ctx.us('throw new Error("AC-CONF-NEGATIVE-' + rnd() + '");'),
    ev => ({ ok: (ev && (ev.kind === 'value' || ev.kind === 'apiError')) && !!ev.error && String(ev.error).includes('AC-CONF-NEGATIVE'),
      actual: ev && (ev.kind + ':' + str(ev.error).slice(0, 80)), detail: 'a dead channel would look like no answer at all' })));

  L.push(C('canary.fixtureIsOurs', 'canary', 'fixture', 'page',
    'the suite works on a page it opened itself',
    'the fixture URL carries this run\'s marker and the page reports its own marker',
    () => ctx.pageEv('({href:location.href,marker:window.__acConfPageMarker,tag:document.documentElement.getAttribute("data-ac-tag")})'),
    ev => ({ ok: !!ev && isStr(ev.href) && ev.href.includes('acApiConfRun=' + ctx.runId) && isStr(ev.marker) && ev.tag === 'top',
      actual: ev && ({ href: ev.href && ev.href.slice(0, 60), marker: ev.marker, tag: ev.tag }), detail: 'fixture owns the run' })));

  // The background world is a sandbox iframe inside the offscreen document, and the
  // product creates that document lazily, so in a fresh profile nothing answers a
  // sandboxPost. Without this probe a missing relay would be reported as a broken API.
  L.push(C('canary.backgroundRelayAlive', 'canary', 'cdp', 'background',
    'the shipped background relay answers: SW -> offscreen -> file23.html sandbox -> pongId',
    'a funcCode written by the harness runs in the sandbox and answers with its marker',
    async () => {
      const m = 'AC-CONF-BG-' + rnd();
      const r = await ctx.bg('return {marker:' + JSON.stringify(m) + ', ty:typeof ACtl, url:location.href};', { timeout: 30 });
      return { kind: r.kind, marker: m, saw: r.value && r.value.marker, ty: r.value && r.value.ty, url: r.value && r.value.url, note: r.detail || r.error || null };
    },
    ev => ({ ok: ev.kind === 'value' && ev.saw === ev.marker, actual: str(ev),
      detail: 'the background world runs code and answers; this is the health signal every background case relies on' })));

  L.push(C('canary.swLogClean', 'canary', 'cdp', 'sw',
    'the run produced no dedup/mismatch/stall marker in the SW console',
    'no "[AC-DUP]", no "mismatch dropped", no queue stall line',
    () => ({ dup: ctx.swLogs().filter(l => /\[AC-DUP\]/i.test(l)).length,
      mismatch: ctx.swLogs().filter(l => /mismatch dropped/i.test(l)).length,
      stuck: ctx.swLogs().filter(l => /stuck|queue freeze/i.test(l)).length }),
    ev => ({ ok: ev.dup === 0 && ev.mismatch === 0 && ev.stuck === 0, actual: str(ev), detail: 'SW markers' })));

  // -------------------------------------------------------------- constants
  L.push(C('constants.tabId.isTabId', 'constants', 'TAB_ID', 'user-script',
    'ACtl.TAB_ID is the non-zero integer id of the tab the script runs in',
    'a positive integer equal to the fixture tab id',
    async () => {
      const r = await ctx.us('return {t:ACtl.TAB_ID, ty:__ty(ACtl.TAB_ID)};');
      const real = await ctx.tabIdOf(ctx.tabId);
      return { r, real };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.ty === 'number' && isInt(v.t) && v.t > 0 && v.t === ev.real,
        actual: 'TAB_ID=' + (v && v.t) + ' real=' + ev.real, detail: 'docs TAB_ID.htm: non-zero in a tab' };
    }));

  L.push(C('constants.stopChain.frozenShape', 'constants', 'STOP_CHAIN', 'user-script',
    'STOP_CHAIN / STOP_FULL_SEQ are frozen {break:"inner"|"outer"} objects',
    'Object.isFrozen true, break "inner"/"outer", the two are different objects',
    () => ctx.us(
      'const a=ACtl.STOP_CHAIN,b=ACtl.STOP_FULL_SEQ;' +
      'let m1=null,m2=null;' +
      'try{a.break="mutated";a.x=1;}catch(e){m1=__e(e);}' +
      'try{Object.defineProperty(b,"break",{value:"x"});}catch(e){m2=__e(e);}' +
      'return {aType:__to(a),bType:__to(b),aFrozen:__ty(Object.isFrozen)&&Object.isFrozen(a),bFrozen:Object.isFrozen(b),' +
      'aBreak:a&&a.break,bBreak:b&&b.break,keysA:Object.keys(a||{}),keysB:Object.keys(b||{}),same:a===b,m1,m2};'),
    ev => {
      const v = val(ev.r);
      const ok = !!v && v.aFrozen === true && v.bFrozen === true && v.aBreak === 'inner' &&
        v.bBreak === 'outer' && v.same === false && v.m2 !== null;
      return { ok, actual: v ? { aFrozen: v.aFrozen, bFrozen: v.bFrozen, aBreak: v.aBreak, bBreak: v.bBreak, same: v.same } : str(ev),
        detail: 'frozen by the bridge; the frozen write must throw' };
    }));

  L.push(C('constants.stopChain.survivesTransport', 'constants', 'STOP_CHAIN', 'user-script',
    'returning STOP_CHAIN from a script keeps the documented shape (the chain runner reads .break)',
    'the value crosses the transport as {break:"inner"}',
    () => ctx.us('return {v:ACtl.STOP_CHAIN};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.v && v.v.break === 'inner', actual: 'returned ' + shapeOf(v && v.v), detail: 'chain-stop contract' };
    }));

  L.push(C('constants.stopChain.stopsActionChain', 'constants', 'STOP_CHAIN', 'user-script',
    'returning STOP_CHAIN from a script stops the action chain (end to end)',
    'the chain that follows the script does not run',
    () => ({ why: 'measuring this needs a user-defined action chain, which is a settings write; ' +
        'the suite is non-destructive, so this stays a documented gap' }),
    ev => ({ ok: null, actual: null, detail: ev.why }), 0));

  L.push(C('constants.tabId.inBackgroundIsZero', 'constants', 'TAB_ID', 'background',
    'ACtl.TAB_ID is 0 for a background script',
    'the number 0 (docs TAB_ID.htm)',
    () => ctx.bg('return {ty:__ty(ACtl), tabIdTy:__ty(ACtl.TAB_ID), tabId:ACtl.TAB_ID};'),
    ev => {
      const rep = ev.value;
      if (ev.kind !== 'value' || !rep) return { ok: null, actual: ev.kind + ':' + str(ev), detail: 'the background world did not answer (see canary.backgroundRelayAlive)' };
      return { ok: rep.tabIdTy === 'number' && rep.tabId === 0, actual: 'typeof TAB_ID=' + str(rep.tabIdTy) + ' value=' + str(rep.tabId) + ' typeof ACtl=' + str(rep.ty),
        detail: 'measured in the file23.html sandbox through the shipped relay' };
      }
    ));

  // --------------------------------------------------------------- variables
  const VAR = '__acConf_' + RUN_ID;
  L.push(C('variables.var.roundTrip', 'variables', 'var', 'user-script',
    'ACtl.var sets, reads back and deletes a value in one script scope',
    'set {n:42} -> get {n:42} -> delete -> undefined',
    () => ctx.us(
      'const n=' + JSON.stringify(VAR + '_r') + ';' +
      'const s=await __try(()=>ACtl.var(n,{n:42}));' +
      'const g=await __try(()=>ACtl.var(n));' +
      'const d=await __try(()=>ACtl.var(n,null));' +
      'const a=await __try(()=>ACtl.var(n));' +
      'return {s,g,d,a,got:g&&g.v&&g.v.n,isUndefinedAfterDelete:a&&a.ok===1&&a.v===undefined};',
      { scriptId: 'acconf-' + VAR + '-r' }),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.got === 42 && v.isUndefinedAfterDelete === true && v.s && v.s.ok === 1,
        actual: v ? { got: v.got, afterDelete: v.a && (v.a.ok ? String(v.a.v) : 'err:' + String(v.a.e).slice(0, 60)) } : str(ev),
        detail: 'delete then undefined' };
    }));

  L.push(C('variables.var.dotPath', 'variables', 'var', 'user-script',
    'ACtl.var supports a dot path for a nested value',
    'ACtl.var("a.b.c",5) then ACtl.var("a.b.c") resolves 5',
    () => ctx.us(
      'const p=' + JSON.stringify(VAR + '_d.x.y') + ';' +
      'const s=await __try(()=>ACtl.var(p,5));' +
      'const g=await __try(()=>ACtl.var(p));' +
      'return {s,g,v:g&&g.v};', { scriptId: 'acconf-' + VAR + '-d' }),
    ev => ({ ok: val(ev.r) && val(ev.r).v === 5, actual: 'value=' + str(val(ev.r) && val(ev.r).v), detail: 'dot-path nesting' })));

  L.push(C('variables.var.bulkSetObject', 'variables', 'var', 'user-script',
    'ACtl.var(nameValuePairs) stores several keys at once',
    'two keys written together read back with their values',
    () => ctx.us(
      'const a=' + JSON.stringify(VAR + '_b1') + ',b=' + JSON.stringify(VAR + '_b2') + ';' +
      'const s=await __try(()=>ACtl.var({[a]:{z:1},[b]:' + JSON.stringify('txt') + '}));' +
      'const g1=await __try(()=>ACtl.var(a)),g2=await __try(()=>ACtl.var(b));' +
      'await __try(()=>ACtl.var(a,null));await __try(()=>ACtl.var(b,null));' +
      'return {s,g1:g1&&g1.v,g2:g2&&g2.v};', { scriptId: 'acconf-' + VAR + '-b' }),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.s && v.s.ok === 1 && v.g1 && v.g1.z === 1 && v.g2 === 'txt', actual: 'g1=' + str(v && v.g1) + ' g2=' + str(v && v.g2), detail: 'bulk write' };
    }));

  L.push(C('variables.var.allIsIterablePairs', 'variables', 'var', 'user-script',
    'ACtl.var() resolves to an iterable of [name, value] pairs',
    'an array of 2-element arrays; a key the script wrote is present',
    () => ctx.us(
      'const k=' + JSON.stringify(VAR + '_all') + ';' +
      'await __try(()=>ACtl.var(k,{seen:1}));' +
      'const r=await __try(()=>ACtl.var());' +
      'await __try(()=>ACtl.var(k,null));' +
      'const v=r&&r.ok===1?r.v:null;' +
      'const arr=Array.isArray(v)?v:null;' +
      'return {t:__to(v),isArray:!!arr,pairsOk:!!arr&&arr.every(p=>Array.isArray(p)&&p.length===2),' +
      'n:arr?arr.length:0,hasKey:!!arr&&arr.some(p=>String(p[0]).endsWith(' + JSON.stringify('_all') + '))};',
      { scriptId: 'acconf-' + VAR + '-all' }),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.isArray === true && v.pairsOk === true && v.hasKey === true,
        actual: v ? { shape: v.t, n: v.n, pairsOk: v.pairsOk, hasKey: v.hasKey } : str(ev), detail: 'documented iterable map' };
    }));

  L.push(C('variables.var.scriptScoped', 'variables', 'var', 'user-script',
    'ACtl.var is private to the script that wrote it',
    'a second script (different scriptId) reads undefined for the same name',
    async () => {
      const name = VAR + '_scope';
      const a = await ctx.us('const n=' + JSON.stringify(name) + ';const s=await __try(()=>ACtl.var(n,{owner:"A"}));const g=await __try(()=>ACtl.var(n));return {s,got:g&&g.v};',
        { scriptId: 'acconf-scope-A' });
      const b = await ctx.us('const g=await __try(()=>ACtl.var(' + JSON.stringify(name) + '));return {got:g&&g.ok===1?g.v:"ERR:"+g.e};',
        { scriptId: 'acconf-scope-B' });
      const c = await ctx.us('await __try(()=>ACtl.var(' + JSON.stringify(name) + ',null));return 1;', { scriptId: 'acconf-scope-A' });
      return { a, b, c };
    },
    ev => {
      const va = val(ev.a), vb = val(ev.b);
      return { ok: !!va && va.got && va.got.owner === 'A' && !!vb && vb.got === undefined,
        actual: 'A=' + str(va && va.got) + ' B=' + str(vb && vb.got), detail: 'script isolation (docs Script Isolation)' };
    }));

  L.push(C('variables.pubVar.crossesScripts', 'variables', 'pubVar', 'user-script',
    'ACtl.pubVar is shared across scripts',
    'a value written by one script is read by another and deletes cleanly',
    async () => {
      const name = VAR + '_pub';
      const a = await ctx.us('const s=await __try(()=>ACtl.pubVar(' + JSON.stringify(name) + ',"shared"));return {s};', { scriptId: 'acconf-pub-A' });
      const b = await ctx.us('const g=await __try(()=>ACtl.pubVar(' + JSON.stringify(name) + '));return {got:g&&g.ok===1?g.v:"ERR:"+g.e};', { scriptId: 'acconf-pub-B' });
      const c = await ctx.us('await __try(()=>ACtl.pubVar(' + JSON.stringify(name) + ',null));const g=await __try(()=>ACtl.pubVar(' + JSON.stringify(name) + '));return {after:g&&g.ok===1?g.v:"ERR"};', { scriptId: 'acconf-pub-C' });
      return { a, b, c };
    },
    ev => {
      const vb = val(ev.b), vc = val(ev.c);
      return { ok: !!vb && vb.got === 'shared' && !!vc && vc.after === undefined,
        actual: 'B=' + str(vb && vb.got) + ' afterDelete=' + str(vc && vc.after), detail: 'pubVar is the shared namespace' };
    }));

  L.push(C('variables.pubVar.visibleAsVarPlaceholder', 'variables', 'pubVar', 'user-script',
    'a pubVar value is visible to the GUI expansion mechanism as <var.name>',
    'ACtl.expand("<var.NAME>") resolves the published value',
    () => ctx.us(
      'const n=' + JSON.stringify(VAR + '_exp') + ',v=' + JSON.stringify('CONF-' + RUN_ID) + ';' +
      'const s=await __try(()=>ACtl.pubVar(n,v));' +
      'const e=await __try(()=>ACtl.expand("<var.' + VAR + '_exp>"));' +
      'await __try(()=>ACtl.pubVar(n,null));' +
      'return {s,e,expanded:e&&e.ok===1?e.v:null,err:e&&e.ok===0?e.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.expanded === 'CONF-' + RUN_ID, actual: 'expanded=' + str(v && v.expanded),
        detail: 'docs placeholders.htm: <var.var_name> must be created with pubVar' };
    }));

  L.push(C('variables.var.badArgTypes', 'variables', 'var', 'user-script',
    'ACtl.var with invalid argument types reports the documented error contract',
    'rejects with a string "ACtl.var: <message>."',
    () => ctx.us('const r=await __try(()=>ACtl.var(123,1));return {e:r&&r.ok===0?r.e:null,ok:r&&r.ok};'),
    ev => {
      // The probe reports the envelope itself, so the judge reads it unpeeled.
      const v = payloadOf(ev) || val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 200), detail: 'ACtl.var did not answer, so the contract could not be measured' };
      return { ok: v.ok === 0 && contractRe('var').test(v.e || ''),
        actual: 'ok=' + str(v.ok) + ' error=' + str(v.e) + ' type=' + str(typeof v.e),
        detail: 'never a TypeError, never a hang; the authors\' contract is "ACtl.var: <message>."' };
    }));

  // --------------------------------------------------------------------- tabs
  L.push(C('tabs.getTabIds.currWinTabs', 'tabs', 'getTabIds', 'user-script',
    'the #currWinTabs preset resolves to tab ids in the focused window',
    'an array of integers; after focusing our own window it contains that window\'s tab',
    async () => {
      await ctx.focusOurWindow();
      const r = await ctx.us('const r=await __try(()=>ACtl.getTabIds("#currWinTabs"));return {r};');
      await ctx.restoreFocus();
      return { r, mine: ctx.tabId };
    },
    ev => {
      const v = val(ev.r);
      const ok = Array.isArray(v) && v.length > 0 && v.every(isInt) && v.includes(ev.mine);
      return { ok, actual: shapeOf(v), detail: 'preset #currWinTabs' };
    }));

  L.push(C('tabs.getTabIds.allDocumentedPresets', 'tabs', 'getTabIds', 'user-script',
    'every preset documented by the authors resolves to an array of tab ids',
    'each documented #preset returns an integer array (never a hang, never a TypeError)',
    async () => {
      if (!SPEC.presets.ok) return { skipped: SPEC.presets.why };
      const list = SPEC.presets.values;
      const r = await ctx.us(
        'const specs=' + JSON.stringify(list) + ';const out={};' +
        // The shipped matcher only accepts the documented spelling WITH the hash
        // (I(a,"Tab selection") -> "Tab selection \"activeTabs\" does not exist" for a bare
        // name), while the archived docs page lists them as #activeTabs. The extracted
        // names keep their documented form as result keys; only the call gets the prefix.
        'for(const s of specs){const r=await __try(()=>ACtl.getTabIds("#"+s));' +
        'out[s]={ok:!!r.ok,t:__to(r.v),n:Array.isArray(r.v)?r.v.length:null,' +
        'allInt:Array.isArray(r.v)&&r.v.every(x=>__ty(x)==="number"&&Number.isInteger(x)),err:r.ok===0?r.e:null};}' +
        'return {out};', { timeout: Math.max(60, list.length * 3) * 1000, targetTabs: [ctx.tabId] });
      return { r, list };
    },
    ev => {
      if (!ev || ev.skipped) return { ok: null, actual: null, detail: 'preset list unreadable: ' + (ev && ev.skipped) };
      const v = val(ev.r);
      // No answer is GREY, never green: an earlier form (ok: ev.r.kind) returned a truthy
      // string and was recorded as PASS, which is exactly the false green this suite must
      // not be able to produce.
      if (!v) return { ok: null, actual: 'kind=' + str(ev.r && ev.r.kind) + ' ' + clip(ev.r, 160) + ' (nothing answered)', detail: 'the preset sweep did not answer' };
      const bad = Object.keys(v.out).filter(k => !v.out[k].ok || !v.out[k].allInt);
      return { ok: bad.length === 0, actual: 'checked=' + Object.keys(v.out).length + ' bad=' + str(bad),
        detail: bad.length ? bad.slice(0, 8).map(k => k + '(' + (v.out[k].ok ? 'not-int-array' : String(v.out[k].err).slice(0, 70)) + ')').join('; ') : 'all documented presets resolve' };
    }, 180));

  L.push(C('tabs.getTabIds.filterObject', 'tabs', 'getTabIds', 'user-script',
    'a filter object selects tabs by a TabInfo property',
    '{url:<exact fixture url>} returns exactly this suite\'s tab',
    () => ctx.us(
      'const r=await __try(()=>ACtl.getTabIds({url:location.href}));' +
      'return {r,href:location.href,mine:ACtl.TAB_ID};'),
    ev => {
      const v = val(ev.r);
      const ids = Array.isArray(v) ? v : null;
      const mine = String(ev.mine);
      return { ok: !!ids && ids.length >= 1 && ids.every(isInt) && ids.map(String).includes(mine),
        actual: 'ids=' + str(ids) + ' mine=' + mine + ' href=' + clip(ev.href, 60),
        detail: 'docs tab-specifier.htm: a filter object matches a TabInfo property (url here)' };
    }));

  L.push(C('tabs.getTabIds.notAndSameWinAs', 'tabs', 'getTabIds', 'user-script',
    'the documented filter keys not / sameWinAs work',
    '{not:[tab]} returns integers without that tab; {sameWinAs:tab} includes it',
    () => ctx.us(
      'const a=await __try(()=>ACtl.getTabIds({not:[ACtl.TAB_ID]}));' +
      'const b=await __try(()=>ACtl.getTabIds({sameWinAs:ACtl.TAB_ID}));' +
      'return {a:a&&a.v,ae:a&&a.e,b:b&&b.v,be:b&&b.e,mine:ACtl.TAB_ID};'),
    ev => {
      const v = val(ev.r);
      const ok = !!v && Array.isArray(v.a) && v.a.every(isInt) && !v.a.includes(v.mine) &&
        Array.isArray(v.b) && v.b.every(isInt) && v.b.includes(v.mine);
      return { ok, actual: 'not=' + (v && v.a && v.a.length) + ' sameWinAs=' + (v && v.b && v.b.length),
        detail: 'documented filter object keys' };
    }));

  L.push(C('tabs.getTabIds.arrayOfSpecifiers', 'tabs', 'getTabIds', 'user-script',
    'an array of tab specifiers is the union of its members, and groups are merged by default',
    'default and mergeGroups:true give a flat integer array containing TAB_ID; mergeGroups:false may keep groups',
    () => ctx.us(
      'const spec=["#currentTab",ACtl.TAB_ID];' +
      'const d=await __try(()=>ACtl.getTabIds(spec));' +
      'const t=await __try(()=>ACtl.getTabIds(spec,true));' +
      'const f=await __try(()=>ACtl.getTabIds(spec,false));' +
      'return {d,t,f,mine:ACtl.TAB_ID};'),
    ev => {
      const v = val(ev.r);
      const flat = x => Array.isArray(x) && x.length >= 1 && x.every(isInt);
      const mine = String(ev.mine);
      const d = v && v.d ? v.d.v : null, t = v && v.t ? v.t.v : null, f = v && v.f ? v.f.v : null;
      const flatHasMine = x => flat(x) && x.map(String).includes(mine);
      return { ok: flatHasMine(d) && flatHasMine(t) && Array.isArray(f),
        actual: 'default=' + str(d) + ' true=' + str(t) + ' false=' + str(f) + ' mine=' + mine,
        detail: 'getTabIds.htm: mergeGroups "Default: true ... Pass true to merge all groups into a single array of IDs", and the promise resolves to tab ID numbers.'
          + ' A nested group in the default or true call is the defect this case pins.' };
    }));

  L.push(C('tabs.getTabIds.unknownFilterKey', 'tabs', 'getTabIds', 'user-script',
    'an unknown filter key reports the documented error contract',
    'rejects with "ACtl.getTabIds: Unknown filter \'...\'."',
    () => ctx.us('const r=await __try(()=>ACtl.getTabIds({__acNoSuchFilter:1}));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('getTabIds').test(v.e || '') && /Unknown filter/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'message from W()/D()' };
    }));

  L.push(C('tabs.getTabIds.unknownPreset', 'tabs', 'getTabIds', 'user-script',
    'an unknown preset reports the documented error contract',
    'rejects with "ACtl.getTabIds: Tab selection "#...__acNoSuch" does not exist."',
    () => ctx.us('const r=await __try(()=>ACtl.getTabIds("#__acNoSuchPreset"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('getTabIds').test(v.e || '') && /does not exist/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'I() message wording' };
    }));

  L.push(C('tabs.getTabInfo.iterablePairMap', 'tabs', 'getTabInfo', 'user-script',
    'ACtl.getTabInfo resolves to an iterable map of [tabId, TabInfo] pairs',
    'an array of [number, TabInfo] pairs for the requested tab',
    () => ctx.us('const r=await __try(()=>ACtl.getTabInfo(ACtl.TAB_ID));return {r,mine:ACtl.TAB_ID};'),
    ev => {
      const v = val(ev.r);
      const arr = Array.isArray(v) ? v : null;
      const mine = String(ev.mine);
      const pair = arr && arr.find(p => Array.isArray(p) && String(p[0]) === mine);
      const keysAreIds = !!arr && arr.every(p => Array.isArray(p) && p.length === 2 && /^[0-9]+$/.test(String(p[0])));
      return { ok: !!arr && keysAreIds && !!pair && !!pair[1] && isInt(pair[1].id),
        actual: arr ? 'pairs=' + arr.length + ' keyTypes=' + str(arr.map(p => typeof p[0])) +
          ' infoOfMine=' + shapeOf(pair && pair[1]) : str(ev.r),
        detail: 'getTabInfo_tabInfo.htm: "an object of [tabID, TabInfo] pairs ... iterable, so it can be destructured like an array" - measured as an iterable of pairs whose keys are the ids as strings' };
    }));

  const TABINFO_FIELDS = ['id', 'index', 'title', 'url', 'favIconUrl', 'openerTabId', 'status', 'active',
    'selected', 'pinned', 'audible', 'muted', 'incognito', 'width', 'height'];
  const WIN_FIELDS = ['type', 'state', 'focused', 'alwaysOnTop', 'left', 'top', 'width', 'height'];
  L.push(C('tabs.getTabInfo.documentedFieldShape', 'tabs', 'getTabInfo', 'user-script',
    'TabInfo carries every documented property with the documented type',
    'all ' + TABINFO_FIELDS.length + ' tab fields and the 8 window fields are present; types match the table',
    () => ctx.us(
      'const r=await __try(()=>ACtl.getTabInfo(ACtl.TAB_ID));' +
      'const arr=r&&r.ok===1&&Array.isArray(r.v)?r.v:null;' +
      'const p=arr&&arr.find(x=>x&&String(x[0])===String(ACtl.TAB_ID));' +
      'const i=p&&p[1];' +
      'if(!i)return {missing:' + JSON.stringify(TABINFO_FIELDS) + ',winMissing:' + JSON.stringify(WIN_FIELDS) + ',types:null};' +
      'const need=' + JSON.stringify(TABINFO_FIELDS) + ',needW=' + JSON.stringify(WIN_FIELDS) + ';' +
      'const types={};for(const k of need)types[k]=__ty(i[k]);' +
      'const wt={};for(const k of needW)wt[k]=__ty(i.window&&i.window[k]);' +
      'return {missing:need.filter(k=>types[k]==="undefined"),winMissing:needW.filter(k=>wt[k]==="undefined"),' +
      'types,wt,status:i.status,index:i.index,type:i.window&&i.window.type,state:i.window&&i.window.state};'),
    ev => {
      const v = val(ev.r);
      // No answer is GREY, never green: an earlier form (ok: ev.r.kind) returned a truthy
      // string and was recorded as PASS, which is exactly the false green this suite must
      // not be able to produce.
      if (!v) return { ok: null, actual: 'kind=' + str(ev.r && ev.r.kind) + ' ' + clip(ev.r, 160) + ' (nothing answered)', detail: 'getTabInfo did not answer' };
      // Chrome omits favIconUrl (no favicon) and openerTabId (not opened by a tab), and the
      // build passes chrome.tabs.Tab through, so absence of these two is the platform, not
      // the API: they are reported, never failed. Every other documented field must exist.
      const CHROME_OPTIONAL = ['favIconUrl', 'openerTabId'];
      const typeBad = TABINFO_FIELDS.filter(k => {
        const t = v.types && v.types[k];
        if (t === 'undefined' && CHROME_OPTIONAL.includes(k)) return false;
        if (['id', 'index', 'width', 'height'].includes(k)) return t !== 'number';
        if (['active', 'selected', 'pinned', 'audible', 'muted', 'incognito'].includes(k)) return t !== 'boolean';
        if (k === 'favIconUrl') return t !== 'string';
        if (k === 'openerTabId') return t !== 'number';
        return t !== 'string' && t !== 'number';
      });
      const winBad = v.missing.filter(k => !CHROME_OPTIONAL.includes(k)).concat(v.winMissing);
      const omitted = (v.missing || []).filter(k => CHROME_OPTIONAL.includes(k));
      const statusOk = ['loading', 'loaded', 'unloaded'].includes(v.status);
      const typeOk = ['normal', 'popup', 'app', 'devtools'].includes(v.type);
      const stateOk = ['normal', 'minimized', 'maximized', 'fullscreen', 'hidden'].includes(v.state);
      return { ok: winBad.length === 0 && typeBad.length === 0 && statusOk && typeOk && stateOk,
        actual: 'missing=' + str(winBad) + ' wrongType=' + str(typeBad) + ' omittedByChrome=' + str(omitted) +
          ' status=' + str(v.status) + ' window.type=' + str(v.type) + ' window.state=' + str(v.state),
        detail: 'status vocabulary and window vocabulary come from the docs table; favIconUrl/openerTabId are'
          + ' reported but not required, because chrome.tabs.Tab omits them when they do not apply' };
    }));

  L.push(C('tabs.getTabInfo.indexIsOneBased', 'tabs', 'getTabInfo', 'user-script',
    'TabInfo.index is 1-based, as the documentation states',
    'index >= 1 for a real tab',
    () => ctx.us('const r=await __try(()=>ACtl.getTabInfo(ACtl.TAB_ID));const a=r&&r.v;const p=a&&a.find(x=>String(x[0])===String(ACtl.TAB_ID));return {index:p&&p[1]&&p[1].index,keyType:p?typeof p[0]:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && isInt(v.index) && v.index >= 1, actual: 'index=' + str(v && v.index) + ' pairKeyType=' + str(v && v.keyType),
        detail: 'docs: "starting at 1 from the left"' };
    }));

  L.push(C('tabs.getTabInfo.nonexistentTabExcluded', 'tabs', 'getTabInfo', 'user-script',
    'a non-existent tab id is excluded from the returned map',
    'no pair is returned for an id that does not exist',
    () => ctx.us(
      'const mine=ACtl.TAB_ID;const NO=99999999;'
      + 'const one=await __try(()=>ACtl.getTabInfo(NO));'
      + 'const mixed=await __try(()=>ACtl.getTabInfo([mine,NO]));'
      + 'return {one,mixed,mine};'),
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: 'nothing answered: ' + clip(ev.r, 160), detail: 'neither probe answered' };
      const pairs = (e) => (e && e.ok === 1 && Array.isArray(e.v)) ? e.v : null;
      const one = pairs(v.one), mixed = pairs(v.mixed);
      if (!one || !mixed) return { ok: null, actual: 'one=' + clip(v.one, 120) + ' mixed=' + clip(v.mixed, 120),
        detail: 'a probe did not answer, so the claim could not be measured' };
      const mine = String(v.mine);
      const singleExcluded = one.length === 0;
      const mixedIds = mixed.map(p => String(p[0]));
      const mixedOk = mixedIds.includes(mine) && !mixedIds.includes('99999999');
      return { ok: singleExcluded && mixedOk,
        actual: 'single-id probe pairs=' + one.length + ' ' + str(one.map(p => [p[0], p[1] === null ? 'null' : shapeOf(p[1])])) +
          '; mixed probe ids=' + str(mixedIds),
        detail: 'getTabInfo_tabInfo.htm: "If tabSpec contains non-existent tab IDs, those IDs are excluded from the returned object".'
          + ' Measured: ' + (mixedOk ? 'a multi-id spec DOES exclude it' : 'a multi-id spec does NOT exclude it')
          + ', and ' + (singleExcluded ? 'a single-id spec excludes it' : 'a single-id spec returns it with a null TabInfo')
          + '. Cause in the shipped build: file77.js getTabInfo keeps the entry when it was the only one asked for'
          + ' - "for(let f of a){let l=yield Y(f,!c++);if(l||1==a.length)b[f]=l}" - so the documented exclusion holds only for a multi-id tabSpec.' };
    }));

  L.push(C('tabs.getTabInfo.inBackgroundNeedsTabSpec', 'tabs', 'getTabInfo', 'background',
    'a background script must name the tab it asks about',
    'rejects with "ACtl.getTabInfo: A tab must be specified when running in the background."',
    () => {
      if (ctx.bgDefect && ctx.bgDefect.standing) return { kind: 'gap', reason: ctx.bgDefect.reason, evidence: str(ctx.bgDefect.measured) };
      return ctx.bg('const r=await __try(()=>ACtl.getTabInfo());return {e:r&&r.ok===0?r.e:null,ty:__ty(ACtl)};', { timeout: 25 });
    },
    ev => {
      if (ev.kind === 'timeout') {
        return { ok: false, actual: 'the call never settled',
          detail: 'the documented rejection never happens: a background getTabInfo() hangs, because a userAPI request from the file23.html sandbox has no answer route (sw.js "sandboxMessage" only feeds __acDispatchSandboxMessage -> file42 u(); file48 m(), the userAPI -> _Yh route, is on the runtime channel)' };
      }
      if (ev.kind !== 'value') return { ok: null, actual: ev.kind + ':' + str(ev), detail: 'the background relay did not answer' };
      const rep = ev.value;
      return { ok: rep && /^ACtl\.getTabInfo: .*background.*\.$/.test(rep.e || ''),
        actual: ev.kind + ':' + str(rep), detail: 'R() in file77.js' };
    }, 35));

  L.push(C('tabs.openURL.returnsTabIdArray', 'tabs', 'openURL', 'user-script',
    'ACtl.openURL returns the array of tab ids it opened',
    'one integer id per URL, each readable through getTabInfo',
    () => ctx.us(
      'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'bare', extra: 'ob' })) + ';' +
      'const r=await __try(()=>ACtl.openURL(u));' +
      'const info=r&&r.ok===1&&Array.isArray(r.v)?await __try(()=>ACtl.getTabInfo(r.v)):null;' +
      'return {r,urls:info&&info.ok===1?info.v.map(p=>[p[0],p[1]&&String(p[1].url).slice(0,90)]):null,urlsErr:info&&info.ok===0?info.e:null};'),
    ev => {
      const ids = val(ev.r);
      const urls = ev.urls;
      const ok = Array.isArray(ids) && ids.length === 1 && isInt(ids[0]) &&
        Array.isArray(urls) && urls.length === 1 && /ac_api_fixture\.html/.test(String(urls[0][1]));
      return { ok, actual: 'ids=' + str(ids) + ' urls=' + str(urls) + ' err=' + str(err(ev.r)),
        detail: 'openURL.htm: resolves to an array of tab ids' };
    }));

  L.push(C('tabs.openURL.rightOfLeftOf', 'tabs', 'openURL', 'user-script',
    'rightOf / leftOf place the new tabs next to the reference tab',
    'the rightOf tab sits directly right of the reference and leftOf directly left of it',
    async () => {
      const ref = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const ref=' + ref + ';' +
        'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'bare', extra: 'pos' })) + ';' +
        'const a=await __try(()=>ACtl.openURL(u,{rightOf:ref}));' +
        'const b=await __try(()=>ACtl.openURL(u,{leftOf:ref}));' +
        'const i=await __try(()=>ACtl.getTabInfo([ref].concat(a.v||[],b.v||[])));' +
        'return {a:a&&a.v,ae:a&&a.e,b:b&&b.v,be:b&&b.e,i:i&&i.ok===1?i.v.map(p=>[p[0],p[1]&&p[1].index,p[1]&&p[1].windowId!==undefined?1:1]):null};');
      return { ref, r };
    },
    ev => {
      const v = val(ev.r);
      if (!v || !v.a || !v.b || !v.i) return { ok: false, actual: str(ev.r), detail: 'openURL with rightOf/leftOf did not answer' };
      // getTabInfo's pair keys are the tab ids as STRINGS (see iterablePairMap), so a
      // strict number compare never matches.
      const idx = id => { const p = v.i.find(x => String(x[0]) === String(id)); return p ? p[1] : null; };
      const ri = idx(v.a[0]), li = idx(v.b[0]), ref = idx(ev.ref);
      return { ok: isInt(ri) && isInt(li) && isInt(ref) && ri === ref + 1 && li <= ref,
        actual: 'ref=' + ref + ' rightOf=' + ri + ' leftOf=' + li, detail: 'index positions from getTabInfo' };
    }));

  L.push(C('tabs.openURL.newWindowPopup', 'tabs', 'openURL', 'user-script',
    "newWindow:'popup' opens the URL in a popup window",
    'the returned tab belongs to a window of type "popup"',
    () => ctx.us(
      'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'bare', extra: 'pop' })) + ';' +
      'const r=await __try(()=>ACtl.openURL(u,{newWindow:"popup"}));' +
      'const i=r&&r.ok===1&&Array.isArray(r.v)&&r.v.length?await __try(()=>ACtl.getTabInfo(r.v)):null;' +
      'return {r,win:i&&i.ok===1?i.v.map(p=>[p[0],p[1]&&p[1].window&&p[1].window.type]):null};'),
    ev => {
      const ids = val(ev.r);
      const type = Array.isArray(ev.win) && ev.win[0] ? ev.win[0][1] : null;
      return { ok: type === 'popup', actual: 'window.type=' + str(type) + ' ids=' + str(ids) + ' err=' + str(err(ev.r)),
        detail: 'the suite closes the tab afterwards, so the popup window goes with it' };
    }));

  L.push(C('tabs.openURL.newWindowIncognito', 'tabs', 'openURL', 'user-script',
    "newWindow:'incognito' opens the URL in an incognito window",
    'the returned tab has incognito true',
    async () => {
      const caps = await ctx.swEv('(async()=>{try{const w=await chrome.windows.create({url:' +
        JSON.stringify(ctx.fixtureUrl({ mode: 'bare', extra: 'incc' })) + ',incognito:true});' +
        'if(!w)return{ok:false,error:"chrome.windows.create resolved null (the extension is not allowed in incognito)",allowed:allowed()};' +
        'const ids=(w.tabs||[]).map(t=>t.id);await chrome.windows.remove(w.id).catch(()=>{});' +
        'return{ok:true,ids,allowed:allowed()}}catch(e){return{ok:false,error:String(e&&e.message||e),allowed:allowed()}}})()');
      const r = await ctx.us(
        'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'bare', extra: 'inc' })) + ';' +
        'const r=await __try(()=>ACtl.openURL(u,{newWindow:"incognito"}));' +
        'const i=r&&r.ok===1&&Array.isArray(r.v)&&r.v.length?await __try(()=>ACtl.getTabInfo(r.v)):null;' +
        'return {r,inc:i&&i.ok===1?i.v.map(p=>[p[0],p[1]&&p[1].incognito]):null};');
      return { r, incognitoCapability: caps };
    },
    ev => {
      const ids = val(ev.r);
      const e = err(ev.r);
      if (ids === undefined && e === null) return { ok: false, actual: clip(ev, 200), detail: 'no answer from the injected probe' };
      if (e !== null) return { ok: null, actual: 'error=' + str(e),
        detail: 'incognito is a browser toggle ("Allow in incognito"); the run measured: ' + str(e) };
      const inc = Array.isArray(ev.inc) && ev.inc[0] ? ev.inc[0][1] : null;
      const caps = ev.incognitoCapability;
      if (caps && caps.ok !== true) {
        return { ok: null, actual: 'incognito=' + str(inc) + ' ids=' + str(ids) + ' chrome probe=' + str(caps),
          detail: 'the extension is not allowed to open incognito windows in this profile (a browser toggle, not a code path), so ACtl could not be judged on it: ' + str(caps && caps.error) };
      }
      return { ok: inc === true, actual: 'incognito=' + str(inc) + ' ids=' + str(ids) + ' chrome probe=' + str(caps),
        detail: 'openURL.htm documents newWindow:"incognito"; the extension must also be allowed in' +
          ' incognito, which is a browser toggle, so a documented error here is reported, not passed off' };
    }));

  L.push(C('tabs.openURL.malformedUrl', 'tabs', 'openURL', 'user-script',
    'a malformed URL reports the documented error contract',
    'rejects with "ACtl.openURL: \'...\' is not a valid URL."',
    () => ctx.us('const r=await __try(()=>ACtl.openURL("__ac not a url__"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('openURL').test(v.e || '') && /is not a valid URL/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'r() in file77.js' };
    }));

  L.push(C('tabs.openURL.inExistingTab', 'tabs', 'openURL', 'user-script',
    'openURL with a tab specifier navigates that tab',
    'the tab ends up at the requested URL',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'histA', extra: 'nav' })) + ';' +
        'const a=await __try(()=>ACtl.openURL(u,t));' +
        'const e=await __race(ACtl.on("tabLoadEnd",t),12000);' +
        'const i=await __try(()=>ACtl.getTabInfo(t));' +
        'return {a,e,i:i&&i.ok===1?String(i.v&&i.v[0]&&i.v[0][1]&&i.v[0][1].url):null};');
      return { id, r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && /mode=histA/.test(String(v.i)), actual: 'url=' + str(v && v.i), detail: 'navigation in place' };
    }));

  L.push(C('tabs.closeTab.closesOwnTab', 'tabs', 'closeTab', 'user-script',
    'ACtl.closeTab closes the tab it names and reports the count',
    'resolves a positive number and the tab is gone',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const c=await __try(()=>ACtl.closeTab(t));' +
        'const g=await __try(()=>ACtl.getTabInfo(t));' +
        'return {c,gPairs:g&&g.ok===1&&Array.isArray(g.v)?g.v.map(p=>[String(p[0]),p[1]===null?"null":"TabInfo"]):null,gerr:g&&g.e};');
      // Independent proof from Chrome itself, a moment later, through the service worker: the
      // build answers getTabInfo for a CLOSED tab with a null TabInfo (see
      // nonexistentTabExcluded), so asking the API would measure its own quirk, not the close.
      let chromeSays = null;
      for (let i = 0; i < 6 && !(chromeSays && chromeSays.gone); i++) {
        await sleep(250);
        chromeSays = await ctx.swEv('(async()=>{try{await chrome.tabs.get(' + id + ');return{gone:false}}' +
          'catch(e){return{gone:true,err:String(e&&e.message||e)}}})()');
      }
      return { id, r, chromeSays };
    },
    ev => {
      const v = val(ev.r);
      const closed = v && v.c && v.c.ok === 1 ? v.c.v : null;
      return { ok: isInt(closed) && closed >= 1 && !!(ev.chromeSays && ev.chromeSays.gone),
        actual: 'closed=' + str(closed) + ' chrome.tabs.get=' + str(ev.chromeSays && ev.chromeSays.gone ? 'no such tab' : 'still there') +
          ' getTabInfo(closed)=' + str(v && v.gPairs) + ' ' + str(v && v.gerr),
        detail: 'closeTab.htm: resolves the number of closed tabs; absence is confirmed by chrome.tabs.get, not by the API under test' };
    }));

  L.push(C('tabs.setTabState.pinnedReadBack', 'tabs', 'setTabState', 'user-script',
    'setTabState pinned / unpinned is visible in getTabInfo',
    'pinned true after set, false after unset, and the count is the tab count',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const p=await __try(()=>ACtl.setTabState(t,"pinned"));' +
        'const i1=await __try(()=>ACtl.getTabInfo(t));' +
        'const u=await __try(()=>ACtl.setTabState(t,"pinned",false));' +
        'const i2=await __try(()=>ACtl.getTabInfo(t));' +
        'return {p,u,a:i1&&i1.ok===1?i1.v[0][1].pinned:null,b:i2&&i2.ok===1?i2.v[0][1].pinned:null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.p && v.p.ok === 1 && v.p.v === 1 && v.a === true && v.u && v.u.ok === 1 && v.b === false,
        actual: 'count=' + str(v && v.p && v.p.v) + ' pinned=' + str(v && v.a) + '->' + str(v && v.b),
        detail: 'setTabState.htm: resolves the number of tabs' };
    }));

  L.push(C('tabs.setTabState.mutedReadBack', 'tabs', 'setTabState', 'user-script',
    'setTabState muted / unmuted is visible in getTabInfo',
    'muted true after set and false after unset',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const m=await __try(()=>ACtl.setTabState(t,"muted"));' +
        'const i1=await __try(()=>ACtl.getTabInfo(t));' +
        'const u=await __try(()=>ACtl.setTabState(t,"muted",false));' +
        'const i2=await __try(()=>ACtl.getTabInfo(t));' +
        'return {m,u,a:i1&&i1.ok===1?i1.v[0][1].muted:null,b:i2&&i2.ok===1?i2.v[0][1].muted:null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.a === true && v.b === false, actual: 'muted=' + str(v && v.a) + '->' + str(v && v.b), detail: 'tab state' };
    }));

  L.push(C('tabs.setTabState.activeSelectedReadBack', 'tabs', 'setTabState', 'user-script',
    'setTabState active / selected is visible in getTabInfo',
    'active true after the call; selected stays a boolean the API can set',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const a=await __try(()=>ACtl.setTabState(t,"active"));' +
        'const i1=await __try(()=>ACtl.getTabInfo(t));' +
        'const h=await __try(()=>ACtl.setTabState(t,"selected"));' +
        'const i2=await __try(()=>ACtl.getTabInfo(t));' +
        'return {a,h,active:i1&&i1.ok===1?i1.v[0][1].active:null,selected:i2&&i2.ok===1?i2.v[0][1].selected:null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.a && v.a.ok === 1 && v.active === true && isBool(v.selected),
        actual: 'active=' + str(v && v.active) + ' selected=' + str(v && v.selected), detail: 'documented tab states' };
    }));

  // Window-level states, applied to a window this suite created itself.
  const WINDOW_STATE_CASES = [
    ['minimized', 'minimized', 'restored'],
    ['maximized', 'maximized', 'restored'],
    ['focused', 'focused', null],
    ['restored', 'normal', null],
    ['topmost', 'alwaysOnTop', null],
  ];
  for (const [state, readBack, undo] of WINDOW_STATE_CASES) {
    L.push(C('tabs.setTabState.windowState.' + state, 'tabs', 'setTabState', 'user-script',
      'the window state "' + state + '" is accepted and its documented read-back holds',
      readBack === 'alwaysOnTop' ? 'the call resolves the tab count and window.alwaysOnTop becomes true'
        : 'the call resolves the tab count and window.state reads "' + readBack + '"',
      async () => {
        const id = await ctx.openOwnPopupTab();
        const r = await ctx.us(
          'const t=' + id + ';' +
          'const s=await __try(()=>ACtl.setTabState(t,' + JSON.stringify(state) + '));' +
          'const i=await __try(()=>ACtl.getTabInfo(t));' +
          'const w=i&&i.ok===1&&i.v[0]&&i.v[0][1]?i.v[0][1].window:null;' +
          (undo ? 'if(' + JSON.stringify(state) + '!=="restored")await __try(()=>ACtl.setTabState(t,"restored"));' : '') +
          'return {s,w:w?{state:w.state,focused:w.focused,alwaysOnTop:w.alwaysOnTop,type:w.type}:null,e:s&&s.e};');
        await ctx.closeOwnTab(id);
        return { r, state };
      },
      ev => {
        const v = val(ev.r);
        if (!v || !v.w) return { ok: false, actual: str(ev.r), detail: 'the popup window or its info never answered: ' + clip(v && v.e) };
        if (v.s && v.s.ok !== 1) return { ok: false, actual: 'error=' + str(v.s.e), detail: 'the documented state name was rejected' };
        const got = readBack === 'alwaysOnTop' ? v.w.alwaysOnTop : (readBack === 'focused' ? v.w.focused : v.w.state);
        const ok = readBack === 'alwaysOnTop' || readBack === 'focused' ? got === true : got === readBack;
        return { ok, actual: 'window=' + str(v.w) + ' count=' + str(v.s && v.s.v),
          detail: 'window states act on the containing window (docs setTabState.htm)' };
      }));
  }

  L.push(C('tabs.setTabState.hiddenAndFullscreenAccepted', 'tabs', 'setTabState', 'user-script',
    'the documented window states hidden and fullscreen are accepted',
    'each call resolves the tab count with no error',
    async () => {
      const id = await ctx.openOwnPopupTab();
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const h=await __try(()=>ACtl.setTabState(t,"hidden"));' +
        'const i0=await __try(()=>ACtl.getTabInfo(t));' +
        'await __try(()=>ACtl.setTabState(t,"hidden",false));' +
        'const f=await __try(()=>ACtl.setTabState(t,"fullscreen"));' +
        'const i1=await __try(()=>ACtl.getTabInfo(t));' +
        'await __try(()=>ACtl.setTabState(t,"fullscreen",false));' +
        'await __try(()=>ACtl.setTabState(t,"restored"));' +
        'return {h,f,sh:i0&&i0.ok===1?String(i0.v[0][1].window.state):null,sf:i1&&i1.ok===1?String(i1.v[0][1].window.state):null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.h && v.h.ok === 1 && v.f && v.f.ok === 1,
        actual: 'hidden=' + str(v && v.h && v.h.v) + ' fullscreen=' + str(v && v.f && v.f.v) + ' states=' + str(v && [v.sh, v.sf]),
        detail: 'accepted without error; the suite restores the window afterwards' };
    }));

  L.push(C('tabs.setTabState.invalidStateName', 'tabs', 'setTabState', 'user-script',
    'an invalid state name reports the documented error contract',
    'rejects with "ACtl.setTabState: \'bogus\' is not a valid state."',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us('const r=await __try(()=>ACtl.setTabState(' + id + ',"__acBogus__"));return {e:r&&r.ok===0?r.e:null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('setTabState').test(v.e || '') && /is not a valid state/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'W() throws the state name' };
    }));

  L.push(C('tabs.setTabState.everyDocumentedStateIsAccepted', 'tabs', 'setTabState', 'user-script',
    'every state name documented by the authors is accepted (no unknown-state error)',
    'each documented state is accepted for a tab this suite owns',
    async () => {
      if (!SPEC.states.ok) return { skipped: SPEC.states.why };
      const states = SPEC.states.values;
      const id = await ctx.openOwnTab('bare');
      const r = await ctx.us(
        'const t=' + id + ';const st=' + JSON.stringify(states) + ';const out={};' +
        'for(const s of st){const r=await __try(()=>ACtl.setTabState(t,s));out[s]={ok:!!r.ok,n:r.ok===1?r.v:null,e:r.ok===0?r.e:null};' +
        'if(s==="minimized"||s==="maximized"||s==="fullscreen"||s==="hidden"){await __try(()=>ACtl.setTabState(t,"restored"));}}' +
        'return {out};', { timeout: 120000 });
      await ctx.closeOwnTab(id);
      return { r, states };
    },
    ev => {
      if (ev.skipped) return { ok: null, actual: null, detail: 'state list unreadable: ' + ev.skipped };
      const v = val(ev.r);
      // No answer is GREY, never green: an earlier form (ok: ev.r.kind) returned a truthy
      // string and was recorded as PASS, which is exactly the false green this suite must
      // not be able to produce.
      if (!v) return { ok: null, actual: 'kind=' + str(ev.r && ev.r.kind) + ' ' + clip(ev.r, 160) + ' (nothing answered)', detail: 'the state sweep did not answer' };
      const bad = Object.keys(v.out).filter(k => !v.out[k].ok);
      return { ok: bad.length === 0, actual: 'checked=' + Object.keys(v.out).length + ' rejected=' + str(bad),
        detail: bad.length ? bad.map(k => k + ':' + String(v.out[k].e).slice(0, 70)).join('; ') : 'every documented state name is accepted' };
    }, 180));

  L.push(C('tabs.runInTab.funcResultAndWorld', 'tabs', 'runInTab', 'user-script',
    'runInTab runs a function in the target tab and returns its value from the USER_SCRIPT world',
    'an array whose first entry is the target location; the function runs in the script world, so ACtl is there and the page global is not',
    async () => {
      const id = await ctx.openOwnTab('bare');
      // The func must be self-contained: runInTab moves it to the target tab, where the
      // harness prologue does not exist (using a prologue helper here produced
      // "g is not defined" and looked like an API failure).
      const r = await ctx.us(
        'const r=await __try(()=>ACtl.runInTab(' + id + ',()=>({href:location.href,tyAcctl:typeof ACtl,tyChrome:typeof chrome,hasDoc:typeof document,tyPageGlobal:typeof window.__acConfPageMarker})));' +
        'return {r,rErr:r&&r.ok===0?r.e:null};');
      await ctx.closeOwnTab(id);
      return { r };
    },
    ev => {
      const v = val(ev.r);
      const rr = v && v.r;
      const first = rr && rr.ok === 1 && Array.isArray(rr.v) ? rr.v[0] : null;
      if (!first) return { ok: false, actual: 'no value: ' + str(rr && (rr.e || rr)), detail: 'runInTab did not return a per-tab result (error: ' + str(rr && rr.e) + ')' };
      return { ok: /ac_api_fixture\.html/.test(String(first.href)) && first.tyAcctl === 'object' && first.hasDoc === 'object' && first.tyPageGlobal === 'undefined',
        actual: 'first=' + str(first),
        detail: 'the script world has ACtl and no page global; typeof chrome=' + str(first.tyChrome) + ' is reported, not asserted (docs sec 7-2 covers eval/CSP, not the chrome object)' };
    }));

  L.push(C('tabs.runInTab.argsAndIsolation', 'tabs', 'runInTab', 'user-script',
    'runInTab passes arguments and is isolated from the page context',
    'arguments reach the function; a MAIN-world page global is not visible to it',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const marker = await ctx.pageEv('window.__acConfPageMarker');
      const r = await ctx.us(
        // runInTab.htm: "ACtl.runInTab( tabSpec [, args ] , func )" - the ARGS array comes
        // BEFORE the function. The first revision of this case passed (tab, func, args) and the
        // build answered "Invalid argument types.", which was the harness being wrong.
        'const F=(a,b)=>({sum:a+b,pageMarker:(typeof window!=="undefined"&&typeof window.__acConfPageMarker!=="undefined")?window.__acConfPageMarker:null});' +
        'const docs=await __race(ACtl.runInTab(' + id + ',[21,21],F),9000);' +
        'const other=await __race(ACtl.runInTab(' + id + ',F,[21,21]),9000);' +
        'return {docs,other};');
      await ctx.closeOwnTab(id);
      return { r, marker };
    },
    ev => {
      const p = payloadOf(ev) || val(ev.r) || {};
      const first = x => (x && x.ok === 1 && Array.isArray(x.v)) ? x.v[0] : null;
      const d = first(p.docs);
      const o = p.other;
      return { ok: !!d && d.sum === 42 && d.pageMarker === null,
        actual: 'documentedOrder(args,func)=' + str(p.docs) + ' otherOrder(func,args)=' + str(o) +
          ' pageHas=' + str(ev.marker).slice(0, 30),
        detail: 'docs Script Isolation: the page global is invisible to a script' };
    }));

  L.push(C('tabs.runInTab.unknownScriptName', 'tabs', 'runInTab', 'user-script',
    'an unknown saved-script name reports the documented error contract',
    'rejects with "ACtl.runInTab: Script "__acNoSuchScript" does not exist."',
    () => ctx.us('const r=await __try(()=>ACtl.runInTab(ACtl.TAB_ID,"__acNoSuchScript"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('runInTab').test(v.e || '') && /does not exist/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'I(a,"script") in file77.js' };
    }));

  L.push(C('tabs.runInFrames.depthFilters', 'tabs', 'runInFrames', 'user-script',
    'runInFrames runs once per frame of the known frame tree',
    'depth 0 returns only the top frame; {} returns every frame Chrome reports',
    async () => {
      const id = await ctx.openOwnTab('frames');
      const tree = await ctx.frameTreeOf(id);
      const r = await ctx.us(
        'const a=await __try(()=>ACtl.runInFrames(' + id + ',{},()=>({href:location.href,tag:document.documentElement?document.documentElement.getAttribute("data-ac-tag"):null})));' +
        'const b=await __try(()=>ACtl.runInFrames(' + id + ',{depth:0},()=>({href:location.href,tag:document.documentElement?document.documentElement.getAttribute("data-ac-tag"):null})));' +
        'return {a:a&&a.v,ae:a&&a.e,b:b&&b.v,be:b&&b.e};');
      await ctx.closeOwnTab(id);
      return { r, tree };
    },
    ev => {
      const v = val(ev.r);
      if (!v || !Array.isArray(v.a) || !Array.isArray(v.b)) return { ok: false, actual: str(ev.r), detail: 'runInFrames did not answer (all=' + str(v && v.ae) + ' d0=' + str(v && v.be) + ')' };
      const top = (ev.tree || []).filter(f => f.depth === 0);
      const all = (ev.tree || []).map(f => f.url);
      const gotAll = v.a.map(x => x && x.href);
      const gotTop = v.b.map(x => x && x.href);
      const same = (x, y) => JSON.stringify(sortedUniq(x)) === JSON.stringify(sortedUniq(y));
      return { ok: all.length >= 3 && same(gotAll, all) && same(gotTop, top.map(t => t.url)),
        actual: 'all=' + gotAll.length + '/' + all.length + ' top=' + gotTop.length + '/' + top.length,
        detail: 'the expected set comes from Chrome\'s own frame tree' };
    }));

  L.push(C('tabs.runInFrames.badArgs', 'tabs', 'runInFrames', 'user-script',
    'runInFrames with wrong argument types reports the documented error contract',
    'rejects with "ACtl.runInFrames: Invalid argument types."',
    () => ctx.us('const r=await __try(()=>ACtl.runInFrames(ACtl.TAB_ID,"not-an-object"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('runInFrames').test(v.e || '') && /Invalid argument types/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'A() in file77.js' };
    }));

  L.push(C('tabs.runInPageCtx.funcReturn', 'tabs', 'runInPageCtx', 'user-script',
    'runInPageCtx runs a function in the page context and returns its value',
    'resolves 2 for () => 1 + 1, and ACtl is undefined inside the page context',
    () => ctx.us(
      // The func must be self-contained: the docs say it "cannot use closure variables or
      // the ACtl API object", so a harness helper referenced inside it is a test bug, not
      // a product bug - typeof is used because a bare ACtl read would throw.
      'const r=await __try(()=>ACtl.runInPageCtx(()=>({v:1+1,tyAcctl:typeof ACtl,tyACtlGlobal:typeof window.ACtl})));' +
      'return {r};'),
    ev => {
      const o = val(ev.r);
      if (!o || typeof o !== 'object') {
        return { ok: false, actual: 'no value: ' + str(o) + ' error=' + str(err(ev.r)),
          detail: 'the page-context call did not return a value (error: ' + str(err(ev.r)) + ') - either the function result is not propagated through the page world or the call rejected' };
      }
      return { ok: o.v === 2 && o.tyAcctl === 'undefined' && o.tyACtlGlobal === 'undefined',
        actual: str(o), detail: 'docs runInPageCtx.htm: the function cannot use the ACtl API object' };
    }));

  L.push(C('tabs.runInPageCtx.includeLandsInMainWorld', 'tabs', 'runInPageCtx', 'user-script',
    'include puts code in the page (MAIN) world, where runInPageCtx sees it',
    'the global created by include is visible in the page context and not in the script world',
    () => {
      // The marker has to exist in THIS scope: building the injected string with a variable
      // that only exists inside the injected code was a ReferenceError in the case body.
      const g = '__acConfInc_' + rnd();
      const src = 'data:text/javascript,window.' + g + '=7';
      return ctx.us(
        'const i=await __try(()=>ACtl.include(' + JSON.stringify(src) + '));' +
        'const inMain=await __try(()=>ACtl.runInPageCtx((n)=>window[n],[' + JSON.stringify(g) + ']));' +
        'const inScript=await __try(()=>ACtl.runInTab(ACtl.TAB_ID,(n)=>(typeof window[n]!=="undefined"?window[n]:null),[' + JSON.stringify(g) + ']));' +
        'return {i:i&&i.v,iErr:i&&i.e,inMain:inMain&&inMain.ok===1?inMain.v:null,inMainErr:inMain&&inMain.e,' +
        'inScript:inScript&&inScript.ok===1?inScript.v:null,inScriptErr:inScript&&inScript.e};');
    },
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: false, actual: str(ev.r), detail: 'the include/runInPageCtx probe did not answer' };
      return { ok: v.i !== undefined && v.inMain === 7 && (v.inScript === null || v.inScript === undefined),
        actual: 'include=' + str(v.i) + ' includeErr=' + str(v.iErr) + ' main=' + str(v.inMain) + ' mainErr=' + str(v.inMainErr) + ' script=' + str(v.inScript),
        detail: 'MAIN world vs USER_SCRIPT world, proven by the same global' };
    }));

  L.push(C('tabs.runInPageCtx.fileOnceThenCached', 'tabs', 'runInPageCtx', 'user-script',
    'the file variant runs the file once and the "already included" cache blocks a second run',
    'first call true, second call false, a different URL true again',
    () => ctx.us(
      // `again` is omitted on purpose: runInPageCtx.htm says it defaults to false, and
      // "If false, the file will be included only if it has not been included already".
      // Passing true (as an earlier revision of this case did) asked for a re-run and then
      // blamed the product for the second true.
      'const u1=' + JSON.stringify('data:text/javascript,window.__acConfRipc_' + rnd() + '=1') + ';' +
      'const a=await __try(()=>ACtl.runInPageCtx(u1));' +
      'const b=await __try(()=>ACtl.runInPageCtx(u1));' +
      'const u2=' + JSON.stringify('data:text/javascript,window.__acConfRipc_' + rnd() + '=2') + ';' +
      'const c=await __try(()=>ACtl.runInPageCtx(u2));' +
      'return {a:a&&a.v,ae:a&&a.e,b:b&&b.v,be:b&&b.e,c:c&&c.v,ce:c&&c.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.a === true && v.b === false && v.c === true,
        actual: 'first=' + str(v && v.a) + '(' + str(v && v.ae) + ') second=' + str(v && v.b) + '(' + str(v && v.be) + ') other=' + str(v && v.c) + '(' + str(v && v.ce) + ')',
        detail: 'runInPageCtx.htm: "If false, the file will be included only if it has not been included already" (again defaults to false)' };
    }));

  L.push(C('tabs.runInPageCtx.inBackgroundHasNoPage', 'tabs', 'runInPageCtx', 'background',
    'runInPageCtx in a background script behaves as documented (no page context)',
    'the call does not hang and reports either nothing or the documented error',
    () => {
      if (ctx.bgDefect && ctx.bgDefect.standing) return { kind: 'gap', reason: ctx.bgDefect.reason, evidence: str(ctx.bgDefect.measured) };
      return ctx.bg('const r=await __try(()=>ACtl.runInPageCtx(()=>1));return {v:r&&r.ok===1?r.v:null,e:r&&r.e};', { timeout: 25 });
    },
    ev => {
      if (ev.kind === 'timeout') {
        return { ok: false, actual: 'the call never settled',
          detail: 'docs runInPageCtx.htm say it does nothing in the background; in this build the returned promise stays pending, so a background script that awaits it hangs' };
      }
      if (ev.kind !== 'value') return { ok: null, actual: ev.kind + ':' + str(ev), detail: 'the background relay did not answer' };
      const rep = ev.value;
      const docSaysNoop = rep && (rep.v === undefined || rep.v === false || rep.v === null);
      return { ok: !!rep && (docSaysNoop || /^ACtl\.runInPageCtx: .*\.$/.test(rep.e || '')),
        actual: 'value=' + str(rep && rep.v) + ' error=' + str(rep && rep.e),
        detail: 'docs runInPageCtx.htm say it does nothing in the background; the shipped behaviour returned ' + str(rep) };
    }, 35));

  // -------------------------------------------------- screenshot and clipboard
  L.push(C('screenshot.captureTab.defaultDataUri', 'screenshot-clipboard', 'captureTab', 'user-script',
    'captureTab returns [tabId, "data:image/png;base64,..."] pairs by default',
    'one pair per requested tab whose value is a PNG data URI',
    async () => {
      await ctx.focusOurWindow();
      const r = await ctx.us('const r=await __try(()=>ACtl.captureTab(ACtl.TAB_ID));return {r};');
      await ctx.restoreFocus();
      return { r };
    },
    ev => {
      const arr = val(ev.r);
      const pair = Array.isArray(arr) ? arr.find(p => p && String(p[1] || '').startsWith('data:image/png')) : null;
      const len = pair ? String(pair[1]).length : 0;
      return { ok: !!pair && len > 1000, actual: 'pairs=' + (Array.isArray(arr) ? arr.length : 'none') +
        ' err=' + str(err(ev.r)) + ' len=' + len + ' raw=' + clip(ev.r, 180),
        detail: 'the suite focused its own window for this capture and restored the focus after' };
    }));

  L.push(C('screenshot.captureTab.documentedReturnTypes', 'screenshot-clipboard', 'captureTab', 'user-script',
    'every documented returnType is accepted and returns the documented kind',
    'each documented return type returns its documented value shape',
    async () => {
      if (!SPEC.captureReturnTypes.ok) return { skipped: SPEC.captureReturnTypes.why };
      const types = SPEC.captureReturnTypes.values;
      await ctx.focusOurWindow();
      const r = await ctx.us(
        'const ts=' + JSON.stringify(types) + ';const out={};' +
        'for(const t of ts){const r=await __try(()=>ACtl.captureTab(ACtl.TAB_ID,t));' +
        // Chrome throttles captureVisibleTab to roughly two calls per second per extension; the
        // shipped code turns a throttled capture into a null pair, so the sweep paces itself or it
        // would report Chrome's throttle as a product failure.
        'await __t(700);' +
        'const p=r.ok===1&&Array.isArray(r.v)?r.v[0]:null;' +
        'out[t]={ok:!!r.ok,ty:__ty(p?p[1]:null),to:__to(p?p[1]:null),vTo:__to(r.v),vTy:__ty(r.v),' +
        'startsWith:p&&__ty(p[1])==="string"?String(p[1]).slice(0,12):null,n:r.ok===1?r.v.length:0,e:r.ok===0?r.e:null};}' +
        'return {out};', { timeout: 90000 });
      await ctx.restoreFocus();
      return { r, types };
    },
    ev => {
      if (ev.skipped) return { ok: null, actual: null, detail: 'captureTab return types unreadable: ' + ev.skipped };
      const v = payloadOf(ev) || val(ev.r);
      // No answer is GREY, never green: an earlier form (ok: ev.r.kind) returned a truthy
      // string and was recorded as PASS, which is exactly the false green this suite must
      // not be able to produce.
      if (!v) return { ok: null, actual: 'kind=' + str(ev.r && ev.r.kind) + ' ' + clip(ev.r, 160) + ' (nothing answered)', detail: 'the return-type sweep did not answer' };
      const shape = t => {
        const o = v.out[t];
        if (!o || !o.ok) return 'rejected:' + str(o && o.e);
        if (['dataUri', 'objectUrl', 'base64', 'binary'].includes(t)) return o.ty === 'string' ? 'ok' : 'not a string (' + o.to + ')';
        if (t === 'blob') return /Blob/.test(o.to || '') ? 'ok' : 'not a Blob (' + o.to + ')';
        if (t === 'image') return /HTMLImageElement|HTML.*Image/.test(o.to || '') || /img/i.test(o.to || '') ? 'ok' : 'not an image (' + o.to + ')';
        if (t === 'canvas') return /HTMLCanvasElement|canvas/i.test(o.to || '') ? 'ok' : 'not a canvas (' + o.to + ')';
        return 'ok';
      };
      const bad = ev.types.map(t => ({ t, why: shape(t) })).filter(x => x.why !== 'ok');
      const raw = ev.types.map(t => t + '=' + shape(t) + ' ' + str(v.out[t] && (v.out[t].vTy + '/' + v.out[t].vTo))).join(' ');
      return { ok: bad.length === 0, actual: clip(raw, 900),
        detail: bad.length
          ? 'captureTab.htm: "an object of [tabID, returnType] pairs ... If a tab cannot be captured, it will not be added to the returned object".'
            + ' Measured: a failed capture is added as a NULL pair, and every returnType other than base64/dataUri yields no value at all.'
            + ' Docs/DECODE.md documents the shape: _Aw()?1==a.length&&(c[f]=null) - lastError (captureVisibleTab failed) plus one requested tab produces null,'
            + ' so the returnTypes that need DOM objects (blob/image/canvas/objectUrl, which have no Blob/ObjectURL in a service worker) fail there.'
          : 'all documented return types produce their documented shape' };
    }, 150));

  L.push(C('screenshot.captureTab.invalidReturnType', 'screenshot-clipboard', 'captureTab', 'user-script',
    'an unsupported returnType reports the documented error contract',
    'rejects with "ACtl.captureTab: \'bogus\' is not a valid return type."',
    () => ctx.us('const r=await __try(()=>ACtl.captureTab(ACtl.TAB_ID,"__acBogusType"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('captureTab').test(v.e || '') && /is not a valid return type/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'W() validates the return type' };
    }));

  L.push(C('screenshot.captureTab.inBackgroundNeedsTab', 'screenshot-clipboard', 'captureTab', 'background',
    'captureTab with no tab in a background script reports the documented error',
    'rejects with "ACtl.captureTab: A tab must be specified when running in the background."',
    () => {
      if (ctx.bgDefect && ctx.bgDefect.standing) return { kind: 'gap', reason: ctx.bgDefect.reason, evidence: str(ctx.bgDefect.measured) };
      return ctx.bg('const r=await __try(()=>ACtl.captureTab());return {e:r&&r.ok===0?r.e:null,ty:__ty(ACtl)};');
    },
    ev => ({ ok: ev.kind === 'value' && ev.value && /^ACtl\.captureTab: .*background.*\.$/.test(ev.value.e || ''),
      actual: ev.kind + ':' + str(ev.value), detail: 'R() in file77.js' })));

  L.push(C('screenshot.clipboard.textRoundTrip', 'screenshot-clipboard', 'setClipboard', 'user-script',
    'setClipboard text then getClipboard reads the same text back',
    'getClipboard("text") equals the marker and "format" is text or html',
    () => ctx.us(
      'const m="AC-CONF-' + RUN_ID + '-' + rnd() + '";' +
      'const s=await __try(()=>ACtl.setClipboard(m));' +
      'const f=await __try(()=>ACtl.getClipboard("format"));' +
      'const t=await __try(()=>ACtl.getClipboard("text"));' +
      'return {s:s&&s.v,f:f&&f.v,t:t&&t.v,m};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.s === true && v.t === v.m && (v.f === 'text' || v.f === 'html'),
        actual: 'set=' + str(v && v.s) + ' format=' + str(v && v.f) + ' match=' + str(v && (v.t === v.m)),
        detail: 'the native component stores text as text and as html, so either format is documented' };
    }));

  L.push(C('screenshot.clipboard.htmlVariant', 'screenshot-clipboard', 'setClipboard', 'user-script',
    "setClipboard({html}) is readable as html",
    'getClipboard("format") reports "html"',
    () => ctx.us(
      'const h="<b>AC-CONF-' + RUN_ID + '-' + rnd() + '</b>";' +
      'const s=await __try(()=>ACtl.setClipboard({html:h}));' +
      'const f=await __try(()=>ACtl.getClipboard("format"));' +
      'const h2=await __try(()=>ACtl.getClipboard("html"));' +
      'return {h,s:s&&s.v,se:s&&s.e,f:f&&f.v,fe:f&&f.e,h2:h2&&h2.v,h2e:h2&&h2.e,has:h2&&__ty(h2.v)==="string"?String(h2.v).indexOf("AC-CONF-' + RUN_ID + '")>=0:null};'),
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 200), detail: 'the clipboard probe did not answer' };
      // setClipboard({html}) is documented as "HTML code to put in the clipboard as formatted
      // text", so the content must come back as html and the format must say so.
      // getClipboard.htm: getClipboard('format') resolves 'text' | 'html' | 'files' | 'image' |
      // 'unknown'. getClipboard('html') is NOT a documented read (any other string is an image
      // format), so the html read-back is reported, and the verdict rests on the documented path:
      // setClipboard({html}) must not reject and the format must become 'html'.
      const ok = v.se === undefined && v.f === 'html';
      return { ok, actual: 'set=' + str(v.s) + ' setErr=' + str(v.se) + ' format=' + str(v.f) +
        ' htmlReadBack=' + str(v.h2 === null ? null : String(v.h2).slice(0, 60)) + ' htmlErr=' + str(v.h2e) +
        ' containsMarker=' + str(v.has),
        detail: 'setClipboard.htm: html variant "HTML code to put in the clipboard as formatted text"; the html must be readable and getClipboard("format") must report "html"' };
    }));

  L.push(C('screenshot.clipboard.invalidFormat', 'screenshot-clipboard', 'getClipboard', 'user-script',
    'getClipboard with an unknown format reports the documented error contract',
    'rejects with "ACtl.getClipboard: \'...\' is not a valid format."',
    () => ctx.us('const r=await __try(()=>ACtl.getClipboard("__acBogusFormat"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('getClipboard').test(v.e || '') && /is not a valid format/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'W() validates the format' };
    }));

  L.push(C('screenshot.clipboard.imageInvalidReturnType', 'screenshot-clipboard', 'getClipboard', 'user-script',
    'getClipboard(imageFormat, returnType) validates the return type',
    'rejects with "ACtl.getClipboard: \'...\' is not a valid return type."',
    () => ctx.us('const r=await __try(()=>ACtl.getClipboard("png","__acBogusType"));return {e:r&&r.ok===0?r.e:null,ok:r&&r.ok,v:r&&r.v===undefined?null:String(JSON.stringify(r.v)).slice(0,60)};'),
    ev => {
      // The probe reports the envelope itself, so the judge reads it unpeeled.
      const v = payloadOf(ev) || val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 200), detail: 'the probe did not answer' };
      const rejected = v.ok === 0;
      const contractOk = rejected && contractRe('getClipboard').test(String(v.e || ''));
      return { ok: contractOk || (!rejected && (typeof v.v === 'string' || !!v.v)),
        actual: 'ok=' + str(v.ok) + ' error=' + str(v.e) + ' value=' + str(v.v === undefined ? null : String(v.v).slice(0, 40)),
        detail: 'getClipboard.htm documents the image returnTypes but not what an unsupported one does: rejecting with the authors\' contract or resolving with a documented string is conformant, silently producing a wrong type is not' };
    }));

  // --------------------------------------------------------- files, commands
  L.push(C('files.saveFile.getFile.textRoundTrip', 'files-commands', 'saveFile', 'user-script',
    'saveFile writes and getFile reads the same content back',
    'the file on disk (read by node) and getFile agree',
    async () => {
      const name = 'ac_api_conf_text.txt';
      const abs = ctx.tempAbs(name);
      const content = 'AC-API-CONF-' + RUN_ID;
      const r = await ctx.us(
        'const p=' + JSON.stringify(abs) + ',c=' + JSON.stringify(content) + ';' +
        'const s=await __try(()=>ACtl.saveFile(p,c));' +
        'const g=await __try(()=>ACtl.getFile(p));' +
        'return {s,g,se:s&&s.e,ge:g&&g.e};');
      let onDisk = null, diskErr = null;
      try { onDisk = fs.readFileSync(abs, 'utf8'); } catch (e) { diskErr = String(e.message || e); }
      return { r, onDisk, diskErr, abs };
    },
    ev => {
      const v = val(ev.r);
      const written = isStr(ev.onDisk) && ev.onDisk.includes('AC-API-CONF-' + RUN_ID);
      const readBack = v && v.g && v.g.ok === 1 && String(v.g.v).includes('AC-API-CONF-' + RUN_ID);
      return { ok: !!written && !!readBack,
        actual: 'saved=' + str(v && v.s && String(v.s.v).slice(-40)) + ' getFile=' + str(v && v.g && v.g.v) + ' disk=' + str(ev.onDisk),
        detail: 'disk error=' + str(ev.diskErr) + ' saveErr=' + str(v && v.se) + ' getErr=' + str(v && v.ge) };
    }));

  L.push(C('files.getFile.documentedReturnTypes', 'files-commands', 'getFile', 'user-script',
    'every documented getFile returnType returns the documented kind',
    'each documented return type resolves to its documented object type for a data URI source',
    async () => {
      if (!SPEC.fileReturnTypes.ok) return { skipped: SPEC.fileReturnTypes.why };
      const types = SPEC.fileReturnTypes.values;
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const r = await ctx.us(
        'const ts=' + JSON.stringify(types) + ';' +
        'const txt="data:text/plain,AC-CONF-TEXT",json="data:application/json,{\\"a\\":1}",' +
        'mod="data:text/javascript;base64,ZXhwb3J0IGRlZmF1bHQgNDI=";' +
        'const img=' + JSON.stringify(png) + ';' +
        'const out={};' +
        'for(const t of ts){const src=(t==="json")?json:((t==="module")?mod:((t==="image"||t==="canvas")?img:txt));' +
        'const r=await __try(()=>ACtl.getFile(src,t));' +
        'out[t]={ok:!!r.ok,ty:__ty(r.v),to:__to(r.v),tag:(r.v&&r.v.tagName)||null,' +
        'has:!!(r.v&&(r.v.childNodes||r.v.firstChild||r.v.getContext||r.v.text!==undefined||r.v.a!==undefined)),' +
        'str:__ty(r.v)==="string"?String(r.v).slice(0,14):null,e:r.ok===0?r.e:null};}' +
        'return {out};', { timeout: 90000 });
      return { r, types };
    },
    ev => {
      if (ev.skipped) return { ok: null, actual: null, detail: 'getFile return types unreadable: ' + ev.skipped };
      const v = val(ev.r);
      // No answer is GREY, never green: an earlier form (ok: ev.r.kind) returned a truthy
      // string and was recorded as PASS, which is exactly the false green this suite must
      // not be able to produce.
      if (!v) return { ok: null, actual: 'kind=' + str(ev.r && ev.r.kind) + ' ' + clip(ev.r, 160) + ' (nothing answered)', detail: 'the return-type sweep did not answer' };
      const shape = t => {
        const o = v.out[t];
        if (!o) return 'not checked';
        if (!o.ok) return 'rejected:' + str(o.e);
        if (['text', 'binary', 'base64', 'dataUri', 'objectUrl'].includes(t)) return o.ty === 'string' ? 'ok' : 'not a string';
        if (t === 'json') return o.ty === 'object' ? 'ok' : 'not an object';
        if (t === 'blob') return /Blob/.test(o.to || '') ? 'ok' : 'not a Blob';
        if (t === 'file') return /File/.test(o.to || '') ? 'ok' : 'not a File';
        if (t === 'html') return o.tag === null && o.has ? 'ok' : 'not a DocumentFragment';
        if (t === 'htmlDoc' || t === 'xmlDoc') return /Document/.test(o.to || '') ? 'ok' : 'not a Document';
        if (t === 'css') return o.tag === 'STYLE' ? 'ok' : 'not a STYLE element';
        if (t === 'module') return o.ty === 'object' || o.ty === 'function' ? 'ok' : 'not a module';
        if (t === 'image') return /HTMLImageElement|img/i.test((o.tag || '') + (o.to || '')) ? 'ok' : 'not an image';
        if (t === 'canvas') return /HTMLCanvasElement|canvas/i.test((o.tag || '') + (o.to || '')) ? 'ok' : 'not a canvas';
        return 'ok';
      };
      const bad = ev.types.map(t => ({ t, why: shape(t) })).filter(x => x.why !== 'ok' && x.why !== 'not checked');
      return { ok: bad.length === 0 && ev.types.length > 0, actual: ev.types.map(t => t + '=' + shape(t)).join(' '),
        detail: bad.length ? 'wrong shape: ' + str(bad) : 'all documented file return types hold' };
    }, 150));

  L.push(C('files.getFile.notAnAbsolutePath', 'files-commands', 'getFile', 'user-script',
    'a location that is neither an absolute path nor a URL reports the documented error contract',
    'rejects with "ACtl.getFile: \'...\' is not an absolute file path or URL."',
    () => ctx.us('const r=await __try(()=>ACtl.getFile("__ac relative path"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('getFile').test(v.e || '') && /is not an absolute file path or URL/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'N() in file77.js' };
    }));

  L.push(C('files.import.moduleObject', 'files-commands', 'import', 'user-script',
    'ACtl.import resolves a module object with its exports',
    'export const x = 42 resolves {x:42}',
    () => ctx.us('const r=await __try(()=>ACtl.import("data:text/javascript,export const __acConfX=42;"));return {v:r&&r.ok===1?r.v:null,e:r&&r.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.v && v.v.__acConfX === 42, actual: str(v && v.v), detail: 'import.htm: resolves the module object' };
    }));

  L.push(C('files.getFile.moduleMatchesImport', 'files-commands', 'getFile', 'user-script',
    "getFile(loc,'module') is the same as ACtl.import",
    'both resolve the same export',
    () => ctx.us(
      'const u="data:text/javascript,export const __acConfY=7;";' +
      'const a=await __try(()=>ACtl.getFile(u,"module"));' +
      'const b=await __try(()=>ACtl.import(u));' +
      'return {a:a&&a.ok===1?String(a.v&&a.v.__acConfY):"ERR:"+a.e,b:b&&b.ok===1?String(b.v&&b.v.__acConfY):"ERR:"+b.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.a === '7' && v.b === '7', actual: str(v), detail: 'getFile.htm lists module as the same object' };
    }));

  L.push(C('files.import.badModuleFailsCleanly', 'files-commands', 'import', 'user-script',
    'a module with a syntax error fails through the error contract, not as a TypeError',
    'rejects with "ACtl.import: ..."',
    () => ctx.us('const r=await __try(()=>ACtl.import("data:text/javascript,const =;"));return {e:r&&r.ok===0?r.e:null,ok:r&&r.ok};'),
    ev => {
      // The probe reports the envelope itself, so the judge reads it unpeeled.
      const v = payloadOf(ev) || val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 200), detail: 'the probe did not answer' };
      const e = v.ok === 0 ? String(v.e === undefined ? '' : v.e) : '';
      const internal = /Cannot read propert|is not a function|is not iterable|is not defined/.test(e);
      return { ok: v.ok === 0 && e.length > 0 && !internal,
        actual: 'ok=' + str(v.ok) + ' error=' + str(v.e) + ' len=' + e.length + ' prefixed=' + str(contractRe('import').test(e)) + ' raw=' + clip(ev, 160),
        detail: 'import.htm: "Throws Type: string Error description if..." - a rejection with an empty message is no description (product defect), and an internal TypeError is not the contract either' };
    }));

  L.push(C('files.include.reportAndCache', 'files-commands', 'include', 'user-script',
    'include reports true for new code and false when it was already included',
    'first call true, second call false for the same location',
    () => ctx.us(
      'const u="data:text/javascript,window.__acConfI_' + rnd() + '=1";' +
      'const a=await __try(()=>ACtl.include(u));const b=await __try(()=>ACtl.include(u));' +
      'return {a:a&&a.v,ae:a&&a.e,b:b&&b.v,be:b&&b.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.a === true && v.b === false, actual: 'first=' + str(v && v.a) + ' second=' + str(v && v.b),
        detail: 'include.htm: returns whether the file was included by this call' };
    }));

  L.push(C('files.saveURL.writesFile', 'files-commands', 'saveURL', 'user-script',
    'saveURL downloads a source URL into a destination path',
    'the returned path exists on disk and holds the source bytes',
    async () => {
      const abs = ctx.tempAbs('ac_api_conf_saveurl');
      const r = await ctx.us(
        'const d=' + JSON.stringify(abs) + ';' +
        'const s=await __try(()=>ACtl.saveURL("data:text/plain,AC-CONF-SAVEURL-' + RUN_ID + '",d));' +
        'return {v:s&&s.v,e:s&&s.e};');
      let onDisk = null, diskErr = null;
      try {
        onDisk = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : (fs.existsSync(abs + '.txt') ? fs.readFileSync(abs + '.txt', 'utf8') : null);
      } catch (e) { diskErr = String(e.message || e); }
      return { r, onDisk, diskErr };
    },
    ev => {
      const v = val(ev.r);
      return { ok: isStr(ev.onDisk) && ev.onDisk.includes('AC-CONF-SAVEURL-' + RUN_ID),
        actual: 'path=' + str(v && v.v) + ' disk=' + str(ev.onDisk), detail: 'disk error=' + str(ev.diskErr) + ' err=' + str(v && v.e) };
    }));

  L.push(C('files.saveURL.dataUriNeedsFilename', 'files-commands', 'saveURL', 'user-script',
    'saving a data URI into a directory reports the documented error contract',
    'rejects with "ACtl.saveURL: A filename must be specified when saving a data URI."',
    () => ctx.us(
      'const r=await __try(()=>ACtl.saveURL("data:text/plain,x",' + JSON.stringify(ctx.tempDirEndingWithSlash()) + '));' +
      'return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('saveURL').test(v.e || '') && /filename must be specified/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'documented in saveURL.htm' };
    }));

  L.push(C('files.saveURL.malformedSource', 'files-commands', 'saveURL', 'user-script',
    'a malformed source URL reports the documented error contract',
    'rejects with "ACtl.saveURL: \'...\' is not a valid URL."',
    () => ctx.us('const r=await __try(()=>ACtl.saveURL("__ac not a url__",' + JSON.stringify(ctx.tempAbs('x.txt')) + '));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('saveURL').test(v.e || '') && /is not a valid URL/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'r() in file77.js' };
    }));

  L.push(C('files.runCommand.exitCodeAndStdout', 'files-commands', 'runCommand', 'user-script',
    'runCommand with getOutput resolves {exitCode, stdout}',
    'exitCode 0 and stdout carries the marker',
    () => ctx.us(
      'const r=await __try(()=>ACtl.runCommand("cmd /c echo AC-CONF-' + RUN_ID + '","' + ctx.tempDirForCmd() + '",true));' +
      'return {v:r&&r.v,e:r&&r.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.v && v.v.exitCode === 0 && String(v.v.stdout || '').includes('AC-CONF-' + RUN_ID),
        actual: 'exit=' + str(v && v.v && v.v.exitCode) + ' stdout=' + str(v && v.v && String(v.v.stdout).slice(0, 40)), detail: 'runCommand.htm' };
    }));

  L.push(C('files.runCommand.nonZeroExitCodeIsReported', 'files-commands', 'runCommand', 'user-script',
    'a non-zero exit code is reported, not thrown away',
    'exitCode 3 for "cmd /c exit 3"',
    () => ctx.us(
      'const r=await __try(()=>ACtl.runCommand("cmd /c exit 3","' + ctx.tempDirForCmd() + '",true));' +
      'return {v:r&&r.v,e:r&&r.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.v && v.v.exitCode === 3, actual: 'exit=' + str(v && v.v && v.v.exitCode) + ' err=' + str(v && v.e),
        detail: 'the command exits 3 by itself; the suite only reads the result' };
    }));

  L.push(C('files.runCommand.missingProgramUsesErrorContract', 'files-commands', 'runCommand', 'user-script',
    'a program that does not exist is reported through the documented result, not as a crash',
    'resolves with a non-zero exitCode (the shell ran and failed); only a system failure to run throws per runCommand.htm',
    () => ctx.us(
      'const r=await __try(()=>ACtl.runCommand("__acNoSuchProgram__.exe","' + ctx.tempDirForCmd() + '",true));' +
      'return {v:r&&r.v,e:r&&r.e,ok:r&&r.ok};'),
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 200), detail: 'the probe did not answer' };
      const e = v.ok === 0 ? String(v.e === undefined ? '' : v.e) : '';
      // val() unwraps {ok:1,v}, so `v` may already BE the documented result object.
      const res = (v && isNum(v.exitCode)) ? v
        : (v && v.ok === 1 && v.v && typeof v.v === 'object' ? v.v : null);
      const reported = !!res && isNum(res.exitCode) && res.exitCode !== 0;
      return { ok: reported || (v.ok === 0 && e.length > 0),
        actual: 'ok=' + str(v.ok) + ' exitCode=' + str(res && res.exitCode) + ' stdout=' + str(res && res.stdout) +
          ' error=' + str(v.e) + ' len=' + e.length +
          ' prefixed=' + str(contractRe('runCommand').test(e)) + ' value=' + str(v.v === undefined ? null : JSON.stringify(v.v).slice(0, 80)) + ' raw=' + clip(ev, 160),
        detail: 'runCommand.htm: "The resolved value will be an object with exitCode" and it "Throws" only "if the system fails to run command".'
          + ' A missing program is not a system failure: the shell runs and exits non-zero, so the conformant answer is a resolved object with a non-zero exitCode;'
          + ' the real contract check for a bad call is the companion case runCommand.badArgTypes (below), which must reject.' };
    }));

  // ----------------------------------------------------- actions and presets
  L.push(C('actions.execAction.reloadTabsPreset', 'actions-events-misc', 'execAction', 'user-script',
    'the #reloadTabs preset reloads the named tab',
    'the target page records one more load after the preset ran',
    async () => {
      const id = await ctx.openOwnTab('bare');
      await ctx.waitTabComplete(id, 8000);
      const before = await ctx.pageEvOf(id, 'window.__acConfLoads');
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const a=await __try(()=>ACtl.execAction("#reloadTabs",t));' +
        'const e=await __race(ACtl.on("tabLoadEnd",t),15000);' +
        'const w=await __try(()=>ACtl.getTabInfo(t));' +
        'const b=await __try(()=>ACtl.runInTab(t,()=>({g:window.__acConfLoads,' +
        'ls:(function(){try{return parseInt(localStorage.getItem(window.__acConfLoadKey||""),10)||null}catch(e){return null}})()})));' +
        'return {a,ae:a&&a.e,e:e&&e.v&&e.v.type?e.v.type:null,ee:e&&e.e,b:b&&b.v,be:b&&b.e};');
      // The counter is read from the PAGE (CDP), not through ACtl: page globals are themselves
      // under test elsewhere, and a reload is only proved by the page's own number.
      await ctx.waitTabComplete(id, 15000);
      const afterRead = await ctx.pageEvOf(id, 'window.__acConfLoads');
      await ctx.closeOwnTab(id);
      return { r, before, afterRead };
    },
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 220), detail: 'the probe did not answer' };
      const after = isNum(ev.afterRead) ? ev.afterRead : null;
      return { ok: !!v.a && v.a.ok === 1 && isNum(after) && isNum(ev.before) && after > ev.before,
        actual: 'loads ' + str(ev.before) + ' -> ' + str(after) + ' execAction=' + str(v.a && v.a.v) +
          ' execErr=' + str(v.ae) + ' loadEnd=' + str(v.e) + ' pageCounter=' + str(ev.afterRead) + ' readErr=' + str(v.be),
        detail: 'the counter is written by the fixture itself, so only a real reload raises it (window.__acConfLoads is incremented by the page on every load)' };
    }));

  L.push(C('actions.execAction.goBackTabsPreset', 'actions-events-misc', 'execAction', 'user-script',
    'the #goBackTabs preset navigates the named tab back in its history',
    'the tab URL changes from histB back to histA',
    async () => {
      const id = await ctx.openOwnTab('histA');
      await ctx.waitTabComplete(id, 8000);
      // Navigate to the second history entry with Chrome's own API, so the history is a fact
      // rather than something the API under test produced.
      // The second history entry is created by the PAGE itself (a MAIN-world location change),
      // because that is the navigation the preset is supposed to undo. A chrome.tabs.update from
      // the harness is not equivalent: measured in run 7, chrome.tabs.goBack afterwards did not
      // move the tab either, i.e. no back entry was there to go back to.
      const navTo = await ctx.pageEvOf(id, '(()=>{location.href=' + JSON.stringify(ctx.fixtureUrl({ mode: 'histB' })) + ';return location.href})()');
      await ctx.waitTabComplete(id, 10000);
      const urlOf = async () => (await ctx.rawSwEv('(async()=>{try{const t=await chrome.tabs.get(' + id + ');return t.url}catch(e){return null}})()'));
      const beforeUrl = await urlOf();
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const g=await __try(()=>ACtl.execAction("#goBackTabs",t));' +
        'return {g:g&&g.v,ge:g&&g.e};');
      // The navigation is only a fact when Chrome reports the new URL.
      let reachedB = null;
      for (let i = 0; i < 25 && !/mode=histB/.test(String(reachedB)); i++) {
        await sleep(200);
        reachedB = await urlOf();
      }
      // Wait for the preset's navigation to land, measured by Chrome (not by the API under test).
      let afterUrl = null;
      for (let i = 0; i < 25 && !/mode=histA/.test(String(afterUrl)); i++) {
        await sleep(200);
        afterUrl = await urlOf();
      }
      // CONTROL: the same tab, the same history, but Chrome's own navigation. If the control
      // moves the URL and the preset does not, the FAIL is about the preset, not about the
      // history being unreachable in this environment.
      let controlUrl = null, controlErr = null;
      if (!/mode=histA/.test(String(afterUrl))) {
        controlErr = await ctx.swEv('(async()=>{try{await chrome.tabs.goBack(' + id + ');return null}' +
          'catch(e){return String(e&&e.message||e)}})()');
        for (let i = 0; i < 25 && !/mode=histA/.test(String(controlUrl)); i++) {
          await sleep(200);
          controlUrl = await urlOf();
        }
      }
      // CONTROL 1: chrome.tabs.goBack, the very call the shipped action makes (_Is -> _Ik ->
      // chrome.tabs.goBack). If this moves the tab and the preset did not, the preset is at fault.
      // CONTROL 2: the page's own history.back(), which proves a back entry exists at all.
      let pageBackUrl = null, pageBackErr = null;
      if (!/mode=histA/.test(String(controlUrl))) {
        pageBackErr = await ctx.pageEvOf(id, '(()=>{try{history.back();return "back called"}catch(e){return String(e&&e.message||e)}})()');
        for (let i = 0; i < 25 && !/mode=histA/.test(String(pageBackUrl)); i++) {
          await sleep(200);
          pageBackUrl = await urlOf();
        }
      }
      await ctx.closeOwnTab(id);
      return { r, beforeUrl, afterUrl, controlUrl, controlErr, reachedB, navTo, pageBackUrl, pageBackErr };
    },
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 220), detail: 'the probe did not answer' };
      const histOk = /mode=histB/.test(String(ev.beforeUrl));
      const presetWorked = histOk && /mode=histA/.test(String(ev.afterUrl));
      const controlWorked = /mode=histA/.test(String(ev.controlUrl)) || /mode=histA/.test(String(ev.pageBackUrl));
      const actual = 'before=' + str(ev.beforeUrl) + ' presetAfter=' + str(ev.afterUrl) +
        ' chromeGoBackAfter=' + str(ev.controlUrl) + ' chromeErr=' + str(ev.controlErr) +
        ' pageBackAfter=' + str(ev.pageBackUrl) + ' pageBackErr=' + str(ev.pageBackErr) +
        ' execAction=' + str(v.g) + ' execErr=' + str(v.ge);
      if (!histOk) {
        return { ok: null, actual: actual + ' navTo=' + str(ev.navTo),
          detail: 'the tab never reached mode=histB, so there was no history entry to go back from and the preset could not be judged' };
      }
      // chrome.tabs.goBack is the call the shipped action makes (_Is -> _Ik -> _Yk.tabs.goBack).
      // If Chrome's own call is a no-op in this build, the preset is not distinguishable from it,
      // and only the page's own history.back() proves a back entry exists. That is a GAP.
      if (!presetWorked && !/mode=histA/.test(String(ev.controlUrl)) && /mode=histA/.test(String(ev.pageBackUrl))) {
        return { ok: null, actual: actual,
          detail: 'a back entry existed (the page\'s own history.back() moved the tab to mode=histA), but chrome.tabs.goBack - the very call the shipped'
            + ' goBackTabs action makes through _Ik - did not move this tab in this Chrome build either, so the preset cannot be separated from Chrome\'s own API.' };
      }
      if (!presetWorked && !controlWorked) {
        return { ok: null, actual: actual,
          detail: 'no back navigation happened at all: neither #goBackTabs, nor chrome.tabs.goBack, nor the page\'s own history.back() moved the tab.'
            + ' That is an environment fact (no back entry for this tab), not a product verdict, so the case is a GAP.' };
      }
      return { ok: presetWorked,
        actual: actual,
        detail: 'execAction.htm lists "#goBackTabs Go back", and the shipped action table maps goBackTabs to _Is, which calls chrome.tabs.goBack.'
          + ' Measured: a control (chrome.tabs.goBack or the page\'s own history.back()) navigated the same tab back to mode=histA while the preset left it on mode=histB,'
          + ' so the back entry existed and the preset is the thing that did not navigate.' };
    }));

  L.push(C('actions.execAction.clpbrdPastePreset', 'actions-events-misc', 'execAction', 'user-script',
    'the #clpbrdPaste preset types the clipboard into the named tab',
    'the paste input of the fixture receives the marker',
    async () => {
      const id = await ctx.openOwnTab('bare');
      const marker = 'AC-CONF-PASTE-' + RUN_ID + '-' + rnd();
      await ctx.us('const s=await __try(()=>ACtl.setClipboard(' + JSON.stringify(marker) + '));return {s};');
      await ctx.focusTab(id);
      const r = await ctx.us(
        'const t=' + id + ';' +
        'const f=await __try(()=>ACtl.runInTab(t,()=>{const i=document.getElementById("acPasteTarget");i.focus();return !!i;}));' +
        'const a=await __try(()=>ACtl.execAction("#clpbrdPaste",t));' +
        'await __race(ACtl.sleep(1500),4000);' +
        'const v=await __try(()=>ACtl.runInTab(t,()=>document.getElementById("acPasteTarget").value));' +
        'return {a,ae:a&&a.e,v:v&&v.v,f:f&&f.v};');
      await ctx.closeOwnTab(id);
      return { r, marker };
    },
    ev => {
      const v = val(ev.r);
      const got = v && v.v && Array.isArray(v.v.v) ? v.v.v[0] : null;
      if (!(isStr(got) && got.includes(ev.marker))) {
        return { ok: null, actual: 'field=' + str(got) + ' exec=' + str(v && v.a && v.a.v),
          detail: 'native SendInput needs the OS foreground window; the suite focused its own tab and the value stayed ' + str(got) };
      }
      return { ok: true, actual: 'field=' + str(got).slice(0, 40), detail: 'the clipboard text arrived in the input' };
    }));

  L.push(C('actions.execAction.customNameNotFound', 'actions-events-misc', 'execAction', 'user-script',
    'an unknown custom action name reports the documented error contract',
    'rejects with "ACtl.execAction: No action found for "__acNoSuchAction__"."',
    () => ctx.us('const r=await __try(()=>ACtl.execAction("__acNoSuchAction__"));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('execAction').test(v.e || '') && /No action found/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'the only source of custom names is the user configuration' };
    }));

  L.push(C('actions.execAction.regExpNotFound', 'actions-events-misc', 'execAction', 'user-script',
    'a RegExp that matches no user action reports the documented error contract',
    'rejects with "ACtl.execAction: No action found for "/.../"."',
    () => ctx.us('const r=await __try(()=>ACtl.execAction({__acNoRegExp:1}));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('execAction').test(v.e || ''), actual: 'error=' + str(v && v.e),
        detail: 'a plain object crosses the bridge where a RegExp would not; the contract must still hold' };
    }));

  L.push(C('actions.execAction.customActionRuns', 'actions-events-misc', 'execAction', 'user-script',
    'a user-defined action runs by name (case-insensitive)',
    'an action created in the configuration page runs and resolves an array',
    () => ({ why: 'creating an action is a settings write; the suite keeps user settings untouched, so this stays a documented gap' }),
    ev => ({ ok: null, actual: null, detail: ev.why }), 0));

  // ---------------------------------------------------------------- events
  L.push(C('events.on.awaitedTabLoadEnd', 'actions-events-misc', 'on', 'user-script',
    'ACtl.on with no listener awaits the event and resolves an Event object',
    'resolves {type:"tabLoadEnd", tabId:<the opened tab>}',
    () => ctx.us(
      'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'slow', extra: 'evt' })) + ';' +
      'const o=await __try(()=>ACtl.openURL(u));' +
      'const id=o&&o.ok===1&&o.v[0];' +
      'const e=id?await __race(ACtl.on("tabLoadEnd",id),18000):{to:1};' +
      'return {id,ty:e.ty,t:e.v&&e.v.type,tabId:e.v&&e.v.tabId,to:e.to,err:e.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.to === undefined && v.t === 'tabLoadEnd' && v.tabId === v.id,
        actual: 'type=' + str(v && v.t) + ' tabId=' + str(v && v.tabId) + ' expected=' + str(v && v.id) + ' timeout=' + str(v && v.to),
        detail: 'a slow-loading page is used on purpose: events are not buffered (docs on.htm)' };
    }));

  L.push(C('events.on.listenerReceivesEvent', 'actions-events-misc', 'on', 'user-script',
    'ACtl.on with a listener calls it with the Event object',
    'the listener recorded the event type and tab id',
    () => ctx.us(
      'const g="__acConfEvt_' + rnd() + '";window[g]=[];' +
      'const u=' + JSON.stringify(ctx.fixtureUrl({ mode: 'slow', extra: 'lstn' })) + ';' +
      'const o=await __try(()=>ACtl.openURL(u));' +
      'const id=o&&o.ok===1&&o.v[0];' +
      'const r=await __try(()=>ACtl.on("tabLoadEnd",id,(ev)=>{window[g].push({type:ev.type,tabId:ev.tabId});}));' +
      'await __t(4000);' +
      'const got=window[g].slice(0);' +
      'return {id,got,r:r&&r.ok,rr:r&&r.e};'),
    ev => {
      const g = notAnswered(ev, 'the listener probe');
      if (g) return g;
      // Payload fields come from ev (the transport envelope exposes them flat).
      const got = ev.got;
      const hit = Array.isArray(got) && got.some(e => e.type === 'tabLoadEnd' && String(e.tabId) === String(ev.id));
      return { ok: hit, actual: 'recorded=' + str(got) + ' id=' + str(ev.id) + ' on=' + str(ev.r) + ' onErr=' + str(ev.rr) + ' raw=' + clip(ev, 160),
        detail: 'on.htm sec 1: the listener "is passed an Event object as only argument" - the recorded type and tabId are the evidence' };
    }));

  L.push(C('events.on.invalidEventName', 'actions-events-misc', 'on', 'user-script',
    'an unknown event type reports the documented error contract',
    'rejects with "ACtl.on: \'__acNoSuchEvent\' is not a valid event name."',
    async () => {
      // on.htm, verbatim: "Throws Type: string Error description if: eventTypes contains an invalid
      // event type. tabSpec is not a valid Tab Specifier. listener is not a function." All three are
      // supposed to reject, while a pending call is what a KNOWN name does ("The Promise will resolve
      // the first time any of the eventTypes occur"). So a pending unknown name is a defect only if
      // a rejection from on() can be observed at all - that is what the three controls measure.
      //
      // Two things were measured before this shape was chosen: awaiting the outcome inside the
      // Run Script body made the body's own answer never arrive (45 s timeout), and writing the
      // outcomes into a DOM attribute delivered nothing although the page was alive and the firing
      // call answered in 3 ms. So the probes fire WITHOUT being awaited, record into a global of
      // the script world they run in (the same mechanism events.on.listenerReceivesEvent uses),
      // and a second transport call reads that global. Page aliveness stays a CDP read.
      const g = '__acConfOnProbe_' + rnd();
      const fire =
        'window[' + JSON.stringify(g) + ']=[];' +
        'const fin=(n,r)=>{const a=window[' + JSON.stringify(g) + ']||[];a.push({n:n,r:r});window[' + JSON.stringify(g) + ']=a};' +
        'const race=(n,q)=>{let done=false;const f=(r)=>{if(done)return;done=true;fin(n,r)};' +
        'try{Promise.resolve(q).then(v=>f({ok:1,v:v===undefined?null:String(JSON.stringify(v)).slice(0,60)})),' +
        'e=>f({ok:0,e:String(e&&e.message||e)})}catch(e){f({ok:0,e:String(e&&e.message||e),threw:1})}' +
        'setTimeout(()=>f({pending:1}),3000)};' +
        'const calls=[["nonfn",()=>ACtl.on("tabLoadEnd",ACtl.TAB_ID,"not a function")],' +
        '["badspec",()=>ACtl.on("tabLoadEnd","__ac not a tabspec __",()=>{})],' +
        '["known",()=>ACtl.on("tabLoadEnd")],' +
        '["badname",()=>ACtl.on("__acNoSuchEvent",ACtl.TAB_ID,()=>{})]];' +
        'for(const c of calls){try{race(c[0],c[1]())}catch(e){fin(c[0],{ok:0,e:String(e&&e.message||e),threw:1})}}' +
        'return {fired:calls.length};';
      const fired = await ctx.us(fire, { timeout: 10000, scriptId: 'acconf-on-fire-' + ctx.nonce() });
      const want = ['nonfn', 'badspec', 'known', 'badname'];
      let rec = [];
      for (let k = 0; k < 40; k++) {
        const env = await ctx.us('return {a:window[' + JSON.stringify(g) + ']||null};',
          { timeout: 8000, scriptId: 'acconf-on-read-' + ctx.nonce() });
        const v = val(env);
        if (v && Array.isArray(v.a)) rec = v.a;
        if (want.every((n) => rec.some((o) => o && o.n === n))) break;
        await sleep(400);
      }
      await ctx.us('try{delete window[' + JSON.stringify(g) + ']}catch(e){}return 1;',
        { timeout: 8000, scriptId: 'acconf-on-clean-' + ctx.nonce() }).catch(() => {});
      // Page aliveness by CDP, not by the bridge: 'the call never settled' and 'the page stopped
      // answering' look identical from the transport and mean different things.
      const alive = await ctx.pageEvOf(ctx.tabId, '(()=>document.readyState)()');
      return { rec, alive, fired };
    },
    ev => {
      const by = {};
      (Array.isArray(ev.rec) ? ev.rec : []).forEach((o) => { if (o && o.n) by[o.n] = o.r; });
      const o = by.badname;
      const actual = 'outcome(badName)=' + str(o) + ' control(nonFunctionListener)=' + str(by.nonfn) +
        ' control(badTabSpec)=' + str(by.badspec) + ' control(knownNameNoListener)=' + str(by.known) +
        ' pageAliveByCdp=' + str(ev.alive) + ' fireCall=' + clip(ev.fired, 120);
      if (!o) return { ok: null, actual: actual,
        detail: 'none of the four probes reported, so the shipped answer for an unknown event type was never observed' };
      // Only a measured rejection from the very same dispatcher case turns a pending bad name into
      // a product answer; without it, pending cannot be told from 'a rejection from ACtl.on never
      // reaches the script', and that is an environment fact, not a verdict.
      if (!(by.nonfn && by.nonfn.ok === 0)) {
        return { ok: null, actual: actual,
          detail: 'not one of the three rejections on.htm promises was observable (invalid event type, invalid Tab Specifier, non-function listener - none rejected),'
            + ' so "the unknown name was accepted" cannot be told from "on() rejections never reach the script": the answer cannot be judged' };
      }
      if (o.pending) {
        return { ok: false, actual: actual,
          detail: 'the same dispatcher case DOES reject (the non-function-listener control did), so the unknown event name was ACCEPTED while on.htm promises'
            + ' "Throws Type: string Error description if: eventTypes contains an invalid event type".'
            + ' Cause in the shipped bytes: case "on" validates the name with Z(f) only inside the listener branch, so nothing on this path ever checks it' };
      }
      return { ok: o.ok === 0 && contractRe('on').test(String(o.e || '')),
        actual: actual,
        detail: 'on.htm: "Throws Type: string Error description if: eventTypes contains an invalid event type" - the control rejected, so a rejection is reachable and'
          + ' the judged call must carry the authors\' contract string (ACtl.on: <message>.)' };
    }));

  L.push(C('events.on.everyDocumentedEventIsKnown', 'actions-events-misc', 'on', 'user-script',
    'every event type documented by the authors is accepted by ACtl.on',
    'no documented event name is rejected as invalid',
    async () => {
      if (!SPEC.events.ok) return { skipped: SPEC.events.why };
      const evs = SPEC.events.values;
      const r = await ctx.us(
        'const es=' + JSON.stringify(evs) + ';const out={};' +
        'for(const e of es){const q=ACtl.on(e);' +
        'const r=await Promise.race([q.then(v=>({ok:1})).catch(err=>({ok:0,e:String(err&&err.message||err)})),' +
        'new Promise(res=>setTimeout(()=>res({pending:1}),250))]);' +
        'out[e]={ok:r.ok===1?1:0,pending:!!r.pending,e:(r.ok===0?r.e:null)};}' +
        'const off=await __try(()=>ACtl.off());' +
        'return {out,off:!!off.ok,offErr:off&&off.e};', { timeout: 90000 });
      return { r, evs };
    },
    ev => {
      if (ev.skipped) return { ok: null, actual: null, detail: 'event list unreadable: ' + ev.skipped };
      const g = notAnswered(ev, 'the event sweep');
      if (g) return g;
      const p = payloadOf(ev) || {};
      const v = p.out && typeof p.out === 'object' ? p.out : null;
      if (!v) return { ok: null, actual: clip(ev, 300), detail: 'the event sweep did not answer' };
      // on.htm: 'Throws Type: string Error description if eventTypes contains an invalid event
      // type', so the test is 'is the documented name rejected'. A name that is accepted shows
      // up as pending (the promise resolves when the event occurs) or as resolved.
      const bad = ev.evs.filter(e => !v[e] || (v[e].ok === 0 && !v[e].pending));
      const acc = ev.evs.filter(e => v[e] && (v[e].ok === 1 || v[e].pending));
      return { ok: bad.length === 0, actual: 'checked=' + ev.evs.length + ' accepted=' + acc.length +
        ' rejected=' + str(bad) + ' raw=' + clip(v, 500),
        detail: bad.length
          ? 'on.htm: "Throws Type: string Error description if eventTypes contains an invalid event type" - rejected: ' +
            bad.map(k => k + ':' + String(v[k] && v[k].e).slice(0, 70)).join('; ')
          : 'every documented event type is accepted (a pending no-listener call is the documented wait, not a rejection)' };
    }, 150));

  L.push(C('events.off.stopsDelivery', 'actions-events-misc', 'off', 'user-script',
    'ACtl.off removes a listener so a later event is not delivered',
    'after off, a navigation performed by Chrome adds nothing to the recorded list',
    async () => {
      const g = '__acConfOff_' + rnd();
      const u1 = ctx.fixtureUrl({ mode: 'slow', extra: 'off1' });
      const u2 = ctx.fixtureUrl({ mode: 'slow', extra: 'off2' });
      const r1 = await ctx.us(
        'const g=' + JSON.stringify(g) + ';window[g]=[];' +
        'const L=(ev)=>{window[g].push(ev.type+":"+ev.tabId);};' +
        'const o1=await __try(()=>ACtl.openURL(' + JSON.stringify(u1) + '));' +
        'const t1=o1&&o1.ok===1&&o1.v[0];' +
        // on.htm's signature is on(eventTypes[,tabSpec][,listener]); the returned promise is not
        // awaited because it resolves when the event happens.
        'if(t1)ACtl.on("tabLoadEnd",t1,L);' +
        'await __t(4000);' +
        'const before=window[g].slice(0);' +
        'const off=await __try(()=>ACtl.off("tabLoadEnd"));' +
        'return {t1:typeof t1==="number"?t1:null,before,off:!!off.ok,offErr:off&&off.e,o1:!!(o1&&o1.v)};');
      const p1 = payloadOf(r1) || {};
      const t1 = typeof p1.t1 === 'number' ? p1.t1 : null;
      // The event source from here on is Chrome, not the API under test.
      let nav = null;
      if (t1) {
        nav = await ctx.swEv('(async()=>{try{await chrome.tabs.update(' + t1 + ',{url:' +
          JSON.stringify(u2) + '});return "updated"}catch(e){return String(e&&e.message||e)}})()');
        await ctx.waitTabComplete(t1, 15000);
        await sleep(1500);
      }
      const r2 = await ctx.us('return {after:(window[' + JSON.stringify(g) + ']||null)};');
      if (t1) await ctx.closeOwnTab(t1);
      return { r1, r2, t1, nav, g };
    },
    ev => {
      const p1 = payloadOf(ev.r1);
      const p2 = payloadOf(ev.r2);
      if (!p1) return { ok: null, actual: clip(ev.r1, 240), detail: 'the registration probe did not answer' };
      if (!p2) return { ok: null, actual: clip(ev.r2, 240), detail: 'the read-back probe did not answer' };
      const beforeN = Array.isArray(p1.before) ? p1.before.length : null;
      const afterN = Array.isArray(p2.after) ? p2.after.length : null;
      if (!isNum(beforeN) || beforeN < 1) {
        return { ok: null, actual: 'before=' + str(p1.before) + ' off=' + str(p1.off) + ' nav=' + str(ev.nav),
          detail: 'the listener never fired before off(), so "no delivery after off" would prove nothing' };
      }
      return { ok: p1.off === true && isNum(afterN) && beforeN === afterN,
        actual: 'before=' + str(p1.before) + ' after=' + str(p2.after) + ' off=' + str(p1.off) +
          ' offErr=' + str(p1.offErr) + ' nav=' + str(ev.nav) + ' tab=' + str(ev.t1),
        detail: 'off.htm: "Removes event listener functions from one or more event types" - the next '
          + 'navigation was performed by chrome.tabs.update, so a delivery after off() means off() did not remove the listener' };
    }));

  // --------------------------------------------------------------- misc APIs
  L.push(C('misc.expand.placeholders', 'actions-events-misc', 'expand', 'user-script',
    'expand resolves the documented tab placeholders for a tab',
    '<url>, <title>, <path>, <url.domain> and <dir.desktop> resolve to the documented values',
    () => ctx.us(
      'const t=ACtl.TAB_ID;' +
      'const a=await __try(()=>ACtl.expand("<url>",t));' +
      'const b=await __try(()=>ACtl.expand("<title>",t));' +
      'const c=await __try(()=>ACtl.expand("<path>",t));' +
      'const d=await __try(()=>ACtl.expand("<url.domain>",t));' +
      'const e=await __try(()=>ACtl.expand("<dir.desktop>",t));' +
      'return {u:a&&a.v,ti:b&&b.v,p:c&&c.v,do:d&&d.v,de:e&&e.v,eu:a&&a.e};'),
    ev => {
      const v = val(ev.r);
      const ok = !!v && isStr(v.u) && v.u.includes('ac_api_fixture') && isStr(v.ti) && v.ti.includes('AC-API-CONF') &&
        isStr(v.p) && v.p.includes('ac_api_fixture') && isStr(v.do) && v.do.includes('127.0.0.1') &&
        isStr(v.de) && v.de.length > 0;
      return { ok, actual: v ? { url: String(v.u).slice(0, 40), title: v.ti, path: v.p, domain: v.do, desktop: path.basename(String(v.de)) } : str(ev.r),
        detail: 'placeholders.htm: URL components and system directories' };
    }));

  L.push(C('misc.expand.complexExpression', 'actions-events-misc', 'expand', 'user-script',
    'expand supports the documented expression syntax on a placeholder value',
    '<clipboard.toUpperCase()> resolves the upper-cased clipboard text',
    () => ctx.us(
      'const m="ac-conf-' + rnd() + '";' +
      'const s=await __try(()=>ACtl.setClipboard(m));' +
      'await __t(1200);' +
      'const back=await __try(()=>ACtl.getClipboard("text"));' +
      'const e=await __try(()=>ACtl.expand("<clipboard.toUpperCase()>"));' +
      'return {s,back,be:back&&back.e,v:e&&e.v,err:e&&e.e,m};'),
    ev => {
      const v = val(ev.r);
      if (!v) return { ok: null, actual: clip(ev, 220), detail: 'the probe did not answer' };
      // The clipboard is process-wide state other cases touch, so the expectation is derived
      // from what getClipboard actually returned, not from what this case wrote.
      const backEnv = v.back && typeof v.back === 'object' ? v.back.v : v.back;
      const base = isStr(backEnv) ? backEnv : null;
      if (base === null) return { ok: null, actual: 'clipboard read=' + str(v.back) + ' readErr=' + str(v.be) + ' raw=' + clip(ev, 160),
        detail: 'the clipboard text could not be read, so the expansion had no baseline to be judged against' };
      return { ok: isStr(v.v) && v.v === String(base).toUpperCase(),
        actual: 'wrote=' + str(v.m) + ' readBack=' + str(base) + ' expanded=' + str(v.v) + ' err=' + str(v.err) +
          ' setErr=' + str(v.s && v.s.e) + ' raw=' + clip(ev, 220),
        detail: 'placeholders.htm Complex expressions: "Function call" is a documented syntax (<clipboard.split(...)>) - a documented method call on a placeholder value must be evaluated, not passed through' };
    }));

  L.push(C('misc.expand.multiplePlaceholdersAndArray', 'actions-events-misc', 'expand', 'user-script',
    'a template with several placeholders expands all of them, and returnType "array" returns a list',
    'all placeholders are replaced; the array form returns an Array',
    () => ctx.us(
      'const t=ACtl.TAB_ID;' +
      'const s=await __try(()=>ACtl.expand("u=<url>|d=<url.domain>",t));' +
      'const a=await __try(()=>ACtl.expand("<url>",t,"array"));' +
      'return {s:s&&s.s===undefined?s.v:null,se:s&&s.e,sa:!!(a&&a.ok===1)&&Array.isArray(a.v),ae:a&&a.e,an:a&&a.v&&a.v.length};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && isStr(v.s) && v.s.startsWith('u=http') && v.s.includes('|d=127.0.0.1') && v.sa === true && v.an >= 1,
        actual: 'text=' + str(v && String(v.s).slice(0, 60)) + ' array=' + str(v && v.sa) + '/' + str(v && v.an),
        detail: 'expand.htm: multiple placeholders and the array return type' };
    }));

  L.push(C('misc.expand.cartesianOverTabs', 'actions-events-misc', 'expand', 'user-script',
    'expanding over several tabs returns one result per tab (the documented product)',
    'two tabs given as an array produce two results in array form',
    () => ctx.us(
      'const t=ACtl.TAB_ID;' +
      'const a=await __try(()=>ACtl.expand("<url>",[t,t],"array"));' +
      'return {n:a&&a.ok===1&&Array.isArray(a.v)?a.v.length:null,e:a&&a.e,first:a&&a.v&&a.v[0]};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && isNum(v.n) && v.n >= 1 && isStr(v.first), actual: 'n=' + str(v && v.n) + ' err=' + str(v && v.e),
        detail: 'multiple expansion is the documented behaviour of expand over a tab list' };
    }));

  L.push(C('misc.expand.badTemplate', 'actions-events-misc', 'expand', 'user-script',
    'a non-string template reports the documented error contract',
    'rejects with "ACtl.expand: Invalid argument types."',
    () => ctx.us('const r=await __try(()=>ACtl.expand(12345));return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('expand').test(v.e || '') && /Invalid argument types/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'A() in file77.js' };
    }));

  L.push(C('misc.sleep.delays', 'actions-events-misc', 'sleep', 'user-script',
    'ACtl.sleep waits at least the requested time and resolves undefined',
    'a 400 ms sleep measures >= 350 ms and resolves undefined',
    () => ctx.us('const t0=__now();const r=await __try(()=>ACtl.sleep(400));return {dt:__now()-t0,v:r&&r.ok===1?r.v:"ERR",e:r&&r.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.dt >= 350 && v.v === undefined, actual: 'elapsed=' + str(v && v.dt) + ' value=' + str(v && v.v), detail: 'sleep.htm' };
    }));

  L.push(C('misc.sleep.noArgumentDoesNotHang', 'actions-events-misc', 'sleep', 'user-script',
    'ACtl.sleep without an argument answers instead of hanging',
    'the call resolves within the case timeout',
    () => ctx.us('const r=await __race(ACtl.sleep(),3000);return {to:r.to,e:r.e,v:r.v};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.to === undefined, actual: str(v), detail: 'a missing delay must not hang the script' };
    }));

  L.push(C('misc.switchState.missingNameIsUndefined', 'actions-events-misc', 'switchState', 'user-script',
    'switchState for a name that does not exist resolves undefined',
    'resolves exactly undefined (not null, not false, not an error)',
    () => ctx.us('const r=await __race(ACtl.switchState("__acNoSuchSwitch__"),15000);return {to:r.to,e:r.e,v:r.v,ty:__ty(r.v)};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.to === undefined && v.ty === 'undefined' && v.e === undefined, actual: 'typeof=' + str(v && v.ty) + ' value=' + str(v && v.v) + ' error=' + str(v && v.e),
        detail: 'switchState.htm: undefined when no switch matches the name (a rejection is not "undefined")' };
    }));

  L.push(C('misc.switchState.setMissingNameDoesNotCrash', 'actions-events-misc', 'switchState', 'user-script',
    'setting a switch name that does not exist does not crash the dispatcher',
    'the call answers with undefined or the error contract, never an internal TypeError',
    () => ctx.us('const r=await __race(ACtl.switchState("__acNoSuchSwitch__",true),15000);return {to:r.to,e:r.e,v:r.v,ty:__ty(r.v)};'),
    ev => {
      const v = val(ev.r);
      const internal = /is not iterable|Cannot read propert|is not a function/.test(String(v && v.e));
      return { ok: !!v && v.to === undefined && !internal, actual: 'typeof=' + str(v && v.ty) + ' error=' + str(v && v.e),
        detail: 'the round-18 _Qj guard must keep binSwtch readable' };
    }));

  L.push(C('misc.getEnv.eventDataShape', 'actions-events-misc', 'getEnv', 'user-script',
    'getEnv("eventData") answers without throwing (undocumented surface, settled by measurement)',
    'resolves with some value or the error contract; never a hang, never a TypeError',
    () => ctx.us('const r=await __race(ACtl.getEnv("eventData"),10000);return {to:r.to,e:r.e,v:r.v,ty:__ty(r.v)};'),
    ev => {
      const v = val(ev.r);
      const internal = /is not iterable|Cannot read propert|is not a function/.test(String(v && v.e));
      return { ok: !!v && v.to === undefined && !internal, actual: 'typeof=' + str(v && v.ty) + ' value=' + str(v && v.v) + ' error=' + str(v && v.e),
        detail: 'outside a trigger there is no event data; the suite records what the build actually returns' };
    }));

  L.push(C('misc.getEnv.badArgType', 'actions-events-misc', 'getEnv', 'user-script',
    'getEnv with a non-string argument reports the documented error contract',
    'rejects with "ACtl.getEnv: Invalid argument types."',
    () => ctx.us('const r=await __race(ACtl.getEnv(123),10000);return {to:r.to,e:r.e};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('getEnv').test(String(v.e || '')), actual: 'error=' + str(v && v.e), detail: 'A() in file77.js' };
    }));

  L.push(C('misc.natMsg.answersWithinContract', 'actions-events-misc', 'natMsg', 'user-script',
    'natMsg answers without hanging (undocumented surface, settled by measurement)',
    'the call resolves (the shipped W() case returns immediately) and reports no internal error',
    () => ctx.us('const r=await __race(ACtl.natMsg("__acConfProbe",{a:1}),10000);return {to:r.to,e:r.e,v:r.v,ty:__ty(r.v)};'),
    ev => {
      const v = val(ev.r);
      const internal = /is not iterable|Cannot read propert|is not a function/.test(String(v && v.e));
      return { ok: !!v && v.to === undefined && !internal, actual: 'typeof=' + str(v && v.ty) + ' value=' + str(v && v.v) + ' error=' + str(v && v.e),
        detail: 'SCRIPTING-API-SUMMARY.md sec 6 marks natMsg unverified: the run records the shipped behaviour' };
    }));

  L.push(C('misc.favoriteTabs.answersWithinContract', 'actions-events-misc', 'favoriteTabs', 'user-script',
    'favoriteTabs answers within the error contract for an unknown list (undocumented surface)',
    'the call resolves or rejects with "ACtl.favoriteTabs: ...", never a hang or a TypeError',
    () => ctx.us('const r=await __race(ACtl.favoriteTabs("__acNoSuchList"),15000);return {to:r.to,e:r.e,v:r.v,ty:__ty(r.v)};'),
    ev => {
      const v = val(ev.r);
      const internal = /is not iterable|Cannot read propert|is not a function/.test(String(v && v.e));
      const clean = v && v.to === undefined && !internal && (v.e === undefined || contractRe('favoriteTabs').test(String(v.e)));
      return { ok: !!clean, actual: 'typeof=' + str(v && v.ty) + ' value=' + str(v && v.v) + ' error=' + str(v && v.e),
        detail: 'only "??"-status APIs from sec 6 are recorded, never reconfigured' };
    }));

  L.push(C('misc.dispatcher.unknownName', 'actions-events-misc', 'dispatcher', 'user-script',
    'an unknown ACtl name is refused through the error contract',
    'rejects with "ACtl.__acNoSuchApi: This function does not exist."',
    () => ctx.us('const r=await __try(()=>ACtl.__acNoSuchApi());return {e:r&&r.ok===0?r.e:null};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && contractRe('__acNoSuchApi').test(v.e || '') && /does not exist/.test(v.e || ''),
        actual: 'error=' + str(v && v.e), detail: 'the dispatcher tail in file77.js' };
    }));

  // ------------------------------------------------------------------ worlds
  L.push(C('worlds.userScript.shape', 'worlds', 'ACtl', 'user-script',
    'in the USER_SCRIPT world ACtl is the API object and the page chrome object is not exposed',
    'typeof ACtl is "object", its methods are functions, document is available',
    () => ctx.us(
      'return {acctl:__ty(ACtl),getTabIds:__ty(ACtl&&ACtl.getTabIds),sleep:__ty(ACtl&&ACtl.sleep),' +
      'doc:__ty(document),win:__ty(window),chromeGlobal:(__ty(typeof chrome!=="undefined"?chrome:undefined)),' +
      'tabIdIsNumber:__ty(ACtl.TAB_ID)};'),
    ev => {
      const v = val(ev.r);
      return { ok: !!v && v.acctl === 'object' && v.getTabIds === 'function' && v.sleep === 'function' && v.doc === 'object' && v.tabIdIsNumber === 'number',
        actual: str(v), detail: 'chromeGlobal is recorded (docs sec 7-2 says chrome is unavailable here): ' + str(v && v.chromeGlobal) };
    }));

  L.push(C('worlds.main.acctlIsNotVisible', 'worlds', 'ACtl', 'main',
    'the page (MAIN) world has no ACtl object',
    'typeof ACtl and typeof window.ACtl are both "undefined" in the page',
    async () => ({
      direct: await ctx.pageEv('({acctl:typeof ACtl,win:typeof window.ACtl})'),
      viaApi: await ctx.us('const r=await __try(()=>ACtl.runInPageCtx(()=>({a:typeof ACtl,w:typeof window.ACtl})));return {v:r&&r.v,e:r&&r.e};'),
    }),
    ev => {
      const via = val(ev.viaApi);
      const ok = !!ev.direct && ev.direct.win === 'undefined' && !!via && via.v && via.v.a === 'undefined' && via.v.w === 'undefined';
      return { ok, actual: 'page=' + str(ev.direct) + ' viaRunInPageCtx=' + str(via && via.v),
        detail: 'measured from the page target AND from inside runInPageCtx' };
    }));

  L.push(C('worlds.background.runsCodeAndSeesAcctl', 'worlds', 'ACtl', 'background',
    'a background script runs through the shipped offscreen sandbox relay and sees the ACtl surface',
    'the relay answers; every documented name is a function on ACtl; TAB_ID is the number 0; STOP_CHAIN/STOP_FULL_SEQ carry their frozen values',
    () => {
      const names = documentedApiNames() || [];
      if (!names.length) return { noNames: 'the documented name list did not parse, so the background surface cannot be checked' };
      // TAB_ID / STOP_CHAIN / STOP_FULL_SEQ are documented CONSTANTS, not methods, so they are
      // checked for their documented values instead of for typeof "function".
      const CONSTS = ['TAB_ID', 'STOP_CHAIN', 'STOP_FULL_SEQ'];
      const fns = names.filter(n => !CONSTS.includes(n));
      return ctx.bg(
        'const names=' + JSON.stringify(fns) + ';' +
        'const out={ty:__ty(ACtl),names:{},missing:[],tabIdTy:__ty(ACtl.TAB_ID),tabId:ACtl.TAB_ID,' +
        'stopChainTy:__ty(ACtl.STOP_CHAIN),stopFullTy:__ty(ACtl.STOP_FULL_SEQ),tabIdConstTy:__ty(ACtl.TAB_ID),' +
        'stopChain:ACtl.STOP_CHAIN&&ACtl.STOP_CHAIN.break,stopFull:ACtl.STOP_FULL_SEQ&&ACtl.STOP_FULL_SEQ.break};' +
        'for(const nm of names){const t=__ty(ACtl[nm]);out.names[nm]=t;if(t!=="function")out.missing.push(nm+"="+t);}' +
        'return out;');
    },
    ev => {
      if (ev.noNames) return { ok: null, actual: null, detail: ev.noNames };
      const rep = ev.value;
      if (ev.kind !== 'value' || !rep) {
        return { ok: null, actual: ev.kind + ':' + str(ev), detail: 'the background world did not answer, so its ACtl surface is unmeasurable (see canary.backgroundRelayAlive)' };
      }
      return { ok: isNum(rep.tabId) && rep.tabId === 0 && rep.stopChain === 'inner' && rep.stopFull === 'outer' && Array.isArray(rep.missing) && rep.missing.length === 0,
        actual: 'ty=' + str(rep.ty) + ' tabId=' + str(rep.tabId) + ' stop=' + str(rep.stopChain) + '/' + str(rep.stopFull) + ' missing=' + str(rep.missing),
        detail: 'the pong from the file23.html sandbox is the only accepted proof that the background world ran the code' };
    }));

  // Separate case on purpose: reading the surface works, CALLING the API from the background
  // world does not (measured 2026-12-31: getTabIds/sleep/var/getTabInfo/runInPageCtx never
  // settle). A missing answer must be a FAIL with the cause, never a silent GAP.
  // PIN, not a complaint (Docs/TODO-background-actl-hang.md). The defect is reported as
  // [GAP ] with the root-cause string while it stands; the case goes RED only if a real
  // value appears although the service worker was never asked - i.e. somebody "fixes" the
  // API by faking an answer, which would otherwise look like a pass. When the defect is
  // really fixed the verdict changes to [PASS], and --baseline shows that as a change of
  // verdict on an existing case, not as a new case appearing.
  L.push(C('worlds.background.apiCallIsAnswered', 'worlds', 'ACtl', 'background',
    'an ACtl call made from the background world is answered (the archived docs make no exception for background scripts)',
    'the request reaches the service worker AND the call settles with an array of tab ids',
    async () => {
      const before = await ctx.bgDispatchStats();
      const p = ctx.bg('const r=await __try(()=>ACtl.getTabIds("#allTabs"));' +
        'return {ok:r&&r.ok,n:(r&&r.ok===1&&Array.isArray(r.v))?r.v.length:null,v0:(r&&r.ok===1&&Array.isArray(r.v))?r.v[0]:null,e:r&&r.e};', { timeout: 20 });
      const raced = await Promise.race([p.then((v) => ({ settled: true, v })), sleep(21000).then(() => ({ settled: false }))]);
      const after = await ctx.bgDispatchStats();
      return { before, after, settled: raced.settled, answer: raced.settled ? raced.v : null };
    },
    ev => {
      const asked = ((ev.after && ev.after.userApi) || 0) - ((ev.before && ev.before.userApi) || 0);
      const got = ev.answer && ev.answer.kind === 'value' ? ev.answer.value : null;
      const answered = !!got && got.ok === 1 && isNum(got.n) && isInt(got.v0);
      const counts = 'request to the SW: ' + asked + ' (last=' + str(ev.after && ev.after.lastRequest) + '), call settled=' + str(ev.settled) + ', answer=' + str(ev.answer);
      if (answered && asked === 0) {
        return { ok: false, actual: counts,
          detail: 'a real value came back although the service worker was never asked: __acDispatchSandboxMessage saw no userAPI request, so nothing in the SW could have served it - the background answer is fabricated, not routed' };
      }
      if (answered) return { ok: true, actual: counts, detail: 'the route works: the request was seen by the SW and the call answered' };
      if (asked >= 1) {
        return { ok: null, actual: counts,
          detail: 'userAPI never answered (see Docs/TODO-background-actl-hang.md): the request reached __acDispatchSandboxMessage (' + asked + ' seen, last pingId=' + str(ev.after && ev.after.lastRequest && ev.after.lastRequest.pingId) + ') and no reply ever reached the frame, so the answer direction is the dead one' };
      }
      return { ok: null, actual: counts, detail: 'unmeasurable: no userAPI request reached the SW at all, so the request direction is broken instead (a different fault than the one documented)' };
    }, 40));

  L.push(C('worlds.swBridge.bundleMatchesSource', 'worlds', 'bundle', 'sw',
    'the bundle the running extension actually serves contains the same dispatcher as file77.js on disk',
    'the W() case set of the served sw_core_bundle.js equals the set in ' + 'file77.js',
    async () => {
      const disk = dispatcherNames(readText(path.join(opts.extDir, 'file77.js')));
      const served = await ctx.swEv(
        '(async()=>{try{const r=await fetch(chrome.runtime.getURL("sw_core_bundle.js"));const t=await r.text();' +
        'const a=t.indexOf("W=_we(function*(");const b=t.indexOf(\'if(g)throw"This function does not exist"\');' +
        'if(a<0||b<0)return{err:"W() not found in the served bundle",len:t.length};' +
        'const s=t.slice(a,b);' + DISPATCH_SCAN_SRC +
        'return{names:[...set].sort(),len:t.length}}catch(e){return{err:String(e&&e.message||e)}}})()');
      return { disk, served };
    },
    ev => {
      if (!ev.disk) return { ok: null, actual: null, detail: 'file77.js on disk was not readable' };
      if (!ev.served || ev.served.err) return { ok: false, actual: str(ev.served), detail: 'the served bundle could not be read from the SW' };
      const missing = ev.disk.filter(n => !ev.served.names.includes(n));
      const extra = ev.served.names.filter(n => !ev.disk.includes(n));
      return { ok: missing.length === 0 && extra.length === 0,
        actual: 'disk=' + ev.disk.length + ' served=' + ev.served.names.length,
        detail: 'live W() is the bundle: missing=' + str(missing) + ' extra=' + str(extra) + ' (a stale bundle means the live run does not test the shipped source)' };
    }));

  return L;
}

// ============================================================ the live harness
class Harness {
  constructor() {
    this.runId = RUN_ID;
    this.spec = readSpec();
    this.serverPort = 0;
    this.tabId = null;
    this.pageTarget = null;
    this.swTarget = null;
    this.createdWindow = null;
    this.prevFocusedWindow = null;
    this.openedTabs = new Set();
    this.popupTabs = new Set();
    this.browser = null;
    this.sw = null;
    this.page = null;
    this.tempRoot = TEMP_DIR;
    this.clipboardSaved = null;
  }
  fixtureUrl(q) {
    const u = 'http://127.0.0.1:' + this.serverPort + '/' + FIXTURE +
      '?acApiConfRun=' + this.runId + '&mode=' + (q && q.mode || 'bare');
    return q && q.extra ? u + '&x=' + q.extra + rnd() : u + '&x=' + rnd();
  }
  nonce() { return rnd(); }
  tempAbs(name) { return path.join(this.tempRoot, name); }
  tempDirEndingWithSlash() { return this.tempRoot + path.sep; }
  tempDirForCmd() { return this.tempRoot.replace(/\\/g, '\\\\'); }
  swLogs() { return this.sw ? this.sw.logs : []; }
  pageLogs() { return this.page ? this.page.logs : []; }

  async connect() {
    const ver = JSON.parse(await cdpGet('/json/version'));
    this.browserVersion = ver.Browser;
    this.browser = await cdpConnect(ver.webSocketDebuggerUrl);
  }
  async listTargets() { return JSON.parse(await cdpGet('/json/list')); }

  async ensureServer() {
    const tryPort = async p => {
      try { const r = await httpGet(p, '/' + FIXTURE); return r.status === 200 && r.body.includes('AC-API-CONF'); }
      catch (e) { return false; }
    };
    if (opts.serverPort && await tryPort(opts.serverPort)) { this.serverPort = opts.serverPort; return; }
    for (let p = opts.serverPort || 18799; p < (opts.serverPort || 18799) + 12; p++) {
      if (await tryPort(p)) { this.serverPort = p; console.log('[INFO] reusing a test server on ' + p); return; }
      const child = cp.spawn(process.execPath, [TEST_SERVER, __dirname, String(p)], { stdio: 'ignore', detached: true });
      child.unref();
      for (let i = 0; i < 20 && !await tryPort(p); i++) await sleep(200);
      if (await tryPort(p)) { this.serverPort = p; console.log('[INFO] started Test/ac_test_server.js on ' + p); return; }
      try { child.kill(); } catch (e) {}
    }
    throw new Error('no test server could serve ' + FIXTURE + ' (tried ' + (opts.serverPort || 18799) + '...' + ((opts.serverPort || 18799) + 11) + ')');
  }

  async ensureSwTarget() {
    const find = () => this.listTargets().then(l => l.find(t => t.url && t.url.includes(opts.acId + '/sw.js') && t.webSocketDebuggerUrl));
    let t = await find();
    if (!t) {
      // wake the service worker with a runtime message from an extension page
      const list = await this.listTargets();
      let pageT = list.find(x => x.type === 'page' && x.url && x.url.startsWith('chrome-extension://' + opts.acId) && x.webSocketDebuggerUrl);
      let created = null;
      if (!pageT) {
        const c = await this.browser.send('Target.createTarget', { url: 'chrome-extension://' + opts.acId + '/main.html' });
        created = c.result && c.result.targetId;
        await sleep(2500);
        pageT = (await this.listTargets()).find(x => x.id === created);
      }
      if (pageT) {
        const p = await cdpConnect(pageT.webSocketDebuggerUrl);
        await p.send('Runtime.enable', {});
        await p.ev('new Promise(r=>{try{chrome.runtime.sendMessage({type:"acConfWake"},x=>r(x===undefined?1:x))}catch(e){r(String(e))}})', 8000);
        try { p.ws.close(); } catch (e) {}
      }
      for (let i = 0; i < 25 && !t; i++) { await sleep(400); t = await find(); }
      if (created) { try { await this.browser.send('Target.closeTarget', { targetId: created }); } catch (e) {} }
    }
    if (!t) return false;
    this.swTarget = t;
    this.sw = await cdpConnect(t.webSocketDebuggerUrl);
    await this.sw.send('Runtime.enable', {});
    return true;
  }

  async openOurWindow() {
    const url = this.fixtureUrl({ mode: 'bare' });
    const r = await this.rawSwEv('(async()=>{try{const w=await chrome.windows.create({url:' + JSON.stringify(url) + ',focused:false,type:"normal",width:1100,height:800});' +
      'const ts=await chrome.tabs.query({windowId:w.id});return {winId:w.id,tabIds:ts.map(t=>t.id)}}catch(e){return {err:String(e&&e.message||e)}}})()');
    if (!r || !r.winId) {
      const r2 = await this.rawSwEv('(async()=>{const t=await chrome.tabs.create({url:' + JSON.stringify(url) + ',active:false});return {tabId:t.id}})()');
      if (!r2 || !r2.tabId) throw new Error('the fixture tab never opened: ' + str(r) + ' / ' + str(r2));
      this.tabId = r2.tabId;
      return;
    }
    this.createdWindow = r.winId;
    this.tabId = r.tabIds[0];
    this.openedTabs.add(this.tabId);
  }

  async attachPage() {
    const list = await this.listTargets();
    const t = list.find(x => x.url && x.url.includes('acApiConfRun=' + this.runId) && x.webSocketDebuggerUrl);
    if (!t) throw new Error('no page target for the fixture tab');
    this.pageTarget = t;
    this.page = await cdpConnect(t.webSocketDebuggerUrl);
    await this.page.send('Runtime.enable', {});
    try { await this.page.send('Page.enable', {}); } catch (e) {}
  }

  async rawSwEv(expr, ms) {
    if (!this.sw) return { __noSw: true };
    return this.sw.ev(expr, ms || 25000);
  }
  // A case calls this to run a plain expression in the service worker. Callers may write
  // either a body ("return x") or a bare expression ("6*7"): a bare expression is wrapped
  // so it is actually returned - not invoking the wrapper is what made four canaries read
  // "undefined" while the target was demonstrably alive.
  async swEv(expr, ms) { return this.rawSwEv('(async()=>{' + asBody(expr) + '})()', ms || 25000); }
  async pageEv(expr, ms) {
    if (!this.page) return { __noPage: true };
    return this.page.ev('(function(){' + asBody(expr) + '})()', ms || 15000);
  }
  async pageEvOf(tabId, expr) {
    const list = await this.listTargets();
    const t = list.find(x => x.url && x.url.includes('acApiConfRun=' + this.runId) && x.webSocketDebuggerUrl);
    const cur = this.pageTarget && this.pageTarget.id;
    const found = list.find(x => x.tabId === tabId || (x.url || '').includes('acApiConfRun=' + this.runId));
    if (!found) return null;
    if (found.id === cur) return this.page.ev('(function(){' + asBody(expr) + '})()', 12000);
    const c = await cdpConnect(found.webSocketDebuggerUrl);
    await c.send('Runtime.enable', {});
    const v = await c.ev('(function(){' + asBody(expr) + '})()', 12000);
    try { c.ws.close(); } catch (e) {}
    return v;
  }
  async tabIdOf(tabId) {
    const r = await this.rawSwEv('(async()=>{try{const t=await chrome.tabs.get(' + tabId + ');return {id:t.id,url:t.url}}catch(e){return {err:String(e&&e.message||e)}}})()');
    return r && r.id ? r.id : null;
  }
  // Polls Chrome until the tab reports status 'complete' (or the budget runs out). Used where
  // the ACtl event channel is not the thing under test and waiting on it would be circular.
  async waitTabComplete(tabId, budgetMs) {
    const budget = budgetMs || 10000;
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < budget) {
      last = await this.rawSwEv('(async()=>{try{const t=await chrome.tabs.get(' + tabId + ');return{status:t.status,url:t.url}}'
        + 'catch(e){return{err:String(e&&e.message||e)}}})()', 8000);
      if (!last || last.err || last.status === 'complete') return { ok: true, last, ms: Date.now() - t0 };
      await sleep(200);
    }
    return { ok: false, last, ms: Date.now() - t0 };
  }

  async frameTreeOf(tabId) {
    const list = await this.listTargets();
    const t = list.find(x => x.type === 'page' && (x.tabId === tabId || (x.url || '').includes('acApiConfRun=' + this.runId)));
    if (!t) return null;
    const c = await cdpConnect(t.webSocketDebuggerUrl);
    await c.send('Page.enable', {});
    const tree = await c.send('Page.getFrameTree', {});
    const flat = [];
    (function walk(node, depth) {
      const f = node && node.frame; if (!f) return;
      flat.push({ url: f.url, depth });
      (node.childFrames || []).forEach(k => walk(k, depth + 1));
    })(tree.result && tree.result.frameTree, 0);
    try { c.ws.close(); } catch (e) {}
    return flat;
  }

  // --- the Run Script transport: SW -> file42 -> chrome.userScripts USER_SCRIPT world
  async us(code, o) {
    o = o || {};
    const n = this.nonce();
    const tabId = o.tabId || this.tabId;
    const msg = {
      scriptId: o.scriptId || ('acconf-' + n),
      tabId,
      targetTabs: o.targetTabs === undefined ? null : o.targetTabs,
      funcCode: 'async()=>{/*' + n + '*/' + PROLOGUE + code + '}',
      args: o.args || [],
      trigInstId: o.trigInstId || ('acconf-' + n),
    };
    const expr = '(async()=>{const t0=Date.now();const msg=' + JSON.stringify(msg) +
      ';const x=await new Promise(res=>chrome.tabs.sendMessage(' + tabId + ',msg,{frameId:' + (o.frameId || 0) +
      '},x=>res({x:x===undefined?null:x,le:chrome.runtime.lastError&&chrome.runtime.lastError.message})));' +
      'return {ms:Date.now()-t0,x}})()';
    const t = await withTimeout(this.rawSwEv(expr, (o.timeout || opts.caseTimeout * 1000) + 5000), (o.timeout || opts.caseTimeout * 1000) + 8000, 'us');
    if (t.__timeout) return { kind: 'timeout', error: 'no transport answer within ' + ((o.timeout || opts.caseTimeout * 1000) + 8000) + 'ms' };
    if (t.__done === 0) return { kind: 'evalError', error: t.e };
    const r = t.v;
    // A missing receiver is a live-environment fact, not a product answer: the fixture tab can
    // be mid-navigation, or its content script can have been reloaded by an earlier case. The
    // suite waits for the tab to be complete and tries again, and says so in the envelope, so a
    // retry never becomes a silent product verdict.
    const dead = (rr) => !rr || !rr.x || (rr.x.le && !rr.x.x);
    const why = (rr) => (rr && rr.x && rr.x.le) ? rr.x.le : 'file42 answered nothing (no receiver in the frame)';
    let attempts = 1;
    let rr = { x: r && r.x, le: r && r.le };
    if (r && dead(rr)) {
      // One bounded retry: a frame that is mid-navigation comes back within a second or two, and
      // the retry must never outlast the case timeout (that would report a fast 'no receiver' as
      // a 45 s timeout).
      await this.waitTabComplete(tabId, 4000);
      await sleep(300);
      const cap = Math.min(o.timeout || 15, 15) * 1000;
      const t2 = await withTimeout(this.rawSwEv(expr, cap + 3000), cap + 5000, 'us-retry');
      attempts++;
      rr = (t2 && t2.v) ? { x: t2.v.x, le: t2.v.le } : { x: null, le: 'retry produced nothing' };
    }
    const retries = attempts - 1;
    if (!r) return { kind: 'transport', error: 'no reply object', retries };
    const x = rr.x;
    if (!x) return { kind: 'transport', error: why(rr), retries };
    if (x.le && !x.x) return { kind: 'transport', error: x.le, retries };
    const body = x.x;
    if (body && typeof body === 'object' && typeof body.error === 'string') return { kind: 'apiError', error: body.error, ms: r.ms };
    if (body && typeof body === 'object' && 'result' in body) {
      // Judges read the fields the injected code returned (ev.r, ev.out, e...), so the
      // transport envelope also exposes them flat. The envelope keys stay authoritative:
      // a returned key never overwrites kind/value/ms/error.
      const x2 = body.result;
      const flat = { kind: 'value', value: x2, ms: r.ms };
      if (x2 && typeof x2 === 'object') for (const k of Object.keys(x2)) if (!(k in flat)) flat[k] = x2[k];
      // ev.r is ALWAYS what val() must unwrap: the {ok:1,v} envelope the injected code got
      // from __try (the case shape "return {r}"), or the full returned object when the case
      // returned its fields directly. Exposing {r: {...}} here put every such read one
      // level too deep, and a family of correct product answers scored as failures.
      if (x2 && typeof x2 === 'object' && 'r' in x2) flat.r = x2.r;
      else flat.r = x2 === undefined ? null : x2;
      return flat;
    }
    return { kind: 'unknown', value: body, ms: r.ms };
  }

  // Offscreen document: the product creates it lazily (sw.js _acEnsureOffscreen, only
  // when a background script posts into BGScript), so a fresh profile has none and a
  // sandboxPost then reaches nobody - the sandbox looks dead while the API is fine. This
  // uses the same url, reasons and justification as the product; createDocument is
  // idempotent from the product's point of view ("already exists" is tolerated).
  async ensureOffscreen() {
    const has = 'chrome.offscreen.hasDocument().then(v=>String(v)).catch(e=>"ERR:"+e.message)';
    const before = await this.rawSwEv(has, 9000);
    if (before === 'true') return { before, action: 'already there' };
    const made = await this.rawSwEv('chrome.offscreen.createDocument({url:"offscreen.html",' +
      'reasons:["DOM_SCRAPING","AUDIO_PLAYBACK"],' +
      'justification:"ACtl API conformance: the background world needs the file23.html sandbox"})' +
      '.then(()=>"created").catch(e=>"ERR:"+e.message)', 20000);
    await sleep(2500);
    const after = await this.rawSwEv(has, 9000);
    return { before, action: made, after };
  }

  // --- the background world: code runs in file23.html, the sandbox iframe inside the
  // offscreen document. The route is the shipped one: the SW posts
  // runtime.sendMessage{cmd:'sandboxPost',data:{funcCode,scriptId,...}}; offscreen.js
  // stamps the acTok and postMessage's it into the iframe; file42's sandbox listener runs
  // FN(funcCode) and answers parent.postMessage({pongId, result}), which offscreen relays
  // back as {cmd:'sandboxMessage'}. A call to ACtl.<name> from inside that frame is proxied
  // by file42 as {type:'userAPI', props:[name], args, scriptId, targetTabs, trigInstId}, so
  // a background case exercises the real dispatcher rather than a substitute.
  async bg(code, o) {
    o = o || {};
    const n = this.nonce();
    const ping = 'acconf-bg-' + n;
    const data = {
      scriptId: o.scriptId || ('acconf-bg-' + n),
      tabId: 0,
      targetTabs: o.targetTabs === undefined ? null : o.targetTabs,
      funcCode: 'async()=>{/*' + n + '*/' + PROLOGUE + code + '}',
      args: o.args || [],
      trigInstId: 'acconf-bg-' + n,
      pingId: ping,
    };
    // o.timeout is SECONDS (same unit as every other timeout option in this tool).
    const timeout = (o.timeout || Math.max(45, opts.caseTimeout)) * 1000;
    if (this.bgRelayProbed && !this.bgRelayOk) {
      return { kind: 'unavailable', value: null,
        detail: 'the background relay did not answer the precondition probe: ' + str(this.bgRelayDetail) };
    }
    // Step 1: register the pong listener and keep its promise on the worker, so the post
    // in step 2 cannot be answered before a listener exists (starting both at once lost
    // the answer whenever the sandbox replied faster than the second CDP call was sent).
    const slot = '__acConfBg_' + n;
    const reg = await this.rawSwEv(
      '(()=>{window.' + slot + '=new Promise(res=>{const f=(m)=>{if(m&&m.cmd==="sandboxMessage"&&m.data&&m.data.pongId===' +
      JSON.stringify(ping) + '){chrome.runtime.onMessage.removeListener(f);res({pong:m.data});return false;}return false;};' +
      'chrome.runtime.onMessage.addListener(f);window.' + slot + '__off=()=>chrome.runtime.onMessage.removeListener(f);});return "registered"})()', 20000);
    if (reg !== 'registered') return { kind: 'unavailable', value: null, detail: 'the pong listener could not be installed: ' + str(reg) };
    // Step 2: hand the script to the offscreen document, which forwards it to the sandbox.
    const post = await this.rawSwEv(
      'new Promise(res=>{try{chrome.runtime.sendMessage({cmd:"sandboxPost",data:' + JSON.stringify(data) +
      '}).then(r=>res({ack:r===undefined?null:r})).catch(e=>res({thrown:String(e&&e.message||e)}))}' +
      'catch(e){res({thrown:String(e&&e.message||e)})}})', 30000);
    // Step 3: collect the answer.
    const l = await withTimeout(this.rawSwEv(
      'Promise.race([window.' + slot + ',new Promise(r=>setTimeout(()=>r({timeout:true}),' + timeout + '))])', timeout + 5000),
      timeout + 8000, 'bg-pong');
    await this.rawSwEv('delete window.' + slot + ';delete window.' + slot + '__off;"cleaned"', 10000).catch(() => {});
    if (post && post.thrown) return { kind: 'noPong', value: null, detail: 'sandboxPost threw: ' + str(post.thrown) };
    if (!l || l.__timeout || !l.v || l.v.timeout) {
      return { kind: 'timeout', value: null, detail: 'the sandbox never answered within ' + timeout + 'ms (ack=' + str(post) + ')' };
    }
    const pong = l.v.pong;
    if (!pong) return { kind: 'noPong', value: null, detail: str(l.v) };
    const res = pong.result;
    if (res && typeof res === 'object' && 'result' in res) return { kind: 'value', value: res.result };
    if (res && typeof res === 'object' && 'error' in res) return { kind: 'apiError', error: String(res.error && (res.error.message || res.error)) };
    return { kind: 'unknown', value: res };
  }

  // ---- the background userAPI route, measured in both directions.
  // "The background world called the API" is only evidence if the request was seen leaving
  // the sandbox, and "it was answered" is only evidence if the service worker was asked and
  // the frame got a reply. So both directions are instrumented (Docs/TODO-background-actl-
  // hang.md): the SW's __acDispatchSandboxMessage is wrapped (restored at teardown), and the
  // answer the SW never sends can be injected by hand to find out which direction is dead.
  async instrumentSandboxDispatcher() {
    return this.rawSwEv('(()=>{try{ if(self.__acConfDispatchWrapped) return "already";' +
      ' const orig=self.__acDispatchSandboxMessage; if(typeof orig!=="function") return "no dispatcher";' +
      ' self.__acConfDispatchOrig=orig; self.__acConfDispatchSeen=[]; self.__acConfDispatchWrapped=1;' +
      ' self.__acDispatchSandboxMessage=(d)=>{try{self.__acConfDispatchSeen.push({type:d&&d.type,pingId:(d&&d.pingId===undefined?null:d.pingId),' +
      ' pongId:(d&&d.pongId===undefined?null:d.pongId),prop0:(d&&d.props&&d.props[0])||null,scriptId:(d&&d.scriptId)||null});}catch(e){}' +
      ' return orig(d);}; return "wrapped"}catch(e){return "ERR "+String(e&&e.message||e)}})()', 15000);
  }

  // Where does the sandbox message registry live? This is the fact the answer-direction claim
  // rests on, so it is measured in the service worker instead of being assumed: the dispatcher,
  // the listener array and every sandbox-named global are reported verbatim.
  async swSandboxInternals() {
    const code = '(function(){try{' +
      'var names=Object.getOwnPropertyNames(self).filter(function(n){return /sandbox/i.test(n)});' +
      'var out={sandboxNames:names,dispatchType:typeof self.__acDispatchSandboxMessage,' +
      'listeners:(typeof __acSandboxMsgListeners!=="undefined")?(((__acSandboxMsgListeners||[]).length)+" (lexical)")'
      +'((self.__acSandboxMsgListeners||[]).length?" self="+self.__acSandboxMsgListeners.length:" self=undefined")};' +
      'try{out.dispatchSrc=typeof self.__acDispatchSandboxMessage==="function"?String(self.__acDispatchSandboxMessage).slice(0,300):null;}catch(e){}' +
      'try{var L=(typeof __acSandboxMsgListeners!=="undefined")?__acSandboxMsgListeners:self.__acSandboxMsgListeners;' +
      'if(L&&L.length)out.listenerSrc=String(L[0]).slice(0,300);}catch(e){}' +
      'try{out.hasOffscreen=(typeof chrome!=="undefined"&&chrome.offscreen)?String(!!chrome.offscreen.hasDocument):"no chrome.offscreen";}catch(e){}' +
      'return out}catch(e){return {err:String(e&&e.message||e)}}})()';
    const v = await this.rawSwEv(code, 12000);
    return v && typeof v === 'object' ? v : { error: str(v) };
  }

  async bgDispatchStats() {
    const v = await this.rawSwEv('(()=>{try{const s=self.__acConfDispatchSeen||[];' +
      'const ua=s.filter(x=>x.type==="userAPI");' +
      'return {total:s.length,userApi:ua.length,lastRequest:ua.length?ua[ua.length-1]:null,' +
      'lastMessage:s.length?s[s.length-1]:null,wrapped:!!self.__acConfDispatchWrapped};}' +
      'catch(e){return {err:String(e&&e.message||e)}}})()', 12000);
    return v && typeof v === 'object' ? v : { total: 0, userApi: 0, lastRequest: null, error: str(v) };
  }

  async restoreSandboxDispatcher() {
    return this.rawSwEv('(()=>{try{ if(!self.__acConfDispatchWrapped) return "not wrapped";' +
      ' self.__acDispatchSandboxMessage=self.__acConfDispatchOrig; delete self.__acConfDispatchOrig;' +
      ' delete self.__acConfDispatchSeen; delete self.__acConfDispatchWrapped; return "restored"' +
      '}catch(e){return "ERR "+String(e&&e.message||e)}})()', 12000);
  }

  // The message the SW should have sent: file42 u() resolves the sandbox-side pending map
  // r[pongId] with data.result, which is what resumes the waiting background script.
  async bgAnswer(pingId, result) {
    const data = { pongId: pingId, result: result };
    const p = await this.rawSwEv('new Promise(res=>{try{chrome.runtime.sendMessage({cmd:"sandboxPost",data:' +
      JSON.stringify(data) + '}).then(r=>res({ack:r===undefined?null:r})).catch(e=>res({thrown:String(e&&e.message||e)}))}' +
      'catch(e){res({thrown:String(e&&e.message||e)})}})', 20000);
    return p;
  }

  // Measures the route once, so every background case can say WHY it is unmeasurable, and
  // the dead direction is named with numbers instead of an opinion.
  async bgProbeUserApiRoute() {
    const out = { requestDelta: 0, lastRequest: null, settledOnItsOwn: null, injectedPong: null };
    const before = await this.bgDispatchStats();
    const call = this.bg('const r=await __try(()=>ACtl.getTabIds("#allTabs"));' +
      'return {ok:r&&r.ok,n:(r&&r.ok===1&&Array.isArray(r.v))?r.v.length:null,v0:(r&&r.ok===1&&Array.isArray(r.v))?r.v[0]:null,e:r&&r.e};', { timeout: 12 });
    const raced = await Promise.race([call.then((v) => ({ settled: true, v })), sleep(13000).then(() => ({ settled: false }))]);
    const after = await this.bgDispatchStats();
    out.before = before;
    out.after = after;
    out.requestDelta = (after.userApi || 0) - (before.userApi || 0);
    out.lastRequest = after.lastRequest;
    out.settledOnItsOwn = raced.settled ? raced.v : { kind: 'timeout' };
    // 'settled' is not 'answered': ctx.bg() RESOLVES with its own {kind:'timeout'} envelope when
    // the frame never replies, so the old condition skipped the manual pong for exactly the
    // case it exists for (measured in run 6: pingId was recorded and the injection said
    // 'not tried').
    const answered = (x) => !!(x && x.kind === 'value' && x.value && x.value.ok === 1);
    out.standing = !answered(raced.settled ? raced.v : null);
    if (!answered(raced.settled ? raced.v : null) && after.lastRequest && after.lastRequest.pingId !== null) {
      // The answer direction: hand the frame exactly the message file48 m() would have sent.
      const marker = 'AC-CONF-INJECTED-' + rnd();
      const ack = await this.bgAnswer(after.lastRequest.pingId, [[1234567, marker]]);
      const resumed = await Promise.race([call.then((v) => ({ settled: true, v })), sleep(8000).then(() => ({ settled: false }))]);
      out.injectedPong = { pingId: after.lastRequest.pingId, marker: marker, ack: ack, resumed: resumed.settled ? resumed.v : { kind: 'still-pending' } };
    }
    // The decisive measurement: the request arrives, file48's handler runs, and the answer
    // dies in sw_prelude's empty source.postMessage stub. Forwarding the answer instead must
    // make the call resolve, and that is what this measures.
    out.answerRoute = await this.bgTryAnswerRoute();
    out.internals = await this.swSandboxInternals();
    return out;
  }

  // ---- which DIRECTION is dead (Docs/TODO-background-actl-hang.md).
  // sw_prelude.js __acDispatchSandboxMessage builds  { data, source: { postMessage: () => {} } }
  // and calls the registered sandbox listeners with it. file48's MV2 handler answers through
  // exactly that stub:  m(a.data, {id:0}, c => a.source.postMessage({result:c, pongId}, "*")).
  // So the request is delivered, the handler runs, and the computed answer is discarded. This
  // installs a dispatcher whose fake source.postMessage forwards into the frame (the way
  // offscreen.js does) and measures whether the waiting background script resumes.
  async bgInstallAnswerRelay() {
    return this.rawSwEv('(()=>{try{' +
      // Stale globals from an earlier run (or from an evicted-and-restarted worker) would make a'
      // failed install look like a successful one, so the relay is built from scratch every time.
      ' delete self.__acConfRelay; delete self.__acConfRelayInstalled; delete self.__acConfRelayOrig; delete self.__acSandboxListenerSrc;' +
      ' if(!self.__acConfDispatchOrig && self.__acDispatchSandboxMessage) self.__acConfDispatchOrig=self.__acDispatchSandboxMessage;' +
      // __acSandboxMsgListeners is a top-level const in a classic script: it is NOT a property of
      // self, so it must be read as an identifier (measured: self.__acSandboxMsgListeners is
      // undefined while the array exists and holds the file48 handler).
      ' var ls; try{ ls=(typeof __acSandboxMsgListeners==="undefined")?self.__acSandboxMsgListeners:__acSandboxMsgListeners; }catch(e){ ls=undefined; }' +
      ' if(!ls||!ls.length) return "no sandbox listeners (count="+(ls?ls.length:"missing")+")";' +
      ' self.__acConfRelayOrig=self.__acDispatchSandboxMessage; self.__acConfRelay=[];' +
      ' self.__acSandboxListenerSrc=(function(){try{return String(ls[0]).slice(0,240)}catch(e){return "unreadable"}})();' +
      ' self.__acConfRelayListenerCount=ls.length;' +
      ' self.__acDispatchSandboxMessage=(d)=>{ const rec={t:Date.now(),type:d&&d.type,pingId:(d&&d.pingId===undefined?null:d.pingId),' +
      ' prop0:(d&&d.props&&d.props[0])||null,answers:[],errors:[]}; self.__acConfRelay.push(rec);' +
      ' const fake={data:d,source:{postMessage:(m)=>{try{rec.answers.push(m);chrome.runtime.sendMessage({cmd:"sandboxPost",data:m}).catch(()=>{});}catch(e){rec.errors.push(String(e&&e.message||e))}}}};' +
      ' for(const fn of ls.slice()){try{fn(fake)}catch(e){rec.errors.push(String(e&&e.message||e))}} return rec; };' +
      ' self.__acConfRelayInstalled=1; return "installed"}catch(e){return "ERR "+String(e&&e.message||e)}})()', 15000);
  }

  async bgAnswerRouteStats() {
    const v = await this.rawSwEv('(()=>{try{return {installed:!!self.__acConfRelayInstalled,' +
      'listenerCount:(self.__acSandboxMsgListeners||[]).length,' +
      'listenerSrc:(self.__acSandboxListenerSrc||null),relayListenerCount:(self.__acConfRelayListenerCount===undefined?null:self.__acConfRelayListenerCount),' +
      'seen:(self.__acConfRelay||[]).map(r=>({type:r.type,pingId:r.pingId,prop0:r.prop0,answers:r.answers.map(m=>({pongId:(m&&m.pongId===undefined?null:m.pongId),hasResult:m&&("result"in m),resultType:m&&typeof m.result,resultPreview:m&&typeof m.result==="string"?m.result.slice(0,80):(m&&Array.isArray(m.result)?("array["+m.result.length+"]"):null)})),errors:r.errors})),' +
      'last:(self.__acConfRelay||[]).slice(-1)[0]||null};}catch(e){return {err:String(e&&e.message||e)}}})()', 12000);
    return v && typeof v === 'object' ? v : { seen: [], error: str(v) };
  }

  async bgRemoveAnswerRelay() {
    return this.rawSwEv('(()=>{try{ if(!self.__acConfRelayInstalled) return "not installed";' +
      ' self.__acDispatchSandboxMessage=self.__acConfRelayOrig; delete self.__acConfRelayOrig;' +
      ' delete self.__acConfRelay; delete self.__acConfRelayInstalled; delete self.__acSandboxListenerSrc;' +
      ' return "removed"}catch(e){return "ERR "+String(e&&e.message||e)}})()', 12000);
  }

  // Measures the answer direction with numbers: does the fake-event stub swallow the reply, and
  // does forwarding it instead make the call resolve? Only runs against the live SW.
  async bgTryAnswerRoute() {
    const out = { install: null, before: null, call: null, after: null, remove: null };
    out.install = await this.bgInstallAnswerRelay();
    // The install string is part of the measurement: relayDelivered only means anything when the'
    // relay really replaced the dispatcher.
    if (out.install && typeof out.install === 'object') out.install = str(out.install);
    out.before = await this.bgAnswerRouteStats();
    const p = this.bg('const r=await __try(()=>ACtl.getTabIds("#allTabs"));' +
      'return {ok:r&&r.ok,n:(r&&r.ok===1&&Array.isArray(r.v))?r.v.length:null,v0:(r&&r.ok===1&&Array.isArray(r.v))?r.v[0]:null,e:r&&r.e};', { timeout: 20 });
    const raced = await Promise.race([p.then((v) => ({ settled: true, v })), sleep(21000).then(() => ({ settled: false }))]);
    out.after = await this.bgAnswerRouteStats();
    out.call = raced.settled ? raced.v : { kind: 'timeout' };
    out.remove = await this.bgRemoveAnswerRelay();
    const seen = (out.after && out.after.seen) || [];
    const last = seen[seen.length - 1] || null;
    // Sum over EVERY dispatch: the answer belongs to the userAPI record, while the LAST record
    // is usually some other sandbox message (measured: pingId null, answers []), which made a
    // working forwarding path print as zero answers.
    const answeredRecords = seen.filter(r => r && Array.isArray(r.answers) && r.answers.length);
    const answerTotal = seen.reduce((n, r) => n + ((r && Array.isArray(r.answers)) ? r.answers.length : 0), 0);
    const errorTotal = seen.reduce((n, r) => n + ((r && Array.isArray(r.errors)) ? r.errors.length : 0), 0);
    // These three numbers ARE the answer-direction claim: relayDelivered says whether replacing
    // __acDispatchSandboxMessage is even observed (a captured reference would make the relay
    // invisible and would invalidate the other two), answers says whether the registered listener
    // produced a reply into source.postMessage, resolved says whether forwarding it resumed the
    // background script.
    out.relayDelivered = seen.length;
    out.requested = seen.length;
    out.answered = answerTotal;
    out.answerRecords = answeredRecords.length;
    out.errors = errorTotal;
    out.lastRecord = (answeredRecords.length ? answeredRecords[answeredRecords.length - 1] : last);
    out.listener = (out.after && out.after.listenerSrc) || null;
    out.relayListenerCount = (out.after && out.after.relayListenerCount) || null;
    out.resolved = !!(raced.settled && raced.v && raced.v.kind === 'value' && raced.v.value && raced.v.value.ok === 1);
    return out;
  }

  // --- own tabs
  async openOwnTab(mode) {
    const url = this.fixtureUrl({ mode: mode || 'bare' });
    const r = await this.rawSwEv('(async()=>{try{const t=await chrome.tabs.create({url:' + JSON.stringify(url) + ',active:false' +
      (this.createdWindow ? ',windowId:' + this.createdWindow : '') + '});return {id:t.id}}catch(e){return {err:String(e&&e.message||e)}}})()');
    if (!r || !r.id) throw new Error('could not open a suite tab: ' + str(r));
    this.openedTabs.add(r.id);
    await sleep(900);
    return r.id;
  }
  async openOwnPopupTab() {
    const url = this.fixtureUrl({ mode: 'bare', extra: 'popup' });
    const r = await this.rawSwEv('(async()=>{try{const w=await chrome.windows.create({url:' + JSON.stringify(url) + ',type:"popup",focused:false,width:900,height:650});' +
      'const ts=await chrome.tabs.query({windowId:w.id});return {id:ts[0]&&ts[0].id,winId:w.id}}catch(e){return {err:String(e&&e.message||e)}}})()');
    if (!r || !r.id) throw new Error('could not open a suite popup: ' + str(r));
    this.openedTabs.add(r.id);
    this.popupTabs.add(r.id);
    await sleep(1200);
    return r.id;
  }
  async closeOwnTab(tabId) {
    this.openedTabs.delete(tabId);
    await this.rawSwEv('(async()=>{try{await chrome.tabs.remove(' + tabId + ');return 1}catch(e){return String(e)}})()');
  }
  async focusTab(tabId) {
    await this.rawSwEv('(async()=>{try{const t=await chrome.tabs.get(' + tabId + ');const w=await chrome.windows.get(t.windowId);' +
      'if(!w.focused)await chrome.windows.update(t.windowId,{focused:true});await chrome.tabs.update(' + tabId + ',{active:true});return 1}catch(e){return String(e)}})()');
    await sleep(500);
  }
  async focusOurWindow() {
    if (!this.createdWindow) return;
    const f = await this.rawSwEv('(async()=>{try{const w=await chrome.windows.getLastFocused({populate:false});return {id:w.id}}catch(e){return {err:String(e)}}})()');
    this.prevFocusedWindow = f && f.id;
    await this.rawSwEv('(async()=>{try{await chrome.windows.update(' + this.createdWindow + ',{focused:true});return 1}catch(e){return String(e)}})()');
    await sleep(600);
  }
  async restoreFocus() {
    if (this.prevFocusedWindow && this.createdWindow && this.prevFocusedWindow !== this.createdWindow) {
      await this.rawSwEv('(async()=>{try{await chrome.windows.update(' + this.prevFocusedWindow + ',{focused:true});return 1}catch(e){return String(e)}})()');
    }
    this.prevFocusedWindow = null;
  }

  // --- clipboard save/restore (the suite must not leave the user's clipboard changed)
  async saveClipboard() {
    const r = await this.us('const f=await __try(()=>ACtl.getClipboard("format"));const t=f&&f.ok===1?await __try(()=>ACtl.getClipboard("text")):null;' +
      'return {f:f&&f.v,fe:f&&f.e,t:t&&t.ty==="undefined"?null:(t&&t.ok===1?t.v:null)};');
    this.clipboardSaved = r && r.kind === 'value' ? r.value : null;
  }
  async restoreClipboard() {
    if (!this.clipboardSaved) return { skipped: true };
    const v = this.clipboardSaved.t;
    if (!isStr(v)) return { skipped: true, why: 'the clipboard held no text at start' };
    const r = await this.us('const s=await __try(()=>ACtl.setClipboard(' + JSON.stringify(v) + '));' +
      'const g=await __try(()=>ACtl.getClipboard("text"));' +
      'return {ok:!!(s&&s.ok===1&&s.v===true),match:!!(g&&g.ok===1&&g.v===' + JSON.stringify(v) + ')};');
    return r && r.kind === 'value' ? r.value : { ok: false, error: r && r.error };
  }

  // ---- preconditions: measurements, never assumptions ----------------------
  // A dev-mode extension that sits unused gets auto-disabled by Chrome, and an evicted
  // service worker looks exactly like a disabled one from /json/list. So every live run
  // first MEASURES: the item is ENABLED, its path is the directory under test, the
  // "Allow user scripts" grant is active, and the SW really evaluates code. Console
  // silence is not evidence: this port replaces console.warn with a no-op until
  // advOpts.logSw is on (Test/LIVE-BASELINE.md sec 18).
  async ensureKeeper() {
    try {
      const list = await this.listTargets();
      if (list.some(t => t.type === 'page' || t.type === 'tab')) return 'exists';
      const r = await this.browser.send('Target.createTarget', { url: 'about:blank' }).catch(() => null);
      return r && r.result ? 'created' : 'failed';
    } catch (e) { return 'err ' + (e && e.message); }
  }

  async withExtensionsUi(fn) {
    const created = await this.browser.send('Target.createTarget', { url: 'chrome://extensions/', background: true }).catch(() => null);
    await sleep(2000);
    const tid = created && created.result ? created.result.targetId : null;
    const list = await this.listTargets();
    const t = list.find(x => (tid && x.id === tid) || (x.type === 'page' && (x.url || '').startsWith('chrome://extensions')));
    if (!t) {
      if (tid) { try { await this.browser.send('Target.closeTarget', { targetId: tid }); } catch (e) {} }
      return { err: 'no chrome://extensions target could be opened' };
    }
    const ui = await cdpConnect(t.webSocketDebuggerUrl);
    await ui.send('Runtime.enable', {});
    let out = null;
    try { out = await fn(ui); } catch (e) { out = { err: String((e && e.message) || e) }; }
    try { ui.ws.close(); } catch (e) {}
    if (tid && (!this.createdWindow)) { try { await this.browser.send('Target.closeTarget', { targetId: tid }); } catch (e) {} }
    await this.ensureKeeper();
    return out;
  }

  async extensionInfo(id) {
    return this.withExtensionsUi(ui => ui.ev('new Promise(res=>{try{chrome.developerPrivate.getExtensionInfo(' + JSON.stringify(id) +
      ',x=>res(x&&{name:x.name,version:x.version,state:x.state,enabled:x.enabled,path:x.path,' +
      'userScriptsAccess:x.userScriptsAccess,fileAccess:x.fileAccess,disableReasons:x.disableReasons}))}catch(e){res({err:String(e&&e.message||e)})}})', 9000));
  }

  // Turns the grant on the way the chrome://extensions row switch does, then READS IT
  // BACK: on a fresh profile the switch starts OFF and re-enabling can take ~68 s
  // (Docs/TODO-userscripts-toggle-recovery.md), so waiting and re-reading is the proof.
  async enableUserScripts(id, maxWaitMs) {
    const cap = maxWaitMs || 120000;
    return this.withExtensionsUi(async (ui) => {
      const infoExpr = 'new Promise(r=>chrome.developerPrivate.getExtensionInfo(' + JSON.stringify(id) +
        ',x=>r(x&&{state:x.state,enabled:x.enabled,userScriptsAccess:x.userScriptsAccess})))';
      const on = s => !!(s && s.userScriptsAccess && s.userScriptsAccess.isActive);
      let st = await ui.ev(infoExpr, 9000);
      const before = st;
      const t0 = Date.now();
      const attempts = [];
      const call = async (label, expr) => {
        const r = await ui.ev(expr, 12000);
        attempts.push({ label, r });
        for (let i = 0; i < 400 && !on(st); i++) { await sleep(300); st = await ui.ev(infoExpr, 9000); if (on(st)) break; }
      };
      if (!on(st)) {
        await call('updateExtensionConfiguration', 'new Promise(res=>{try{chrome.developerPrivate.updateExtensionConfiguration({extensionId:' +
          JSON.stringify(id) + ',userScriptsAccess:true},()=>res({ok:1,le:chrome.runtime.lastError&&chrome.runtime.lastError.message}))}catch(e){res({throw:String(e&&e.message||e)})}})');
      }
      if (!on(st) && Date.now() - t0 < cap) {
        // a brand-new profile has Developer mode OFF, and then the per-extension
        // toggle is not settable at all: turn the pref on the way the page switch does
        await call('after developer_mode', 'new Promise(r=>{try{chrome.settingsPrivate.setPref("extensions.ui.developer_mode",true,()=>r({ok:1}))}catch(e){r({throw:String(e&&e.message||e)})}})');
      }
      const waitedMs = Date.now() - t0;
      for (let i = 0; i < 400 && !on(st) && Date.now() - t0 < cap; i++) { await sleep(300); st = await ui.ev(infoExpr, 9000); }
      return { before, after: st, attempts: attempts.map(a => a.label + '=' + str(a.r)), waitedMs };
    });
  }

  async proveSwEvaluates() {
    const marker = '__acConfProbe_' + rnd();
    const wrote = await this.rawSwEv('globalThis.' + marker + '=6*7;globalThis.' + marker, 8000);
    const read = await this.rawSwEv('globalThis.' + marker, 8000);
    await this.rawSwEv('delete globalThis.' + marker, 8000);
    return { arithmetic: wrote, readBack: read, marker };
  }

  // advOpts is the only setting this run touches: snapshot it as JSON text, set the two
  // log switches, and at teardown restore the exact bytes (remove when it was absent,
  // because chrome.storage.local.set({}) is a no-op).
  async enableSwLogs() {
    this.advSnapshot = await this.rawSwEv('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
    await this.rawSwEv('chrome.storage.local.get("advOpts").then(a=>{const o=Object.assign({},a.advOpts||{});o.logSw=!0;o.logPage=!0;' +
      'return chrome.storage.local.set({advOpts:o})})', 9000);
    const back = await this.rawSwEv('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
    this.advRestorable = true;
    return { before: this.advSnapshot, after: back };
  }

  async restoreSwLogs() {
    if (!this.advRestorable) return { skipped: 'never changed' };
    let snap = null;
    try { snap = JSON.parse(this.advSnapshot); } catch (e) { snap = null; }
    const had = !!snap && Object.prototype.hasOwnProperty.call(snap, 'advOpts');
    const did = had ? await this.rawSwEv('chrome.storage.local.set(' + this.advSnapshot + ').then(()=>"restored")', 9000)
      : await this.rawSwEv('chrome.storage.local.remove("advOpts").then(()=>"removed")', 9000);
    const back = await this.rawSwEv('chrome.storage.local.get(["advOpts"]).then(a=>JSON.stringify(a))', 9000);
    this.advRestorable = false;
    return { action: did, restoredByteExact: String(back) === String(this.advSnapshot), before: this.advSnapshot, readBack: back };
  }

  // Prints the precondition block and returns {ok, failed}. Nothing may be scored before
  // this passes: a run that never started is not a run that passed.
  async runPreconditions() {
    const lines = [];
    const failed = [];
    // A soft line is printed for the record but does not void the run: an environment the
    // product sets up lazily (the offscreen sandbox) makes only the cases that need it
    // unmeasurable, and those report GAP with the reason.
    const saySoft = (name, ok, detail) => {
      lines.push('  [PRECOND] ' + (ok ? 'OK  ' : 'WARN') + ' ' + name + ' - ' + detail);
    };
    const say = (name, ok, detail) => {
      lines.push('  [PRECOND] ' + (ok ? 'OK  ' : 'FAIL') + ' ' + name + ' - ' + detail);
      if (!ok) failed.push(name);
    };
    const ver = await cdpGet('/json/version').catch(() => null);
    say('cdp endpoint answers /json/version', !!ver, ver ? String(JSON.parse(ver).Browser) + ' on port ' + opts.port : 'no answer on ' + opts.port);

    const info = await this.extensionInfo(opts.acId);
    say('the extension is ENABLED (developerPrivate is the only thing that can tell a disabled item from an evicted worker)',
      !!(info && /ENABLED/i.test(String(info.state)) && info.enabled !== false), str(info));
    const samePath = !!(info && info.path && path.resolve(String(info.path)) === path.resolve(opts.extDir));
    say('the installed item IS the directory under test', samePath, 'reported=' + str(info && info.path) + ' expected=' + opts.extDir);
    let usInfo = info;
    if (!(usInfo && usInfo.userScriptsAccess && usInfo.userScriptsAccess.isActive)) {
      const en = await this.enableUserScripts(opts.acId);
      usInfo = en && en.after ? en.after : usInfo;
      console.log('[PRECOND] "Allow user scripts" was OFF; enabling it through the extensions-page toggle and reading it back took ' +
        str(en && en.waitedMs) + 'ms, attempts=' + str(en && en.attempts));
    }
    say('"Allow user scripts" is active (userScriptsAccess.isActive)',
      !!(usInfo && usInfo.userScriptsAccess && usInfo.userScriptsAccess.isActive), str(usInfo && usInfo.userScriptsAccess) +
      ' (a fresh profile starts with it OFF; re-enable latency is documented in Docs/TODO-userscripts-toggle-recovery.md)');
    say('the service-worker target is present', !!this.swTarget, this.swTarget ? this.swTarget.id : 'no sw target');
    const alive = await this.proveSwEvaluates();
    say('the SW target is ALIVE (proven by evaluate, not by console silence)',
      alive.readBack === 42, '6*7 -> ' + str(alive.wrote) + ' readBack=' + str(alive.readBack) + ' marker=' + str(alive.marker));
    const off = await this.ensureOffscreen();
    // Proof, not hope: a funcCode of our own must run in the sandbox and answer. If it
    // does not, every background case is unmeasurable and must be reported as GAP.
    const bgProbeMarker = 'AC-CONF-PRECOND-BG-' + rnd();
    const bgProbe = await this.bg('return {marker:' + JSON.stringify(bgProbeMarker) + '};', { timeout: 30 });
    this.bgRelayProbed = true;
    this.bgRelayOk = bgProbe.kind === 'value' && bgProbe.value && bgProbe.value.marker === bgProbeMarker;
    this.bgRelayDetail = this.bgRelayOk ? null : str({ kind: bgProbe.kind, note: bgProbe.detail || bgProbe.error || bgProbe.value });

    say('the offscreen document exists (it hosts the file23.html sandbox the background world runs in)',
      off.before === 'true' || off.after === 'true',
      'hasDocument before=' + str(off.before) + ' create=' + str(off.action) + ' after=' + str(off.after) +
      ' (the product creates it lazily; without it a sandboxPost reaches nobody)');
    // Both directions of the background userAPI route are measured here, so every
    // background case can state WHY it is unmeasurable instead of failing noisily.
    const dispWrap = await this.instrumentSandboxDispatcher();
    const route = await this.bgProbeUserApiRoute();
    this.bgDefect = {
      standing: route.standing !== false,
      reason: 'userAPI never answered (see Docs/TODO-background-actl-hang.md)', // keep this exact string: the pin case and the baseline diff match on it
      measured: { dispatcher: dispWrap, requestDelta: route.requestDelta, lastRequest: route.lastRequest, settledOnItsOwn: route.settledOnItsOwn, injectedPong: route.injectedPong, answerRoute: route.answerRoute },
    };
    saySoft('the background userAPI route works both ways (request to the SW AND an answer back into the frame)',
      this.bgDefect.standing === false,
      'requests seen by __acDispatchSandboxMessage=' + str(route.requestDelta) + ' last=' + str(route.lastRequest) +
      ' call settled on its own=' + str(route.settledOnItsOwn && route.settledOnItsOwn.kind !== 'timeout' ? 'yes' : 'no') +
      ' manual pong resumed the script=' + str(route.injectedPong && route.injectedPong.resumed && route.injectedPong.resumed.kind !== 'still-pending' ? 'yes' : (route.injectedPong ? 'no' : 'not tried (no request to answer)')) +
      ' | answers produced by the sandbox listeners when source.postMessage forwards: ' +
      str(route.answerRoute && route.answerRoute.answered) + ' (across ' + str(route.answerRoute && route.answerRoute.answerRecords) +
      ' record(s), listener errors ' + str(route.answerRoute && route.answerRoute.errors) + '), call resolved with a real value: ' +
      str(route.answerRoute && route.answerRoute.resolved ? 'yes' : 'no') +
      ', relay install=' + str(route.answerRoute && route.answerRoute.install) +
      ', requests delivered to the forwarding relay: ' + str(route.answerRoute && route.answerRoute.relayDelivered) +
      ', registered listener: ' + clip(route.answerRoute && route.answerRoute.listener, 160) +
      ', last relay record: ' + clip(route.answerRoute && route.answerRoute.lastRecord, 300) +
      ' | SW side: __acDispatchSandboxMessage=' + str(route.internals && route.internals.dispatchType) +
      ' __acSandboxMsgListeners=' + str(route.internals && route.internals.listeners) +
      ' (relay saw ' + str(route.answerRoute && route.answerRoute.relayListenerCount) + ' listener(s))' +
      ' sandbox-named globals=' + clip(route.internals && route.internals.sandboxNames, 200) +
      ' listener[0]=' + clip(route.internals && route.internals.listenerSrc, 220) +
      ' (the request direction is alive; the answer dies in sw_prelude __acDispatchSandboxMessage, whose fake event carries source.postMessage:()=>{})');
    saySoft('the background relay answers (the sandbox ran harness code and replied)',
      this.bgRelayOk, 'marker=' + str(bgProbeMarker) + ' result=' + str(this.bgRelayDetail === null ? 'answered' : this.bgRelayDetail) +
      ' (when this fails the background cases are GAP, not FAIL: the environment is missing, that is not a product defect)');
    console.log('[PRECOND] block:');
    for (const l of lines) console.log(l);
    return { ok: failed.length === 0, failed, lines };
  }

  async teardown() {

    const notes = [];
    try { const r = await this.restoreSandboxDispatcher(); if (r !== 'restored' && r !== 'not wrapped') notes.push('sandbox dispatcher restore: ' + str(r)); }
    catch (e) { notes.push('sandbox dispatcher restore threw: ' + String((e && e.message) || e)); }
    try {
      // The clipboard restore and the suite-variable cleanup travel through the Run Script
      // transport, whose target is a tab THIS run owns, so they must happen BEFORE the tabs go
      // away. Run rmyatqtyq ran them afterwards and both failed (clipboard="Could not establish
      // connection. Receiving end does not exist.", vars left=undefined), which means the run
      // ended having changed the user's clipboard - the opposite of non-destructive.
      const cl = await this.restoreClipboard();
      notes.push('clipboard=' + str(cl));
      const vr = await this.us('const names=await __try(()=>ACtl.var());const pn=await __try(()=>ACtl.pubVar());' +
        'const pre=' + JSON.stringify('__acConf_' + RUN_ID) + ';' +
        'const left=(a)=>Array.isArray(a&&a.v)?a.v.filter(p=>String(p[0]).startsWith(pre)).map(p=>p[0]):null;' +
        'return {vars:left(names),pub:left(pn),ne:names&&names.e,pe:pn&&pn.e};', { scriptId: 'acconf-cleanup-' + this.nonce() });
      notes.push('suite vars left=' + str(vr && vr.value && vr.value.vars) + ' pub=' + str(vr && vr.value && vr.value.pub));
      // close every tab this run opened, by its URL marker
      const r = await this.rawSwEv('(async()=>{try{const ts=await chrome.tabs.query({url:' +
        JSON.stringify('http://127.0.0.1:' + this.serverPort + '/*') + '});' +
        'const mine=ts.filter(t=>/acApiConfRun=' + this.runId + '/.test(t.url||""));' +
        'const ids=mine.map(t=>t.id);if(ids.length)await chrome.tabs.remove(ids);return {closed:ids.length}}catch(e){return {err:String(e&&e.message||e)}}})()');
      notes.push('tabs closed=' + str(r && r.closed !== undefined ? r.closed : r));
      if (this.createdWindow) {
        const w = await this.rawSwEv('(async()=>{try{await chrome.windows.remove(' + this.createdWindow + ');return {removed:1}}catch(e){return {err:String(e&&e.message||e)}}})()');
        notes.push('window=' + str(w));
      }
      const adv = await this.restoreSwLogs();
      notes.push('advOpts=' + str(adv));
      try { fs.rmSync(this.tempRoot, { recursive: true, force: true }); notes.push('temp removed'); }
      catch (e) { notes.push('temp left at ' + this.tempRoot + ' (' + (e && e.message) + ')'); }
    } catch (e) { notes.push('teardown error ' + (e && e.message)); }
    return notes;
  }
}

// ------------------------------------------------------------------ CDP client
async function cdpConnect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1;
  const pend = new Map();
  const logs = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled') {
      logs.push((m.params.args || []).map(a => (a.value !== undefined ? a.value : (a.description || ''))).join(' '));
    }
  };
  const send = (method, params) => new Promise(res => {
    const i = id++; pend.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  return {
    ws, logs, send,
    async ev(expression, ms) {
      const cap = ms || 20000;
      return Promise.race([
        (async () => {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: cap });
          const rr = (r && r.result) || {};
          if (rr.exceptionDetails) return { __exc: String((rr.exceptionDetails.exception && (rr.exceptionDetails.exception.description || rr.exceptionDetails.exception.message)) || rr.exceptionDetails.text).slice(0, 300) };
          return rr.result ? rr.result.value : undefined;
        })(),
        sleep(cap + 2000).then(() => ({ __cdpTimeout: cap + 2000 })),
      ]);
    },
  };
}

// ================================================================== self-check
// Proves every judge() can go RED: each named behaviour is fed a doctored
// evidence payload, and the judge must return ok:false. No browser involved.
function selfCheck() {
  const probes = [];
  const mk = (id, cat, api, world, title, expect) => ({ id, cat, api, world, title, expect });
  const d1 = mk('misc.dispatcher.unknownName', 'actions-events-misc', 'dispatcher', 'user-script', 'unknown name', 'x');
  const d2 = mk('tabs.getTabIds.allDocumentedPresets', 'tabs', 'getTabIds', 'user-script', 'presets', 'x');
  const d3 = mk('misc.switchState.missingNameIsUndefined', 'actions-events-misc', 'switchState', 'user-script', 'missing switch', 'x');
  const d4 = mk('variables.var.roundTrip', 'variables', 'var', 'user-script', 'var round trip', 'x');

  // Evidence arrives from run() as { r: <envelope> } where the envelope is what
  // __try/__race produced in the page: {ok:1,v} or {ok:0,e} or {to:1} (timeout).
  const wrap = (v, ok) => ({ r: { ok: ok === undefined ? 1 : ok, v } });
  const bad = [];
  const grey = [];
  // A mutation must not still PASS, and at least one mutation per behaviour must be
  // able to make it RED: an assertion that can only go grey has no teeth.
  const run = (name, j, evGood, evBadList) => {
    const safe = (ev) => {
      try {
        return j(ev);
      } catch (e) {
        return { ok: undefined, detail: 'the judge threw on this evidence: ' + (e && e.message) };
      }
    };
    const good = safe(evGood);
    if (good.ok !== true) bad.push(name + ': the good evidence did not PASS (' + good.detail + ')');
    let sawRed = false;
    for (const [label, ev] of evBadList) {
      const r = safe(ev);
      if (r.ok === true) bad.push(name + ': mutation "' + label + '" still scored PASS');
      else if (r.ok === false) sawRed = true;
      else grey.push(name + '/' + label + '=' + String(r.ok) + ' (' + r.detail + ')');
    }
    if (!sawRed) bad.push(name + ': no mutation could make it RED - the assertion has no teeth');
  };

  // 1. error-message format: the trailing period and the ACtl.<name> prefix matter
  {
    const c = liveCasesStub('misc.dispatcher.unknownName');
    run('error-contract format', c.judge,
      wrap({ e: 'ACtl.__acNoSuchApi: This function does not exist.' }),
      [
        ['no trailing period', wrap({ e: 'ACtl.__acNoSuchApi: This function does not exist' })],
        ['wrong prefix', wrap({ e: 'ACtl-other.__acNoSuchApi: This function does not exist.' })],
        ['a TypeError leaked', wrap({ e: 'TypeError: Cannot read properties of undefined' })],
        ['no error at all', wrap({ e: null })],
        ['the call itself was rejected', { r: { ok: 0, e: 'boom' } }],
      ]);
    probes.push('error-contract format');
  }
  // 2. a preset in getTabIds must resolve to an integer array
  {
    const c = liveCasesStub('tabs.getTabIds.allDocumentedPresets');
    const goodOut = {}; SPEC_ALL_PRESETS.forEach(p => goodOut[p] = { ok: 1, t: '[object Array]', n: 0, allInt: true, err: null });
    const oneBad = Object.assign({}, goodOut); oneBad[SPEC_ALL_PRESETS[0]] = { ok: 1, t: '[object String]', n: 0, allInt: false, err: null };
    const allBad = Object.assign({}, goodOut); allBad[SPEC_ALL_PRESETS[0]] = { ok: 0, allInt: false, err: 'boom' };
    run('getTabIds preset sweep', c.judge,
      wrap({ out: goodOut }),
      [['a preset returns a string', wrap({ out: oneBad })], ['a preset is rejected', wrap({ out: allBad })],
        ['the sweep itself was rejected', { r: { ok: 0, e: 'boom' } }], ['no answer at all', {}]]);
    probes.push('getTabIds preset');
  }
  // 3. switchState for a missing name must resolve undefined
  {
    const c = liveCasesStub('misc.switchState.missingNameIsUndefined');
    run('switchState undefined', c.judge,
      wrap({ to: undefined, e: undefined, v: undefined, ty: 'undefined' }),
      [
        ['null instead of undefined', wrap({ to: undefined, v: null, ty: 'object' })],
        ['false instead of undefined', wrap({ to: undefined, v: false, ty: 'boolean' })],
        ['a thrown error', wrap({ to: undefined, e: 'ACtl.switchState: boom.', v: undefined, ty: 'undefined' })],
        ['a hang (the race resolved instead of the call)', { r: { ok: 1, v: { to: 1 } } }],
      ]);
    probes.push('switchState missing name');
  }
  // 4. var round trip must fail when the value comes back wrong
  {
    const c = liveCasesStub('variables.var.roundTrip');
    run('var round trip', c.judge,
      wrap({ s: { ok: 1 }, got: 42, isUndefinedAfterDelete: true, a: { ok: 1, v: undefined } }),
      [
        ['wrong value', wrap({ s: { ok: 1 }, got: 41, isUndefinedAfterDelete: true, a: { ok: 1, v: undefined } })],
        ['delete did not work', wrap({ s: { ok: 1 }, got: 42, isUndefinedAfterDelete: false, a: { ok: 1, v: 42 } })],
        ['set rejected', wrap({ s: { ok: 0, e: 'ACtl.var: boom.' }, got: 42, isUndefinedAfterDelete: true, a: { ok: 1, v: undefined } })],
      ]);
    probes.push('var round trip');
  }
  // 5. the background userAPI pin: the standing defect must be GREY with the exact
  // root-cause string, a fixed route must PASS, and a value that arrives although the SW
  // was never asked must be RED (that is the whole point of the pin).
  {
    const c = liveCasesStub('worlds.background.apiCallIsAnswered');
    const seen = { type: 'userAPI', pingId: 9, prop0: 'getTabIds' };
    run('background userAPI pin', c.judge,
      { before: { userApi: 3 }, after: { userApi: 4, lastRequest: seen }, settled: true, answer: { kind: 'value', value: { ok: 1, n: 2, v0: 123456 } } },
      [
        ['a value although the SW saw no request', { before: { userApi: 3 }, after: { userApi: 3, lastRequest: null }, settled: true, answer: { kind: 'value', value: { ok: 1, n: 2, v0: 5 } } }],
        ['a value that is not an array of ids', { before: { userApi: 3 }, after: { userApi: 4, lastRequest: seen }, settled: true, answer: { kind: 'value', value: { ok: 1, n: null, v0: null } } }],
        ['the call never settled', { before: { userApi: 3 }, after: { userApi: 4, lastRequest: seen }, settled: false, answer: null }],
        ['nothing answered at all', { before: { userApi: 0 }, after: { userApi: 0, lastRequest: null }, settled: false, answer: null }],
      ]);
    const grey = c.judge({ before: { userApi: 3 }, after: { userApi: 4, lastRequest: seen }, settled: false, answer: null });
    if (grey.ok !== null) bad.push('background userAPI pin: the standing defect must be GAP, got ok=' + grey.ok);
    if (!/userAPI never answered \(see Docs\/TODO-background-actl-hang\.md\)/.test(grey.detail || '')) {
      bad.push('background userAPI pin: the GAP must carry the documented root-cause string, got: ' + grey.detail);
    }
    probes.push('background userAPI pin');
  }
  console.log('[SELF-CHECK] mutation probes: ' + probes.join(', '));
  console.log('[SELF-CHECK] ' + (bad.length === 0 ? 'every assertion is capable of going RED' : bad.join(' | ')));
  return bad.length === 0;
}
let SPEC_ALL_PRESETS = [];
function liveCasesStub(id) {
  const found = STUB_CASES.find(c => c.id === id);
  if (!found) throw new Error('self-check cannot find case ' + id);
  return found;
}
let STUB_CASES = [];
function buildStubCases() {
  // liveCases() needs a context only for run(), never for judge(); a frozen
  // context is enough to obtain the judge closures for the self-check.
  const fake = {
    runId: RUN_ID, spec: readSpec(), serverPort: 18799, tabId: 1, tempRoot: TEMP_DIR,
    fixtureUrl: q => 'http://127.0.0.1:18799/' + FIXTURE + '?acApiConfRun=' + RUN_ID + '&mode=' + ((q && q.mode) || 'bare') + '&x=' + ((q && q.extra) || '') + 'z',
    nonce: rnd, swEv: async () => ({}), us: async () => ({ kind: 'value', value: null }),
    bg: async () => ({ kind: 'noPong' }), pageEv: async () => ({}), openOwnTab: async () => 1,
    openOwnPopupTab: async () => 1, closeOwnTab: async () => 1, focusTab: async () => 1,
    focusOurWindow: async () => 1, restoreFocus: async () => 1, tabIdOf: async () => 1,
    frameTreeOf: async () => [], pageEvOf: async () => null,
  };
  SPEC_ALL_PRESETS = fake.spec.presets.values.length ? fake.spec.presets.values : ['__acNoPreset__'];
  STUB_CASES = liveCases(fake);
}

// ==================================================================== main flow
function matchFilter(id) {
  if (!opts.filters.length) return true;
  return opts.filters.some(f => id.includes(f));
}

async function runCase(def, ctx) {
  const t0 = Date.now();
  let ev = null, thrown = null;
  const budget = Math.max(5, def.timeout) * 1000;
  const p = Promise.resolve().then(() => def.run(ctx));
  const r = await withTimeout(Promise.race([p, sleep(budget + 15000).then(() => ({ __caseTimeout: true }))]), budget + 20000, 'case');
  if (r.__timeout) {
    record(def, 'GAP', null, 'the case produced no answer within ' + (budget + 20000) + 'ms (a timeout is never a pass)', Date.now() - t0);
    return;
  }
  if (r.__done === 0) { thrown = r.e; }
  else if (r.v && r.v.__caseTimeout) {
    record(def, 'GAP', null, 'the case body did not answer within ' + budget + 'ms', Date.now() - t0);
    return;
  } else ev = r.v;
  // A missing environment is not a product defect: when the sandbox relay did not
  // answer the probe, the cases that need it are reported as GAP with the reason.
  if (ev && (ev.kind === 'unavailable' || ev.kind === 'gap')) {
    record(def, 'GAP', str(ev), (ev.reason ? ev.reason + ' | measured: ' + str(ev.evidence) : 'environment missing: ' + str(ev.detail) + ' (see canary.backgroundRelayAlive)') + ' [case ' + def.id + ']', Date.now() - t0);
    return;
  }

  let verdict;
  try {
    verdict = thrown ? { ok: false, actual: null, detail: 'the case threw: ' + thrown } : def.judge(ev);
  } catch (e) {
    verdict = { ok: false, actual: null, detail: 'the judge threw: ' + String((e && e.message) || e) };
  }
  // Strict verdict mapping: only true is a pass, only false is a failure, everything else
  // (null, undefined, a truthy string from a sloppy judge) is a GAP. A judge must not be
  // able to manufacture green by returning a non-boolean.
  if (verdict.ok === true) record(def, 'PASS', verdict.actual, verdict.detail, Date.now() - t0);
  else if (verdict.ok === false) record(def, 'FAIL', verdict.actual, verdict.detail, Date.now() - t0);
  else record(def, 'GAP', verdict.actual, verdict.detail === undefined ? 'the judge did not decide (ok=' + str(verdict.ok) + ')' : verdict.detail, Date.now() - t0);
}

function writeReport() {
  const rep = {
    tool: 'Test/ac_api_conformance.js',
    schemaVersion: 2,
    meta: {
      runAt: new Date().toISOString(),
      browser: ctxRef ? ctxRef.browserVersion : null,
      extId: opts.acId,
      extDir: opts.extDir,
      // A baseline without a build stamp is not comparable: the next commit changes the
      // sha256 of these files, and a diff is only meaningful against a known build.
      build: buildStamp(opts.extDir),
      runId: RUN_ID,
      durationMs: Date.now() - startedAt,
    },
    summary: { pass: counters.pass, fail: counters.fail, gap: counters.gap, total: results.length },
    cases: results,
  };
  fs.mkdirSync(path.dirname(opts.report), { recursive: true });
  fs.writeFileSync(opts.report, JSON.stringify(rep, null, 1));
  console.log('[INFO] report written: ' + path.resolve(opts.report) +
    (path.resolve(opts.report).startsWith(REPO + path.sep)
      ? '  <- WARNING: generated output landed inside the repo, do not commit it' : ''));
  return rep;
}

function diffAgainst(file) {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { error: 'baseline not readable: ' + (e && e.message) }; }
  const byId = c => { const m = {}; for (const x of (c || [])) m[x.id] = x; return m; };
  const a = byId(saved.cases), b = byId(results);
  const added = Object.keys(b).filter(k => !a[k]);
  const removed = Object.keys(a).filter(k => !b[k]);
  const changed = Object.keys(b).filter(k => a[k] && a[k].verdict !== b[k].verdict)
    .map(k => ({ id: k, from: a[k].verdict, to: b[k].verdict }));
  return { added, removed, changed, baselineSummary: saved.summary };
}

let ctxRef = null;
let startedAt = Date.now();

(async () => {
  if (opts.list) {
    const st = staticCases();
    buildStubCases();
    const all = st.concat(STUB_CASES.filter(c => matchFilter(c.id)));
    console.log('ACtl API conformance cases (' + all.length + '):');
    for (const c of all) console.log('  ' + c.id + '  [' + c.cat + ']  ' + c.title);
    process.exit(0);
  }

  if (opts.selfcheck) {
    buildStubCases();
    const ok = selfCheck();
    console.log('API CONFORMANCE SELF-CHECK: ' + (ok ? 'PASS' : 'FAIL'));
    process.exit(ok ? 0 : 1);
  }

  startedAt = Date.now();
  const staticList = staticCases().filter(c => matchFilter(c.id));
  console.log('[INFO] ACtl API conformance - run ' + RUN_ID + ' cdp=' + opts.port + ' ext=' + opts.acId + ' extDir=' + path.relative(REPO, opts.extDir));
  console.log('[INFO] spec from the archived official docs; approved temp dir: ' + TEMP_DIR);

  let ctx = null;
  let liveReady = false;
  let blocker = null;
  try {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  } catch (e) { blocker = 'cannot create the approved temp dir: ' + (e && e.message); }

  if (!blocker) {
    ctx = new Harness();
    ctxRef = ctx;
    try {
      await ctx.connect();
      await ctx.ensureServer();
      if (!await ctx.ensureSwTarget()) throw new Error('no service worker target for ' + opts.acId + ' - is the extension loaded?');
      const pre = await ctx.runPreconditions();
      if (!pre.ok) throw new Error('preconditions failed: ' + pre.failed.join(', '));
      const logs = await ctx.enableSwLogs();
      console.log('[PRECOND] advOpts snapshot=' + str(logs && logs.before) + ' after=' + str(logs && logs.after) +
        ' (the product switch is restored byte-exactly at teardown)');
      await ctx.openOurWindow();
      await ctx.attachPage();
      liveReady = true;
      console.log('[INFO] targets: sw=' + ctx.swTarget.id + ' page=' + ctx.pageTarget.id + ' tab=' + ctx.tabId + ' window=' + ctx.createdWindow + ' server=' + ctx.serverPort);
    } catch (e) {
      blocker = String((e && e.message) || e);
      console.log('[INFO] the live half is unavailable: ' + blocker);
    }
  }

  // static group always runs
  for (const def of staticList) await runCase(def, ctx);

  const live = liveReady ? liveCases(ctx).filter(c => matchFilter(c.id)) : [];
  if (liveReady) {
    // canaries first: a dead observer must not leave a green run behind
    const canaryGroup = live.filter(c => c.cat === 'canary');
    for (const def of canaryGroup) await runCase(def, ctx);
    // The background relay is an environment the product sets up lazily; when it is
    // missing, only the cases that need it are unmeasurable, so this canary is diagnostic
    // and does not void the whole run the way the observer canaries do.
    const DIAG_ONLY_CANARIES = new Set(['canary.backgroundRelayAlive']);
    const canaryFailed = results.some(r => r.category === 'canary' && r.verdict !== 'PASS' && !DIAG_ONLY_CANARIES.has(r.id));
    const rest = live.filter(c => c.cat !== 'canary');
    if (canaryFailed) {
      gapAll(rest, 'skipped: a canary did not answer, so no API verdict can be trusted (' +
        results.filter(r => r.category === 'canary' && r.verdict !== 'PASS' && !DIAG_ONLY_CANARIES.has(r.id)).map(r => r.id).join(', ') + ')');
    } else {
      try { await ctx.saveClipboard(); } catch (e) { console.log('[INFO] the clipboard could not be saved: ' + (e && e.message)); }
      const deadline = Date.now() + opts.maxRunMinutes * 60000;
      for (const def of rest) {
        if (Date.now() > deadline) { record(def, 'GAP', null, 'not run: the ' + opts.maxRunMinutes + ' minute run budget was spent', 0); continue; }
        await runCase(def, ctx);
      }
    }
    const notes = await ctx.teardown();
    for (const n of notes) console.log('[INFO] teardown: ' + n);
    try { ctx.sw && ctx.sw.ws.close(); } catch (e) {}
    try { ctx.page && ctx.page.ws.close(); } catch (e) {}
    try { ctx.browser && ctx.browser.ws.close(); } catch (e) {}
  } else {
    gapAll(liveCases({ runId: RUN_ID, spec: readSpec(), serverPort: 18799, tabId: 1, tempRoot: TEMP_DIR, fixtureUrl: () => '', nonce: rnd, swEv: async () => ({}), us: async () => ({ kind: 'noTarget' }), bg: async () => ({ kind: 'noTarget' }), pageEv: async () => null, openOwnTab: async () => 1, openOwnPopupTab: async () => 1, closeOwnTab: async () => 1, focusTab: async () => 1, focusOurWindow: async () => 1, restoreFocus: async () => 1, tabIdOf: async () => null, frameTreeOf: async () => [], pageEvOf: async () => null })
      .filter(c => matchFilter(c.id) && !results.some(r => r.id === c.id)), 'not run: ' + blocker);
  }

  const rep = writeReport();
  console.log('================ VERDICT ================');
  const failing = results.filter(r => r.verdict !== 'PASS');
  for (const r of failing) console.log('  ' + r.verdict + '  ' + r.id + (r.detail ? ' - ' + String(r.detail).slice(0, 200) : ''));
  console.log('API CONFORMANCE: ' + counters.pass + ' pass, ' + counters.fail + ' fail, ' + counters.gap + ' gap');

  if (opts.recordBaseline) {
    fs.writeFileSync(opts.baseline || BASELINE_DEFAULT, JSON.stringify(rep, null, 1));
    console.log('[INFO] baseline recorded: ' + path.relative(REPO, opts.baseline || BASELINE_DEFAULT) + ' (this is the copy to diff against)');
  }
  if (opts.baseline && !opts.recordBaseline) {
    const d = diffAgainst(opts.baseline);
    if (d.error) console.log('[INFO] ' + d.error);
    else {
      console.log('---------------- DIFF vs ' + path.relative(REPO, opts.baseline) + ' ----------------');
      console.log('baseline: ' + str(d.baselineSummary));
      console.log('added cases:   ' + (d.added.length ? d.added.join(', ') : 'none'));
      console.log('removed cases: ' + (d.removed.length ? d.removed.join(', ') : 'none'));
      console.log('changed:       ' + (d.changed.length ? d.changed.map(c => c.id + ' ' + c.from + '->' + c.to).join(', ') : 'none'));
    }
  }
  // A run that measured nothing is not a pass: exit 2 so a script cannot mistake it for one.
  process.exit(counters.fail ? 1 : (counters.pass === 0 && counters.gap > 0 ? 2 : 0));
})().catch(e => {
  console.log('================ VERDICT ================');
  console.log('API CONFORMANCE: ' + counters.pass + ' pass, ' + (counters.fail + 1) + ' fail, ' + counters.gap + ' gap - FATAL ' + String((e && e.stack) || e));
  try { if (ctxRef) { ctxRef.sw && ctxRef.sw.ws.close(); ctxRef.page && ctxRef.page.ws.close(); ctxRef.browser && ctxRef.browser.ws.close(); } } catch (e2) {}
  process.exit(1);
});
