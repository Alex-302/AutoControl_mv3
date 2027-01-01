// ac_api_conformance.teeth.js - proves the ACtl API conformance suite can actually go RED.
//
// It takes a PRISTINE copy of the shipped build (`git archive HEAD mv3-build`, extracted
// into the approved temp dir - never into the repo), applies one documented mutation to
// that copy, and runs the suite against the copy with --ext-dir. A mutation of the spec
// that does NOT turn the named case RED means the suite has no teeth.
//
// Two groups:
//   static mutations (default) - parse/consistency cases, no browser needed;
//   live mutations (--live)    - behaviour cases, each in its OWN Chrome Dev instance and
//                               its own profile, so a mutated build is never loaded into a
//                               profile somebody else is using and no extension is unloaded.
//
// Usage:
//   node Test/ac_api_conformance.teeth.js            static mutations only
//   node Test/ac_api_conformance.teeth.js --live     static + live mutations
//   node Test/ac_api_conformance.teeth.js --live --port-base 9330
// Exit 0 only when every mutation produced the expected RED case.
//
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cp = require('child_process');

const REPO = path.resolve(__dirname, '..');
const SUITE = path.join(__dirname, 'ac_api_conformance.js');
const LAUNCH = path.join(__dirname, 'ac_api_conformance.launch.js');
const WORK = path.join(os.tmpdir(), 'opencode', 'ac_api_conformance', 'teeth-' + Date.now().toString(36));

const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};
const OPTS = {
  live: process.argv.includes('--live'),
  portBase: parseInt(String(arg('port-base', '9301')), 10),
};

function runStatic(extDir) {
  try {
    return cp.execFileSync(process.execPath, [SUITE, '--case', 'static.', '--ext-dir', extDir],
      { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return String((e && e.stdout) || '') + String((e && e.stderr) || '');
  }
}

function extract(dest) {
  fs.mkdirSync(dest, { recursive: true });
  const out = cp.execFileSync('git', ['archive', '--format=tar', 'HEAD', 'mv3-build'], { cwd: REPO, maxBuffer: 1 << 28 });
  fs.writeFileSync(path.join(dest, '..archive.tar'), out);
  cp.execFileSync('tar', ['-xf', path.join(dest, '..archive.tar'), '-C', dest], { cwd: REPO, stdio: 'ignore' });
  fs.rmSync(path.join(dest, '..archive.tar'));
  return path.join(dest, 'mv3-build');
}

function copyBuild(from, dirName) {
  const dir = path.join(WORK, String(dirName).replace(/[^a-z0-9]+/gi, '_'));
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'mv3-build');
  fs.cpSync(from, target, { recursive: true });
  return { dir, target };
}

// --------------------------------------------------------------------- mutations
// Each mutation is one documented behaviour change, with the case that MUST go RED.
const STATIC_MUTATIONS = [
  {
    name: 'error-contract template loses its trailing period',
    file: 'file77.js',
    apply(src) {
      const next = src.replace(/`ACtl\.\$\{([^}]*)\}: \$\{([^`]*)\}\.`/, '`ACtl.${$1}: ${$2}.');
      return next === src ? null : next;
    },
    expectRed: 'static.errorContract.matchesBaseline',
  },
  {
    name: 'the getTabIds case label is renamed (a documented API stops being accepted)',
    file: 'file77.js',
    apply(src) {
      const next = src.replace('case "getTabIds":{', 'case "getTabIdsRenamed":{');
      return next === src ? null : next;
    },
    expectRed: ['static.dispatcher.documentedNamesExist', 'static.dispatcher.parityWithUpstream'],
  },
  {
    name: 'ACtl.STOP_CHAIN is no longer a frozen object',
    file: 'sw.js',
    apply(src) {
      const next = src.replace(/Object\.freeze\(\s*\{\s*break:\s*"inner"\s*\}\s*\)/, '{ break: "inner" }');
      return next === src ? null : next;
    },
    expectRed: 'static.stopConstants.frozenSource',
  },
];

// Live mutations change runtime behaviour, so only a run against a live browser can show
// that the judge notices. Each one edits EVERY file that carries the text: the live dispatcher is
// sw_core_bundle.js (worlds.swBridge.bundleMatchesSource proves live W() equals that bundle), so
// editing only file77.js would mutate a source the browser never loads and no case could go RED.
const LIVE_MUTATIONS = [
  {
    name: 'the documented #leftmostTab preset no longer maps to a tab type',
    files: ['file77.js', 'sw_core_bundle.js'],
    liveSource: 'sw_core_bundle.js',
    apply(src) {
      const next = src.replace('leftmostTab:"firstTab"', 'leftmostTab:"firstTabRenamedByTeeth"');
      return next === src ? null : next;
    },
    caseFilter: 'tabs.getTabIds.allDocumentedPresets',
    expectRed: 'tabs.getTabIds.allDocumentedPresets',
  },
  {
    name: 'switchState with an unknown name throws instead of returning undefined',
    files: ['file77.js', 'sw_core_bundle.js'],
    liveSource: 'sw_core_bundle.js',
    apply(src) {
      const next = src.replace('return}case "getEnv":{', 'throw"no such switch"}case "getEnv":{');
      return next === src ? null : next;
    },
    caseFilter: 'misc.switchState.',
    expectRed: 'misc.switchState.missingNameIsUndefined',
  },
];

// ------------------------------------------------------------------ live plumbing
function httpGetPort(port, p) {
  return new Promise((res) => {
    const rq = http.get('http://127.0.0.1:' + port + p, (r) => {
      let d = '';
      r.on('data', (c) => { d += c; });
      r.on('end', () => res({ status: r.statusCode, body: d }));
    });
    rq.on('error', () => res(null));
    rq.setTimeout(2000, () => { rq.destroy(); res(null); });
  });
}

async function freePort(from) {
  for (let p = from; p < from + 40; p++) {
    const r = await httpGetPort(p, '/json/version');
    if (!r) return p;
  }
  throw new Error('no free CDP port found at or above ' + from);
}

function runChild(file, args, ms) {
  try {
    return { code: 0, out: cp.execFileSync(process.execPath, [file].concat(args), { cwd: REPO, encoding: 'utf8', timeout: ms || 420000, stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { code: (e && e.status) === undefined ? 1 : e.status, out: String((e && e.stdout) || '') + String((e && e.stderr) || '') };
  }
}

async function liveRun(mut, pristine) {
  const { target } = copyBuild(pristine, mut.name);
  // Apply the edit to every file that carries the text and insist the LIVE one changed: a
  // mutation that misses sw_core_bundle.js cannot be seen by a running browser, and scoring it
  // as 'no teeth' would blame the judge for the harness's own mistake.
  const files = mut.files || [mut.file];
  const touched = [];
  for (const rel of files) {
    const file = path.join(target, rel);
    let src = null;
    try { src = fs.readFileSync(file, 'utf8'); } catch (e) { continue; }
    const next = mut.apply(src);
    if (next === null || next === src) continue;
    fs.writeFileSync(file, next, 'utf8');
    touched.push(rel);
  }
  if (!touched.length) return { mut, ok: false, why: 'the mutation did not match the pristine source', red: [] };
  if (mut.liveSource && !touched.includes(mut.liveSource)) {
    return { mut, ok: false, red: [],
      why: 'the mutation reached ' + touched.join(', ') + ' but not the code the browser loads (' + mut.liveSource + '), so no live case could have noticed' };
  }

  const port = await freePort(OPTS.portBase);
  const profile = path.join(WORK, 'profile-' + port + '-' + Date.now().toString(36));
  const launched = runChild(LAUNCH, ['--cdp', String(port), '--profile', profile, '--ext-dir', target], 240000);
  if (launched.code !== 0) {
    return { mut, ok: false, why: 'the mutated build could not be installed: ' + launched.out.slice(-400), red: [] };
  }
  const report = path.join(WORK, 'report-' + port + '.json');
  const suite = runChild(SUITE, [String(port), '--ext-dir', target, '--case', mut.caseFilter, '--out', report], 540000);
  try {
    runChild(LAUNCH, ['--close', '--cdp', String(port)], 60000);
  } catch (e) { /* the instance is ours; a failed close leaves a window, nothing else */ }

  let rep = null;
  try { rep = JSON.parse(fs.readFileSync(report, 'utf8')); } catch (e) { rep = null; }
  if (!rep) return { mut, ok: false, why: 'the suite wrote no report for the mutated build: ' + suite.out.slice(-400), red: [] };
  const red = rep.cases.filter((c) => c.verdict === 'FAIL').map((c) => c.id);
  const expected = Array.isArray(mut.expectRed) ? mut.expectRed : [mut.expectRed];
  const missing = expected.filter((id) => !red.includes(id));
  const detail = rep.cases.filter((c) => expected.includes(c.id)).map((c) => c.id + '=' + c.verdict + ' ' + String(c.actual).slice(0, 160));
  return { mut, ok: missing.length === 0, red, missing, detail, port };
}

// -------------------------------------------------------------------------- main
async function main() {
  fs.mkdirSync(WORK, { recursive: true });
  const pristine = extract(WORK);
  console.log('[TEETH] pristine copy: ' + pristine);

  const results = [];
  for (const mut of STATIC_MUTATIONS) {
    const { target } = copyBuild(pristine, mut.name);
    const file = path.join(target, mut.file);
    const next = mut.apply(fs.readFileSync(file, 'utf8'));
    if (next === null) { results.push({ mut, ok: false, why: 'the mutation did not match the pristine source', red: [] }); continue; }
    fs.writeFileSync(file, next, 'utf8');
    const out = runStatic(target);
    const red = [...out.matchAll(/\[FAIL\]\s+(\S+)/g)].map((m) => m[1]);
    const expected = Array.isArray(mut.expectRed) ? mut.expectRed : [mut.expectRed];
    const missing = expected.filter((id) => !red.includes(id));
    results.push({ mut, ok: missing.length === 0, red, missing, group: 'static' });
  }

  if (OPTS.live) {
    for (const mut of LIVE_MUTATIONS) {
      console.log('[TEETH] live mutation (its own Chrome instance): ' + mut.name);
      const r = await liveRun(mut, pristine);
      r.group = 'live';
      results.push(r);
    }
  } else {
    console.log('[TEETH] live mutations not run (pass --live to include them)');
  }

  console.log('\n[TEETH] mutation results');
  for (const r of results) {
    console.log('  ' + (r.ok ? 'RED AS EXPECTED' : 'NO TEETH') + ' [' + (r.group || '?') + '] - ' + r.mut.name);
    console.log('     expected RED: ' + (Array.isArray(r.mut.expectRed) ? r.mut.expectRed.join(', ') : r.mut.expectRed));
    console.log('     actually RED: ' + ((r.red || []).join(', ') || (r.why || 'none')));
    if (r.detail) console.log('     evidence: ' + r.detail.join(' | '));
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log('\n[TEETH] TEETH PROOF: ' + (failed === 0 ? 'PASS' : 'FAIL') + ' (' + results.length + ' mutations, ' + failed + ' without effect)');
  console.log('[TEETH] artefacts kept for inspection: ' + WORK);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.log('[TEETH] FATAL ' + String((e && e.stack) || e)); process.exit(1); });
