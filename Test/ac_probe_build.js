// ac_probe_build.js - build an INSTRUMENTED, READ-ONLY copy of mv3-build from a git
// revision, OUTSIDE the repo, for sender/frameId measurement. The repo is never written:
// `git status --porcelain mv3-build` must stay empty after this tool runs.
//
// WHY: the question "does chrome.runtime.onUserScriptMessage deliver a sender.frameId for
// a USER_SCRIPT world in a CHILD frame, and which frame does __acHandleUserMainWorld then
// aim at" can only be answered by logging the real `sender` object inside the shipped
// handler. mv3-build/ must stay byte-identical to HEAD, so the logging goes into a copy.
//
// HOW: `git archive <rev> mv3-build | tar -x -C <outDir>` (no working-tree checkout, so no
// risk of touching the repo), then textual insertion of console.warn probes at UNIQUE
// anchors. Every anchor must occur exactly once in that revision's file or the tool aborts
// (a probe inserted twice into an obfuscated hot path would lie about the count).
//
// Probes added (all prefixed [AC-PROBE], all inside try/catch, no behavioural change):
//   mainWorld  — in __acHandleUserMainWorld: the FULL sender object (id,url,frameId,tab.id,
//                documentId) + the message's own tabId/frameId/code length.
//   execResult — in the onUserScriptMessage execResult branch: sender.frameId + m.id
//                (this is the branch the case 4 Number.isInteger guard changed).
//   api        — in the onUserScriptMessage api branch: sender.frameId + reqId (the channel
//                ACtl.runInFrames itself uses).
//   bake       — in execUserFunc, just before the injected jsCode is built: the tabId/frameId
//                that get BAKED INTO __acCtx (which is what runInPageCtx later sends as
//                m.frameId), plus whether the frame was taken from the sender.
//   apiReq     — in __acHandleUserApi: the ACtl request (props/args) plus BOTH frame sources —
//                sender.frameId (what Chrome says) and m.frameId (what the caller claims) —
//                because this handler builds its request WITHOUT any frame identity.
//   apiResp    — in __acHandleUserApi's finish(): the answer the SW gave that request. Together
//                with apiReq this separates "a real injection produced the value" from "the
//                promise was settled without any injection".
//   inject     — in __acInjectCode (sw_core_bundle.js, the built copy of sw_prelude.js): the
//                target each injection actually asked Chrome for (frameIds / allFrames) and
//                the head of the code, which is the only way to see WHICH caller injected.
//
// Probes live in the file that OWNS the function: `file` on an edit (default sw.js). The
// bundle is a separate file because sw_prelude.js is only compiled into sw_core_bundle.js,
// which is what the service worker importScripts() at run time.
//
// usage: node Test/ac_probe_build.js <git-rev> <outDir> [--force]
// prints: PROBE BUILD OK <rev> <outDir>  + one line per inserted probe + sha256 of sw.js
// Exit: 0 on success, 1 on an ambiguous/missing anchor or a failed archive.
'use strict';
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const rev = argv[0];
const outDir = argv[1] ? path.resolve(argv[1]) : null;
const force = argv.includes('--force');
if (!rev || !outDir) {
  console.log('usage: node Test/ac_probe_build.js <git-rev> <outDir> [--force]');
  process.exit(2);
}

const J = JSON.stringify;
// Each probe writes TWICE, on purpose:
//  - console.warn, which is what a human sees in the SW console, and
//  - chrome.storage.local, which is the channel the driver can actually read.
// Why the second one: measured on Chrome 162.0.8222.0, an unpacked extension loaded with
// --load-extension in a fresh profile exposed NO service_worker CDP target at all, so a
// driver that can only log by attaching to the worker sees nothing. chrome.storage.local is
// readable from any extension page, so the probe record survives without an SW session.
const probe = (tag, expr) =>
  "try{console.warn('[AC-PROBE] " + tag + " '+JSON.stringify(" + expr + "))}catch(__pe){try{console.warn('[AC-PROBE] " +
  tag + " <unserializable> '+String(__pe&&__pe.message||__pe))}catch(__pe2){}}" +
  " try{chrome.storage.local.set({['__acProbe.'+Date.now()+'.'+Math.random().toString(36).slice(2)]:" +
  " JSON.stringify({tag:'" + tag + "',data:" + expr + ",at:Date.now()})})}catch(__ps){}";
const SENDER = "(function(){try{return JSON.parse(JSON.stringify({id:sender&&sender.id,url:sender&&sender.url," +
  "frameId:sender&&sender.frameId,tabId:(sender&&sender.tab&&sender.tab.id)||null," +
  "documentId:sender&&sender.documentId||null,frameType:sender&&sender.frameType||null}))}catch(e){return String(e&&e.message||e)}})()";

// anchor -> {find, insertAfter} ; insertAfter text is inserted right after the anchor.
const EDITS = [
  {
    name: 'mainWorld',
    anchor: 'function __acHandleUserMainWorld(m, sender, send) {',
    add: probe('mainWorld-in', '{mUs:m&&m.__acUs,mId:m&&m.id,mTabId:m&&m.tabId,mFrameId:m&&m.frameId,' +
      'codeLen:m&&String(m.code||"").length,sender:' + SENDER + '}'),
  },
  {
    name: 'execResult',
    anchor: 'if (m.__acUs === "execResult") {',
    add: probe('execResult-in', '{id:m&&m.id,sender:' + SENDER + '}'),
  },
  {
    name: 'api',
    anchor: 'if (m.__acUs === "api") {',
    add: probe('api-in', '{reqId:m&&m.reqId,method:m&&(m.method||m.a&&m.a[0]),sender:' + SENDER + '}'),
  },
  {
    name: 'bake',
    // MUST be inserted BEFORE the anchor: `const jsCode = \`` opens a template literal, so a
    // probe appended after the backtick would land INSIDE the injected user script (logged in
    // the PAGE world) instead of beside the code that decides frameId in the SW.
    anchor: 'const jsCode = `',
    before: true,
    add: probe('execUserFunc-bake', '{tabId:tabId,frameId:frameId,ctx:{scriptId:ctx&&ctx.scriptId,' +
      'trigInstId:ctx&&ctx.trigInstId,targetTabs:(ctx&&ctx.targetTabs===undefined?null:ctx.targetTabs)},' +
      'senderFramePresent:(typeof sender!=="undefined"&&sender&&typeof sender.frameId==="number")}'),
  },
  {
    name: 'apiReq',
    anchor: 'function __acHandleUserApi(m, sender, send) {',
    add: probe('apiReq', '{props:m&&m.props,argsHead:String(JSON.stringify(m&&m.args||[])).slice(0,220),' +
      'mTabId:m&&m.tabId,mFrameId:m&&m.frameId,mScriptId:m&&m.scriptId,' +
      'mTargetTabs:(m&&m.targetTabs===undefined?null:m.targetTabs),sender:' + SENDER + '}'),
  },
  {
    // What the SW ANSWERED an ACtl request with, per request. Without this a "the promise
    // resolved with a value nobody injected" outcome cannot be told apart from "the value was
    // produced by a real injection" — the response is the only place both stories differ.
    name: 'apiResp',
    anchor: '      if (finished) return;',
    add: probe('apiResp', '{props:String((m&&m.props||[]).slice(0,1).join()),senderFrame:(sender&&sender.frameId===undefined?null:sender.frameId),' +
      'respHead:String((function(){try{return JSON.stringify(resp)}catch(e){return "<unserializable>"}})()).slice(0,240)}'),
  },
  {
    name: 'inject',
    file: 'sw_core_bundle.js',
    anchor: 'function __acInjectCode(tabId, code, details, cb) {',
    add: probe('inject', '{tabId:tabId,frameIds:(details&&details.frameIds===undefined?null:details.frameIds),' +
      'allFrames:!!(details&&details.allFrames),codeLen:String(code||"").length,' +
      'codeHead:String(code||"").slice(0,140)}'),
  },
];

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
const entries = fs.readdirSync(outDir);
if (entries.length && !force) {
  console.log('PROBE BUILD FAIL — outDir is not empty (pass --force to replace): ' + outDir);
  process.exit(1);
}
if (entries.length && force) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
}

// Write the tar to a FILE (not a pipe): spawnSync with encoding:'utf8' would hand tar a
// re-encoded string and silently corrupt it.
const tarPath = path.join(outDir, '..', path.basename(outDir) + '.tar');
const arc = run('git', ['archive', '--format=tar', '-o', tarPath, rev, 'mv3-build']);
if (arc.status !== 0 || !fs.existsSync(tarPath)) {
  console.log('PROBE BUILD FAIL — git archive ' + rev + ': ' + String(arc.stderr || arc.error || '').slice(0, 300));
  process.exit(1);
}
const tar = spawnSync('tar', ['-xf', tarPath, '-C', outDir], { maxBuffer: 64 * 1024 * 1024 });
try { fs.unlinkSync(tarPath); } catch (e) { /* scratch */ }
if (tar.status !== 0) {
  console.log('PROBE BUILD FAIL — tar extract: ' + String(tar.stderr || '').slice(0, 300));
  process.exit(1);
}
const buildDir = path.join(outDir, 'mv3-build');
if (!fs.existsSync(path.join(buildDir, 'sw.js'))) {
  console.log('PROBE BUILD FAIL — no sw.js in ' + buildDir);
  process.exit(1);
}

// ---- give the copy its OWN extension id --------------------------------------
// Measured on this machine (Chrome 162.0.8222.0, disposable profiles under %TEMP%): with the
// repo's key-pinned id the item came up state=DISABLED, its pages answered
// net::ERR_BLOCKED_BY_CLIENT ("lkai… is blocked — This page has been blocked by Chrome"), no
// service_worker target ever appeared, and chrome.developerPrivate.reload() only moved the
// item further into DISABLED. Measuring a build Chrome refuses to run proves nothing, so the
// COPY drops manifest "key": Chrome then derives the id from the path, the copy is a separate
// extension from the repo's, and the two can sit in the same profile. This is a disclosed
// difference of the probe copy (id only); the code under measurement is byte-identical apart
// from the [AC-PROBE] inserts. Pass --keep-key to skip it.
const manPath = path.join(buildDir, 'manifest.json');
let man = fs.readFileSync(manPath, 'utf8');
if (!argv.includes('--keep-key')) {
  const stripped = man.replace(/\r?\n?\s*"key"\s*:\s*"[^"]*"\s*,?/, '').replace(/,\s*}/, '\n}');
  let parsed = null;
  try { parsed = JSON.parse(stripped); } catch (e) {
    console.log('PROBE BUILD FAIL — manifest "key" strip produced invalid JSON: ' + String(e && e.message || e));
    process.exit(1);
  }
  if (parsed.key) { console.log('PROBE BUILD FAIL — "key" still present after strip'); process.exit(1); }
  fs.writeFileSync(manPath, stripped);
  console.log('  manifest: "key" removed (copy gets a path-derived id, so it cannot collide ' +
    'with the repo extension and is not the id Chrome has blocked in these profiles)');
}

// ---- instrument the files that own the probed functions -----------------------
const report = [];
const EDITS2 = argv.includes('--no-probes') ? [] : EDITS;
const touched = [];
for (const want of Array.from(new Set(EDITS2.map(e => e.file || 'sw.js')))) {
  const p = path.join(buildDir, want);
  if (!fs.existsSync(p)) {
    console.log('PROBE BUILD FAIL — probe "' + want + '" targets a file that does not exist in ' + rev);
    process.exit(1);
  }
  let src = fs.readFileSync(p, 'utf8');
  for (const e of EDITS2.filter(x => (x.file || 'sw.js') === want)) {
    const hits = src.split(e.anchor).length - 1;
    if (hits !== 1) {
      console.log('PROBE BUILD FAIL — anchor "' + e.anchor.slice(0, 50) + '" occurs ' + hits +
        ' times in ' + rev + '/' + want + ': expected exactly 1');
      process.exit(1);
    }
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    const line = '        ' + e.add + ';';
    src = e.before
      ? src.replace(e.anchor, nl + line + nl + e.anchor)
      : src.replace(e.anchor, e.anchor + nl + line);
    report.push('inserted ' + e.name + ' in ' + want + (e.before ? ' (before anchor)' : ' (after anchor)'));
  }
  fs.writeFileSync(p, src);
  // A probe that breaks the syntax is worse than no probe: the extension would not start and
  // every case would read as "the path is dead". Gate it before anyone loads the copy.
  const chk = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
  if (chk.status !== 0) {
    console.log('PROBE BUILD FAIL — instrumented ' + want + ' does not parse:\n' + String(chk.stderr || '').slice(0, 1200));
    process.exit(1);
  }
  touched.push({ file: want, bytes: src.length, markers: (src.match(/\[AC-PROBE\]/g) || []).length });
}

const swNow = fs.readFileSync(path.join(buildDir, 'sw.js'), 'utf8');
const sha = crypto.createHash('sha256').update(swNow).digest('hex').toUpperCase();
console.log('PROBE BUILD OK ' + rev + ' ' + buildDir);
report.forEach(r => console.log('  ' + r));
touched.forEach(t => console.log('  ' + t.file + ' bytes=' + t.bytes + ' [AC-PROBE] markers=' + t.markers));
console.log('  sw.js sha256=' + sha);
