<!-- ac_api_conformance.report.md - the delivered report for Test/ac_api_conformance.js, the
     conformance suite for the ORIGINAL AUTHORS' ACtl JS API. Every verdict line below is copied
     verbatim from the run named in it; nothing in this file is a verdict that the run did not print.
     ASCII only. -->

# ACtl API conformance - report

## 0. Verdict

```
API CONFORMANCE: 105 pass, 3 fail, 10 gap
```

* Run id `rmyau5975`, exit code 1 (a FAIL exists, by design).
* 118 cases: 105 `[PASS]`, 3 `[FAIL]`, 10 `[GAP ]`.
* Machine-readable report: the tool writes it to the scratch area —
  `%TEMP%\opencode\ac_api_conformance\ac_api_conformance.report.json`. The run named above was a second full run
  of the same build (`rmyau9hul`,  identical verdicts, so the numbers are reproducible and not a fluke);
  the baseline-recording run `rmyau5975` is kept at
  `%TEMP%\opencode\ac_api_live_run_16.json` with its log
  `ac_api_live_run_16.log`.
* Baseline recorded: `Test/ac_api_conformance.baseline.json` (summary
  `{"pass":105,"fail":3,"gap":10,"total":118}`, `meta.build.gitRev`
  `294c590b2746af95e21266e2074c71adf6d1a644`).

## 1. What was measured, and against what

| | |
|---|---|
| Browser | Chrome Dev `Chrome/162.0.8222.0`, private instance on CDP 9225, own profile |
| Extension under test | `lkaihdpfpifdlgoapbfocpmekbokmcfd`, loaded from a PRISTINE `git archive HEAD mv3-build` extract at `%TEMP%\opencode\ac-api-head\mv3-build` (the working copy is dirty from other agents, so the shipped bytes were extracted from HEAD, never edited) |
| HEAD | `294c590b2746af95e21266e2074c71adf6d1a644` |
| Build stamp in the report JSON | sha256 of `sw.js`, `file42.js`, `file77.js`, `manifest.json` |
| Spec sources | `Docs/SCRIPTING-API-SUMMARY.md` sections 1-6; the `case "..."` set of `W()` in `mv3-build/file77.js`, auto-compared with `git show HEAD:ext-mv2/unpacked/file77.js`; the authors' own contract `ACtl.<name>: <message>.` plus the frozen `TAB_ID` / `STOP_CHAIN` / `STOP_FULL_SEQ`; every vocabulary (event types, tab presets, return types, states) parsed at run time out of `Docs/autocontrol.app-site/https@www.autocontrol.app/scripting/*.htm` - an unparsable vocabulary is a `[GAP ]`, never a pass |
| Live W() identity | `[PASS] worlds.swBridge.bundleMatchesSource - disk=29 served=29` (the run tests the dispatcher the browser actually loads, not a stale bundle) |

## 2. Preconditions (verbatim)

```
[PRECOND] block:
  [PRECOND] OK   cdp endpoint answers /json/version - Chrome/162.0.8222.0 on port 9225
  [PRECOND] OK   the extension is ENABLED (developerPrivate is the only thing that can tell a disabled item from an evicted worker) - {"name":"AutoControl: Keyboard shortcuts, Mouse gestures","version":"2025.4.22","state":"ENABLED","path":"%TEMP%\\opencode\\ac-api-head\\mv3-build","userScriptsAccess":{"isActive":true,"isEnabled":true},"fileAccess":{"isActive":true,"isEnabled":true},...}
  [PRECOND] OK   the installed item IS the directory under test - reported="%TEMP%\\opencode\\ac-api-head\\mv3-build" expected=%TEMP%\opencode\ac-api-head\mv3-build
  [PRECOND] OK   "Allow user scripts" is active (userScriptsAccess.isActive) - {"isActive":true,"isEnabled":true} (a fresh profile starts with it OFF; re-enable latency is documented in Docs/TODO-userscripts-toggle-recovery.md)
  [PRECOND] OK   the service-worker target is present - 7F238A1A0FF14DBA3929AD8024A2476A
  [PRECOND] OK   the SW target is ALIVE (proven by evaluate, not by console silence) - 6*7 -> undefined readBack=42 marker="__acConfProbe_yqkbm6ls"
  [PRECOND] OK   the offscreen document exists (it hosts the file23.html sandbox the background world runs in) - hasDocument before="true" create="already there" after=undefined (the product creates it lazily; without it a sandboxPost reaches nobody)
  [PRECOND] WARN the background userAPI route works both ways (request to the SW AND an answer back into the frame) - requests seen by __acDispatchSandboxMessage=1 last={"type":"userAPI","pingId":40,"pongId":null,"prop0":"getTabIds","scriptId":"acconf-bg-a55dpr9x"} call settled on its own="no" manual pong resumed the script="yes" | answers produced by the sandbox listeners when source.postMessage forwards: 1 (across 1 record(s), listener errors 0), call resolved with a real value: "yes", relay install="installed", requests delivered to the forwarding relay: 4, registered listener: "a=>m(a.data,{id:0},c=>a.source.postMessage({result:c,pongId:a.data.pingId},\"*\"))", last relay record: {"type":"userAPI","pingId":40,"prop0":"getTabIds","answers":[{"pongId":40,"hasResult":true,"resultType":"object","resultPreview":null}],"errors":[]} | SW side: __acDispatchSandboxMessage=undefined __acSandboxMsgListeners=undefined (relay saw 1 listener(s)) sandbox-named globals=undefined listener[0]=undefined (the request direction is alive; the answer dies in sw_prelude __acDispatchSandboxMessage, whose fake event carries source.postMessage:()=>{})
  [PRECOND] OK   the background relay answers (the sandbox ran harness code and replied) - marker="AC-CONF-PRECOND-BG-sujbdyr8" result="answered" (when this fails the background cases are GAP, not FAIL: the environment is missing, that is not a product defect)
[PRECOND] advOpts snapshot="{}" after="{\"advOpts\":{\"logPage\":true,\"logSw\":true}}" (the product switch is restored byte-exactly at teardown)
```

Liveness canaries (all `[PASS]`, all measured by `Runtime.evaluate`, never by console silence):

```
[PASS] canary.swTargetAlive - sw eval round trip
[PASS] canary.swConsoleAlive - captured console lines=1287
[PASS] canary.pageConsoleAlive - page console lines=1
[PASS] canary.transportRunsCode - transport probe
[PASS] canary.transportReportsErrors - a dead channel would look like no answer at all
[PASS] canary.fixtureIsOurs - fixture owns the run
[PASS] canary.backgroundRelayAlive - the background world runs code and answers; this is the health signal every background case relies on
[PASS] canary.swLogClean - SW markers
```

Teardown (non-destructive claim, verbatim from the same run):

```
[INFO] teardown: clipboard={"ok":true,"match":true}
[INFO] teardown: suite vars left=[] pub=[]
[INFO] teardown: tabs closed=9
[INFO] teardown: window={"err":"No window with id: 719775238."}
[INFO] teardown: advOpts={"action":"removed","restoredByteExact":true,"before":"{}","readBack":"{}"}
[INFO] teardown: temp removed
```

## 3. The three [FAIL]s are code-vs-doc mismatches

Verbatim verdict lines:

```
[FAIL] tabs.getTabIds.arrayOfSpecifiers - getTabIds.htm: mergeGroups "Default: true ... Pass true to merge all groups into a single array of IDs", and the promise resolves to tab ID numbers. A nested group in the default or true call is the defect this case pins.
[FAIL] tabs.getTabInfo.nonexistentTabExcluded - getTabInfo_tabInfo.htm: "If tabSpec contains non-existent tab IDs, those IDs are excluded from the returned object". Measured: a multi-id spec DOES exclude it, and a single-id spec returns it with a null TabInfo. Cause in the shipped build: file77.js getTabInfo keeps the entry when it was the only one ...
[FAIL] screenshot.clipboard.htmlVariant - setClipboard.htm: html variant "HTML code to put in the clipboard as formatted text"; the html must be readable and getClipboard("format") must report "html"
```

Measured answers (from the run's JSON):

| Case | Measured |
|---|---|
| `tabs.getTabIds.arrayOfSpecifiers` | `default=[[719775239],719775239] true=[[719775239],719775239] false=[[[719775239]],[719775239]]` |
| `tabs.getTabInfo.nonexistentTabExcluded` | `single-id probe pairs=1 [["99999999","null"]]; mixed probe ids=["719775239"]` |
| `screenshot.clipboard.htmlVariant` | `setErr="ACtl.setClipboard: DOMParser is not defined." format="text" htmlErr="ACtl.getClipboard: 'html' is not a valid format."` |

Classification (the byte comparison is between `mv3-build/file77.js` and
`git show HEAD:ext-mv2/unpacked/file77.js`, text only, no browser):

| Case | Classification | Why |
|---|---|---|
| `tabs.getTabInfo.nonexistentTabExcluded` | upstream code vs its own doc | `case "getTabInfo"` is byte-identical to MV2, including `if (l \|\| 1 == a.length) b[f] = l`, which keeps the entry whenever exactly one tab was asked for; the doc says non-existent ids are excluded |
| `tabs.getTabIds.arrayOfSpecifiers` | upstream code vs its own doc | `case "getTabIds"` (`let [a,b=!0]=d; return yield p(a,b)`) is byte-identical to MV2; the resolver it calls (`D=_we(function*(e,d=!0,...)`, `file77.js`) never uses `d` in the array branch, so groups stay nested although the doc says mergeGroups defaults to true and merges |
| `screenshot.clipboard.htmlVariant` | port gap | the bytes are byte-identical to MV2 (`f.text=(new DOMParser).parseFromString(c,"text/html").body.innerText`), but MV2 ran `W()` in the background PAGE (`file63.html`, a document with DOM APIs) while MV3 runs it in the service worker, where `DOMParser` does not exist. `Docs/SCRIPTING-API-SUMMARY.md` still marks the html variant as working |

## 4. The ten [GAP ]s, each with its reason

| Case | Class | Reason (verbatim, shortened where marked) |
|---|---|---|
| `constants.stopChain.stopsActionChain` | suite by design | "measuring this needs a user-defined action chain, which is a settings write; the suite is non-destructive" |
| `tabs.getTabInfo.inBackgroundNeedsTabSpec` | background defect | "userAPI never answered (see Docs/TODO-background-actl-hang.md) \| measured: dispatcher=wrapped, requestDelta=1, lastRequest={type:userAPI,pingId:40,prop0:getTabIds}, settledOnItsOwn=timeout" |
| `tabs.openURL.newWindowIncognito` | environment | "the extension is not allowed to open incognito windows in this profile (a browser toggle, not a code path)" |
| `tabs.runInPageCtx.inBackgroundHasNoPage` | background defect | same userAPI reason as above |
| `screenshot.captureTab.inBackgroundNeedsTab` | background defect | same userAPI reason as above |
| `actions.execAction.goBackTabsPreset` | environment, with controls | "a back entry existed (the page's own history.back() moved the tab to mode=histA), but chrome.tabs.goBack - the very call the shipped goBackTabs action makes through _Ik - did not move this tab in this Chrome build either, so the preset cannot be separated from Chrome's own API." |
| `actions.execAction.clpbrdPastePreset` | environment | "native SendInput needs the OS foreground window; the suite focused its own tab and the value stayed null" |
| `actions.execAction.customActionRuns` | suite by design | "creating an action is a settings write; the suite keeps user settings untouched" |
| `events.on.invalidEventName` | not judgeable yet | "not one of the three rejections on.htm promises was observable (invalid event type, invalid Tab Specifier, non-function listener - none rejected)" - all four probes measured `{"pending":1}` while the page stayed `readyState="complete"` and the firing call answered in 5 ms |
| `worlds.background.apiCallIsAnswered` | background defect (PIN case) | "userAPI never answered (see Docs/TODO-background-actl-hang.md): the request reached __acDispatchSandboxMessage (1 seen, last pingId=40) and no reply ever reached the frame, so the answer direction is the dead one" |

Rules the table follows: a missing environment is a `[GAP ]` with its reason, never a `[FAIL]`
(offscreen document, incognito toggle, OS foreground, throttling, settings writes) and never a
`[PASS]`; a timeout is a `[GAP ]`, never a pass; every documented API has both a happy-path and a
bad-arguments case, and a bad-arguments case passes only on the authors' contract
(`ACtl.<name>: <message>.`) with no hang and no internal `TypeError`.

## 5. The background-world `ACtl` hang: classification and which direction is dead

Classification: **port gap, not upstream**. MV2 wired the sandbox answer into a real window
message handler (`ext-mv2/unpacked/file48.js` + background page `file63.html`); the MV3 port moved
`W()` into the service worker and the answer path was not rebuilt: `sw_prelude.js`
`__acDispatchSandboxMessage` hands the registered handler a fake event whose
`source.postMessage` is `() => {}`, so the computed answer is thrown away. `sw.js` also refuses
`userAPI` on the runtime channel, so there is no second way back.

Which direction is dead, measured in this run (numbers from the precondition line above):

| Measurement | Value |
|---|---|
| requests seen by `__acDispatchSandboxMessage` | `1` |
| the request | `{"type":"userAPI","pingId":40,"pongId":null,"prop0":"getTabIds","scriptId":"acconf-bg-a55dpr9x"}` |
| did the background call settle on its own | `"no"` |
| injecting the answer the SW should have sent (`{cmd:"sandboxPost", data:{pongId:40, result:...}}`) | the waiting script resumed (`manual pong resumed the script="yes"`) |
| replacing the dispatcher with one whose `source.postMessage` really forwards | `relay install="installed"`, `requests delivered to the forwarding relay: 4`, `registered listener: "a=>m(a.data,{id:0},c=>a.source.postMessage({result:c,pongId:a.data.pingId},\"*\"))"` (file48's MV2 handler verbatim), `answers ... 1 (across 1 record(s), listener errors 0)`, `last relay record: {"type":"userAPI","pingId":40,"prop0":"getTabIds","answers":[{"pongId":40,"hasResult":true,"resultType":"object"}]}` and **`call resolved with a real value: "yes"`** |

So: the request direction is alive (the SW handler is reached), and the ONLY dead thing is the reply
travelling back into the frame - give `source.postMessage` a real implementation, or inject the
reply the SW did not send, and the same call resolves.

Pin case: `worlds.background.apiCallIsAnswered` is `[GAP ]` with exactly the documented string while
the defect stands, `[FAIL]` if a value ever arrives while `__acDispatchSandboxMessage` saw no
request (a fabricated answer), `[PASS]` when the route really works - so the fix appears in a
`--baseline` diff as a verdict change on an existing case.

## 6. Proof that the suite can go RED

`node Test/ac_api_conformance.teeth.js --live` - three static mutations plus two live behaviour
mutations. Each live mutation is applied to a pristine `git archive HEAD mv3-build` copy and run in
its OWN Chrome Dev instance and profile (port base 9301), so a mutated build is never loaded into a
profile somebody else is using. Verbatim:

```
  RED AS EXPECTED [static] - error-contract template loses its trailing period
     expected RED: static.errorContract.matchesBaseline
     actually RED: static.errorContract.matchesBaseline
  RED AS EXPECTED [static] - the getTabIds case label is renamed (a documented API stops being accepted)
     expected RED: static.dispatcher.documentedNamesExist, static.dispatcher.parityWithUpstream
     actually RED: static.dispatcher.parseHealth, static.dispatcher.parityWithUpstream, static.dispatcher.documentedNamesExist
  RED AS EXPECTED [static] - ACtl.STOP_CHAIN is no longer a frozen object
     expected RED: static.stopConstants.frozenSource
     actually RED: static.stopConstants.frozenSource
  RED AS EXPECTED [live] - the documented #leftmostTab preset no longer maps to a tab type
     expected RED: tabs.getTabIds.allDocumentedPresets
     actually RED: tabs.getTabIds.allDocumentedPresets
     evidence: tabs.getTabIds.allDocumentedPresets=FAIL checked=28 bad=["leftmostTab"]
  RED AS EXPECTED [live] - switchState with an unknown name throws instead of returning undefined
     expected RED: misc.switchState.missingNameIsUndefined
     actually RED: misc.switchState.missingNameIsUndefined
     evidence: misc.switchState.missingNameIsUndefined=FAIL typeof="undefined" value=undefined error="ACtl.switchState: no such switch."

[TEETH] TEETH PROOF: PASS (5 mutations, 0 without effect)
```

Two facts about this proof, because both were learned the hard way (see
`Test/ac_api_conformance.findings.md` section 9): a live mutation must edit `sw_core_bundle.js`, not
only `file77.js`, because that is the file whose `W()` the browser loads; and a mutation that reaches
no live file is reported as such instead of being scored "no teeth", which would blame the judge for
the harness's own mistake.

Self-check (offline, five mutation probes: error-contract format, getTabIds preset, switchState
missing name, var round trip, background userAPI pin):

```
[SELF-CHECK] every assertion is capable of going RED
API CONFORMANCE SELF-CHECK: PASS
```

## 7. Baseline and re-run

* Baseline: `Test/ac_api_conformance.baseline.json`. It is the pre-change diff target for the pending
  `runInPageCtx` / subframe work (`Docs/TODO-subframe-injection.md`) and for the background-`ACtl`
  fix (`Docs/TODO-background-actl-hang.md`).
* Diff-only run (prints only what moved, nothing else):

```
  node Test/ac_api_conformance.js 9225 --ext-dir "%TEMP%\opencode\ac-api-head\mv3-build" --baseline Test\ac_api_conformance.baseline.json
```

  which printed, against the recorded baseline (run `rmyau9hul`, the second full run of the same
  build: `API CONFORMANCE: 105 pass, 3 fail, 10 gap`, i.e. the verdicts are stable across runs):

```
---------------- DIFF vs Test\ac_api_conformance.baseline.json ----------------
baseline: {"pass":105,"fail":3,"gap":10,"total":118}
added cases:   none
removed cases: none
changed:       none
```

* Launch the instance (asks nothing, uses its own profile dir under the approved temp root):

```
  node Test/ac_api_conformance.launch.js --cdp 9225 --ext-dir "%TEMP%\opencode\ac-api-head\mv3-build"
```

* Full run:

```
  node Test/ac_api_conformance.js 9225 --ext-dir "%TEMP%\opencode\ac-api-head\mv3-build" --json Test\ac_api_conformance.report.json
```

* Only some cases / list / self-check / teeth:

```
  node Test/ac_api_conformance.js 9225 --ext-dir "<same>" --case tabs.getTabIds
  node Test/ac_api_conformance.js --list
  node Test/ac_api_conformance.js --selfcheck
  node Test/ac_api_conformance.teeth.js          (static mutations)
  node Test/ac_api_conformance.teeth.js --live   (static + live mutations)
```

* The pristine copy under test is rebuilt with:

```
  git archive HEAD mv3-build | tar -x -C "%TEMP%\opencode\ac-api-head"
```

* Exit codes: `0` nothing failed, `1` at least one `[FAIL]`, `2` nothing was measured (no browser,
  no extension, or every case skipped).

## 8. Limits of this report, stated

* `Test/` gained six files (`ac_api_conformance.js`, `ac_api_conformance.teeth.js`,
  `ac_api_conformance.launch.js`, `ac_api_fixture.html`, `ac_api_conformance.findings.md`,
  `ac_api_conformance.report.md`) plus the baseline copy `ac_api_conformance.baseline.json`.
  `Test/README.md`'s generated inventory is refreshed by
  `node Test/_tools_index.js`, which was deliberately NOT run (the file is owned by another work
  stream), so `mh_test` **B59 is RED until someone runs it**. Verified, not assumed:

```
TOOLS INVENTORY: STALE (run `node Test/_tools_index.js`)
  line 175:
    have: - **`ac_api_conformance.teeth.js`** -- (no header comment)
    want: - **`ac_api_conformance.teeth.js`** -- proves the ACtl API conformance suite can actually go RED.
```

  (Quoted with `--` for the em dash in the real output: this file stays ASCII-only.)
  The only stale entry is the teeth tool's description line; refreshing the index is a one-command
  job for whoever owns `Test/README.md`. Nothing else in `mh_test` is touched.
* Offline checks of the delivered files, all green at the time of writing: `node --check` on
  `ac_api_conformance.js` / `.teeth.js` / `.launch.js` (exit 0), `--list` prints 118 cases,
  `API CONFORMANCE SELF-CHECK: PASS`, ASCII-only across every file above.
* `mv3-build/` was not edited by this work, and nothing was committed.
* The three `[FAIL]`s are reproducible: they are the same three in every recorded run
  (`rmyatk18c`, `rmyatqtyq`, `rmyau5975`).
* Findings, byte quotations and the harness-bug history live in
  `Test/ac_api_conformance.findings.md`; this file only carries the delivered verdicts.
