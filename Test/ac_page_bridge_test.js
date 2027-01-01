// ac_page_bridge_test.js - OFFLINE self-test of the page-probe assets (no browser):
// verifies that Test/ac_page_probe.html is a genuine web page (no chrome.*), that it
// exposes every control the driver documents, and that Test/cdp_page_probe.js
// parses, covers cases v1/v2/v5/v6 with negative controls and prints the required
// `SEC POC: N pass, M fail` verdict. Lets a reviewer tell a broken probe apart from
// a genuinely closed channel before spending a live run.
//
// Usage:
//   node Test/ac_page_bridge_test.js
// Prints [PASS]/[FAIL]/[GAP ] lines and `SEC TEST: N pass, M fail` (exit 1 on FAIL).
'use strict';
/* ============================================================================
 * ac_page_bridge_test.js - OFFLINE self-test of the page-probe assets (no browser).
 *
 * WHY: Test/cdp_page_probe.js is the live driver for the 2026-12-28/29/31 scripting
 * bridge and hover-probe work (cases v1 control, v2, v5, v6 of the 2026-12-28
 * case notes) and needs Chrome Dev + CDP on a port. This file verifies the FIXTURES
 * themselves (cheap, deterministic, CI-safe) so a reviewer can tell a broken probe
 * apart from a closed channel before spending a live run:
 *   - the probe page is a genuine web page: no chrome.* anywhere in it;
 *   - it exposes every control the driver documents;
 *   - the driver parses, prints the required verdict line, exits non-zero on
 *     FAIL, covers cases v1/v2/v5/v6 and each page-invention check has a negative
 *     control;
 *   - the driver only touches the repo and the approved temp working area
 *     (no writes anywhere else).
 *
 * USAGE
 *   node Test/ac_page_bridge_test.js
 * Prints [PASS]/[FAIL]/[GAP ] lines and a final `SEC TEST: N pass, M fail`
 * (exit 1 on any FAIL).
 * ========================================================================== */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const PAGE = path.join(DIR, 'ac_page_probe.html');
const DRIVER = path.join(DIR, 'cdp_page_probe.js');

let passN = 0, failN = 0, gapN = 0;
function check(name, ok, detail) {
  if (ok) { passN++; console.log('[PASS] ' + name + (detail ? ' — ' + detail : '')); }
  else { failN++; console.log('[FAIL] ' + name + (detail ? ' — ' + detail : '')); }
}
function gap(name, detail) { gapN++; console.log('[GAP ] ' + name + (detail ? ' — ' + detail : '')); }
function read(f) { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } }

const page = read(PAGE);
const driver = read(DRIVER);

check('the probe page exists', !!page, PAGE);
check('the probe driver exists', !!driver, DRIVER);
if (!page || !driver) {
  console.log('\nSEC TEST: ' + passN + ' pass, ' + (failN) + ' fail');
  process.exit(1);
}

// ---- the page really is only a page --------------------------------------
// Strip comments: the fixture is DOCUMENTED with the word "chrome." (e.g.
// "chrome-extension://<id>/file23.html"), so only executable code counts.
const pageCode = page
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
check('the probe page uses no chrome.* API (a plain web page posts at the extension)',
  !/\bchrome\s*\./.test(pageCode),
  /\bchrome\s*\./.test(pageCode) ? 'found: ' + (pageCode.match(/.{0,40}\bchrome\s*\..{0,40}/) || [''])[0] : 'none');
check('the probe page has no <script src> to an extension resource',
  !/<script[^>]+src=/i.test(page), 'all page code is inline');

// ---- the controls the driver documents all exist --------------------------
const CONTROLS = ['reset', 'post', 'postRaw', 'state', 'diag', 'pointFor', 'arm',
  'stopWatch', 'lastKey', 'callDirect', 'hookPost', 'unhook', 'mountV5', 'postV5',
  'startV6Forge', 'v6Stop'];
const missing = CONTROLS.filter(c => !new RegExp('\\b' + c + '\\s*:\\s*function').test(page));
check('the probe page exposes every documented control', missing.length === 0,
  missing.length ? 'missing: ' + missing.join(',') : CONTROLS.length + ' controls');
check('the probe page marks its own posts (__pocTag) so evidence is attributable',
  /__pocTag/.test(page), 'tags separate page posts from extension posts');

// ---- the driver is well-formed and complete -------------------------------
const syntax = spawnSync(process.execPath, ['--check', DRIVER], { encoding: 'utf8' });
check('the probe driver parses (node --check)', syntax.status === 0,
  (syntax.stderr || '').split('\n').slice(0, 3).join(' / '));
check('the driver prints the required verdict line',
  /SEC POC: '\s*\+\s*passN\s*\+\s*' pass, '\s*\+\s*failN\s*\+\s*' fail/.test(driver),
  'prints `SEC POC: N pass, M fail`');
check('the driver exits non-zero on FAIL', /process\.exit\(failN \? 1 : 0\)/.test(driver),
  'exit code follows failN');
for (const v of ['V1', 'V2', 'V5', 'V6']) {
  const n = (driver.match(new RegExp("check\\('" + v, 'g')) || []).length;
  check('the driver covers ' + v, n >= 2, n + ' check line(s) for ' + v);
}
const controls = (driver.match(/check\('[^']*control/g) || []).length;
check('every page-invented answer has a negative control', controls >= 4,
  controls + ' control check(s) (V1 teeth/leak, V2 delivery, V5 junk, V6 real anchor + silent)');
check('the driver has both pre-fix and post-fix modes',
  /opts\.expect/.test(driver) && /WANT_REPRO/.test(driver),
  '--expect=prefix | --expect=fixed');
check('the driver pins the tab it drives by id (no same-url stale tabs)',
  /tabId\s*=\s*await sw\.eval/.test(driver) && /chrome\.tabs\.remove/.test(driver),
  'stale probe tabs are closed, the id is captured after creation');
check('the driver writes nothing outside the approved temp area',
  !/writeFileSync|appendFileSync|mkdirSync|rmdirSync|rmSync/.test(driver) &&
  /os\.tmpdir\(\), 'opencode'/.test(driver),
  'it only creates/unlinks probe files under %TEMP%\\opencode');
check('the driver does not kill processes',
  !/taskkill|\.kill\(\s*'SIGKILL'/.test(driver) && !/taskkill/.test(driver),
  'the AutoControl engine is never force-killed');

console.log('\nSEC TEST: ' + passN + ' pass, ' + failN + ' fail');
process.exit(failN ? 1 : 0);
