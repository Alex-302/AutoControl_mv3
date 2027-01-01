// ac_pin_mutation_test.js - mutation test for the 2026-12-28/29 scripting-bridge pins: breaks ONE shipped mechanism at a time in a %TEMP% copy of mv3-build and demands that the named mh_test check go RED.
//
// WHY: a grep proves a line exists, not that it decides anything - when this tool was first written,
// FOUR mh_test B65..B70 pins stayed green while the mechanism they guard was deliberately broken
// (e.g. a.data.acTok===__acSbTok||1 still "required" the token; a comment quoting p.tabId && made a
// truthiness grep fire on prose). Each case copies mv3-build to %TEMP%\ac-mv3-pin-mutation, applies
// exactly one textual regression (a NO-OP replacement is itself a failure), and runs the REAL
// mh_test.js against the copy through a Module wrapper that only redirects its MV3 root; the named
// check must flip to [FAIL], nothing else may, and a case that stays green is reported [FAIL] too.
//
// Usage:
//   node Test/ac_pin_mutation_test.js                (all cases)
//   node Test/ac_pin_mutation_test.js <case-name>    (one case; an unmatched name exits 2)
// Requires: no browser and no server. Reads mv3-build/ and Test/mh_test.js; writes only %TEMP%\ac-mv3-pin-mutation (AC_MUT_KEEP=1 keeps the mutated copies, AC_MUT_DIR relocates the scratch).
// Exit: [PASS]/[FAIL] per case plus the "PIN MUTATION PROOF: ..." verdict; 0 when every mutation is caught, 1 when any escapes, 2 when no case matched.
'use strict';
/* ============================================================================
 * ac_pin_mutation_test.js — "do the 2026-12-28/29 pins have teeth?"
 *
 * WHY: mh_test.js B65..B70 pin the 2026-12-28/29 hardening with static
 * greps and with the shipped functions extracted and run in-process. A grep
 * proves a line exists, not that it decides anything: during the first pass of
 * this tool FOUR of those pins stayed green while the mechanism they guard was
 * deliberately broken (e.g. `a.data.acTok===__acSbTok||1` still "requires the
 * token", and a comment that QUOTES `p.tabId &&` made the truthiness grep fire
 * on prose). Each case below reproduces one such regression and requires the
 * matching pin to go RED — a case that stays green is reported as [FAIL],
 * because a silent pin is worse than no pin.
 *
 * HOW: mv3-build/ is copied into %TEMP%\ac-mv3-pin-mutation\<case>\mv3-build
 * (never into the repo, never INTO mv3-build), ONE textual regression is
 * applied to the copy, and the real harness is run against it: mh_test.js is
 * loaded unmodified through a Module wrapper, with only its `MV3` root
 * redirected to the copy. Expected outcome per case: exactly the named check
 * flips to [FAIL], nothing else does, exit code 1. A replacement that is not
 * found in the copy is reported as a NO-OP failure — a mutation that mutates
 * nothing proves nothing.
 *
 * usage: node Test/ac_pin_mutation_test.js            (all cases)
 *        node Test/ac_pin_mutation_test.js <case-name> (one case)
 *        AC_MUT_KEEP=1   keep the mutated copies for inspection
 * Exit: 0 when every mutation is caught, 1 otherwise.
 * Writes: only %TEMP%\ac-mv3-pin-mutation (scratch). Reads: mv3-build/,
 * Test/mh_test.js. Needs no browser and no server.
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TEST = path.join(ROOT, 'Test');
const SRC = path.join(ROOT, 'mv3-build');
const HARNESS = path.join(TEST, 'mh_test.js');
const SCRATCH = process.env.AC_MUT_DIR ||
  path.join(os.tmpdir(), 'ac-mv3-pin-mutation');

// Compact case builder: E(file, [from,to], [from,to]…) keeps the nested-array
// bracket soup out of the case list (it broke this file twice on the first draft).
const E = (file, ...pairs) => ({ file, pairs });

// name -> { edits: [E(file, [from,to], …)], expect: the check that MUST go RED }
const CASES = {
  // ---- V2 (runInPageCtx(func): the value comes from the injection) ---------------------
  // REWRITTEN 2026-12-31 together with the pin. The three cases that existed here targeted
  // the PRE-closure design (the {funcName,args} invoke post, w.data.acN===__acN) that
  // 9dd589f deleted, so they could only be NO-OPs; each case below instead breaks one of the
  // properties mh_test B69 now RUNS and asserts, and must make exactly that check go RED.
  'v2-page-invoke-post-back': {
    // the closed design posts NOTHING to the page; reintroducing the invoke must be caught
    // by the product-post counter / the throwing page hook, not by a grep.
    edits: [
      E('file77.js', ['try{if("string"!=typeof f||"function"!=typeof __acEnc', 'try{window.postMessage({funcName:"acUserFn",args:l},"*");if("string"!=typeof f||"function"!=typeof __acEnc']),
      E('sw_core_bundle.js', ['try{if("string"!=typeof f||"function"!=typeof __acEnc', 'try{window.postMessage({funcName:"acUserFn",args:l},"*");if("string"!=typeof f||"function"!=typeof __acEnc']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-codec-guard-dropped': {
    // the guard that makes a missing codec fail loudly, reduced to the string check: the
    // no-codec scenario must then stop reporting the documented failure.
    edits: [
      E('file77.js', ['if("string"!=typeof f||"function"!=typeof __acEnc||"function"!=typeof __acDec)throw"runInPageCtx: the user-script codec is unavailable in this world"', 'if("string"!=typeof f)throw"runInPageCtx: the user-script codec is unavailable in this world"']),
      E('sw_core_bundle.js', ['if("string"!=typeof f||"function"!=typeof __acEnc||"function"!=typeof __acDec)throw"runInPageCtx: the user-script codec is unavailable in this world"', 'if("string"!=typeof f)throw"runInPageCtx: the user-script codec is unavailable in this world"']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-throw-path-returns-null': {
    // a throw reported as null is indistinguishable from "nobody answered" — the exact
    // confusion the tagged envelope exists to prevent.
    edits: [
      E('file77.js', ['catch(x){return {ok:0,error:String(x&&x.message||x)}}', 'catch(x){return null}']),
      E('sw_core_bundle.js', ['catch(x){return {ok:0,error:String(x&&x.message||x)}}', 'catch(x){return null}']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-nonfunction-message-changed': {
    // the documented message is part of the contract the harness asserts verbatim.
    edits: [
      E('file77.js', ['the function source is not a function', 'the function source is not fn']),
      E('sw_core_bundle.js', ['the function source is not a function', 'the function source is not fn']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-collapse-read-as-answer': {
    // a collapsed completion (null) is the ONLY representation of "no answer"; making it a
    // silent undefined result is the regression the 2026-12-31 re-audit called out.
    edits: [
      E('file77.js', ['q({error:"no answer from the page context (injection)"})', 'q({result:void 0})']),
      E('sw_core_bundle.js', ['q({error:"no answer from the page context (injection)"})', 'q({result:void 0})']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-bundle-runner-stale': {
    // the shipped file77 stays correct while the BUNDLE copy rots: only the parity
    // assertion can see this, and it must.
    edits: [
      E('sw_core_bundle.js', ['if(typeof F!==\'function\')return Promise.resolve({ok:0,error:\'the function source is not a function\'})', 'if(typeof F!==\'function\')return Promise.resolve({ok:0,error:\'not a function\'})']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-proxy-logs-the-secret': {
    edits: [E('sw.js', ['R.acN=K', 'console.warn("[AC-MV3-PROXY]",K),R.acN=K'])],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  'v2-funcexec-listener-live': {
    // sw.js no-ops runInPageCtx("funcExecLstnr"): without that no-op the message listener the
    // shipped runner still passes would be installed in the page again. TWO pins guard this
    // byte (the round-16 jsCode pin and B69), so either flipping counts.
    edits: [E('sw.js', ['if (g === "funcExecLstnr") {', 'if (g === "funcExecLstnrX") {'])],
    expect: ['V2 closure: runInPageCtx(func)', 'funcExecLstnr no-op'],
  },
  'v2-fix5-guard-removed': {
    edits: [
      E('file77.js', ['if(null==c)throw"no answer from the page context (timeout)"', 'if(0)throw"no answer from the page context (timeout)"']),
      E('sw_core_bundle.js', ['if(null==c)throw"no answer from the page context (timeout)"', 'if(0)throw"no answer from the page context (timeout)"']),
    ],
    expect: 'V2 closure: runInPageCtx(func)',
  },
  // ---- V3 (extension→extension sender gate) -------------------------------
  'v3-sw-gate-removed': {
    edits: [E('sw.js', ['sender.id !== chrome.runtime.id', 'sender.id !== sender.id'])],
    expect: 'V3 sender.id gate',
  },
  'v3-bundle-gate-removed': {
    edits: [E('sw_core_bundle.js', ['c.id!==_Tj', 'c.id!==c.id'])],
    expect: 'V3 sender.id gate',
  },
  'v3-file42-relay-gate-removed': {
    // textually identical, semantically dead: the comparison is always false
    edits: [E('file42.js', ['d.id!==m.runtime.id', 'd.id!==d.id'])],
    expect: 'V3 sender.id gate',
  },
  // ---- V4 (execResult tab/frame guards) -----------------------------------
  'v4-truthiness-back': {
    edits: [E('sw.js',
      ['if (Number.isInteger(p.tabId) && sTab !== p.tabId)', 'if (p.tabId && sTab !== p.tabId)'],
      ['if (Number.isInteger(p.frameId) && sFrame !== p.frameId)', 'if (p.frameId && sFrame !== p.frameId)'])],
    expect: 'V4 execResult tab/frame guards',
  },
  // ---- V5 (web_accessible_resources + sandbox token) ----------------------
  'v5-html-back-in-war': {
    edits: [E('manifest.json', ['"res/*"', '"res/*","*.html"'])],
    expect: 'V5 WAR narrowed',
  },
  'v5-sandbox-token-not-required': {
    edits: [E('file42.js', ['a.data.acTok===__acSbTok', 'a.data.acTok===__acSbTok||1'])],
    expect: 'V5 WAR narrowed',
  },
  'v5-file48-stop-stamping': {
    edits: [
      E('file48.js', ['a.acTok=__acSbTok', 'a.acTok=(void 0)']),
      E('sw_core_bundle.js', ['a.acTok=__acSbTok', 'a.acTok=(void 0)']),
    ],
    expect: 'V5 WAR narrowed',
  },
  'v5-offscreen-drops-token': {
    edits: [E('offscreen.js', ["'?acTok='", "'?acTokX='"])],
    expect: 'V5 WAR narrowed',
  },
  // ---- V6 (hover-element probe: capability, depth, budgets) -----------------
  // REWRITTEN 2026-12-31 with the pin. The four cases that were here targeted the 2026-12-28
  // mitigation (`a.data.token`, the `noTok` close-out, the `{elemsFromPoint:g,token:__acT}` up-relay)
  // that b3c09ec and the S-2/S-3/S-4 round deleted. `v6-up-relay-loses-token` mutated
  // '{elemsFromPoint:g,token:__acT}', a string that is no longer in file43.js at all, so it mutated
  // NOTHING — a case that cannot fail is exactly how B46 fooled this project for 16 months. Every
  // case below breaks one mechanism mh_test B68 RUNS, on bytes verified to exist in the shipped
  // tree, and must flip exactly B68.
  'v6-self-post-accepted': {
    // `a.source != parent` is what keeps a self-post and a sibling post out of a frame.
    edits: [E('file43.js', ['if(a.source!=parent)return;', 'if(0)return;'])],
    expect: 'V6 hover probe:',
  },
  'v6-junk-point-not-rejected-locally': {
    // S-4: without the local well-formedness reject a junk post costs a DOM walk and an SW round trip.
    edits: [E('file43.js',
      ['if("string"!=typeof cap||!Array.isArray(e)||2!==e.length', 'if("string"!=typeof cap)return;if(!Array.isArray(e)||2!==e.length'],
      ['||"number"!=typeof e[0]||!Number.isFinite(e[0])||"number"!=typeof e[1]||!Number.isFinite(e[1]))return;', '))return;'])],
    expect: 'V6 hover probe:',
  },
  'v6-relay-shape-coerces-again': {
    // S-4 must reject a NON-NUMERIC point locally. This restores the pre-S-4 COERCING form
    // (`!Number.isFinite(+e[0])`), which accepts ['10','10'] and {valueOf}. mh_test B68 CASE blanking +
    // CASE unable (A1) carry exactly those two payloads for this reason: every other junk shape is
    // rejected by both implementations, so without them this mutation left the harness green
    // (re-audit 2026-12-31, escape M4).
    edits: [E('file43.js',
      ['"number"!=typeof e[0]||!Number.isFinite(e[0])||"number"!=typeof e[1]||!Number.isFinite(e[1])',
        '!Number.isFinite(+e[0])||!Number.isFinite(+e[1])'])],
    expect: 'V6 hover probe:',
  },
  'v6-source-gate-top-only': {
    // The MV2 rule is `source == the receiving frame's parent`. Tightening it to `top` accepts only
    // the top's posts: a parent handing its OWN capability down to its child (the accepted residual
    // mh_test B68 CASE re-parenting measures) would stop being redeemable at all.
    edits: [E('file43.js', ['if(a.source!=parent)return;', 'if(a.source!=top)return;'])],
    expect: 'V6 hover probe:',
  },
  'v6-relay-budget-gone': {
    // S-4: the per-probe ceiling on ACCEPTED relay posts per frame.
    edits: [E('file43.js', ['if((window.__acRelayN||0)>=__acMaxRelayPosts)return;', 'if(0)return;'])],
    expect: 'V6 hover probe:',
  },
  'v6-relay-budget-never-reset': {
    // The counter is zeroed by the token broadcast and by the top start. Without the reset every
    // probe after a flooded one loses the deep hop — the regression the live "two probes in a row"
    // check exists for.
    edits: [E('file43.js', ['window.__acRelayN=0', 'void 0'])],
    expect: 'V6 hover probe:',
  },
  'v6-used-cap-store-ignored': {
    // the isolated-world single-use store: re-posting an answered capability must be free.
    edits: [E('file43.js', ['var u=__acUsed();if(u[cap])return;', 'var u=__acUsed();if(0)return;'])],
    expect: 'V6 hover probe:',
  },
  'v6-capability-never-marked': {
    // __acMark runs ONLY on a successful answer; without it one capability could answer twice.
    edits: [E('file43.js', ['__acMark(cap);', ';'])],
    expect: 'V6 hover probe:',
  },
  'v6-relay-proof-fabricated': {
    // the relay point is the ONLY proof of an IFRAME hit and the only gate in front of a deeper hop.
    edits: [E('file43.js', ['ans.relay=child.point', 'ans.relay=null'])],
    expect: 'V6 hover probe:',
  },
  'v6-iframe-branch-dead': {
    // the chain-end flag and the relay both come from the frame's own DOM.
    edits: [E('file43.js', ['if(host&&"IFRAME"==host.tagName){', 'if(0){'])],
    expect: 'V6 hover probe:',
  },
  'v6-probe-id-dropped': {
    // the top answer proves it belongs to THIS probe with the broadcast token.
    edits: [E('file43.js', ['probeId:"string"==typeof window.__acProbeTok?window.__acProbeTok:""', 'probeId:""'])],
    expect: 'V6 hover probe:',
  },
  'v6-sender-gate-removed': {
    edits: [
      E('file70.js', ['if(!s||s.id!==_Tj||!p)return void ans({ok:0,drop:"sender"});', 'if(!p)return void ans({ok:0,drop:"sender"});']),
      E('sw_core_bundle.js', ['if(!s||s.id!==_Tj||!p)return void ans({ok:0,drop:"sender"});', 'if(!p)return void ans({ok:0,drop:"sender"});']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-top-claim-from-any-frame': {
    edits: [
      E('file70.js', ['if(0!==fr)return void ans({ok:0,drop:"frame"});', 'if(0)return void ans({ok:0,drop:"frame"});']),
      E('sw_core_bundle.js', ['if(0!==fr)return void ans({ok:0,drop:"frame"});', 'if(0)return void ans({ok:0,drop:"frame"});']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-probe-id-unchecked': {
    edits: [
      E('file70.js', ['if(m.probeId!==p.id)return void ans({ok:0,drop:"probe-id"});', 'if(0)return void ans({ok:0,drop:"probe-id"});']),
      E('sw_core_bundle.js', ['if(m.probeId!==p.id)return void ans({ok:0,drop:"probe-id"});', 'if(0)return void ans({ok:0,drop:"probe-id"});']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-depth0-fillable-twice': {
    edits: [
      E('file70.js', ['if(p.bySeq[0])return void ans({ok:0,drop:"seq"})', 'if(0)return void ans({ok:0,drop:"seq"})']),
      E('sw_core_bundle.js', ['if(p.bySeq[0])return void ans({ok:0,drop:"seq"})', 'if(0)return void ans({ok:0,drop:"seq"})']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-capability-reusable': {
    edits: [
      E('file70.js', ['if(p.used[cap])return void ans({ok:0,drop:"cap-used"});', 'if(0)return void ans({ok:0,drop:"cap-used"});']),
      E('sw_core_bundle.js', ['if(p.used[cap])return void ans({ok:0,drop:"cap-used"});', 'if(0)return void ans({ok:0,drop:"cap-used"});']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-page-names-the-depth': {
    // the depth must come from the SW mint table, never from the post.
    edits: [
      E('file70.js', ['const seq=top?0:p.caps[cap];', 'const seq=top?0:(Number.isFinite(+m.probeSeq)?+m.probeSeq:p.caps[cap]);']),
      E('sw_core_bundle.js', ['const seq=top?0:p.caps[cap];', 'const seq=top?0:(Number.isFinite(+m.probeSeq)?+m.probeSeq:p.caps[cap]);']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-contiguity-guard-gone': {
    edits: [
      E('file70.js', ['function __acProbeContiguous(a){for(let c=0;c<=a.maxSeq;++c)if(!a.bySeq[c])return!1;return!0}', 'function __acProbeContiguous(a){return!0}']),
      E('sw_core_bundle.js', ['function __acProbeContiguous(a){for(let c=0;c<=a.maxSeq;++c)if(!a.bySeq[c])return!1;return!0}', 'function __acProbeContiguous(a){return!0}']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-ascending-merge': {
    // index 0 is what file95 _Ut/_ji(e,0,1) matches: an ascending merge keeps every entry and changes
    // WHICH element the hover action sees, so only the order rule can catch it.
    edits: [
      E('file70.js', ['.sort((c,d)=>d.seq-c.seq)', '.sort((c,d)=>c.seq-d.seq)']),
      E('sw_core_bundle.js', ['.sort((c,d)=>d.seq-c.seq)', '.sort((c,d)=>c.seq-d.seq)']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-unable-budget-gone': {
    // S-2: a failed attempt costs nothing except the per-capability budget.
    edits: [
      E('file70.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});', 'if(0)return void ans({ok:0,drop:"unable"});']),
      E('sw_core_bundle.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});', 'if(0)return void ans({ok:0,drop:"unable"});']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-unable-spends-the-hop': {
    // S-2 as shipped: an "unable" answer must NOT redeem the capability, or a page that can observe a
    // hop can blank it by making one attempt fail.
    edits: [
      E('file70.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});__acProbeArm(p);return}', 'if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});p.used[cap]=1;ans({ok:1,unable:1});__acProbeArm(p);return}']),
      E('sw_core_bundle.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});__acProbeArm(p);return}', 'if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});p.used[cap]=1;ans({ok:1,unable:1});__acProbeArm(p);return}']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-unable-no-rearm': {
    // The accepted "could not answer" must RE-ARM the settle window: without it a dead frame ends the
    // probe on the timer armed BEFORE the attempt, truncating a chain that is still arriving. No case
    // could see this before mh_test B68 CASE unable (A2b) drove the model's fake clock across the
    // attempt (re-audit 2026-12-31, escape M6).
    edits: [
      E('file70.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});__acProbeArm(p);return}', 'if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});return}']),
      E('sw_core_bundle.js', ['if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});__acProbeArm(p);return}', 'if(n>__acProbeMaxUnable)return void ans({ok:0,drop:"unable"});ans({ok:1,unable:1});return}']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-hops-ceiling-gone': {
    edits: [
      E('file70.js', ['seq<__acProbeMaxHops', 'seq<1e9']),
      E('sw_core_bundle.js', ['seq<__acProbeMaxHops', 'seq<1e9']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-settle-window-moved': {
    edits: [
      E('file70.js', ['__acProbeSettleMs=250', '__acProbeSettleMs=500']),
      E('sw_core_bundle.js', ['__acProbeSettleMs=250', '__acProbeSettleMs=500']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-listener-flag-never-set': {
    edits: [
      E('file70.js', ['__acProbeListenerOk=!0', '__acProbeListenerOk=__acProbeListenerOk']),
      E('sw_core_bundle.js', ['__acProbeListenerOk=!0', '__acProbeListenerOk=__acProbeListenerOk']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-registration-failure-on-warn': {
    // sw.js stubs console.log/info/warn/debug unless advOpts.logSw is on: a warn is invisible in the
    // default configuration, which is why the line is on console.error.
    edits: [
      E('file70.js', ['console.error("[AC-MV3] probe answer listener NOT registered', 'console.warn("[AC-MV3] probe answer listener NOT registered']),
      E('sw_core_bundle.js', ['console.error("[AC-MV3] probe answer listener NOT registered', 'console.warn("[AC-MV3] probe answer listener NOT registered']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-payload-caps-gone': {
    // 32 entries × 3 fields × 2048 chars are validated BEFORE anything is merged; the replacement
    // keeps `Array.isArray` in the text so a grep-style pin would stay green.
    edits: [
      E('file70.js', ['function __acProbeValidList(a){return!!Array.isArray(a)&&a.length<=__acProbeMaxEntries&&a.every(c=>Array.isArray(c)&&c.length&&c.length<=3&&c.every(d=>"string"==typeof d&&d.length<=__acProbeMaxStr))}', 'function __acProbeValidList(a){return!!Array.isArray(a)||Array.isArray(a)&&a.length<=1&&a.every(c=>Array.isArray(c))&&!Array.isArray(a)&&!!a}']),
      E('sw_core_bundle.js', ['function __acProbeValidList(a){return!!Array.isArray(a)&&a.length<=__acProbeMaxEntries&&a.every(c=>Array.isArray(c)&&c.length&&c.length<=3&&c.every(d=>"string"==typeof d&&d.length<=__acProbeMaxStr))}', 'function __acProbeValidList(a){return!!Array.isArray(a)||Array.isArray(a)&&a.length<=1&&a.every(c=>Array.isArray(c))&&!Array.isArray(a)&&!!a}']),
    ],
    expect: 'V6 hover probe:',
  },
  'v6-bundle-aggregation-stale': {
    // the shipped file70 stays correct while the BUNDLE copy rots: only the parity check can see it.
    edits: [E('sw_core_bundle.js', ['.sort((c,d)=>d.seq-c.seq)', '.sort((c,d)=>c.seq-d.seq)'])],
    expect: 'V6 hover probe:',
  },
  // ({acProbeTok}) before the probe: the top frame proves its answer belongs to THIS probe with it,
  // so a renamed broadcast must break the chain, not merely a comment.
  'v6-no-broadcast': {
    edits: [
      E('file70.js', ['{acProbeTok:tk}', '{acProbeTokX:tk}']),
      E('sw_core_bundle.js', ['{acProbeTok:tk}', '{acProbeTokX:tk}']),
    ],
    expect: 'V6 hover probe:',
  },
  // ---- V7 ("Allow user scripts" latch) ------------------------------------
  'v7-latch-permanent': {
    edits: [E('file42.js', ['const __AC_US_LATCH_MS=15000', 'const __AC_US_LATCH_MS=999999999999'])],
    expect: 'V7 userScripts latch behaviour',
  },
  'v7-configureworld-latches': {
    edits: [E('sw.js', ['if (/configureworld|worldproperties|world propert/i.test(s)) return false;', 'if (/nothing-ever-matches-this/i.test(s)) return false;'])],
    expect: 'V7 userScripts latch behaviour',
  },
  // V7.1: the exact-literal acceptance of the real Chrome wording and the
  // per-context strike keying. Widening either compare must go RED.
  'v7-sw-matcher-loose-wording': {
    edits: [E('sw.js', ['if (s === "\'userScripts.execute\' is not available in this context.") return true;',
                        'if (/is not available in this context/.test(s)) return true;'])],
    expect: 'V7.1 matcher wording discipline',
  },
  'v7-f42-matcher-loose-wording': {
    edits: [E('file42.js', ['if(s==="' + "'userScripts.execute' is not available in this context." + '")return!0;',
                            'if(/is not available in this context/.test(s))return!0;'])],
    expect: 'V7.1 matcher wording discipline',
  },
  'v7-strike-counter-global': {
    edits: [E('sw.js', ['const ck = tabId + ":" + frameId;', 'const ck = "one-global-key";'])],
    expect: 'V7.1 per-context',
  },
  // ---- B46 (runInPageCtx frame routing) -------------------------------------
  // Both cases exist because the pin they guard was, until 2026-12-29, pure string greps:
  // with THESE EXACT regressions applied the old B46 stayed [PASS] (measured — the strings
  // survive), while Chrome visibly runs a subframe's ACtl.runInPageCtx in the top frame
  // (Test/LIVE-BASELINE.md §17). Each regression must now flip exactly ONE behavioural check.
  'b46-mainworld-ignores-sender-frame': {
    // textually valid, semantically "always frame 0" — the behaviour the browser shows.
    edits: [E('sw.js',
      ['const frameId = (sender && typeof sender.frameId === "number") ? sender.frameId : (typeof m.frameId === "number" ? m.frameId : 0);',
       'const frameId = 0;'])],
    expect: 'a CHILD sender targets that frame',
  },
  'b46-api-channel-carries-frame': {
    // gives the ACtl API request the frame the sender has: the measured defect is gone, so the
    // pin that documents it must go RED (and Docs/FEATURES-MV3.md §7-5 + LIVE-BASELINE §17 with it).
    edits: [E('sw.js',
      ['      trigInstId: typeof m.trigInstId === "string" ? m.trigInstId : ""',
       '      trigInstId: typeof m.trigInstId === "string" ? m.trigInstId : "", frameId: (sender && sender.frameId === undefined ? null : sender.frameId)'])],
    expect: 'ACtl API channel is FRAME-BLIND',
  },
};

// Runs the REAL harness against a mutated build directory. mh_test.js is read
// unmodified and only its MV3 root line is replaced before compiling it as a
// module of Test/ — so __dirname still resolves Test/ and the repo root, and the
// harness cannot be influenced by this tool in any other way.
function runHarness(dir) {
  const boot = path.join(SCRATCH, 'mh_mut_boot.js');
  const src = fs.readFileSync(HARNESS, 'utf8').replace(
    "const MV3 = path.join(__dirname, '..', 'mv3-build');",
    'const MV3 = process.env.AC_MUT_MV3;');
  if (!/AC_MUT_MV3/.test(src)) throw new Error('mh_test.js no longer has the MV3 root line — update this tool');
  fs.writeFileSync(boot, "const Module=require('module'),path=require('path');\n" +
    'const T=' + JSON.stringify(TEST) + ';\n' +
    "const m=new Module(path.join(T,'mh_test.js'),null);\n" +
    "m.filename=path.join(T,'mh_test.js');m.paths=Module._nodeModulePaths(T);\n" +
    'm._compile(' + JSON.stringify(src) + ",path.join(T,'mh_test.js'));\n");
  const r = spawnSync(process.execPath, [boot], {
    cwd: ROOT, encoding: 'utf8',
    env: Object.assign({}, process.env, { AC_MUT_MV3: dir }),
  });
  const out = (r.stdout || '') + (r.stderr || '');
  return {
    code: r.status,
    summary: (out.match(/SUMMARY: [^\r\n]*/) || ['NO SUMMARY LINE — the harness did not run'])[0],
    failed: out.split(/\r?\n/).filter(l => /^\[FAIL\]/.test(l)),
  };
}

fs.mkdirSync(SCRATCH, { recursive: true });
const only = process.argv[2];
let bad = 0, ran = 0;
for (const [name, c] of Object.entries(CASES)) {
  if (only && name !== only) continue;
  ran++;
  const dir = path.join(SCRATCH, 'mut-' + name, 'mv3-build');
  fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  fs.cpSync(SRC, dir, { recursive: true });
  let applied = 0; const noop = [];
  for (const e of c.edits) {
    const p = path.join(dir, e.file);
    let txt = fs.readFileSync(p, 'utf8');
    const before = txt;
    for (const [from, to] of e.pairs) {
      if (!txt.includes(from)) { noop.push(e.file + ': ' + from.slice(0, 48)); continue; }
      txt = txt.split(from).join(to); applied++;
    }
    if (txt !== before) fs.writeFileSync(p, txt);
  }
  const r = runHarness(dir);
  // expect is ONE check name, or a list of names any one of which may catch it: a byte guarded
  // by two pins must not require both to flip. others.length === 0 still forbids collateral damage.
  const expects = Array.isArray(c.expect) ? c.expect : [c.expect];
  const flipped = r.failed.filter(l => expects.some(x => l.includes(x)));
  const others = r.failed.filter(l => !expects.some(x => l.includes(x)));
  const ok = noop.length === 0 && applied > 0 && flipped.length >= 1 && others.length === 0 && r.code === 1;
  if (!ok) bad++;
  console.log((ok ? '[PASS] ' : '[FAIL] ') + name + ' — mutations=' + applied +
    (noop.length ? ' NO-OP:' + JSON.stringify(noop) : '') + ' — ' + r.summary);
  if (ok) console.log('        caught by: ' + flipped[0].slice(0, 200));
  else r.failed.forEach(l => console.log('        unexpected FAIL: ' + l.slice(0, 220)));
  if (!process.env.AC_MUT_KEEP) fs.rmSync(path.dirname(dir), { recursive: true, force: true });
}
if (!ran) {
  console.log('no case matched "' + only + '". Cases: ' + Object.keys(CASES).join(', '));
  process.exit(2);
}
console.log('PIN MUTATION PROOF: ' + (bad ? bad + ' of ' + ran + ' mutation(s) escaped the pins'
  : 'all ' + ran + ' mutations are caught by their pin'));
if (!process.env.AC_MUT_KEEP) console.log('(scratch removed; AC_MUT_KEEP=1 keeps %TEMP%\\ac-mv3-pin-mutation)');
process.exit(bad ? 1 : 0);
