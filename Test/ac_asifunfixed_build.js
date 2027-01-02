// ac_asifunfixed_build.js - materialize "AS IF UNFIXED" extension sets OUTSIDE the repo, from git
// revisions only, so a live run can measure the shipped option against page-side code that never got
// its fix. The repo is never written: `git status --porcelain mv3-build` stays empty after this tool.
//
// WHY: the option "Disable page scripting (JS API)" (advOpts.noJsApi) is documented to keep the page
// away from the extension's OWN page-side code, so every problem in that code is unreachable when the
// option is on — "even if the page-side fixes had never been made". That sentence is only an argument
// until somebody measures it on real page-side bytes. Measuring it needs a tree that has BOTH the old
// page-side behaviour AND the current gate, and `mv3-build/` must stay byte-identical to HEAD while the
// test browser is running, so the tree is built outside the repo from git objects, never from a checkout.
//
// HOW: `git archive --format=tar <base> mv3-build | tar -x -C <out>` (no working-tree checkout, so no
// risk of touching the repo) plus `git show <rev>:<path>` for every page-side file taken from another
// revision. Where a page-side file predates the option, the option's gate is grafted onto those exact
// bytes by textual insertion at UNIQUE anchors — the ac_probe_build.js rule: an anchor that does not
// occur exactly once aborts the build (a gate inserted twice into an obfuscated file would silently
// decide twice, and a missing anchor would silently decide nothing).
//
// WHAT A SET IS (named sets, see --list):
//   arm-w       base HEAD, mv3-build/file43.js replaced by the bytes before b3c09ec. The hover probe's
//               PAGE file is pre-fix while the WORKER (which injects it) is shipped: this is the set
//               that shows the protection does not depend on the page file's vintage. No graft —
//               file43.js is injected by the worker, and the worker is where that gate lives.
//   arm-s-pre   base 09c7e93^ (before the page-visible ACtl postMessage bridge was removed: that
//               revision owns mv3-build/file42.js and mv3-build/sw.js) with the current gate GRAFTED
//               onto that revision's file42.js. Nothing else is modernized: worker and page file are
//               both the pre-fix pair, so a page can really get an answer over the removed bridge.
//   arm-s-head  base HEAD with the same graft, i.e. the shipped worker plus the pre-fix page file:
//               the page file is then the ONLY difference from what this repo ships.
//   control     base HEAD, nothing replaced: the committed bytes, materialized so the control arm
//               measures the same kind of tree (path-derived id, own storage) as the sets above.
//
// WHAT IT NEVER DOES: it never writes inside the repository (it aborts if the output directory is
// inside the repo), never checks anything out, never edits `mv3-build/`, never touches a browser, and
// never invents page-side bytes — every byte in a set comes from `git archive`/`git show`.
//
// Usage:
//   node Test/ac_asifunfixed_build.js --list                                  print the sets, build nothing
//   node Test/ac_asifunfixed_build.js --set arm-w                             build into %TEMP%\opencode\ac-asifunfixed\arm-w
//   node Test/ac_asifunfixed_build.js --set arm-s-pre --force                 rebuild over an existing set
//   node Test/ac_asifunfixed_build.js --set control --out D:\scratch\ctl      explicit output directory
//   node Test/ac_asifunfixed_build.js --base <rev> [--replace <relPath>:<rev>] [--graft <relPath>:<rev>] [--out DIR] [--force] [--keep-key]
//     (--base defaults to HEAD; --replace writes that revision's bytes as they are; --graft writes
//      them PLUS the grafted option gate; --keep-key leaves the manifest "key" in, which gives the copy
//      the repo's pinned id instead of a path-derived one)
// Exit: 0 on success; 1 on a non-unique/missing anchor, a failed archive, or a grafted file that does
// not parse; 2 on a usage error. Prints the revision, the anchor counts and the sha256 of every file
// it wrote.
'use strict';
/* ============================================================================
 * ac_asifunfixed_build.js - "as if unfixed" set builder (outside the repo).
 *
 * READ THIS BEFORE CHANGING THE GRAFT. The file42.js recipe reproduces, as text
 * insertion, the shipped 2026-12-31 gate on bytes that predate it:
 *   1. the decision read (one chrome.storage.local.get("advOpts", …), fail-open
 *      in the catch) is inserted immediately before the re-injection guard;
 *   2. the guard and everything after it are wrapped in `function
 *      __acF42GraftedBoot(){ … }`, closed by one brace appended at the end of
 *      the file — the same shape the shipped file42.js uses, because a classic
 *      script has no legal top-level `return`;
 *   3. with the flag on, the ONLY thing that runs is that one storage read.
 * Every anchor must occur exactly once in that revision's bytes. `node --check`
 * gates the result: a graft that does not parse is worse than no graft, the
 * extension would not start and every measurement would read as "nothing is
 * installed".
 *
 * The output is a scratch tree, not an artifact: delete %TEMP%\opencode\ac-asifunfixed
 * and rebuild it at any time. Rebuilding after a commit changes every hash it prints.
 * ========================================================================== */

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const REPO = path.resolve(__dirname, '..');
const TEMP = process.env.TEMP || os.tmpdir();
const DEFAULT_ROOT = path.join(TEMP, 'opencode', 'ac-asifunfixed');

// --------------------------------------------------------------- revisions --
// Ancestors verified on 2026-12-31 via the local ref `history-2026-12-31`
// (`git merge-base --is-ancestor <rev> history-2026-12-31` → 0 for all three).
const REV = {
  beforeHoverAnswerPrivate: 'b3c09ec^',  // file43 still answered over parent.postMessage({elemsFromPoint,token})
  beforeBridgeRemoval: '09c7e93^',       // the page-visible ACtl postMessage bridge (file42.js + sw.js) still there
  head: 'HEAD',
};

// -------------------------------------------------------------- grafts -----
// Only page-side files that PREDATE the option are grafted, and only with the
// gate the shipped tree uses. A recipe is a list of ordered edits; each anchor
// must match exactly once at the moment it is applied.
const GRAFTS = {
  'file42.js': {
    gate: 'advOpts.noJsApi (Options → Advanced Options → "Disable page scripting (JS API)")',
    edits: [
      {
        name: 'gate-decision',
        anchor: 'if(!document.__acF42||2E4<Date.now()-(document.__acF42T||0)){',
        before: true,
        // Same decision as the shipped file42.js: read once at load, install
        // only when the flag is off, and treat "no storage API" (the
        // file23.html sandbox) as flag-off — fail-open, exactly as shipped.
        text: 'try{chrome.storage.local.get("advOpts",function(r){if(!(r&&r.advOpts&&r.advOpts.noJsApi))__acF42GraftedBoot()})}catch(e){__acF42GraftedBoot()}',
      },
      {
        name: 'boot-wrapper-open',
        anchor: 'if(!document.__acF42||2E4<Date.now()-(document.__acF42T||0)){',
        before: true,
        text: 'function __acF42GraftedBoot(){',
      },
      {
        name: 'boot-wrapper-close',
        // The tail of the pre-fix file: the re-injection guard block is the
        // last statement, so this is where its closing brace belongs — and
        // where the wrapper's brace goes next to it.
        anchor: 'd.remove())}}})()}',
        replaceWith: 'd.remove())}}})()}}',
      },
    ],
    // Markers used only to PRINT what survived the graft (never to guess).
    probes: ['type=="acUserApi"', 'type=="acMainWorld"', '__acF42GraftedBoot'],
  },
};

// ------------------------------------------------------------- named sets --
const SETS = {
  'arm-w': {
    why: 'hover-probe PAGE file at its pre-fix vintage, worker as shipped: the worker either injects ' +
      'it or refuses to, so the page file vintage cannot change the outcome',
    base: REV.head,
    replace: [{ file: 'mv3-build/file43.js', rev: REV.beforeHoverAnswerPrivate }],
  },
  'arm-s-pre': {
    why: 'static content script AND worker from before the page-visible ACtl bridge was removed, with ' +
      'the current option gate grafted onto that file42.js',
    base: REV.beforeBridgeRemoval,
    graft: [{ file: 'mv3-build/file42.js', rev: REV.beforeBridgeRemoval }],
  },
  'arm-s-head': {
    why: 'shipped worker + the pre-fix page-side file42.js with the gate grafted on: the page file is ' +
      'then the only difference from what this repo ships',
    base: REV.head,
    graft: [{ file: 'mv3-build/file42.js', rev: REV.beforeBridgeRemoval }],
  },
  control: {
    why: 'committed bytes only — the same shape of scratch tree, so the shipped build reports the same ' +
      'readings on its own merits',
    base: REV.head,
  },
};

// -------------------------------------------------------------- CLI --------
const argv = process.argv.slice(2);
const opts = { base: null, out: null, force: false, keepKey: false, list: false, replace: [], graft: [] };
const flat = [];
for (const a of argv) { const m = /^--([^=]+)=(.*)$/.exec(a); if (m) flat.push('--' + m[1], m[2]); else flat.push(a); }
for (let i = 0; i < flat.length; i++) {
  const a = flat[i];
  if (a === '--list' || a === '--help') opts.list = true;
  else if (a === '--set') opts.set = flat[++i];
  else if (a === '--base') opts.base = flat[++i];
  else if (a === '--out') opts.out = path.resolve(flat[++i]);
  else if (a === '--replace') opts.replace.push(parsePair(flat[++i], a));
  else if (a === '--graft') opts.graft.push(parsePair(flat[++i], a));
  else if (a === '--force') opts.force = true;
  else if (a === '--keep-key') opts.keepKey = true;
  else { console.log('unknown option: ' + a); usage(); process.exit(2); }
}
function parsePair(v, flag) {
  const m = /^(.+):([^:]+)$/.exec(String(v || ''));
  if (!m) { console.log(flag + ' expects <relPath>:<rev>, e.g. mv3-build/file42.js:' + REV.beforeBridgeRemoval); process.exit(2); }
  return { file: m[1], rev: m[2] };
}
function usage() {
  console.log('usage: node Test/ac_asifunfixed_build.js --set <' + Object.keys(SETS).join('|') + '> [--out DIR] [--force]');
  console.log('   or: node Test/ac_asifunfixed_build.js --base <rev> [--replace <rel>:<rev>] [--graft <rel>:<rev>] [--out DIR] [--force] [--keep-key]');
  console.log('   or: node Test/ac_asifunfixed_build.js --list');
}

function run(cmd, args, enc) {
  return spawnSync(cmd, args, { cwd: REPO, encoding: enc === undefined ? 'utf8' : enc, maxBuffer: 64 * 1024 * 1024 });
}
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
const gitShow = (rev, rel) => {
  // encoding:'buffer' on purpose — with 'utf8' this returns a STRING, and .length
  // would then count characters while the byte count printed next to the hash is
  // what a reviewer compares against `git cat-file -s`.
  const r = run('git', ['show', rev + ':' + rel], 'buffer');
  if (r.status !== 0 || !r.stdout) {
    console.log('BUILD FAIL — git show ' + rev + ':' + rel + ': ' + String(r.stderr || r.error || '').slice(0, 300));
    process.exit(1);
  }
  return r.stdout;   // Buffer: no re-encoding of bytes we promise to reproduce
};
const revSha = rev => {
  const r = run('git', ['rev-parse', rev + '^{commit}']);
  if (r.status !== 0) {
    console.log('BUILD FAIL — revision not reachable: ' + rev + ' (' + String(r.stderr || '').slice(0, 200) + ')');
    process.exit(1);
  }
  return String(r.stdout || '').trim();
};

if (opts.list) {
  for (const [name, s] of Object.entries(SETS)) {
    console.log(name + '   base=' + s.base + ' (' + revSha(s.base) + ')');
    console.log('   why: ' + s.why);
    for (const r of (s.replace || [])) console.log('   replace ' + r.file + ' from ' + r.rev + ' (' + revSha(r.rev) + ')');
    for (const g of (s.graft || [])) console.log('   graft  ' + g.file + ' from ' + g.rev + ' (' + revSha(g.rev) + ') — gate: ' + GRAFTS[path.basename(g.file)].gate);
  }
  process.exit(0);
}

let plan;
if (opts.set) {
  if (!SETS[opts.set]) { console.log('BUILD FAIL — unknown set "' + opts.set + '" (known: ' + Object.keys(SETS).join(', ') + ')'); usage(); process.exit(2); }
  plan = { name: opts.set, ...SETS[opts.set] };
} else if (opts.base) {
  plan = { name: 'custom', base: opts.base, replace: opts.replace, graft: opts.graft };
} else { usage(); process.exit(2); }

const outDir = opts.out || path.join(DEFAULT_ROOT, plan.name);
// Scope rule: this tool exists to keep the repo clean, so a scratch tree inside
// the repo is a bug, not a convenience.
const rel = path.relative(REPO, outDir);
if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) {
  console.log('BUILD FAIL — output directory is INSIDE the repository: ' + outDir + ' (pass --out outside the repo, or accept the default)');
  process.exit(1);
}

if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
if (fs.readdirSync(outDir).length) {
  if (!opts.force) {
    console.log('BUILD FAIL — output is not empty (pass --force to replace): ' + outDir);
    process.exit(1);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
}

// ------------------------------------------------------- 1. the base tree --
const baseSha = revSha(plan.base);
// Written to a FILE, not a pipe: spawnSync with encoding would hand tar a
// re-encoded string and silently corrupt binaries (the .dat payloads).
const tarPath = path.join(outDir, '..', path.basename(outDir) + '.tar');
const arc = run('git', ['archive', '--format=tar', '-o', tarPath, plan.base, 'mv3-build']);
if (arc.status !== 0 || !fs.existsSync(tarPath)) {
  console.log('BUILD FAIL — git archive ' + plan.base + ': ' + String(arc.stderr || arc.error || '').slice(0, 300));
  process.exit(1);
}
const tar = spawnSync('tar', ['-xf', tarPath, '-C', outDir], { maxBuffer: 64 * 1024 * 1024 });
try { fs.unlinkSync(tarPath); } catch (e) { /* scratch */ }
if (tar.status !== 0) {
  console.log('BUILD FAIL — tar extract: ' + String(tar.stderr || '').slice(0, 300));
  process.exit(1);
}
const buildDir = path.join(outDir, 'mv3-build');
if (!fs.existsSync(path.join(buildDir, 'sw.js'))) {
  console.log('BUILD FAIL — no sw.js in ' + buildDir);
  process.exit(1);
}

console.log('AS-IF-UNFIXED BUILD ' + plan.name + ' -> ' + buildDir);
console.log('  base revision ' + plan.base + ' = ' + baseSha + '  (git archive, no working-tree checkout)');

const written = [];
const noteWrite = (relPath, buf, note) => {
  written.push({ file: relPath, sha256: sha(buf), bytes: buf.length, note: note || '' });
};

// --------------------------------------------------- 2. manifest "key" -----
// Same reason ac_probe_build.js strips it: with the repo's pinned key Chrome gives
// the copy the repo's own id, and in these profiles that item has been seen in
// state=DISABLED with its pages blocked. Without "key" the id is derived from the
// path, the copy is a SEPARATE extension with its OWN chrome.storage.local — which
// is what an as-if-unfixed arm needs (the flag has to be set there, not in the
// build under test).
const manRel = 'mv3-build/manifest.json';
{
  const p = path.join(buildDir, 'manifest.json');
  const man = fs.readFileSync(p, 'utf8');
  if (!opts.keepKey) {
    const stripped = man.replace(/\r?\n?\s*"key"\s*:\s*"[^"]*"\s*,?/, '').replace(/,\s*}/, '\n}');
    let parsed = null;
    try { parsed = JSON.parse(stripped); } catch (e) {
      console.log('BUILD FAIL — "key" strip produced invalid JSON: ' + String(e && e.message || e));
      process.exit(1);
    }
    if (parsed.key) { console.log('BUILD FAIL — "key" still present after strip'); process.exit(1); }
    fs.writeFileSync(p, stripped);
    noteWrite(manRel, Buffer.from(stripped, 'utf8'), 'manifest: "key" removed → path-derived id, own storage');
    console.log('  manifest: "key" removed (path-derived id, so this set is its own extension with its own chrome.storage.local)');
  } else {
    console.log('  manifest: "key" KEPT (--keep-key) — the copy takes the repo-pinned id');
  }
}

// ------------------------------------------------ 3. replaced page files ---
for (const r of (plan.replace || [])) {
  const buf = gitShow(r.rev, r.file);
  const abs = path.join(outDir, r.file.split('/').join(path.sep));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf);
  noteWrite(r.file, buf, 'replaced byte-for-byte with ' + r.rev + ' (' + revSha(r.rev) + ')');
  console.log('  replaced ' + r.file + ' with the bytes of ' + r.rev + ' (' + revSha(r.rev) + '), ' + buf.length + ' B');
  checkParse(r.file, abs);
}

// ------------------------------------------------------ 4. grafted files ---
for (const g of (plan.graft || [])) {
  const recipe = GRAFTS[path.basename(g.file)];
  if (!recipe) {
    console.log('BUILD FAIL — no graft recipe for ' + g.file + ' (known: ' + Object.keys(GRAFTS).join(', ') + ')');
    process.exit(1);
  }
  const before = gitShow(g.rev, g.file);
  let src = before.toString('utf8');
  console.log('  grafting ' + g.file + ' from ' + g.rev + ' (' + revSha(g.rev) + '), ' + before.length + ' B — gate: ' + recipe.gate);
  for (const e of recipe.edits) {
    if (e.replaceWith !== undefined) {
      const hits = src.split(e.anchor).length - 1;
      console.log('    anchor "' + e.name + '" count=' + hits + ' (expected exactly 1)');
      if (hits !== 1) {
        console.log('BUILD FAIL — anchor "' + e.name + '" (' + e.anchor.slice(0, 60) + ') occurs ' + hits + ' times in ' + g.rev + '/' + g.file);
        process.exit(1);
      }
      src = src.replace(e.anchor, e.replaceWith);
      continue;
    }
    const hits = src.split(e.anchor).length - 1;
    console.log('    anchor "' + e.name + '" count=' + hits + ' (expected exactly 1)');
    if (hits !== 1) {
      console.log('BUILD FAIL — anchor "' + e.name + '" (' + e.anchor.slice(0, 60) + ') occurs ' + hits + ' times in ' + g.rev + '/' + g.file);
      process.exit(1);
    }
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    src = e.before ? src.replace(e.anchor, e.text + nl + e.anchor)
      : src.replace(e.anchor, e.anchor + nl + e.text);
  }
  const abs = path.join(outDir, g.file.split('/').join(path.sep));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.from(src, 'utf8'));
  noteWrite(g.file, Buffer.from(src, 'utf8'), 'grafted (' + recipe.gate + ') onto the bytes of ' + g.rev);
  for (const p of (recipe.probes || [])) {
    console.log('    marker "' + p + '" count=' + (src.split(p).length - 1) + ' after the graft (pre-graft ' + (before.toString('utf8').split(p).length - 1) + ')');
  }
  checkParse(g.file, abs);
}

function checkParse(relPath, abs) {
  if (!/\.js$/i.test(relPath)) return;
  const chk = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
  if (chk.status !== 0) {
    console.log('BUILD FAIL — ' + relPath + ' does not parse:\n' + String(chk.stderr || '').slice(0, 1200));
    process.exit(1);
  }
  console.log('    node --check ' + relPath + ': OK');
}

// --------------------------------------------------------------- report ---
console.log('  files this run wrote (sha256 of exactly what is on disk now):');
for (const w of written) console.log('    ' + w.file + '  sha256=' + w.sha256 + '  bytes=' + w.bytes + (w.note ? '  // ' + w.note : ''));
const status = run('git', ['status', '--porcelain', 'mv3-build']);
console.log('  repo untouched: git status --porcelain mv3-build -> ' + (String(status.stdout || '').trim() || '(empty)'));
console.log('AS-IF-UNFIXED BUILD OK ' + plan.name + ' ' + buildDir);
process.exit(0);
