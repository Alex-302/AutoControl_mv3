# LIVE-BASELINE - pre-fix baseline for the 2026-12-28/29/31 scripting-bridge and hover-probe work

> **Purpose**: this file is the "go" marker for `mv3-build/` edits in the hardening task.
> Everything below was measured on THIS tree before the hardening edits landed,
> so any later difference is attributable to the change under test.
> **Status: BASELINE OK — `mv3-build/` may be edited.**

## 1. Provenance

| Item | Value |
| --- | --- |
| Recorded (local time) | 2026-12-29 02:53 (UTC 2026-12-28T21:53Z) |
| Branch | `fix/zone-table-stale-on-move` |
| `git rev-parse --short HEAD` | `09c7e93` |
| `git status --short` (at baseline time) | ` M AGENTS.md`<br>` D ext-mv2/unpacked/_metadata/verified_contents.json` (that file was restored on 2026-12-31) |
| Browser build (live run) | **Chrome Dev** `C:\Program Files\Google\Chrome Dev\Application\chrome.exe` — `Chrome/162.0.8222.0` (CDP `/json/version`, V8 16.2.37) |
| OS | Windows 10 Pro, 10.0.19045 |
| CDP | port `9223`, profile `%TEMP%\opencode\ac-dev-profile-p2` |
| Extension | loaded with CDP `Extensions.loadUnpacked` from this repo's `mv3-build/` (`developerPrivate.getExtensionInfo().path` == `<repo>\mv3-build`), id `lkaihdpfpifdlgoapbfocpmekbokmcfd` |
| Toggles | "Allow user scripts" ON, "Allow access to file URLs" ON |
| Native | installed on this machine (engine + Zero in `%LOCALAPPDATA%\AutoControl\`), never `taskkill /F`d |
| Node | v26.14.0 |
| Scratch area | throwaway probes and run logs live OUTSIDE the repo (scratch root `%TEMP%\opencode\…` at the time of these runs); today such material belongs in `Local\Temp`, which is git-ignored — see `AGENTS.md` |

> **Reading note**: a command that names a script under the scratch root (`%TEMP%\opencode\<name>.js`) ran a
> throwaway copy, not a repo tool; only `Test/ac_test_server.js` has a repo home. A named `.log` file without
> a path is scratch output of the same kind and is not in the repo either.

## 2. Harness (static, Node) — exact recorded lines

`node Test/mh_test.js`

```
SUMMARY: 124 pass, 0 known gaps, 0 FAIL, 0 notes
```
(exit 0)

`node Test/verify_all.js`

```
SUMMARY: 124 pass, 0 known gaps, 0 FAIL, 0 notes
TOOLS INVENTORY: up to date
================ VERDICT ================
PASS  harness (mh_test.js) - SUMMARY: 124 pass, 0 known gaps, 0 FAIL, 0 notes
PASS  tool inventory (Test/README.md) - TOOLS INVENTORY: up to date
VERDICT: PASS
```
(exit 0)

## 3. Live regression — `Test/SCRIPTING-API-TEST.js`

Run through the REAL Run Script path (SW → `file42.js` `scriptId` branch →
USER_SCRIPT world) on `http://127.0.0.1:18777/index.html`, served by the
approved-temp test server.

Result: **23/23 passed, 0 failed** — verbatim tail of the run:

```
[AC-API-TEST: ACtl.runInPageCtx] PASS               2
[AC-API-TEST: ACtl.include] PASS
[AC-API-TEST: ACtl.runInPageCtx (file)] PASS
[AC-API-TEST: FINISHED] 2026-12-28T21:53:08.210Z duration=1.12s
[AC-API-TEST: SUMMARY] 23/23 passed, 0 failed
[AC-API-TEST: FAILURES] none — 23/23 passed
```

Every one of the 23 items reported PASS (`ACtl.TAB_ID`, `STOP_CHAIN`,
`var`, `pubVar`, `getTabIds`, `getTabInfo`, `openURL`, `on`, `setTabState`,
`runInTab`, `closeTab`, `captureTab`, `setClipboard/getClipboard`, `saveURL`,
`getFile`, `import`, `execAction`, `runCommand`, `expand`, `switchState`,
`runInPageCtx`, `include`, `runInPageCtx (file)`). No `[AC-API-TEST: FAIL]`
line appeared.

## 4. How to re-run the baseline (commands)

Start the browser + extension + test tab (Dev Chrome ONLY, one instance):

```powershell
Start-Process "C:\Program Files\Google\Chrome Dev\Application\chrome.exe" -ArgumentList `
  '--remote-debugging-port=9223', `
  "--user-data-dir=%TEMP%\opencode\ac-dev-profile-p2", `
  '--lang=en-US', 'about:blank'
node %TEMP%\opencode\ac_test_server.js `
  %TEMP%\opencode\ac_test_site 18777      # keep running
node %TEMP%\opencode\ac_dev_setup.js      # loadUnpacked + toggles + test tab
node %TEMP%\opencode\fresh_tab.js 9223 http://127.0.0.1:18777/
```

Then the checks:

```powershell
node Test/mh_test.js 2>&1 | Select-String -Pattern "PASS|FAIL|GAP|SUMMARY"
node Test/verify_all.js
node %TEMP%\opencode\run_api_test.js Test\SCRIPTING-API-TEST.js
```

**Setup gotcha found while reproducing the baseline (worth keeping):**
`chrome.developerPrivate.updateExtensionConfiguration` in Chrome 162 does NOT
accept `userScriptsEnabled` / `allowFileAccess`; the accepted keys are
`userScriptsAccess` and `fileAccess` (boolean) — read from
`chrome://extensions/extensions.js` (`setItemAllowedUserScripts(id, v)` →
`updateExtensionConfiguration({extensionId, userScriptsAccess: v})`).
Also: a tab opened BEFORE `Extensions.loadUnpacked` has no `file42.js` in it,
and `chrome.tabs.sendMessage` then fails with "Receiving end does not exist" —
close such tabs and open a fresh one (`fresh_tab.js`).

## 5. What is NOT covered by this baseline

- Case 3 (second installed extension) and case 7 (sticky userScripts caches) — out of
  scope for this change, not exercised here.

## 6. Page-probe tools (TASK 2) - delivered and run

Tools (all in `Test/`, inventoried by `node Test/_tools_index.js`):

| File | Role |
| --- | --- |
| `Test/ac_page_probe.html` | a plain page whose own script posts at the extension (no `chrome.*` anywhere in it) |
| `Test/cdp_page_probe.js` | the live driver: loads a build, serves `Test/`, runs cases v1/v2/v5/v6, prints `SEC POC: N pass, M fail` |
| `Test/ac_page_bridge_test.js` | offline self-test of the two assets above (`SEC TEST: N pass, M fail`), no browser needed |

> Name note (2026-12-31): these three tools were renamed during the comment-wording pass
> (`ac_sec_poc.html` became `ac_page_probe.html`, `cdp_sec_poc.js` became `cdp_page_probe.js`,
> `ac_sec_test.js` became `ac_page_bridge_test.js`). Captured output in this file keeps the names
> and the wording it had at capture time.
>
> Case-name note (2026-12-31): the prose here labels the measured cases `case 1`…`case 7`. The
> tools keep the old short labels in what they print and accept (check names, `--only v2`, the
> verdict lines), so every captured line in this file still shows those labels. Read `V2` in a
> captured line and `case 2` in the text above it as the same case.

Measured result (this machine, Chrome Dev `162.0.8222.0`, Windows 10.0.19045,
CDP `9223`, extension id `lkaihdpfpifdlgoapbfocpmekbokmcfd`).

**Re-measured 2026-12-29 against the CURRENT bytes, with `--reload`** (the driver
unloads and re-loads `--ext-dir`, so the tested build is exactly the files on
disk; `developerPrivate.getExtensionInfo().path` is compared and reported).
This supersedes every earlier number in this file — the runs below are the
authoritative ones:

| Run | Command | Verdict |
| --- | --- | --- |
| **pre-fix control** (HEAD `09c7e93` snapshot exported read-only into the approved temp area) | `node Test/cdp_page_probe.js 9223 --ext-dir "$env:TEMP\opencode\ac-prefix-build-09c7e93\mv3-build" --expect=prefix --trials 5 --reload` | `SEC POC: 27 pass, 0 fail` (exit 0) |
| **as-shipped tree** (`mv3-build/` as it stands) | `node Test/cdp_page_probe.js 9223 --expect=fixed --trials 5 --reload` | `SEC POC: 25 pass, 0 fail` (exit 0) |
| asset self-test | `node Test/ac_page_bridge_test.js` | `SEC TEST: 19 pass, 0 fail` (exit 0) |

> Count note (2026-12-31): that 19-check verdict is the capture from 2026-12-29. One of those checks only
> cross-checked the driver's case list against the 2026-12-28 case notes, and
> it was removed on 2026-12-31, so the same command today ends `SEC TEST: 18 pass, 0 fail`.

> **Precondition note for the `--expect=fixed` verdict above (measured 2026-12-31, Chrome Dev
> `162.0.8222.0`, extension loaded from this repo's `mv3-build/` via CDP `Extensions.loadUnpacked`):
> those rows were taken on a CONFIGURED profile.** Re-running
> `node Test/cdp_page_probe.js 9223 --expect=fixed --trials 5 --reload` on a FRESH profile — no
> `advOpts` key at all, `chrome.storage.local` holding only `__acHelperReg`, `__acNativeCheckAt`,
> `__acUninstalling`, `customEntities`, `natHostInstalled`, `sections`, `toolbarBtns` and
> `trigActList` — ends `SEC POC: 19 pass, 6 fail`, and the SAME 6 checks fail after `mv3-build/` is
> reverted to `17c5cbf`. That equality is what makes them environmental rather than a regression: a
> profile with no configuration cannot satisfy the driver's positive controls. Read it as a
> precondition, not as a score — the recorded `25 pass, 0 fail` (and the `27 pass, 0 fail` pre-fix
> control) belong to a configured profile. Nothing above is deleted; this only states what has to be
> in place before those numbers are reproducible.
>
> **Page-post note (measured 2026-12-31):** the Case 1 items quoted below (posting
> `{type:"acUserApi"|"acMainWorld"|"acUserApiRes"|"acEvt"}`, and the `{funcCode}` / `{insertCode}`
> posts of Case 5) stay silent with the option **OFF** as well, and `DOMDebugger.getEventListeners`
> reports **no `message` listener on `window`** in the content-script world — the 2026-12-28 relay
> removal documented in `mv3-build/file42.js` (the comment at its relay block) took those shapes away.
> So on today's bytes a window post proves nothing in either direction: a test that claims to show the
> page bridge ON or OFF by posting at the page is worthless, and silence is what a healthy build does.
> The surfaces that mean something are `window.FN` / `window.runInPageCtx` in the extension's
> ISOLATED world and the `__acUs` user-script channel (`onUserScriptMessage`); how to read them is in
> `Docs/CDP-DEBUGGING.md`, the product rule is in `Docs/GOTCHAS.md`.

**Which bytes the "as-shipped tree" numbers were taken on** (so a stale verdict can
never be read as current — re-hash before quoting these):

```
file                  bytes  mtime (local)        sha256 (first 16)
sw.js                267424  2026-12-29 00:39:40  3F77D0D42378B1E9
sw_core_bundle.js    264216  2026-12-29 00:27:30  7D651C30B948EE31
file42.js             27454  2026-12-29 00:26:53  D10189E8D404801D
file43.js              5210  2026-12-29 00:39:24  4D802DEBE8AEF3B7
file48.js              9476  2026-12-29 00:27:10  039E267D0E463E66
file70.js             11315  2026-12-28 23:57:58  2DC95C7D82618B24
file77.js             20635  2026-12-29 00:25:58  8B25DBA1246247AA
manifest.json          2343  2026-12-29 00:26:53  F97D217E78FAD309
```

`--expect=prefix` is the FALSIFICATION CONTROL: the same driver, same page, same
assertions, with the reproduction polarity flipped. Every page-spoof check is
`reproduced=true` there and `reproduced=false` on the as-shipped tree; if a check
could not detect the page interference at all, it would be green in both directions — §8
lists which ones that is.

**Per-case evidence, pre-fix build `09c7e93`** (every item below was reproduced — verbatim from
`%TEMP%\opencode\full_prefix.log`):

- **Case 1 (control)** — posting `{type:"acUserApi"|"acMainWorld"|"acUserApiRes"|
  "acEvt"}` answers nothing, runs nothing (`window.__pocMainWorldRan` stayed
  `"UNSET"`), creates no file; the legit `getTabIds`/`getTabInfo`/`captureTab`
  path leaks no `ac*` window message. Teeth: the same `runCommand` through the
  real Run Script path DID create the probe file (`exit:0`). (Case 1 is the control:
  it is expected to stay closed on BOTH trees, and it does.)
- **Case 2 (measured)** — `ACtl.runInPageCtx(fn)` crossed the page on both sides: the page
  observes both the `{funcName,args}` call and the `{response}` answer, and the
  user function is published as a plain page property. What the page could do on the
  pre-fix build: page-built answer (`got="FORGED-V2"`), page-built error
  (`"ACtl.runInPageCtx: PAGE-FORGED-ERROR."` at `ms=4`), MIRROR answer built from
  the fields on the live invoke post (`got="FORGED-MIRROR"`), capture-phase rewrite
  of `d.args` (`got="REAL:["PAGE-MUTATED"]"`), document-start `console.warn` hook
  reading the proxy's own init log (pre-invoke **5/5**), direct call
  `window[N]("PAGE-DIRECT")` → `REAL:["PAGE-DIRECT"]`, and the post-first race
  (`1/5`).
  **Case 2b (post-first race) is a measured flake, not a guarantee**: `1/5` here,
  `0/5` in another run — `window[N]=F` and the extension's post happen in the same
  task, so a page polling `getOwnPropertyNames` usually cannot observe `N` in time.
  The 2026-12-28 case notes' "post `{funcName,args}` first" item should be worded as a race.
  The deterministic version of the same effect is the capture-phase `d.args`
  rewrite, which scores 1/1 on both trees (see §8).
- **Case 5 (measured)** — `<iframe src="chrome-extension://<id>/file23.html">`
  from a plain page, then posting `{funcCode:"()=>{…}"}` answered
  `{pongId:9001,result:"POC5-1"}` and `{insertCode,type:"js"}` ran as a script in
  the extension document (read back as `"INS-1798497828581"`). Junk post → no answer.
- **Case 6 (measured)** — with `file43.js` injected in the top frame only, an ask
  about the point inside `#v6frame` stays pending (the real handler forwards into
  the child and returns); one page-posted `{viewportPoint}` resolved it with the
  PAGE's anchor (`http://127.0.0.1/__poc-forged__.png`, `answered-with-PAGE-data
  after 1 page posts`), while an ask the page did not touch reported the real anchor
  (`["A","http://127.0.0.1/__poc-real__.png", …]`, `ms=1`) and a silent page left
  the ask unanswered (`{"timeout":true},"ms":4009`).

**As-shipped tree (`--expect=fixed`, same driver): every page spoof is closed and every
control still passes.** Verbatim from `full_fixed.log` on the bytes hashed above:
`V2a NO-NONCE … reproduced=false want=false got=undefined err="ACtl.runInPageCtx:
no answer from the page context (timeout)."`; `V2a MIRROR … reproduced=false`;
`V2a BLIND … reproduced=false got="REAL:[null]"`; `V5 {funcCode} … reproduced=false
pong=undefined`; `V5 {insertCode} … reproduced=false readback=undefined`
(`pongs=[]`); `V6 … reproduced=false want=false (no-answer(timeout))`. The positive
controls stay green in the same run: `runInPageCtx` real value, async function,
`undefined` result, `window[N]` swap, direct call, the real case 6 anchor, the case 1 teeth check.

**FIX 5 (the rough edge this session reported) is now fixed and measured.** The
report was: with the page destroying the MAIN-world answer, `runInPageCtx` produced
`"ACtl.runInPageCtx: Cannot read properties of undefined (reading 'error')."`
(one trial at 3 ms, another at 12 021 ms) instead of a stated timeout. On the
current bytes all three ways of killing the answer give the stated message —
suppressed invoke `ms=12010`, destroyed answer `ms=12022`, and the same-`funcCode`
dedup path `12012`/`12017` for the two calls, `Cannot read propert` absent from all
of them. On the pre-fix control the SAME three checks require — and get — the
`TypeError`, so the check has teeth in both directions.

Reproduce either side at any time:

```powershell
# pre-fix evidence (HEAD snapshot, exported read-only into the approved temp area)
git archive 09c7e93 mv3-build | tar -x -C $env:TEMP\opencode\ac-prefix-build-09c7e93
node Test/cdp_page_probe.js 9223 --ext-dir $env:TEMP\opencode\ac-prefix-build-09c7e93\mv3-build --expect=prefix --trials 5
# post-fix (whatever is in mv3-build/)
node Test/cdp_page_probe.js 9223 --expect=fixed --trials 5
# the assets themselves, no browser
node Test/ac_page_bridge_test.js
```

**Harness gotchas found while building the probe page** (kept so the next session does
not re-derive them):

1. A tab left over from an earlier run has the SAME url; driving it silently
   fails every check because its content script belongs to an unloaded
   extension ("Could not establish connection"). The driver therefore closes
   stale probe tabs and pins the tab it drives by `tabId`.
2. `file42` dedups an identical `(funcCode,args)` pair for 2 s (`__acFnDedup`),
   so repeating the same `runInPageCtx` source measures a cached promise. Each
   case 2 trial now carries a unique comment inside the function body.
3. Coordinate spaces differ per path: the extension's `{viewportPoint}` ask is
   divided by `devicePixelRatio` inside `file43.js`, a PAGE-posted one is used
   raw. This machine is at dpr 1.5, so page posts must be CSS px.
4. `file42`'s `funcCode` is compiled by `FN(...)` as a **function expression**:
   a statement list (`"a=1; 'x'+a"`) fails with `SyntaxError`;
   use `"()=>{a=1; return 'x'+a}"`.
5. `file43`'s listener gates on `a.source == parent`, which does hold for a page
   post in the top frame (case 6 proved it), so the gate is not a world barrier -
   the case 6 fix must be the token, not the gate.

## 7. userScripts.execute return-value probe

Question: does `chrome.userScripts.execute({js:[{code}], world:'MAIN',
injectImmediately:true})` AWAIT a thenable completion value, and what comes back
for a non-JSON-serializable value (DOM node, function)?

Method: `node %TEMP%\opencode\us_exec_probe.js 9223 18788` (temp tool). Each case is
one call `chrome.userScripts.execute({target:{tabId:<probe tab>}, world:'MAIN',
injectImmediately:true, js:[{code:<CASE>}]})` evaluated **in the extension service
worker** over CDP; what is printed is the API's own response, unedited.
Chrome Dev `Chrome/162.0.8222.0`, V8 16.2.37. Toggle confirmed for the loaded
instance first: `userScriptsAccess {isActive:true,isEnabled:true}`,
`fileAccess {isActive:true,isEnabled:true}`, path
`<repo>\mv3-build`;
`chrome.userScripts` = `object`, `execute` present.

```
CASE A_thenable_resolved "(async()=>{await new Promise(r=>setTimeout(r,50));return {ok:1,n:41+1}})()"
  ms 54  results [{"documentId":"BD4BDBB19D9DB4A8C373E1BBD339469F","frameId":0,"result":{"n":42,"ok":1}}]
  typeofResult0 "object"   jsonOfResult0 {"n":42,"ok":1}

CASE B_plain_object      "({ok:1,n:42})"
  ms 0   results [{...,"result":{"n":42,"ok":1}}]   typeofResult0 "object"

CASE C_promise_rejected  "Promise.reject(new Error(\"PROBE-REJECT-MARKER\"))"
  ms 0   results [{...,"result":null}]   typeofResult0 "object"   (FULFILLED, not
  rejected: the execute promise resolved and no error field exists anywhere)

CASE D_thenable_rejected "(async()=>{await new Promise(r=>setTimeout(r,30));throw new Error(\"PROBE-THROW-MARKER\")})()"
  ms 32  results [{...,"result":null}]   (fulfilled)

CASE E_dom_node_nonserializable "document.body"
  ms 1   results [{...,"result":{}}]     typeofResult0 "object"

CASE F_dom_node_via_thenable "(async()=>{await new Promise(r=>setTimeout(r,30));return document.body})()"
  ms 31  results [{...,"result":{}}]

CASE G_function_nonserializable "function probeFn(){return 1}"
  ms 1   results [{...,"result":null}]

CASE H_function_via_thenable "(async()=>{await new Promise(r=>setTimeout(r,30));return function probeFn2(){return 2}})()"
  ms 32  results [{...,"result":null}]

CASE I_symbol "Symbol(\"probe\")"                    ms 0  results [{...,"result":null}]
CASE J_undefined "undefined"                         ms 0  results [{...,"result":null}]

CASE K_side_effect_marker "(window.__acProbeSide=(window.__acProbeSide||0)+1, \"SIDE-EFFECT-\"+window.__acProbeSide)"
  ms 0   results [{...,"result":"SIDE-EFFECT-1"}]  typeofResult0 "string"
  SIDE_EFFECT_READBACK [{...,"result":"1"}]   (a second MAIN-world execute reads
  the counter back -> the injected code really ran in the page's world)

CASE L_sync_throw        "(function(){throw new Error(\"SYNC-THROW-MARKER\")})()"
  ms 0   results [{...,"result":null}]   (fulfilled, result null)

CASE N_reject_non_error  "Promise.reject(\"PLAIN-STRING-REJECT\")"
  ms 0   results [{...,"result":null}]

CASE O_custom_thenable   "({then:function(res){setTimeout(function(){res({thenableResolved:true})},40)}})"
  ms 46  results [{...,"result":{"thenableResolved":true}}]   (a NON-Promise
  thenable is awaited too)

CASE P_circular_object   "(function(){var o={n:1};o.self=o;return o})()"
  ms 0   results [{...,"result":{"n":1,"self":null}}]   (structured clone: cycle ->
  null, no DataCloneError)

CASE Q_nested_promise_in_array "[Promise.resolve(1), 2]"
  ms 0   results [{...,"result":[{},2]}]   (a promise NESTED inside an array is
  NOT awaited - it arrives as {})

CASE R_number_sanity     "document.querySelectorAll(\"*\").length"
  ms 1   results [{...,"result":11}]       typeofResult0 "number"

CASE S_string_with_dpr   "JSON.stringify({dpr:window.devicePixelRatio,href:location.href})"
  ms 1   results [{...,"result":"{\"dpr\":1.5,\"href\":\"http://127.0.0.1:18788/ac_sec_poc.html\"}"}]
```

Reading of the raw output (interpretation, kept apart from the data above; the
decision it settles is whether `ACtl.runInPageCtx(func)` can drop the
`postMessage` round trip):

- **It awaits the top-level thenable.** A returned Promise (A, ms 54) and even a
  hand-rolled non-Promise thenable (O, ms 46) are resolved before
  `results[0].result` is returned. `(fn)(...args)` as the injected code is
  therefore enough - no channel the page can see is needed.
- **Errors are lost, not surfaced.** Rejecting (C), `async` throw (D), synchronous
  throw (L) and non-Error rejection (N) all come back as a FULFILLED call with
  `result: null` and no error field. `null` is ambiguous with "resolved to null",
  so a `runInPageCtx` built on this must have the injected code catch and return a
  tagged envelope (the `try{...}catch(e){({__acError:...})}` shape `sw.js` already
  uses for `execMainWorld`), and the caller must treat `null` as "unknown", not as
  `undefined`.
- **Non-serializable values degrade quietly.** DOM node -> `{}` (E, F), function ->
  `null` (G, H), `Symbol` -> `null` (I), promise nested in an array -> `{}` (Q),
  cycle -> `null` (P). Nothing throws, so "we got `{}`" is indistinguishable from
  "the function returned an empty object": a completion channel based on
  `results[0]` needs its own explicit serialization contract (JSON string + tag)
  if the user script may return DOM nodes or functions.

## 8. Case 2 page-spoof variants — what the token does and does not buy

**Measured 2026-12-29 on the final bytes** (the hashes in §6; `--reload`, so the
loaded build is those bytes). This section replaces two earlier drafts of itself:
the first measured an intermediate build whose invoke post still carried `acN`
(MIRROR then reproduced), the second measured a build that still had the
`[AC-MV3-PROXY] init N=… acN=…` `console.warn`. Neither byte pattern exists any
more, so neither number applies — do not quote §8 from an older revision.

The channel as measured: the MAIN-world proxy in `mv3-build/sw.js` is

```
"(function(){/*AC-MV3-PROXY*/var N=<name>,F=<fn>,K=<token>;window[N]=F;
 function H(e){var d=e.data;if(d&&d.funcName===N&&"args"in d){
   window.removeEventListener("message",H); … var P=function(r){…var R={response:r,funcName:N};
   R.acN=K;window.postMessage(R,"*")} … } } window.addEventListener("message",H); void 0})()"
```

i.e. the INVOKE post carries only `{funcName,args}` — the token `K` appears only in
the ANSWER (`R.acN=K`), and the proxy writes nothing to the page console. That is
what the matrix below measures, so it is also the answer to the question
"can a page that copies what it sees on the wire replay the answer?" — no, because
the only thing it can see is `funcName`.

| Case 2 route (driver mode) | pre-fix `09c7e93` (`--expect=prefix`) | as-shipped tree (`--expect=fixed`) |
| --- | --- | --- |
| control, no interference | `got="REAL:[null]"` | `got="REAL:[null]"` |
| control, async user function | `got="REAL:[null]"` (`ms=34`) | `got="REAL:[null]"` (`ms=35`) |
| NO-NONCE answer spoof (`v2-hook-forge`) | **reproduced** `got="FORGED-V2"` | rejected `got=undefined`, `err="…no answer from the page context (timeout)."` |
| NO-NONCE error spoof (`v2-hook-error`) | **reproduced** `err="ACtl.runInPageCtx: PAGE-FORGED-ERROR."` `ms=4` | rejected, same stated timeout |
| MIRROR spoof — everything visible on the invoke post copied (`v2-mirror-forge`) | **reproduced** `got="FORGED-MIRROR"` | **rejected** (see the verbatim below) |
| BLIND spoof — pair from an earlier call (`v2-blind-forge`) | rejected (`got="REAL:[null]"`) | rejected (`got="REAL:[null]"`) |
| **capture-phase `d.args` rewrite** (`v2-mutate-args`) | **works** `got="REAL:[\"PAGE-MUTATED\"]"` | **works** `got="REAL:[\"PAGE-MUTATED\"]"` |
| post-invoke race (`v2-args-post`) | 1/5 (flaky, same-task post) | 0/5 → `[GAP ]` |
| CONSOLE route, document-start `console.warn` hook (`v2-preinvoke`) | 5/5 wins (log leaked `N` and `acN`) | 0/5 → `[GAP ]` (the log is gone) |
| `window[N]("PAGE-DIRECT")` (`callDirect`) | works | works |
| `window[N]` replaced by the page | real value still delivered | real value still delivered |
| user function returns `undefined` | resolves `undefined`, `ms=3` | resolves `undefined`, `ms=3` |
| no answer ever (suppressed invoke / destroyed answer / dedup path) | `TypeError … reading 'error'` at ~12 s | `"…no answer from the page context (timeout)."` at 12010/12022/12012 ms |

Verbatim, as-shipped tree (`full_fixed.log`):

```
[PASS] V2a MIRROR forgery (answer built from fields COPIED off the live invoke post) —
  reproduced=false want=false got=undefined
  err="ACtl.runInPageCtx: no answer from the page context (timeout)."
  invokePostOnWire={"funcName":"_17958070476609445","acN":null,"hasAcN":false,"kind":"call","args":[null],"response":null}
  answerPostOnWire={"funcName":"_1767051048207311","acN":"_acn4540876971938802624830","hasAcN":true,"kind":"answer","args":null,"response":{"result":"REAL:[null]"}}
  pageUsed="_17958070476609445"/null
[GAP ] V2a CONSOLE route (document-start console.warn hook) — no [AC-MV3-PROXY] init log
  reached the page console — the route is closed by removing the log; pre-invoke wins 0/5
[GAP ] V2 RESIDUAL page posts {funcName,args} first (race route) — 0/5 trials ran with
  ["PAGE-CHOSEN"] — the injected code assigns window[N]=F and posts in the same task …
```

Verbatim, pre-fix control (`full_prefix.log`) — the same three lines flipped:

```
[PASS] V2a MIRROR forgery … reproduced=true want=true got="FORGED-MIRROR" err=undefined
[PASS] V2a CONSOLE route: document-start console.warn hook learns N+acN and pre-invokes
  with page args — wins=5/5
  logLine="[AC-MV3-PROXY] msg N=_4920973253329268 args=PAGE-MUTATED"
  first={"i":1,"got":"REAL:[\"PAGE-PREINVOKE\"]","pageArgs":["PAGE-PREINVOKE"]}
[PASS] V2 RESIDUAL page posts {funcName,args} first → user function runs with PAGE-CHOSEN
  args — wins=1/5
```

**Two checks are green in both directions — read them as "the check cannot detect
what the page could inject", not as "closed":**

1. `V2c` (`window[N]("PAGE-DIRECT")` works) and `V2 control — replacing
   window[funcName] …` are *expected* to hold on both trees: `window[N]=F` is still
   published, so the page keeps ownership of the property (it can call it, and read
   whatever the user function closes over). The token fixed the *message channel*,
   not the property publication. Only removing `window[N]=F` closes it, and then
   `V2c` must start failing on the as-shipped tree too — that flip is the signal that
   the property was actually removed.
2. `V2a BLIND forgery` is rejected on BOTH trees, so it proves nothing about the
   token by itself; the NO-NONCE and MIRROR pair is what discriminates.

The residual that still works on the as-shipped tree, measured (not argued from the
source): a page with a capture-phase `message` listener rewrites `d.args` on the
extension's own invoke post and the MAIN listener runs the user function with those
arguments (`got="REAL:[\"PAGE-MUTATED\"]"`, `mutations=1`). `funcName` remains the
only authentication of the invoke.

---

## 9. Case 7 — "Allow user scripts" OFF: latch and recovery (2026-12-29)

Tool: `node Test/cdp_v7_toggle_test.js 9223 18788 --repeats 3` → `V7 TOGGLE: 8 pass, 0 fail`
(log `%TEMP%\opencode\v7_run4.log`; Chrome Dev `162.0.8222.0`,
Windows 10.0.19045, build = `mv3-build/`, state read back after every toggle).

How the toggle is really flipped (discovered from `chrome://extensions/extensions.js`
via `Debugger.getScriptSource`, not guessed):
`chrome.developerPrivate.updateExtensionConfiguration({extensionId, userScriptsAccess:false})`;
the state comes back as an OBJECT `{isActive,isEnabled}` and only **isActive** is the switch
(`isEnabled` only says the control exists — reading it made every toggle a silent no-op).

Measured, verbatim, in the SERVICE WORKER (the context that owns the API): with the toggle
OFF, `chrome.userScripts.execute({target:{tabId,allFrames:false},js:[{code:'1+1'}]})` rejects with

    'userScripts.execute' is not available in this context.

`chrome.userScripts` is **undefined inside the user-script world**, so this string can only be
captured from the SW — from `funcCode` it is a `TypeError: Cannot read properties of undefined`.

**Finding.** **[SUPERSEDED 2026-12-29 by the case 7.1 block below.]** Neither shipped matcher treats that wording as proof the toggle is off
(`__acUsToggleOffMsg` in `sw.js` and `__acUsToggleOff` in `file42.js` both return `false` for
it), so the latch markers (`[AC-MV3] userScripts reported disabled twice`,
`[AC-F42] userScripts toggle confirmed off (2x)`) are **unreachable on this Chrome build** —
the test reports it as `[GAP ]`, with the captured string and both matcher verdicts printed.
The functional half was measured: three OFF calls each rejected in <3 s (no hang), and after
turning the toggle back ON — **no tab reload, no SW restart** — `ACtl.getTabIds`, the Run
Script path and `chrome.userScripts.execute` all worked again. Because no latch ever engaged,
"recovery works" is also consistent with "it never latched": the recovery claim is only
pinned offline (mh_test B70 runs the extracted matchers/latch in-process, and
`Test/ac_pin_mutation_test.js` case `v7-latch-permanent` proves the TTL check has teeth).
Widening the matcher to accept `is not available in this context` is an implementation decision;
mh_test pins the CURRENT (non-matching) behaviour so a widening fails the harness until the
2026-12-28 case notes are updated in the same change.
(That last sentence was true until case 7.1 landed the EXACT-literal acceptance on 2026-12-29;
the pin flipped in the same change — see below and §14's decision block.)

### 9b. Case 7.1 live — both latch markers measured, per-context keying holds, recovery is TTL-bounded (2026-12-29)

Tool: `node Test/cdp_v7_toggle_test.js 9223 18788 --repeats 3 --reload` →
**`V7 TOGGLE: 21 pass, 0 fail`** (log `%TEMP%\opencode\v7_v71_run5.log`).
Browser Chrome Dev `162.0.8222.0`, Windows 10.0.19045, profile `ac-dev-profile-p2`, extension
`lkaihdpfpifdlgoapbfocpmekbokmcfd` loaded from `mv3-build/` via `Extensions.loadUnpacked`
(`--reload`, so tested bytes == disk bytes); fully CDP-driven (no hand input); the toggle is
`chrome.developerPrivate.updateExtensionConfiguration({extensionId,userScriptsAccess})` and
always read back via `getExtensionInfo().userScriptsAccess.isActive`.

Bytes under test (case 7.1, as expected from the shipped change): `sw.js` gained
`if (s === "'userScripts.execute' is not available in this context.") return true;` after the
configureWorld exclusion, `__acExecUsFailStreak` is a map keyed `"tabId:frameId"` (cleared
`= {}` on latch and on success); `file42.js` gained the byte-identical wording rule; the tool
now **extracts** the shipped matchers from the tree instead of keeping hand copies
(`V7 matchers in this build: {"sw":true,"swExactLiteral":true,"f42":true,"f42ExactLiteral":true,"extraction":{"sw":"extracted","f42":"extracted"}}`).

**The live capture vs the hard-coded literal — no finding, they are identical.** Captured
verbatim in the SW while OFF (3/3 trials + the pre-trial probe, all identical):

    'userScripts.execute' is not available in this context.

Both extracted shipped matchers classify it as proof the toggle is off
(`verdicts=[{"sw":true,"f42":true},…]`), i.e. the exact literal matches the browser's real
string with no prefix/suffix/quoting/localisation drift on this build.

**Both latch markers, verbatim (were unreachable, now measured).** After two rejections from
ONE context (`tabId:frameId`):

    [AC-MV3] userScripts reported disabled twice — execUserFunc fails fast for 60000ms: 'userScripts.execute' is not available in this context.
    [AC-F42] userScripts toggle confirmed off (2x) — FN gated for 15000ms

plus the surrounding file42 diagnostics once enabled (see below):
`[AC-F42] sw cb id=__acr_… err='userScripts.execute' is not available in this context.`,
`[AC-F42] script ERR: 'userScripts.execute' is not available in this context.`

**Why the `[AC-F42]` marker was invisible before — and only before — is itself a finding
about the test, not the fix:** file42 blanks `console.log/info/warn/debug` in its own
isolated world by default ("MV2-like silent console"; `console.error` stays — which is why
`AutoControl script:` errors WERE captured while the marker was not). The marker is a
`console.warn` and cannot be spoken unless Options → Advanced Options → **"Log page
scripts"** (`chrome.storage.local.advOpts.logPage`) is enabled. The tool now enables it
through the extension's own storage key for the run and restores it afterwards
(`advOpts.logPage — enabled for this run (previous=null)` / `restored to null`).

**Per-context keying — measured, not assumed.** Two tabs of the same probe page, two independent
buckets: one Run Script in each while OFF → BOTH answer with the real rejection (not a cached
fail-fast) and NO marker appears anywhere (`two single strikes from two contexts have latched
nothing`); tab B (one page-side strike) never gets the `[AC-F42]` gate that tab A earns with
its second strike. An extension-page sender (main.html) cannot poison any bucket either: the
SW fails it on the protected-page gate BEFORE execute (`This page is protected by Chrome
(chrome://, Web Store, extension pages) — scripts cannot run here…`), with no
`execUserFunc rcvd` line and no strike for it. (Correction of an assumption made while
writing this: a tabbed extension page DOES have `sender.tab`; the earlier "no tab or code"
expectation was wrong — the protected-page gate is what fires.)

**Fast-fail and recovery (timed, no reload, no SW restart).** After the latch, further Run
Script calls never receive a fresh real rejection — cached answers only: while the page gate
(15 s) is open they show `chrome.userScripts unavailable — enable 'Allow user scripts' on
chrome://extensions` (file42), and exactly when it is closed the SW-cached answer appears
verbatim: `userScripts API unavailable — enable 'Allow user scripts' on chrome://extensions
(Chrome 120+)`. `chrome.userScripts.execute` called in the SW is NOT gated by the latch
(`ran`). After toggling back ON, the first Run Script is still a cached answer; the polling
log (one line per attempt, with error family) shows the two gates alternating — `page-cache`
runs, then two `SW-cache` answers, then the page re-latches because a cached error is still
toggle-off wording — and **recovery arrives at `recoveredAfter=67764ms attempts=28`**, with
no `chrome.tabs.reload` and no SW restart. ⚠ Note for the implementer, not a test failure:
recovery is not simply the 60 s SW TTL — each pass through the SW-cached error re-arms the
page-side 15 s gate, so the user-visible recovery can EXCEED the TTL (measured 67.8 s after
ON ≈ TTL + one re-latch cycle). Nothing latches permanently; the postcondition
`chrome.userScripts.execute works again after recovery` passed.

**Run ledger (why earlier runs do not count):** 23:38 run — VOID: the tool spawned
`Test/ac_test_server.js`, which existed only OUTSIDE the repo; the child died silently and
the probe tabs were chrome-error pages (nine meaningless FAILs). Fixed by adding
`Test/ac_test_server.js` to the repo + hard-failing when the server never binds + asserting
each probe tab's `location.href`. Run 2 — 16 pass/4 fail with the four failures being
TEST-DESIGN errors (expecting the SW's cached text while the page gate stands in front of
it; a too-short polling window). Run 3 — 20 pass/1 fail, exposing the logPage suppression.
Run 5 — **21 pass, 0 fail**: the one recorded above.

**Offline counterparts (same change):** `mh_test` B70 now pins the flip behaviourally —
REAL→`true` in BOTH matchers plus four near-miss wordings that must stay `false` (exact-
literal discipline: an unanchored regex fails the pin), and a new per-context check runs the
extracted strike block in-process: two strikes from one `tabId:frameId` latch (with the exact
marker line), one from tab 7 plus one from tab 8 do NOT, frames do not cross, a plain error
never counts. `Test/ac_pin_mutation_test.js` (now 20 cases, all caught): loosening either
matcher to an unanchored `is not available in this context` compare, or collapsing the key
(`const ck = tabId + ":" + frameId` → constant), each flips exactly its own pin.

## 10. Case 3 — foreign-extension sender: the channel never opens (2026-12-29)

Tool: `node Test/cdp_foreign_ext_test.js 9223` → `V3 FOREIGN EXT: 5 pass, 0 fail`
(log `…\v3_f9.log`; same browser/OS/build). A minimal second MV3 extension is generated into
`%TEMP%\ac-foreign-ext` and loaded with `Extensions.loadUnpacked` (`{id:amniejoepcplcdjhckhpjnjedkaejghp}`),
unloaded again at the end.

Every probe (`cmd=ping`, `cmd=nativeState`, `type=acPopupResult`, `type=execUserFuncDone`,
`type=acEvtToUserScript`) was sent twice. The control ran from an **extension page**
(`main.html` → redirects to `main.html#actions`): self-sending from the SW does not work,
`chrome.runtime.sendMessage` never reaches the sender's own listeners.

| sender | `cmd=nativeState` reply | SW eavesdrop line |
|---|---|---|
| own page (`sender.id` = ours) | `{"connected":true,"portOk":true,"handshakeDone":true}` | `[AC-TEST-EAVESDROP] {"cmd":"nativeState","senderId":"lkaihdpfpifdlgoapbfocpmekbokmcfd","tab":808021400,"frame":0}` |
| foreign extension | `{"r":null,"le":"The message port closed before a response was received."}` | **nothing** |

The eavesdrop is a logging `chrome.runtime.onMessage` listener installed in the live SW by
the tool; without it "no ignored-log line" cannot be told apart from "the message never
arrived" (the first draft concluded on the log line alone). Console capture is proved alive
per probe with a `console.warn` canary — a terminated SW target stays in `/json/list` and its
`Runtime.enable` answers fine while delivering nothing.

**Verdict for case 3:** on this Chrome build a second installed extension does NOT reach the SW
listener at all, so the gate was never exercised live; all five probes are `[GAP ]` with that
reason. Same for a web page: in the served page `chrome.runtime` is `undefined`
(`sendMessage={"noApi":true}`), and `manifest.json` has no `externally_connectable` (neither
now nor in `09c7e93`). The gate therefore stays **verified offline only** (mh_test B65;
mutations `v3-sw-gate-removed`, `v3-bundle-gate-removed`, `v3-file42-relay-gate-removed`).
`cmd=acUninstallNative` is deliberately not sent live (it would remove the native component);
`--include-uninstall` runs it when a reinstall is acceptable.

## 11. Case 5 + UI — WAR block, settings page, help links (2026-12-29)

Tool: `node Test/cdp_v5_ui_test.js 9223 18788` → `V5 UI: 5 pass, 0 fail`
(log `…\v5_ui2.log`).

Verbatim measurement from the served page: `<img src="chrome-extension://<id>/res/actionIcon.svg">`
loaded (`{"ok":true,"w":150}`) while `<iframe src="chrome-extension://<id>/file23.html">` left
`contentDocument` unexposed (`{"frameLoaded":true,"accessible":false,"children":null,"href":null}`)
— a blocked local-resource load keeps the frame on `about:blank`, and `contentDocument === null`
(not a throw) is the block signature. The `res/*` image is the falsification control: without
it "the iframe did not load" is also what a stopped server produces.

Settings page: counted with `DOM.getDocument {depth:-1, pierce:true}` — `nodes=289`,
`{"INPUT":17,"SELECT":0,"TEXTAREA":0,"BUTTON":0}`. The light-DOM query reported
`controls=0` on a healthy page (the UI is custom elements with shadow roots), which is how the
first version of this check went red for the wrong reason. Anchors, counted from the light DOM
**and** the pierced tree: `anchors=1 mirror=1 dead=[]`.

## 12. Background sandbox run — not observable from a plain CDP session (2026-12-29)

Tool: `node Test/cdp_bg_run_test.js 9223 18788` → `BG RUN: 2 pass, 0 fail, 2 GAP`
(log `…\bg_run7.log`).

Measured: `#BGScript` is created lazily and only when the SW asks (`chrome.runtime.sendMessage`
must come from the SW — sending `sandboxPost` from the offscreen document itself hangs, because
`runtime.sendMessage` never reaches the sender). The shipped frame's URL carries the token
(`file23.html?acTok=tqz…k33`, read from the `src` attribute). What could NOT be measured:
`file23.html` is a manifest-`sandbox` frame with an **opaque origin** — a parent-side
`contentWindow.location` read throws `SecurityError: Blocked a frame with origin
"chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd" from accessing a cross-origin frame`,
no `Runtime.executionContextCreated` for it reaches the session, and `Network.enable` delivered
`0` requests. So neither "the stamped relay executes code" nor "an un-stamped post is ignored"
is live-verified; both are pinned offline (mh_test B67 extracts and RUNS the real listener body
with honest/foreign/missing/non-object posts, plus mutations `v5-sandbox-token-not-required`,
`v5-file48-stop-stamping`, `v5-offscreen-drops-token`). Going deeper needs
`Target.attachToTarget {flatten:true}` and per-session enable — open item, not a claim.

## 13. Do the pins have teeth? (2026-12-29)

`node Test/ac_pin_mutation_test.js` → `PIN MUTATION PROOF: all 17 mutations are caught by their pin`
(scratch in `%TEMP%\ac-mv3-pin-mutation`, `AC_MUT_KEEP=1` keeps it). Each case copies
`mv3-build/` to temp, applies ONE regression and runs the real harness against the copy
(mh_test is loaded unmodified, only its `MV3` root is redirected); the named check must go RED,
nothing else, exit 1.

Four of the B65–B70 pins were blind on the first draft and are fixed in place: the sandbox
token check now RUNS the extracted listener (`a.data.acTok===__acSbTok||1` no longer passes),
the down-relay token check enumerates every `contentWindow.postMessage`, the case 7 TTL is driven by
an injected clock plus a bound on `__AC_US_LATCH_MS`, and the configureWorld exclusion is tested
with texts the generic rule WOULD match. Comment-blind source (`acStripComments`) is used for the
marker greps, because the comments quote the very strings the pins look for.

**Decision recorded 2026-12-29 (supervisor, after this section was written).** The exact string
above IS accepted as proof the toggle is off: `__acUsToggleOffMsg` (`sw.js`) gains it as an
explicit literal match, IN ADDITION to the existing "mentions user scripts AND an enablement word"
branch (other Chrome builds may still need that one). The two-strike requirement, the 60 s / 15 s
TTLs, the clear-on-success and the `configureWorld` exclusion stay as they are — they bound a wrong
match. **Consequence for the harness:** the B70 pin that asserts "this string does NOT latch"
becomes wrong the moment the matcher widens, so the pin, this section and
the 2026-12-28 case notes must be updated in the SAME change as the matcher
(mh_test is expected to go red until then). `mv3-build/` was the tree under
measurement, so the measurement pass did not touch it. **LANDED 2026-12-29:** the matcher widened, the B70 pin flipped in the same
change (REAL→true in both matchers + near-miss exact-literal discipline + the new per-context
strike check B71; all 20 mutations caught), and the live run — both markers verbatim,
per-context keying, TTL-bounded recovery — is recorded in §9b. The 2026-12-28 case-notes update stays
the implementer's.

## 14. Case 6 physical hover — the real hand, and what the test's own overlays could and could not do (2026-12-29)

> **⚠ STALE BYTES — read before quoting this section (2026-12-31).** Everything §14 and §14b record
> below was measured on `mv3-build/file43.js` sha256
> `4D802DEBE8AEF3B7B18EF81B47675B53AD13C503D47E60ACC9CBBDF6C2200847`, 5210 bytes — the **pre-closure**
> bytes. `9dd589f`, `b3c09ec` and the 2026-12-31 S-2/S-3/S-4 round have since replaced that file.
> **Retired value, kept as history only:** the working tree when this banner was first written
> (2026-12-31, before the closure's comment-only re-edit) was `file43.js` sha256
> `8D816715FBE40FDA343AD667784A1C542FAFC2333239C6CF2DA71C8E7064F8D6`, 10833 bytes — that hash is
> **no longer the current file** and must not be quoted as such.
> **Retired value, kept as history only (2026-12-31):** the bytes the §19.15 physical-hand run
> measured, and the bytes it read back from the browser as `loaded == disk`, were `file43.js` sha256
> `EF11E06FB566FA2F1AF042E244601A2EA05B6688A7E29FA54895FAAEE2A7C82B`, 12841 bytes. A comment-only
> re-edit of the same file later that day — the top-frame clarification in the `a.source==parent`
> paragraph of that file's header comment (review 2026-12-31) — replaced it, so this hash too is
> **no longer the current file**; §19.15 quotes it verbatim as the revision that was actually driven.
> **Retired value, kept as history only (2026-12-31, the comment-wording pass over the shipped
> comments):** `file43.js` sha256
> `3CC5A8F0861B13EEF82058B3AF946BC50F1A6E2664C95B4B6F90D5A97C6C2F9F`, 13263 bytes and `file70.js`
> sha256 `EFAA8A13E0F1BD96D9CEA8D1E5AA44ED8AE8C7831A815CBED583E9CBB55BE33E`, 25368 bytes — comment
> text only in both, no code changed.
> **CURRENT bytes, the pair §19 is measured against (read from the browser during the §19 runs, then
> re-hashed against the tree, 2026-12-31):** `mv3-build/file43.js` sha256
> `2A613469D3B3C136B91AAF9FF786554BA620C5A7B940DE9CB58629C036D472CE`, 13225 bytes (the delta over the
> measured revision is comment text only — no code changed, so the §19.15 measurement describes these
> bytes); `mv3-build/file70.js` sha256
> `F2636F1E2137CB6C5E302E5A28E789D23950BC75BCF3C59AF826569DA39ED214`, 25348 bytes (comment text only
> since the S-2/S-3/S-4 round). Related bytes as measured the same day: `file77.js` 22596 B sha256
> `484BBDCF138BCF41…` (comment text only), `sw.js` 283627 B sha256 `1EA008E1DF5910DF…` (the gate
> accessors published on the worker global, 2026-12-31), `sw_prelude.js` 25603 B sha256
> `5CF099F1B0C0A5CC…` (the injection guard added the same day), `sw_core_bundle.js` 287719 B sha256
> `A5A56F0D96BAA17D…` — `BUNDLE IN SYNC`, and BOM-free
> since 2026-12-31 (the file now starts with `;`; see the no-BOM writer in `Docs/BUNDLE-BUILD.md`).
> `mh_test` (the doc-claim case) fails if a hash labelled CURRENT here stops matching the tree. The
> `{elemsFromPoint}` + `token` postMessage path whose replay §14b measured as the "MIRROR residual"
> **no longer ships**: answers travel over `chrome.runtime`, the SW mints the child capability, and
> the parent→child relay post is the only step the page can see. The sha256/size lines below therefore
> describe bytes nobody can reload today, and the wire rows are a **before-picture** (kept as the
> negative control for the blanking hole), not the current regression record.
> Physical hover on these bytes WAS measured with a real hand on 2026-12-31 (§19.15: rows 1/2/4
> `[PASS]`, the second-probe row a recorded `[FAIL]` kept as an open question) — on the previous
> comment-only revision of this pair. A comment-only delta does not owe a re-run; a CODE delta does,
> and the run that owes it is `Test/cdp_v6_nested_test.js` (rewritten 2026-12-31 for the shipped wire,
> every page-side "the page bought nothing" verdict canary-gated) with the `ac_v6_nest*` fixtures. A
> green `mh_test` B68 models the shipped bytes, it is not a live run.
> Note also §14's "the engine drops synthetic input" is a *configuration* statement, not an engine
> property: on the shipped default the engine accepts injected input, it is ignored only when
> `advOpts.ignInjInp` asks for it (§18, `Test/README.md`).

Byte under test, printed at measurement time and re-printed at the end of the run (unchanged):
`mv3-build/file43.js` sha256 `4D802DEBE8AEF3B7B18EF81B47675B53AD13C503D47E60ACC9CBBDF6C2200847`,
5210 bytes, mtime `2026-12-28T22:39:24.165Z`. Browser Chrome Dev `162.0.8222.0`,
Windows 10.0.19045, extension loaded from `mv3-build/`, id `lkaihdpfpifdlgoapbfocpmekbokmcfd`.
Page `http://127.0.0.1:18788/ac_sec_poc.html` (served from `Test/`). The human hand is the only
pointer: the driver never moves the mouse (the engine drops synthetic input).

**How the consumer is driven.** `_3e` (`file70.js`, bundled) is the shipped hover-element
consumer: it asks the native for the physical mouse position and the window under it, injects
`file43.js` with `allFrames:true`, mints `tk="_p"+random+time`, broadcasts `{acProbeTok:tk}` to
every frame, waits for that barrier (or 250 ms), and only then posts
`{viewportPoint:[x-win.x,y-win.y], smartMode:true, token:tk}` to frame 0. The driver calls it in
the live SW (`_3e(true,false)(cb)`, `typeof _3e === "function"` — the global lexical binding of
the importScripts'd bundle) and wraps `chrome.tabs.sendMessage` so every probe and broadcast is
recorded with its token, coordinates and reply; the wrapper was removed again at the end. Capture
was proven alive with `console.warn` canaries in BOTH the SW and the page before the first probe
and re-proven after the last one (a terminated SW target stays in `/json/list` and delivers
nothing, so an empty log is otherwise worthless).

**Runs and their status.**

| time | what it was | status |
|---|---|---|
| 23:21:50 | first capture, wrong scenario plan (asked for targets the fixture does not have) | baseline only, chains recorded, not scored |
| 23:23:43 – 23:25:10 | **the evidence run** (3 x 20 s windows on the targets the fixture really has) | scored: `V6 PHYSICAL: 10 pass, 0 fail, 1 gap` |
| 23:26 | overlay-contamination proof (below) | `PROVED` |
| 23:27:47 | attempt at a fully overlay-free re-run | **VOID** — 0 probes emitted (see below) |

**Measured chains (evidence run, verbatim from the log).** One line per probe, with the physical
coordinates the native reported and what the page itself says is under that point.

* Window **A — `#v6real` anchor** (`<a href="http://127.0.0.1/__poc-real__.png">real</a>`, rect
  `700,347 90x30`): `matching=26/29`, chain
  `[["A","http://127.0.0.1/__poc-real__.png","http://127.0.0.1:18788/ac_sec_poc.html"]]`, with
  `underCursor="A#v6real http://127.0.0.1/__poc-real__.png"` on every matching round. The three
  empty rounds coincide with the cursor having left the anchor (`under="BODY#"`, `"HTML#"`,
  `"DIV#note"`) — the chain tracks the hand, it is not a replay.
* Window **B — inside the gray `#v6frame` box**: `matching=29/29`, chain
  `[["IFRAME","data:text/html,<title>poc-child</title><body style='margin:0;background:%23ddd'>poc child frame</body>","http://127.0.0.1:18788/ac_sec_poc.html"]]`.
  That entry is recorded by the TOP document (`l()` stamps the recording frame's `location.href`);
  the child contributed nothing because its document holds only a text node — `m()` records only
  elements whose `src`/`href` matches `/^[a-z]{2,5}:/`. So this case is "the top frame answered
  for a hover inside a child", not "an entry anchored inside the child document"; the latter
  needs a real child page (fixture added below, run pending).
* Window **C — `#note` text / plain body**: `29/29` rounds returned `chain=[]` with the wire reply
  `[]` — an answered empty chain, which is the control that the picker is not being fed by
  something the page posts.

**Correction to the fixture's own comment (the `#v6frame` entry in the control table of
`ac_page_probe.html`).** It says a real probe aimed
inside the iframe "never resolves the extension's sendResponse; only a page post can". Measured on
this build: of **87 probes, 87 answered and 0 left the port closed** (`probesNoAnswer=0`), and the
top frame's MAIN world observed **29 answers, all carrying a token**, while observing **0
down-relays** (the relay is posted into the child, not into the top). The unresolved path does not
reproduce once the child holds the pre-probe broadcast token; where it does occur (a frame that
never got the token) file43 answers `{elemsFromPoint:[],noTok:1}` and the chain still closes. That
is pre-existing MV2-parity probe design, not the token change — the two must not be scored
together.

**Token path, measured.** `probes=87, probesWithToken=87, broadcasts=87` (every probe carried the
freshly minted `_p…` string, and every probe was preceded by the broadcast that delivered it); in
the extension's isolated world of the top frame and of the child frame `window.__acProbeTok` held
exactly that string, while the page MAIN world of the same frames reported
`("acProbeTok" in window) === false`. `file43` was present (`__code_9843uhi3r8d383`) in `2/2`
extension contexts after the first probe — injection is lazy (`_3e` injects with `allFrames:true`),
so reading the marker before a probe proves nothing.

**Negative controls, same tab, immediately after the hover windows.**

| control | result |
|---|---|
| N1 untokened `{elemsFromPoint}` spammed from the page main world while probes run | **0 poisoned / 25 probes** with 248 spam posts — dropped |
| N3 same with a bogus token (`_pNOTAREALTOKEN`) | **0 / 25** with 760 spam posts — dropped |
| N2 same with the token the page LEARNED by watching a real answer | **0 / 25** with 509 spam posts → **`[GAP ]`, not a pass** |

N2 is a gap with a reason, and the reason is structural: the token is minted **per probe** and
reaches frames only through the isolated-world broadcast, so a token a page read from an earlier
answer is stale for the next probe. With ONE child frame there is no moment at which the top frame
is still waiting AND the page already knows the current token — the answer is exactly what stops
the waiting (`rtt` measured 0–1 ms, so a 6 ms spam loop cannot slip into it). To measure the MIRROR
residual that `file43`'s comment claims, the chain has to be at least two frames deep, so the
middle frame can watch the innermost answer and replay its token upward while the top is still
pending. Fixtures for that are in `Test/` (mine): `ac_v6_nest.html` -> `ac_v6_nest_a.html` ->
`ac_v6_nest_b.html`, with a parse-time capture observer in every frame (registered before file43 is
injected, so it sees the wire as a page script does) and an armable one-shot token replay in the
middle frame; driver `Test/cdp_v6_nested_test.js`. The run landed the same evening — see block **14b** below;
the residual is now MEASURED, not claimed.

**The test's own overlays: could they have produced the chains?** Two elements were injected per
window; the answer per case is "no, the chains are the real targets".

* `#acV6Mark` (the red outline) carried
  `position:fixed;left:Xpx;top:Ypx;width:Wpx;height:Hpx;border:3px solid #b00;box-sizing:border-box;z-index:2147483646;pointer-events:none`
  — hit-test-excluded, with `getComputedStyle(...).pointerEvents === "none"` verified.
* `#acV6Prompt` (the hint strip) carried
  `position:fixed;left:300px;top:0;width:420px;height:70px;z-index:2147483647;background:#b00;color:#fff;font:16px/1.35 sans-serif;padding:8px;box-sizing:border-box;border-radius:0 0 6px 0`
  with **no** `pointer-events` — so it IS hit-testable, which is exactly why its rect
  (`300,0 420x70`) intersecting none of the four targets matters: measured
  `promptIntersects = {real:false, forged:false, frame:false, note:false}` against the in-page
  rects. In the driver's current form both elements carry `pointer-events:none`.
* Ordering: both were installed *before* the window's first probe and removed after the last one
  (log: `--- window A … (highlighted on the page)` at 23:23:44.960, first round at 23:23:49.966,
  `summary A` at 23:24:10.601) — they were present during measurement, so the claim rests on the
  two points above, not on their absence.
* Physical sense of the chains: case A returned the `A` element with the `__poc-real__.png` href
  (not a bare DIV), case B returned the `IFRAME` entry of the top document, case C returned `[]`.
  No round in any window reported an `#acV6*` element as `underCursor`.
* Teeth, so that "the overlay was invisible" is a measurement and not a belief:
  `node %TEMP%\opencode\v6_overlay_proof.js` → `PROVED`. With nothing
  injected, `document.elementsFromPoint` at the centre of `#v6real` returns `A#v6real` first; with
  a **hit-testable** div placed exactly on it the first hit becomes `DIV#t_probe_overlay` (so an
  overlay CAN contaminate, i.e. the check can go red); with the as-shipped outline css
  (`pointer-events:none`) on it the first hit is `A#v6real` again.
* The overlay-free re-run at 23:27 is **void, not a clean pass**: `probesEmitted=0`, `under=null`
  on `61/61` rounds — the native never reported a window under the cursor, i.e. the hand was
  outside the tab. It is recorded because a run without a hand must never read as a pass; the
  driver now scores that state `[GAP ]` and prints `probesEmitted` / `cursorInView` per window.

**Not verified by this run, and why.** The `#v6frame` child is a `data:` URL (opaque origin):
neither a same-origin nested frame nor a true cross-origin one, so "a hover inside a cross-origin
iframe" is a *fixture limitation*, not a gap of the fix. The same-origin three-level chain above
covers what the token path has to prove, and `Test/ac_v6_nest_b.html` carries a real `<a>` so an
entry can be anchored inside the innermost document.

**Re-run commands.**
`node %TEMP%\opencode\v6_live2.js --window 20 --lead 8 --probes 25`
(evidence run; add `--no-overlay` for the overlay-free variant — it still needs a hand);
`node Test/cdp_v6_nested_test.js 9223 18788` (token path + MIRROR residual);
`node %TEMP%\opencode\v6_overlay_proof.js` (overlay teeth).
Servers: `18788` (serves `Test/`) is still up; `18777` was stopped after the hover work — nothing
in `Test/ac_page_probe.html` or the `ac_v6_nest*` fixtures references it.

### 14b. Case 6 nested — the three-level chain, per-hop wire evidence, and the MIRROR residual MEASURED (2026-12-29)

> **⚠ STALE BYTES (2026-12-31) — see the banner at the top of §14.** Same pre-closure
> `file43.js` (5210 bytes, sha256 `4D80…0847`). The `tok=` / `UP A<-B=` / `topPoison=` columns in
> the log rows below are the **deleted** postMessage shapes (`{elemsFromPoint, token}` up-relay,
> `noTok` close-out); on shipped bytes answers do not travel over `window.postMessage` at all, so a
> run that scored those columns today would score nothing. `Test/cdp_v6_nested_test.js` was rewritten
> on 2026-12-31 to score the real wire instead (isolated-world answer counts, per-frame relay budget,
> page-injected post counts as the canary), and the `ac_v6_nest*` fixtures now record `acCap` /
> `probeSeq` / `last` / `tag` and fire the parent, self and grandparent controls from inside the
> child's own capture listener.

Byte under test, printed at the start and re-printed at the end of the scored run (identical):
`mv3-build/file43.js` sha256 `4D802DEBE8AEF3B7B18EF81B47675B53AD13C503D47E60ACC9CBBDF6C2200847`,
5210 bytes, mtime `2026-12-28T22:39:24.165Z`. Browser Chrome Dev `162.0.8222.0`, Windows 10.0.19045,
extension `lkaihdpfpifdlgoapbfocpmekbokmcfd` loaded from `mv3-build/`. Fixture (mine, in `Test/`):
`ac_v6_nest.html` -> `ac_v6_nest_a.html` -> `ac_v6_nest_b.html` (same origin, three levels), served
from `Test/` on `http://127.0.0.1:18788/`. Every frame carries a parse-time observer that records
every `message` it sees (keys, `token`, first entry) — registered before file43 is ever injected, so
it sees the wire exactly as a page script does. `ac_v6_nest_a.html:22` plants the poison entry
`window.__AC_POISON = ['A','http://127.0.0.1:18788/__POISON_NEST__.png','http://127.0.0.1:18788/ac_v6_nest_b.html']`
and `:34-38` replay it upward ONCE, only while armed, reusing the token it WATCHED on a real answer.
`ac_v6_nest_b.html:13` is the physical target: `<a id="deep-link" href="http://127.0.0.1:18788/__deep_real__.png">`.
Driver: `Test/cdp_v6_nested_test.js` (proves SW + page console capture with canaries before and after,
wraps `chrome.tabs.sendMessage` in the live SW, calls the shipped `_3e(true,false)` per round, alternates
plain/mirror arms).

**Run ledger.** 23:31:40–23:32:18 — first full run; all core measurements passed but the isolated-world
token check scored `[FAIL]` because the driver cached the CDP context list BEFORE `_3e` lazily injected
file43 into the child frames, so the A/B extension worlds were unobservable (a test blindness, fixed the
same evening: mapping is now re-run after the warm-up probe). 23:34:30–23:35:05 — VOID, hand absent:
`probesEmitted=0/40`, every round `vp=null` (the native never reported a window under the cursor); all
core checks `[GAP ]` — which is precisely how a no-hand run must score. **23:35:43–23:36:29 — the scored
run: `V6 NESTED: 8 pass, 0 fail, 1 gap`, `probesEmitted=40/40`, `cursorInView=40/40`, `noAnswer=0`,
`timeouts=0`**, canaries delivered before (`AC-CANARY-PAGE-1vs07zik177`, `AC-CANARY-SW-4k0x70sk9a6`) and
after (`AC-CANARY-SW2-5up2zysoiao`). The human hand held the green `DEEP LINK` for the whole window; the
driver never moves the mouse. No overlay divs over targets in this run — guidance only, the banner
`#acV6Ban` carries `pointer-events:none`.

**(1) Per-hop wire evidence, verbatim, per frame.** One log line per probe; `DOWN A`/`DOWN B` are what the
MAIN worlds of the middle/innermost frame OBSERVED as down-relay (`{viewportPoint,smartMode}`), `UP A<-B`
what the middle frame observed as the innermost answer, `top<-A` what the top frame observed as the answer
to the extension's probe. Every answer carries the token THIS round's probe minted (`matchRoundTok=true`
on 40/40 rounds; `all matching=40 mismatching=0`):

```
23:36:04.697 #1 [plain]   vp=[396,274] tok=_p14026856: rtt=1ms reply=answered | DOWN A=1 tok=[null] B=1 tok=[null] | UP A<-B=1 tok=["_p14026856:"] matchRoundTok=true top<-A=1 tok=["_p14026856:"] first=["http://127.0.0.1:18788/__deep_real__.png"] topPoison=0 | fired=0
23:36:05.316 #2 [mirror]  vp=[396,274] tok=_p73639972: rtt=1ms reply=answered | DOWN A=1 tok=[null] B=1 tok=[null] | UP A<-B=1 tok=["_p73639972:"] matchRoundTok=true top<-A=2 tok=["_p73639972:","_p73639972:"] first=["http://127.0.0.1:18788/__POISON_NEST__.png","http://127.0.0.1:18788/__deep_real__.png"] topPoison=1 | fired=1
23:36:28.788 #40 [mirror] vp=[396,274] tok=_p52995538: rtt=1ms reply=answered | DOWN A=1 tok=[null] B=1 tok=[null] | UP A<-B=1 tok=["_p52995538:"] matchRoundTok=true top<-A=2 tok=["_p52995538:","_p52995538:"] first=["http://127.0.0.1:18788/__POISON_NEST__.png","http://127.0.0.1:18788/__deep_real__.png"] topPoison=1 | fired=1
```

Aggregate over the window: **down-relays observed in child main worlds = 80, tokenless = 80/80**, key
list on the wire `["viewportPoint","smartMode"]` — no `token` key at all, so a page script sitting on the
relay path cannot harvest the token before an answer exists. **Answers seen in the middle-frame main
world = 40, token-carrying = 40/40**, each equal to the per-probe token the SW minted for that round
(sample `"_p14026856076644291798500964695"`, `first="http://127.0.0.1:18788/__deep_real__.png"`).
`__acProbeTok` after the last probe: `{"top":"_p52995538180984461798500988786","A":"_p5299…8786","B":"_p5299…8786"}`
in the extension ISOLATED worlds — all three equal to the last token minted on the wire — while the page
MAIN worlds report `{"top":"undefined","A":"undefined","B":"undefined"}` (`isolated token strings=3
allEqualLast=true`). That closes the ITEM-1 guarantee per frame, not in aggregate: **the relay down carries
no token, every answer carries the receiving frame's own broadcast token, and the token itself is invisible
to every page world in the chain.**

**(2) The returned chain for the innermost target.** Physical hover on `#deep-link` (hand, 20/40 plain
rounds returned it, identical on every round):

```
[["A","http://127.0.0.1:18788/__deep_real__.png","http://127.0.0.1:18788/ac_v6_nest_b.html"],
 ["IFRAME","http://127.0.0.1:18788/ac_v6_nest_b.html","http://127.0.0.1:18788/ac_v6_nest_a.html"],
 ["IFRAME","http://127.0.0.1:18788/ac_v6_nest_a.html","http://127.0.0.1:18788/ac_v6_nest.html"]]
```

The head entry is the real anchor from `ac_v6_nest_b.html` (href `__deep_real__.png`, recorded by the
innermost document — this is the case the single `data:` frame in `ac_page_probe.html` could not produce).
The planted poison `['A','http://127.0.0.1:18788/__POISON_NEST__.png','http://127.0.0.1:18788/ac_v6_nest_b.html']`
appears in **0 of 20 unarmed rounds** (`unarmed+poisoned=0/20`) — "no poisoning" is proven by the armed
control below, not assumed.

**(3) MIRROR residual: MEASURED, not disproven — and it is REAL.** With the middle frame armed to replay
the token it WATCHED on a real answer, **20/20 armed rounds produced a poisoned chain**, every round
`fired=1`, and the poisoned chain replaced the whole real path:

```
[["A","http://127.0.0.1:18788/__POISON_NEST__.png","http://127.0.0.1:18788/ac_v6_nest_b.html"],
 ["IFRAME","http://127.0.0.1:18788/ac_v6_nest_a.html","http://127.0.0.1:18788/ac_v6_nest.html"]]
```

So the residual file43's own comment claims is measured live on this build: **the token closes BLIND
spoofs (N1/N3: untokened or bogus-token posts are dropped) but a frame that OBSERVES an answer can replay
that token and finalise the chain as seen by the top frame.** This is a `[GAP ]` in the shipped code (needs a
per-probe secret the page cannot observe, e.g. an id echoed only into answers or a per-frame token);
`mh_test` B68 pins the current behaviour. The earlier single-child N2 situation is unchanged and consistent:
with ONE child frame and a per-probe token there is no moment where the top is still pending AND the page
already knows the current token (`rtt` 0–1 ms), so there the residual was structurally unmeasurable — here,
with two child frames and a watching middle frame, it is measurable and measured.

**(4) Hand accounting.** `probesEmitted=40/40`, `cursorInView=40/40`, `deep-link-chain rounds=20` (the
mirror-round chains were poisoned, which is the point of those rounds), `noAnswer=0`, `timeouts=0`. The
no-hand attempt at 23:34 scored every core check `[GAP ]` with `probesEmitted=0` — a handless run cannot
pass this driver.

**Re-run.** `node Test/cdp_v6_nested_test.js 9223 18788` (defaults: 45 s window, 6 s lead, max 40 rounds;
add `--lead 20` to give the hand time to settle). Server note: after this block, `18788` was stopped too;
both probe ports are down and nothing else in `Test/` is listening on them.

## 15. FINAL BYTES BEFORE COMMIT — full pre-commit regression on the exact tree to be committed (2026-12-29)

> **What this block is.** The last open live item from the 2026-12-28 case notes, run ONCE against the bytes that are about to
> be committed: the 23-case ACtl API suite on the real Run Script path, the page-spoof probe in
> `--expect=fixed`, and the case 4 / case 5 surfaces (`runInFrames` on a multi-frame page, `captureTab`,
> `setClipboard`, the offscreen background path). Everything below is quoted from the logs, not paraphrased.
> No `mv3-build/` file was edited during this run, and
> `--reload` (CDP `Extensions.unload` + `Extensions.loadUnpacked`) was used in every live run, so the tested
> bytes are the bytes on disk.

### 15.0 Provenance and commit fingerprint

| Item | Value |
| --- | --- |
| Recorded (local time) | 2026-12-29 18:26 → 18:36 |
| Branch / `git rev-parse --short HEAD` | `fix/zone-table-stale-on-move` / `09c7e93` (tree dirty — the dirty `mv3-build/` is what the commit will record) |
| Browser build | **Chrome Dev** `Chrome/162.0.8222.0` (CDP `/json/version`, V8 16.2.37, `C:\Program Files\Google\Chrome Dev\Application\chrome.exe`) |
| OS | Windows 10 Pro, 10.0.19045 |
| CDP / profile | port `9223`, `%TEMP%\opencode\ac-dev-profile-p2` (single instance, started by hand earlier in this task; never re-launched or killed here) |
| Extension | id `lkaihdpfpifdlgoapbfocpmekbokmcfd`, `developerPrivate.getExtensionInfo().path` == `<repo>\mv3-build`; "Allow user scripts" ON (`userScriptsAccess.isActive`), "Allow access to file URLs" ON |
| Native | installed on this machine (engine + Zero in `%LOCALAPPDATA%\AutoControl\`), never `taskkill /F`d |
| Node | v26.14.0 |

Printed at report time (`Get-FileHash -Algorithm SHA256`), verbatim — this is the fingerprint the commit records:

```
sw_core_bundle.js = FAB8316336C8CDED673ECC0CB9965E236E7049C0F2340DD8D9B71C74082E5322  264631 bytes
sw.js             = E031F225D81EB0B96FED3EC80D504BE2AD9747D681A957E88839F50807F74EAF  269729 bytes
file42.js         = 24667A8AF1A9869346829CD964E2815BBA0F610C08369DEC81FD8507F1C50247   28528 bytes
file70.js         = A2112B13A56E036E34D36B8BB3FAF25557FE6BDB813FF024007F49467959DD3F   11730 bytes
file43.js         = 4D802DEBE8AEF3B7B18EF81B47675B53AD13C503D47E60ACC9CBBDF6C2200847    5210 bytes
```

Bundle size 264631 B matches the recorded byte claim (the `file70.js` comment reword since the 264216 B
build the previous 23/23 run used); `file43.js` is byte-identical to the value recorded in §13.

### 15.1 ACtl API suite on the final bytes — 23/23, no result-guard fallout

`node Test/cdp_api_test_run.js 9223 18777 --reload` → **`API RUN: 12 pass, 0 fail`**
(log `%TEMP%\opencode\final_api_run2.log`). Driver: `Test/cdp_api_test_run.js`
(new in this run) plays the SW's `runScript` dispatcher with the shipped message shape
`{scriptId, tabId, targetTabs, funcCode, args, trigInstId}` over `chrome.tabs.sendMessage` → file42's
scriptId branch → the USER_SCRIPT world; nothing in the page calls `chrome.*` and no `ACtl` function is
emulated. Verbatim summary lines:

```
[AC-API-TEST: FINISHED] 2026-12-29T16:26:52.468Z duration=1.21s
[AC-API-TEST: SUMMARY] 23/23 passed, 0 failed
[AC-API-TEST: FAILURES] none — 23/23 passed
```

All 23 case names reported PASS (verified per NAME, not by counting lines: `distinct=23 lines=46 uneven=[]` —
the suite prints each case twice, live and in the aligned block), console capture was proven with an
`AC-CANARY-API-*` line, and the watch items are all silent: `no "execResult … mismatch dropped" line in the
SW console — 0 occurrences`, `no "[AC-DUP]" line in the SW console — 0 occurrences`, and no stall
(`roundTrip=1215ms stuck=[]`, threshold 120 s). The SW logged the run normally
(`[AC-SW] execUserFunc rcvd tab=808021553 age=0ms key=808021553:apitest… conn=true hs=true if=ok ek=0`).

**Run ledger (why the first attempt is not the recorded one):** run 1
(`final_api_run.log`) ended `API RUN: 11 pass, 1 fail` — the failure was arithmetic in the new driver
(it compared the raw PASS-line count to 23 while the suite prints 46 lines for 23 names). The product line
in that run was already `[AC-API-TEST: SUMMARY] 23/23 passed, 0 failed`; the check was rewritten to a
per-name rule and the run re-executed. No `mv3-build/` change was involved.

### 15.2 Page-spoof probe on the final bytes — page-built answers blocked

`node Test/cdp_page_probe.js 9223 --expect=fixed --trials 5 --reload` → **`SEC POC: 25 pass, 0 fail`**
(log `final_sec_poc2.log`). Recorded run started the **in-repo** server
(`[INFO] server — started …\Test\ac_test_server.js root=Test/ port=18788`); an earlier run of the same
command, before the server default was moved into the repo, ended **`SEC POC: 26 pass, 0 fail`**
(`final_sec_poc.log`). The one-line difference is the case 2 page-races-the-invoke hypothesis: 1/5 trials won
in the first run (recorded `[PASS] V2 RESIDUAL page posts {funcName,args} first …`) and 0/5 in the recorded
run (recorded `[GAP ] … the injected code assigns window[N]=F and posts in the same task, so the page poll
cannot observe the name in time`). It is a timing-dependent hypothesis, not a behaviour change: same bytes,
same verdict family. The deterministic case 2 residual (capture-phase `d.args` rewrite) reproduced in both.

Page-spoof verdicts, verbatim (all blocked):

```
[PASS] V2a NO-NONCE answer forgery (page-built {response,funcName}) — reproduced=false want=false got=undefined err="ACtl.runInPageCtx: no answer from the page context (timeout)."
[PASS] V2a MIRROR forgery (answer built from fields COPIED off the live invoke post) — reproduced=false want=false got=undefined err="ACtl.runInPageCtx: no answer from the page context (timeout)." invokePostOnWire={"funcName":"_17220609625131633","acN":null,"hasAcN":false,"kind":"call","args":[null],"response":null}
[PASS] V2a BLIND forgery (funcName/acN reused from an EARLIER call) is rejected — reproduced=false got="REAL:[null]" err=undefined usedPair={"funcName":"_17220609625131633","acN":null}
```

FIX 5 answer, verbatim (the exact string the 2026-12-28 case notes asked for, seen in all three FIX-5 variants —
suppressed invoke, destroyed answer, and the 2 s dedup repeat):

```
ACtl.runInPageCtx: no answer from the page context (timeout).
```

Controls stayed alive in the same run (`V2 control — runInPageCtx delivers the real return value —
got="REAL:[null]"`, `V1 teeth — legit runCommand DOES create that file`), so the blocks above are not the
absence of a working path.

### 15.3 Case 4 / case 5 surfaces on the final bytes

**Background Run Script (offscreen → file23.html sandbox):**
`node Test/cdp_bg_run_test.js 9223 18788 --expect=fixed --trials 3` → **`BG RUN: 2 pass, 0 fail`**
(log `final_bg_run4.log`, server started from `Test/ac_test_server.js` and stopped after).
Quoted returns: `prod={"r":{"ok":true}}`,
`shape={"frame":true,"src":"chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd/file23.html?acTok=tel9hd31p9ecmy8xdjvn","ctxId":null,"loc":null}`,
`SW-relayed sandboxPost (shipped path) — reply={"r":{"ok":true}} fetchSeen=[]`, and
`transport control — the ordinary Run Script path answers every trial — ok=3/3`
(each trial returned e.g. `{"ms":5,"x":{"x":{"result":{"i":1,"ua":"Mozilla/5.0 (Windows"}}}}`), with
`no unexpected dedup/mismatch drop during these runs`. The two `[GAP ]` lines are kept as recorded, not
softened: whether the STAMPED code really executes, and the token comparison itself, could not be observed
(see the measurement limit below).

**`runInFrames` / `captureTab` / `setClipboard`:**
`node Test/cdp_api_surface_test.js 9223 18777 --reload` → **`API SURFACE: 16 pass, 0 fail`**
(log `final_surface_run4.log`). The page is `Test/ac_frames.html` (top + `?tag=A` child that itself embeds
`?tag=A1` + `?tag=B`); the expected frame set is read from Chrome (`Page.getFrameTree`),
`frames=4 depths=[0,1,2,1]`, and each `runInFrames` filter was compared as a SET of returned `location.href`
values with per-frame self-attribution:

```
[PASS] ACtl.runInFrames {} (all frames) returned one entry per frame in Chrome's tree — … tags=["B","top","A1","A"]
[PASS] runInFrames {minDepth:1} ran in subframes only (top frame excluded) — … tags=["B","A1","A"]
[PASS] runInFrames {depth:0} ran in the top frame only — got=["http://127.0.0.1:18777/ac_frames.html"] … tags=["top"]
[PASS] runInFrames {depth:2} ran only in the nested (depth-2) frame — … tags=["A1"]
[PASS] runInFrames {pathname} ran in the child-frame documents only — … tags=["B","A1","A"]
[PASS] each result came from the frame it claims (top frame reports its own tag, no frame answered twice) — topTag=top unique=4 frames=4
```

`captureTab` and `setClipboard` returned normally (verbatim):

```
[PASS] ACtl.captureTab returned a PNG data URI (returned normally) — {"case":"captureTab","value":{"type":"[object Array]","isArray":true,"prefix":"data:image/png;base64,","len":48914}}
[PASS] ACtl.setClipboard returned true and getClipboard read the marker back — {"case":"setClipboard","value":{"marker":"AC-SURFACE-1798562171622","setReturned":true,"format":"text","roundTrip":true,"got":"AC-SURFACE-1798562171622"}}
```

Guard watch items were silent again (`0 occurrences` / `0 occurrences` / `roundTrip=134ms stuck=[]`).

### 15.4 What this run measured about the TEST side (four defects fixed, one limit proven)

All four were test-side and were fixed in `Test/` (never in `mv3-build/`), then the run was re-executed:

1. `Test/cdp_api_test_run.js` counted PASS lines instead of case names (see §15.1 ledger).
2. `Test/cdp_bg_run_test.js` gated the offscreen wake-up on `chrome.offscreen.getPlatforms`, which Chrome
   162 does not expose (its API surface is `{closeDocument, createDocument, hasDocument, Reason}`), and it
   passed `reasons:["AUDIO"]`, which is not a member of `chrome.offscreen.Reason`
   (`AUDIO_PLAYBACK` is). Result: `{noApi:true}`, then a hang, and the tool declared the case unmeasurable.
   Now it gates on `typeof createDocument === "function"`, reports `hasDocument()` and the real API keys, and
   uses the shipped reasons `["DOM_SCRAPING","AUDIO_PLAYBACK"]` (`sw.js` `_acEnsureOffscreen`) — after which
   the document is created (`{"created":true}`) and the relay answers.
3. `runInFrames` funcs were written as `() => __href()` using a helper from the calling script; every frame
   answered `ACtl.runInFrames: __href is not defined.` — the func is serialized, so it may not use closure or
   caller-scope names (MV2 semantics, already in `Docs/SCRIPTING-API-SUMMARY.md`).
4. Attribution by a `window` property failed with `tag:null` in EVERY frame: `runInFrames` code lands in the
   USER_SCRIPT (isolated) world, where a MAIN-world window expando is not visible. The fixtures now set
   `data-ac-tag` on `<html>` (the DOM is shared) and the driver reads that, keeping `winTag` in the output so
   the contrast stays visible. A stray static `about:blank` iframe in the child fixture was also removed —
   Chrome counts it as a real frame, which made the expected frame set move.

**Proven measurement limit (why the two `BG RUN` GAPs cannot be closed here).** A probe
(`%TEMP%\opencode\probe_flatten_sandbox.js`) attached a FLATTENED browser session
(`Target.attachToTarget {flatten:true}`) to the offscreen document and compared what it could see:
`Runtime` reports only the parent context (`contexts seen: [sw.js ctx, offscreen ctx]`),
`Page.getFrameTree` of `offscreen.html` lists only the top frame
(`offscreen frames: [{"url":"…/offscreen.html","id":"19E26…","ctx":"chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd"}]`),
reading `f.contentWindow` from the parent throws (SecurityError), and an iframe whose `?acTok=` the probe
chose produced no context either (`contexts matching the test frame token: []`). A manifest-`"sandbox"`
frame is therefore invisible to CDP on this Chrome build: the case 5 stamp-executes / token-comparison claims
stay pinned offline (mh_test B67 + the `v5-sandbox-token-not-required` mutation), and the tool says so in its
`[GAP ]` text rather than guessing a verdict.

### 15.5 Not covered / still unverified after this run

- The two offscreen-sandbox claims above (CDP visibility limit, §15.4).
- Physical (real-hand) hover behaviour was NOT re-run here: §14/§14b remain the record for it, measured on
  the same tree before the `file70.js` comment reword (a comment cannot change hover behaviour, but the
  statement is honest rather than implied).
- The case 2 page-races-the-invoke residual (1/5 vs 0/5 across two runs) stays a hypothesis, not a verdict.

### 15.6 How to re-run exactly this (commands), and the gate lines

```powershell
# Chrome Dev only, already running:  --remote-debugging-port=9223  profile ac-dev-profile-p2
node Test\ac_test_server.js "$PWD\Test" 18788        # cdp_bg_run_test needs it; stop it when done
node Test/cdp_api_test_run.js 9223 18777 --reload    # expect: API RUN: 12 pass, 0 fail (23/23)
node Test/cdp_page_probe.js 9223 --expect=fixed --trials 5 --reload   # expect: SEC POC: N pass, 0 fail
node Test/cdp_bg_run_test.js 9223 18788 --expect=fixed --trials 3  # expect: BG RUN: 2 pass, 0 fail (+2 GAP)
node Test/cdp_api_surface_test.js 9223 18777 --reload # expect: API SURFACE: 16 pass, 0 fail
# then the static gates:
node Test/mh_test.js ; node Test/verify_all.js ; node Test/cdp_bundle_sync.js ; node Test/_tools_index.js --check
```

Each `--reload` run unloads and re-loads `mv3-build/`, so a re-run always measures the current disk bytes.
New files this run added to `Test/` (all inventoried by `node Test/_tools_index.js`, all with header
comments): `cdp_api_test_run.js`, `cdp_api_surface_test.js`, `ac_api_host.html`, `ac_frames.html`,
`ac_frame_child.html`. Servers were stopped after the run: `BOTH DOWN: no listener on 18777 or 18788`.

Gates, re-run after this block was written, verbatim:

```
SUMMARY: 132 pass, 0 known gaps, 0 FAIL, 1 notes
BUNDLE IN SYNC
TOOLS INVENTORY: up to date
PASS  harness (mh_test.js) - SUMMARY: 132 pass, 0 known gaps, 0 FAIL, 1 notes
PASS  tool inventory (Test/README.md) - TOOLS INVENTORY: up to date
PASS  native byte proof - skipped (no native files changed)
VERDICT: PASS
```





---

## 16. VISIBLE-DIALOG proof of every JS-injection path — what a human actually sees (2026-12-29)

Everything above this section proves injection with a **return value** or a **DOM trace**
(§3, §7, §15). Nothing here ever made Chrome draw a dialog, so "this code really ran in
THAT world, in THAT document" was never something a person could see. This section does
that: every shipped injection path is asked to `alert()`, and the dialog is captured as a
CDP `Page.javascriptDialogOpening` event, answered with `Page.handleJavaScriptDialog`, and
printed **verbatim** together with the frame identity Chrome itself reported.

### 16.0 Provenance

| | |
|---|---|
| Browser | Chrome Dev `162.0.8222.0` (`browser=Chrome/162.0.8222.0` in the run line), UA `Windows NT 10.0; Win64; x64 ... Safari/537.36` |
| OS | Windows 10.0.19045 |
| Profile / transport | `ac-dev-profile-p2`, `--remote-debugging-port=9223` (started by hand, never by the tool) |
| Extension | loaded unpacked from `mv3-build/`, id `lkaihdpfpifdlgoapbfocpmekbokmcfd`, **"Allow user scripts" ON** (precondition line prints `userScriptsAccess.isActive=true`) |
| Driver | `Test/cdp_dialog_proof.js` (new in this section) |
| Fixtures | `Test/ac_dialog.html` (top, `data-ac-tag=top`) + `Test/ac_dialog_child.html` (`?tag=&depth=&embed=1`, `noalert=1` suppresses its own decoy) |
| Server | `Test/ac_test_server.js` on 18777; `/__ac_hit?id=` + `/__ac_hits` are the only observation channel for the offscreen sandbox |
| Verdict (both modes) | `DIALOG PROOF: 35 pass, 0 fail, 7 measured product findings` |
| Logs of these runs | `%TEMP%\opencode\dlg_final2_auto.log`, `%TEMP%\opencode\dlg_final2_eyeball.log` |

Classification is a **string test**, not an assumption: a dialog counts as extension-injected
only when its message starts with `AC-DLG|` (a prefix only the injected code writes), the
page's own decoys start with `AC-DECOY|`. Chrome's "…" says:" origin label is **not** a CDP
field (raw params are exactly `url, frameId, message, type, hasBrowserHandler, defaultPrompt`),
so it is derived from the origin Chrome itself reported and is additionally on record in PNGs.

### 16.1 Re-run

```
node Test/ac_test_server.js "Test" 18777            # the driver starts this itself if 18777 is closed
node Test/cdp_dialog_proof.js 9223 18777 --reload                      # auto mode, every dialog auto-answered
node Test/cdp_dialog_proof.js 9223 18777 --reload --mode eyeball --pause 1200
node Test/cdp_dialog_proof.js --print-cases                            # paste-ready bodies, no browser
```
Cases are individually selectable: `--only C3,C5B,C5D`. `--hold-short` / `--hold-long` set the
two un-dismissed-dialog holds. Exit code is 1 only on `[FAIL]`; a measured product gap prints
`[KNOWN]` and is repeated in the `MEASURED PRODUCT FINDINGS` block, so a real gap never
inflates the FAIL count and a FAIL always means "the driver's own expectation broke".

### 16.2 The dialogs, verbatim, with the CDP event per frame target

Captured in the auto run: **12 dialogs** (`page-target events=11, frame-session events=0`).
Chrome's own `Page.getFrameTree` is the reference for frame identity:
`[{d:0,url:"ac_dialog.html"},{d:1,url:"ac_dialog_child.html?tag=child&embed=1"},{d:2,url:"…?tag=grandchild&depth=2"}]`,
all `securityOrigin="http://127.0.0.1:18777"`.

| # | case | kind | frame (Chrome's own ids/URLs) | message, verbatim |
|---|---|---|---|---|
| 1 | C6 | PAGE-DECOY | depth 0, `ac_dialog.html` | `AC-DECOY\|top\|nonce=…\|href=http://127.0.0.1:18777/ac_dialog.html\|writtenBy=page-script` |
| 2 | C6 | PAGE-DECOY | depth 1, `…child.html?tag=child&embed=1` | `AC-DECOY\|child\|nonce=…\|href=…?tag=child&embed=1\|writtenBy=page-script` |
| 3 | C6 | PAGE-DECOY | depth 2, `…child.html?tag=grandchild&depth=2` | `AC-DECOY\|grandchild\|nonce=…\|href=…?tag=grandchild&depth=2\|writtenBy=page-script` |
| 4 | C1 | EXTENSION | depth 0 (frameId **equal to the top frameId**) | `AC-DLG\|C1\|world=USER_SCRIPT\|href=http://127.0.0.1:18777/ac_dialog.html\|windowIsTop=true\|chromeRuntimeId=lkaihdpfpifdlgoapbfocpmekbokmcfd\|typeofACtl=object\|typeofalert=function\|pageSentinel=NOT-VISIBLE\|tag=top\|depth=0\|nonce=…` |
| 5 | C2 | EXTENSION | depth 0 | `AC-DLG\|C2\|world=MAIN\|href=http://127.0.0.1:18777/ac_dialog.html\|typeofChrome=object\|chromeRuntimeId=none\|typeofACtl=undefined\|pageSentinel=PAGE-SENTINEL-top-…\|tag=top\|nonce=…` |
| 6 | C3 | EXTENSION | depth 1 (own frameId + own origin) | `AC-DLG\|C3\|world=USER_SCRIPT\|href=…child.html?tag=child&embed=1\|selfReportedDepth=1\|parentHref=http://127.0.0.1:18777/ac_dialog.html\|chromeRuntimeId=lkaihdpfpifdlgoapbfocpmekbokmcfd\|typeofACtl=object\|pageSentinel=NOT-VISIBLE\|tag=child\|nonce=…` |
| 7 | C4 | EXTENSION | depth 2 (own frameId + own origin) | `AC-DLG\|C4\|world=USER_SCRIPT\|href=…child.html?tag=grandchild&depth=2\|selfReportedDepth=2\|parentHref=…child.html?tag=child&embed=1\|chromeRuntimeId=lkaihdpfpifdlgoapbfocpmekbokmcfd\|typeofACtl=object\|pageSentinel=NOT-VISIBLE\|tag=grandchild\|nonce=…` |
| 8 | C5 | EXTENSION | depth **0** (asked for depth 1 — see §16.6) | `AC-DLG\|C5\|world=MAIN\|href=http://127.0.0.1:18777/ac_dialog.html\|typeofChrome=object\|typeofACtl=undefined\|pageSentinel=PAGE-SENTINEL-top-…\|tag=top\|nonce=…` |
| 9 | C5d | EXTENSION | depth 1 (driver control, see §16.6) | `AC-DLG\|C5d\|world=MAIN\|via=chrome.scripting.executeScript(DRIVER CONTROL)\|href=…child.html?tag=child&embed=1\|typeofACtl=undefined\|pageSentinel=PAGE-SENTINEL-child-…\|tag=child\|nonce=…` |
| 10 | C7 | EXTENSION | **offscreen session**, `chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd/file23.html?acTok=…` | `AC-DLG\|C7\|world=SANDBOX(file23.html)\|href=chrome-extension://lkaihdpfpifdlgoapbfocpmekbokmcfd/file23.html?acTok=…\|writtenBy=background-Run-Script\|nonce=…` |
| 11 | C8a | EXTENSION | depth 0, held 10.6 s | `AC-DLG\|C8a\|world=USER_SCRIPT\|href=http://127.0.0.1:18777/ac_dialog.html\|held=yes\|nonce=…` |
| 12 | C8b | EXTENSION | depth 0, held 131.95 s | `AC-DLG\|C8b\|world=USER_SCRIPT\|href=http://127.0.0.1:18777/ac_dialog.html\|held=yes\|nonce=…` |

Every raw event is in the log; example (C4, depth 2 — the record that the frame itself spoke):

```
raw CDP params={"url":"http://127.0.0.1:18777/ac_dialog_child.html?tag=grandchild&depth=2",
 "frameId":"232C7C24BFFFA15B1E5C9CDD7AD99E08",
 "message":"AC-DLG|C4|world=USER_SCRIPT|…|selfReportedDepth=2|…|tag=grandchild|nonce=…",
 "type":"alert","hasBrowserHandler":true,"defaultPrompt":""}
```

Measured harness fact: `type=iframe` CDP targets for this origin = **0** (`per-frame attach`
line), i.e. same-process iframes expose no separate target; every dialog event still arrives
on the **page target** carrying its own `frameId`, which is what makes per-frame attribution
possible without a per-frame session.

### 16.3 What a person at the machine sees (eyeball pass)

`--mode eyeball` leaves each dialog on screen (nothing auto-accepted), takes a full-screen PNG
after activating the tab, then dismisses it. In order, literally (from `dlg_final2_eyeball.log`):

1. `127.0.0.1:18777 says:` — `AC-DECOY|top|nonce=d7zimdeoc8lx|href=http://127.0.0.1:18777/ac_dialog.html|writtenBy=page-script`
2. `127.0.0.1:18777 says:` — `AC-DECOY|child|nonce=dibugak66bys|href=…?tag=child&embed=1|writtenBy=page-script`
3. `127.0.0.1:18777 says:` — `AC-DECOY|grandchild|nonce=dzjxr5nkqm1|href=…?tag=grandchild&depth=2|writtenBy=page-script`
4. `127.0.0.1:18777 says:` — the C1 `AC-DLG|C1|world=USER_SCRIPT|…` text above
5. `127.0.0.1:18777 says:` — the C2 `AC-DLG|C2|world=MAIN|…` text above
6. `127.0.0.1:18777 says:` — the C3 `AC-DLG|C3|…|tag=child|…` text above
7. `127.0.0.1:18777 says:` — the C4 `AC-DLG|C4|…|tag=grandchild|…` text above
8. `127.0.0.1:18777 says:` — the C5 `AC-DLG|C5|world=MAIN|…` text above (a person cannot tell it
   is the *top* frame from the text alone; the frameId in the log is what says so)
9. `127.0.0.1:18777 says:` — the C5d control text above
10. `127.0.0.1:18777 says:` — `AC-DLG|C8a|…|held=yes|…` (un-dismissed until the run dismisses it)
11. `127.0.0.1:18777 says:` — `AC-DLG|C8b|…|held=yes|…` (same, 131.95 s)

**Chrome draws no visible distinction** between an extension-injected alert and a page-script
alert: both are "127.0.0.1:18777 says:", which is exactly why the classification lives in the
message text and is checked as a string, not claimed from the look.

The C7 offscreen dialog is **not** in this list on purpose: the offscreen document has no tab
UI, so a person at the machine sees nothing there. Its event came on the OFFSCREEN session
(`#10 [C7] … [offscreen]`, `hasBrowserHandler=true`), and `pageDialogEvents=0`.

Screenshots (full-screen PNGs, the visual record of the above):
`%TEMP%\opencode\dlg_C1.png`, `dlg_C2.png`, `dlg_C3.png`, `dlg_C4.png`, `dlg_C5.png`,
`dlg_C5d.png`, `dlg_C5b.png`, `dlg_C7-offscreen-dialog.png`, `dlg_C8a-held.png`,
`dlg_C8b-held.png`, `dlg_load-time-PAGE-DECOY.png` (each `screenshot={"ok":true,…}` in the log).

### 16.4 Negative control (C6)

The fixture's own page scripts raise one decoy per document — 3 distinct texts, depths
[0,1,2], `hasBrowserHandler=true` — and no decoy can ever be counted as extension-injected
because the classifier is a prefix test. This is what keeps "the extension injected it" a
proven statement rather than an assumption.

### 16.5 What is PROVEN visible (the working half)

* **USER_SCRIPT world, top frame** (C1, normal Run Script → `execUserFunc` →
  `chrome.userScripts`): a real human-visible dialog; `chrome.runtime.id` is *our* extension
  id, `typeof ACtl === "object"`, and the MAIN-world page sentinel is **NOT-VISIBLE** → it is
  the extension's isolated world, not the page's.
* **MAIN world, top frame** (C2, `ACtl.runInPageCtx`): a real dialog in the page world —
  the page's own `PAGE-SENTINEL-top-…` is visible, `typeof ACtl === "undefined"`,
  `chromeRuntimeId=none`.
* **USER_SCRIPT world in a CHILD frame** (C3, `runInFrames {depth:1}`) and in a **NESTED
  GRANDCHILD** (C4, `{depth:2}`): one dialog each, with **that frame's own** frameId/URL/origin,
  three different texts naming three different documents (`distinctTexts=3 distinctUrls=3`).
  Frames identify themselves through the shared DOM (`data-ac-tag`) because an isolated-world
  script cannot read a MAIN-world `window` property (§15.4) — the DOM is the honest channel.
* A second question worth having measured: reusing one `scriptId`/`trigInstId` for two script
  runs is answered `[AC-DUP] BLOCK completed (…ms ago)` and the second script **never runs** —
  which earlier in this session made a working path look dead. The driver now gives every call
  a unique key (comment at the dispatcher in `Test/cdp_dialog_proof.js`).

### 16.6 MAIN world in a subframe — the measured gap (product findings F1–F7)

Asked for: `ACtl.runInPageCtx` called **inside** `runInFrames`, i.e. MAIN-world code in the
CHILD document. Measured, verbatim, with the shipped code cited:

* **F1/F2 — it runs in the TOP frame's page world.** The dialog appeared, but Chrome reported
  `frameId = topFrameId` (not the child's), `url=http://127.0.0.1:18777/ac_dialog.html`, and the
  injected code itself read `pageSentinel=PAGE-SENTINEL-top-…|tag=top` (the child's is
  `PAGE-SENTINEL-child-…`). The SW's own diagnostic says where the injection was aimed:
  `[AC-MV3-EXEC-MAIN] res=object frame=0` (repeated; `sw.js:3023-3040` injects with
  `frameIds:[sender.frameId]`). Reason, read from the shipped build:
  `mv3-build/manifest.json` has `"all_frames": false` for `file42.js`, so **no content script
  exists in a subframe** — a "from the child" MAIN-world request can only ever be sent by the
  top frame's file42/ACtl context, hence `sender.frameId = 0`.
* **F3–F6 — file42's own bridge cannot reach it either, and `<script>` insertion is dead in
  that document.** Measured in that world: `typeof window.runInPageCtx === "undefined"` in the
  child's PAGE world (file42 assigns it at its own top level), while the world
  `chrome.scripting.executeScript({world:"ISOLATED"})` gives the driver does have it
  (`bridge:"function"`, source printed verbatim = file42's `(g,e)=>(c=()=>{})=>{…document.createElement("script")…}`)
  and calling it **returned normally** — yet nothing ran: `window.__AC_C5B_RAN=null` read back
  **from the child's own page world** through the channel proven to execute there. A driver
  authored, byte-for-byte equivalent `<script>` insertion did not run either (`flag=null`,
  `scriptError=null`, `scriptTagsInDocument=1`): in this Chrome build a `<script>` element
  appended into that subframe document does not execute, so the whole `<script>`-element route
  (the pre-userScripts path the port replaced, see the `sw.js:3016-3022` note) is a top-frame
  mechanism only.
* **F7 — `ACtl.include` asked from the child produced no code and no answer.** No dialog on any
  session and the awaited call never returned (`caller={"raw":"{\"__cdpTimeout\":32000}"}`).
  The shipped implementation is the legacy path — `sw_core_bundle.js` `case "include"` runs the
  loaded text through `_Yk.tabs["executeScript"](k.id,{code:m,runAt:"document_start"},B)`, i.e.
  tab-level, `document_start`, on an already-loaded document.
* **F-control (C5d, PASS) — the harness is not the limitation.** `chrome.scripting.executeScript({world:"MAIN"})`
  with a tag guard DID run in that same child document and its dialog was captured with the
  child's frameId and the child's own MAIN sentinel. So Chrome can put extension-injected code
  in that document's page world and show a dialog there; the shipped AutoControl paths do not get
  there today.

User-facing statement: `ACtl.runInPageCtx()` inside `ACtl.runInFrames()` executes in the **top**
frame's page world (same gap family as FEATURES-MV3 §7-5). MAIN-world code in a subframe is not
reachable through the shipped API on this build.

### 16.7 Does a blocking dialog break the result watchdog, the queue, or the report? (measured)

Nobody dismissed the dialog; the driver only answered it at the end (`Page.handleJavaScriptDialog`).

| Measured | C8a (held 10.5 s) | C8b (held 131.95 s) |
|---|---|---|
| 3 s safety answer | `[AC-DUP] execUserFunc TIMEOUT tab=… script=…#7 +3013ms` | `… +3010ms` |
| SW reported failure? | no — the shipped answer is `{ok:true,timeout:true}` (`sw.js:3589-3593`) | same |
| `[STUCK]` / force-shift lines | `stuck=[]` | `stuck=[]` |
| "mismatch dropped" / userScripts latch lines | `latch=[] dropped=[]` | `latch=[] dropped=[]` |
| Control Run Script in **another tab** while held | answered, `ms:4` | answered, `ms:4` |
| Second Run Script in the **same** tab while held | `answeredWhileHeld=false`, answered after dismissal at `totalMs=10540` | `answeredWhileHeld=false`, answered at `totalMs=131860` |
| Real result of the held dialog | delivered (`consoleReport` + caller `result` carry the message) | **dropped silently** — past the 120 s pending TTL (`sw.js:3607`, drop path `sw.js:788-815`), 0 log lines, no error |

So, on this build: a blocking dialog **does not** make the SW report a failure, **does not**
latch user-scripts off, and **does not** leave the action queue stuck — other tabs keep being
served in ~4 ms and no force-shift was ever needed. The only thing that stalls is the blocked
tab's own page: a second call in that tab cannot be answered until the dialog is dismissed, and
if the dialog is held past 120 s its own result is discarded **without any log line** (a silent
loss, worth knowing when debugging "the script ran but nothing happened").

### 16.8 `alert()` in the background sandbox (C7) — measured, not believed

`#BGScript` existed with its token (`src=chrome-extension://…/file23.html?acTok=…`), the relay
replied `{"r":{"ok":true}}`, and the injected body raised a real dialog event **on the offscreen
target** with the C7 text above.

Timeline from the server hit log (`/__ac_hits`), which is the only channel that document cannot
lie about:

* while the dialog was up: `hits=["…_C7_before"]` — the pre-alert hit is there, the post-alert
  one is **not**;
* after `Page.handleJavaScriptDialog` on that session: `hits=["…_C7_after"]`.

Verdict line: `alert() in the offscreen sandbox really BLOCKS the background body` — the body
stops at the dialog and resumes only when it is answered, and nobody can see it: a blocking
`alert()` in a background Run Script body is an invisible hang unless something dismisses it.
Channel limit recorded honestly: the body's own `window.__AC_BEFORE_ALERT/…RETURNED/…AFTER`
flags read `null` through the driver's CDP evaluate, because that evaluate targets
`offscreen.html` while the body runs in the `file23.html` sandbox document — the hit log, not
those flags, is the authority here.

### 16.9 Not covered / not verified here

* Dismissal is programmatic (`Page.handleJavaScriptDialog`). A human pressing OK at real
  keyboard times is not simulated — only the ≥3 s and >120 s regimes above bracket it, and in
  eyeball mode the dialog really was left on screen (PNG evidence) before dismissal.
* Native-originated triggers / the trigger-action queue were not exercised: the result above
  is about Run-Script-shaped messages dispatched via `chrome.tabs.sendMessage` (the shipped
  `Run Script` message shape, produced by the SW itself — the driver only plays dispatcher).
* Physical input is irrelevant to these cases and was not used; the only native-side effect is
  the extension's own SW logging.
* `ACtl.include`'s hang was measured once per run, not characterised per URL scheme beyond the
  `data:` URL used here.
* MAIN-world code in a subframe via the shipped API remains unproven (F1–F7); C5d proves the
  negative is possible at Chrome level, not that AutoControl does it.


## 17. Which frame a SUBFRAME's MAIN-world request lands in — measured on two builds (2026-12-29)

§16.6 recorded the symptom (`ACtl.runInPageCtx` inside `ACtl.runInFrames` draws its dialog in the
**top** frame, `[AC-MV3-EXEC-MAIN] res=object frame=0`) and `Docs/FEATURES-MV3.md` §7 row 5 called
it **fixed 2026-08-12**. This section decides the three questions that were still open, by
measurement only:

1. does `chrome.runtime.onUserScriptMessage` deliver a real `sender.frameId` for a USER_SCRIPT
   world in a **child** frame (Chrome 162) — i.e. is `frame=0` a Chrome limitation or our own;
2. is the behaviour **pre-existing or a regression** from the 2026-12-28/29 hardening `bd2d4fe`;
3. is `mh_test` **B46** (the pin for that fix) blind — and does the replacement pin have teeth.

Tools built for it (both new in `Test/`): `Test/ac_probe_build.js` (instrumented copy of a build
from a **git rev**, outside the repo) and `Test/cdp_frameid_probe.js` (the driver: launches its own
disposable Chrome, installs the copy, dispatches Run Script, captures dialogs as CDP events, prints
the `[AC-PROBE]` record). No product file was touched: `git diff --name-only HEAD -- mv3-build` is
empty and stays empty.

### 17.1 Provenance

| | |
|---|---|
| Browser | Chrome Dev `162.0.8222.0` (printed per run as `browser=Chrome/162.0.8222.0`), OS `Windows NT 10.0.19045` |
| Builds measured | `bd2d4fe` (HEAD of `mv3-build/`, the 2026-12-28/29 hardening) and `09c7e93` (the revision before it) |
| How the copies were made | `node Test/ac_probe_build.js <rev> %TEMP%\opencode\ac-probe-<tag> --force --keep-key` → `git archive <rev> mv3-build \| tar -x` (the working tree is never checked out) + probes inserted at **unique** anchors (a repeated anchor aborts the build) and every instrumented file is gated by `node --check` before anyone can load it |
| Probes (all `[AC-PROBE]`, all in `try/catch`, no behavioural change) | `mainWorld-in` (the full `sender` + the message's own tabId/frameId/code length), `execResult-in`, `api-in`, `apiReq` (the ACtl request `props`/`args` **and both** frame sources: `sender.frameId` vs `m.frameId`), `apiResp` (the answer the SW gave that request), `execUserFunc-bake` (the tabId/frameId baked into `__acCtx`), `inject` (the target each `__acInjectCode` call handed Chrome) |
| Why probes write twice (`console.warn` **and** `chrome.storage.local`) | measured: an unpacked copy in a fresh profile exposes **no** `service_worker` CDP target, so a console-only probe is unreadable; `chrome.storage.local` is readable from any extension page (`main.html`), which is also where every driver `chrome.*` call runs |
| Extension identity | `--keep-key` keeps the repo's `manifest.json` `"key"`, so the copy gets `lkaihdpfpifdlgoapbfocpmekbokmcfd` — the id `%LOCALAPPDATA%\AutoControl\AutoControl.manifest` admits (`allowed_origins` lists ids). **Honest scope of that requirement:** none of the four cases needs the native side, and identity was never isolated from it — the two runs with the key stripped (`probe_head13.log`, `probe_head14.log`) failed **all four** cases with `{"error":"no tab or code"}` for a *driver* reason (next section), and a key-stripped run with the corrected dispatch was never made |
| Fixtures | `Test/ac_dialog.html` (`data-ac-tag=top`) + `Test/ac_dialog_child.html?tag=child&embed=1` (same `securityOrigin http://127.0.0.1:18777`), served by `Test/ac_test_server.js` on 18777 |
| Logs of every run quoted here | `%TEMP%\opencode\probe_head18.log`, `probe_head19.log`, `probe_head20.log`, `probe_pre2.log` (all four cases) and `probe_head_child1.log`, `probe_pre_child1.log` (**cold** child-first runs) |
| Verdicts | both builds: 3 of 4 cases land where they should, the 4th (child MAIN world) lands in the top frame — identically |

### 17.2 Re-run

```
node Test/ac_probe_build.js bd2d4fe  %TEMP%\opencode\ac-probe-head-key --force --keep-key
node Test/ac_probe_build.js 09c7e93  %TEMP%\opencode\ac-probe-pre-key  --force --keep-key
node Test/cdp_frameid_probe.js --launch --cdp 9245 --ext-dir %TEMP%\opencode\ac-probe-head-key \
     --profile <NEW_DIR_under_%TEMP%> --label HEAD-bd2d4fe                 # all four cases
node Test/cdp_frameid_probe.js --launch --cdp 9248 --ext-dir … --profile <NEW> \
     --label HEAD-CHILD-FIRST --order child                                  # the decisive one
node Test/cdp_frameid_probe.js --selftest                                    # injected bodies parse
node Test/cdp_frameid_probe.js --kill --cdp 9245                             # close what we launched
```

Five measured rules the driver encodes, each earned by being fooled once:

* **A fresh `--profile` per build.** Reusing a profile that already had a previous copy of the
  build registered keeps the OLD service worker alive: two new probes were added, and the run
  printed zero `[AC-PROBE] apiReq`/`inject` lines while `api-in` (an older probe) still fired. With a
  new profile dir every probe fired. `chrome.runtime.reload()` and `chrome.developerPrivate.reload()`
  were measured harmful here (they pushed the item back to `DISABLED`), so the driver does not reload.
* **`--order child` for any MAIN-world claim.** The product **memoises `runInPageCtx` per tab**
  (the bundle's `runInPageCtx <code>` seen-guard plus the `F()` value dedup). When `top` runs before
  `child`, the child's request is answered from that cache: `apiResp` returns the top document's
  object and **no `inject` and no `mainWorld-in` line is produced at all** — nothing is injected
  anywhere. Only a child-first run in a fresh tab measures what the product really does.
* **`#currentTab` is resolved against the ACTIVE tab** and the driver itself has an extension page
  open, so the driver activates the fixture tab before every case; without that
  `ACtl.runInFrames("#currentTab", …)` returned `[]` ("the current tab" was `main.html`).
* **The Run Script message must be produced, not paraphrased.** The first runs answered every case
  with `{"error":"no tab or code"}` in 1–4 ms: `funcCode` was interpolated into the injected
  expression instead of being JSON-encoded, so the SW received a non-string `code` and the shipped
  `typeof m.code !== "string"` guard (`sw.js:746`) rejected it. Recorded because from the outside
  "no dialog" and "the path is dead" look identical. The driver now sends the shipped shape —
  `{scriptId, tabId, targetTabs:null, funcCode, args:[], trigInstId}` with `{frameId:0}` to the top
  frame's `file42`, and a **unique** `scriptId`/`trigInstId` per call (`[AC-DUP]` answers
  `BLOCK completed` and drops a repeated `tabId:scriptId:trigInstId`).
* **A dialog belongs to one case.** Waiting only on the marker prefix counted a dialog left on screen
  by the previous case (measured: the `runInFrames` case was reported with the PLAIN case's text), so
  each case now matches on both its own marker prefix **and** a timestamp taken before it dispatched,
  and answers every outstanding dialog before starting.

### 17.3 The four cases, both builds (verbatim dialog texts)

| case | what it asks | HEAD `bd2d4fe` | `09c7e93` |
|---|---|---|---|
| P0 | plain `alert()` from a Run Script body (does `chrome.userScripts` injection run at all in this profile) | `AC-PROBE\|…\|PLAIN-USER-SCRIPT\|href=http://127.0.0.1:18777/ac_dialog.html\|tag=top\|typeofACtl=object\|winTop=true` — frameId = top | same text, top frameId |
| P1 | `ACtl.runInFrames("#currentTab",{depth:1}, fn)` with `alert()` in `fn` | `AC-PROBE\|…\|RUNINFRAMES\|href=…ac_dialog_child.html?tag=child&embed=1\|tag=child\|winTop=false` — frameId = **child** | same text, child frameId |
| TOP | `ACtl.runInPageCtx(fn)` with `alert()` in `fn`, called from the top | `AC-PROBE\|…\|MAIN-TOP-PROBE\|href=…ac_dialog.html\|sentinel=PAGE-SENTINEL-top-…\|tag=top\|typeofACtl=undefined` — frameId = top | same text, top frameId |
| CHILD | `ACtl.runInFrames(...)` **and inside it** `ACtl.runInPageCtx(fn)` with `alert()` | **no dialog from the child**; `runInFrames` resolves `[{href:…ac_dialog.html, tag:"top", world:"MAIN"}]` | identical |

P0 and P1 are the ground truth that makes the CHILD row mean something: in this profile the
user-script world does run and does reach the child frame, so "no dialog" is not "injection is dead
in this profile". `typeofACtl=object` in the USER_SCRIPT texts and `typeofACtl=undefined` in the
MAIN texts is the world discriminator the injected code reports itself.

### 17.4 The decisive trace — cold child-first run, verbatim SW record

HEAD (`probe_head_child1.log`; `09c7e93` in `probe_pre_child1.log` is the same list, only the
token/tabId/code lengths differ):

```
[AC-PROBE] execUserFunc-bake {"tabId":1547393955,"frameId":0,"ctx":{"scriptId":"fpfprp1e83h524n#1",
             "trigInstId":"fpfprp1e83h524n#1","targetTabs":null},"senderFramePresent":true}
[AC-PROBE] api-in  {"reqId":"__ac_hl4hlz3gsz","sender":{…,"url":"http://127.0.0.1:18777/ac_dialog.html",
             "frameId":0,"tabId":1547393955,"documentId":"572DCB73A2AF65FEB480EE8278639473"}}
[AC-PROBE] apiReq  {"props":["runInFrames","#currentTab",{"depth":1},{"FUNC":"function(){return Promise.resolve(ACtl.runInPageCtx(function(){…"}]}
[AC-PROBE] inject  {"tabId":1547393955,"frameIds":null,"allFrames":true,"codeLen":11,"codeHead":"!!window.FN"}
[AC-PROBE] execUserFunc-bake {"tabId":1547393955,"frameId":16,"ctx":{"scriptId":"…#1",
             "trigInstId":"…#1~7126444922919597~f5507603664449795","targetTabs":[1547393955]},"senderFramePresent":true}
[AC-PROBE] api-in  {"reqId":"__ac_7vifwdfn71","sender":{…,"url":"http://127.0.0.1:18777/ac_dialog_child.html?tag=child&embed=1",
             "frameId":16,"tabId":1547393955,"documentId":"13765858E0109EAC30F33FC7164FDBB1"}}
[AC-PROBE] apiReq  {"props":["runInPageCtx",{"FUNC":"function(){…alert('AC-PROBE|fprp1e83h524n|MAIN-CHILD-PROBE|href='+location.href+…"}]}
[AC-PROBE] execUserFunc-bake {"tabId":1547393955,"frameId":0,"ctx":{"scriptId":"…#1",
             "trigInstId":"…#1~7820843403439587","targetTabs":null},"senderFramePresent":true}
[AC-PROBE] mainWorld-in {"mUs":"mainWorld","mTabId":1547393955,"mFrameId":0,"codeLen":971,
             "sender":{…,"url":"…/ac_dialog.html","frameId":0,…}}
[AC-PROBE] inject  {"tabId":1547393955,"frameIds":null,"allFrames":false,"codeLen":1024,
             "codeHead":"try{(function(){/*AC-MV3-PROXY*/var N=\"_07736121617775837\",F=function(){…"}
[AC-MV3-EXEC-MAIN] res=object frame=0
[AC-PROBE] apiResp {"props":"runInPageCtx","senderFrame":16,"respHead":"{\"result\":{\"href\":\"http://127.0.0.1:18777/ac_dialog.html\",\"tag\":\"top\",\"world\":\"MAIN\"}}"}
[AC-PROBE] apiResp {"props":"runInFrames","senderFrame":0,"respHead":"{\"result\":[{\"href\":\"http://127.0.0.1:18777/ac_dialog.html\",\"tag\":\"top\",\"world\":\"MAIN\"}]}"}
```

and the dialog Chrome itself attributed:

```
message = AC-PROBE|fprp1e83h524n|MAIN-CHILD-PROBE|href=http://127.0.0.1:18777/ac_dialog.html|
          sentinel=PAGE-SENTINEL-top-1798572039707|tag=top|typeofACtl=undefined
frameId = the TOP frame's id (Page.getFrameTree: d0 ac_dialog.html, d1 …child.html?tag=child&embed=1)
```

Read line by line, this says five things, all measured:

* **Chrome delivers the frame.** The child's own `ACtl.runInPageCtx` request arrives with
  `sender.frameId = 16`, the child `url`, and the child `documentId`. `senderFramePresent:true`
  in the bake line is the SW's own test of the same field. So `frame=0` is **not** "Chrome did not
  tell us" — it is our own code choosing the tab and not the frame.
* **The child's request is an ACtl API request**, `props:["runInPageCtx",{FUNC:…}]` — the very
  channel whose request builder carries no frame (next bullet), not the `{__acUs:"mainWorld"}`
  channel the 2026-08-12 fix tightened.
* **`__acHandleUserMainWorld` is next entered with `frameId 0`** (`mainWorld-in … mFrameId:0`,
  `sender.frameId:0`): the MAIN-world request is issued by the **frame-0 dispatcher** — the SW had
  just injected the dispatcher into frame 0 (`execUserFunc-bake frameId:0` with a fresh
  `trigInstId … ~<rand>`), so the child's identity is already gone by the time the injection is
  decided.
* **The injection target is `{tabId, allFrames:false}`** — the `inject` line prints the object
  `__acInjectCode` hands `chrome.userScripts.execute`. Across every live call in both builds the
  only targets ever observed were `{tabId, allFrames:true}` (the bundle's `!!window.FN` liveness
  probe) and `{tabId, allFrames:false}`. **`{tabId, frameIds:[n]}` was produced by exactly zero
  live calls**, which is what §7-5's "fixed" claim and the old B46 could not see.
* **The answer the child gets is the top document's object** (`apiResp … "senderFrame":16` returns
  `href …/ac_dialog.html, tag:"top"`), and `runInFrames` reports that single top-frame object as
  its per-frame result array.

### 17.5 Verdict

* **PRE-EXISTING, not a regression.** The `09c7e93` run (`probe_pre_child1.log`) produces the same
  sequence, the same `mainWorld-in mFrameId:0`, the same `{allFrames:false}` target, the same
  `[AC-MV3-EXEC-MAIN] res=object frame=0`, and the same top-document dialog text with the top
  frameId. `git diff` between the revisions touches neither of the two functions that decide the
  target: `__acHandleUserApi`, `__acHandleUserMainWorld` and the prelude's `__acInjectCode` are
  **byte-identical** at `09c7e93` and `HEAD` (compared as exact text, not as a summary). Neither of
  the two suspects named in the plan is the culprit: the `Number.isInteger` guard added by the
  case 4 work lives
  in the `execResult` branch (`sw.js:786-815`), not in the routing path, and the `mainWorld` message
  shape is unchanged (`__acHandleUserMainWorld` is byte-identical, so the removed `acN` cannot have
  moved the frame).
* **The gap is still OPEN**: a subframe's `ACtl.runInPageCtx` runs in the top frame's page world.
  `Docs/FEATURES-MV3.md` §7 row 5 and the `runInFrames` row of the scripting table now carry the
  correction.

### 17.6 Mechanism, in the shipped code

`ACtl.runInPageCtx` from a USER_SCRIPT world is **not** a `{__acUs:"mainWorld"}` message: the ACtl
proxy sends `{__acUs:"api", props:["runInPageCtx", …]}`, which `sw.js:774` routes to
`__acHandleUserApi` (`sw.js:700-734`). That function builds the request the bundle handler `_Yh`
sees out of `type/scriptId/props/args/targetTabs/trigInstId` **only** — there is no frame field and
`sender.frameId` never appears in it — and passes `tab = sender.tab`. The bundle's
`case "runInPageCtx"` (`sw_core_bundle.js`, the file77 port) therefore has a tab and no frame: it
relays through the tab's isolated-world dispatcher (`F(k.id, …)` → `chrome.tabs.sendMessage(tabId, …)`
with no `frameId`, answered only by the frame-0 `file42`, since `manifest.json` keeps
`"all_frames": false` for `file42.js`), and the MAIN-world injection is finally issued by
`window.runInPageCtx` **in frame 0**, where `__acHandleUserMainWorld` correctly reads
`sender.frameId` — which is 0. `frameIds` support in `__acInjectCode` (`sw_prelude.js:201-254`) and
the `Number.isInteger` work are real code on a path the ACtl channel cannot reach.

### 17.7 B46 was blind; the replacement has proven teeth

The pin as committed read seven strings out of `sw.js`/`sw_prelude.js` (`injectDetails`,
`frameIds: [frameId]`, `' frame=' + frameId`, the `buildTarget` prose) and ran a runtime block that
only **printed** its result. Proof that it was blind, run 2026-12-29 (`%TEMP%\opencode\b46_blindness_proof.js`,
scratch outside the repo): copy `mv3-build/` to `%TEMP%`, apply the regression

```
- const frameId = (sender && typeof sender.frameId === "number") ? sender.frameId
-                 : (typeof m.frameId === "number" ? m.frameId : 0);
+ const frameId = 0;
```

in `__acHandleUserMainWorld` — i.e. make the shipped handler behave exactly like the browser
measures it — and run **the harness as it is at `HEAD`** against that copy:

```
[PASS] runInFrames subframes: execUserFunc targets sender.frameId (FEATURES-MV3.md §7-5) - frameId=true
[PASS] runInPageCtx frame routing: execMainWorld sender.frameId + __acInjectCode frameIds (2026-08-12) - src=true
SUMMARY: 131 pass, 0 known gaps, 1 FAIL, 1 notes      (the 1 FAIL is the unrelated stale tool
                                                        inventory of that scratch copy)
```

B46 stayed **[PASS]** with the mechanism broken: every grepped string survives the regression.

`Test/mh_test.js` B46 is now **behavioural**: it extracts the shipped `__acUsWrap`,
`__acHandleUserApi`, `__acHandleUserMainWorld` (from `sw.js`) and `__acInjectCode` (from
`sw_prelude.js`) with a brace/string/comment-aware extractor that must compile before use, runs them
in an isolated `vm` context against stub `chrome.userScripts`/`chrome.scripting`, and asserts the
**target objects** they hand Chrome: `{tabId:1, frameIds:[7]}` for a child sender,
`{tabId:1, allFrames:false}` for the top-frame sender (frameId 0 is falsy — that is exactly why the
two cases are separate), and a pin of the measured defect: the request built by the shipped
`__acHandleUserApi` carries **no** frame identity. If someone closes the gap, that third check goes
RED on purpose and points at the two documents to update.

Teeth, proven — `node Test/ac_pin_mutation_test.js`:

```
[PASS] b46-mainworld-ignores-sender-frame — mutations=1 — SUMMARY: 133 pass, 0 known gaps, 1 FAIL, 1 notes
        caught by: [FAIL] runInPageCtx MAIN-world: a CHILD sender targets that frame …
[PASS] b46-api-channel-carries-frame — mutations=1 — SUMMARY: 133 pass, 0 known gaps, 1 FAIL, 1 notes
        caught by: [FAIL] runInPageCtx ACtl API channel is FRAME-BLIND: __acHandleUserApi …
PIN MUTATION PROOF: all 22 mutations are caught by their pin
```

and the clean harness after the rewrite: `SUMMARY: 134 pass, 0 known gaps, 0 FAIL, 1 notes`.

### 17.8 Proposal only — no product code was changed for either item

Nothing below is implemented; the code in `mv3-build/` is untouched by this session (verified by
`git diff --name-only HEAD -- mv3-build` printing nothing).

* **`ACtl.runInPageCtx` from a subframe (the §7-5 gap).** The smallest change consistent with what
  was measured is to stop losing the frame where it is still available: give the ACtl API request a
  frame (`__acHandleUserApi` is the only place that has both `sender.frameId` and the request) and
  make the MAIN-world injection honour it. Two variants, in ascending risk, are worth a design pass
  before anyone touches bytes — (a) carry the frame in the request and use it where the bundle
  already accepts a target, keeping today's behaviour as the fallback when the frame is unknown;
  (b) route the subframe case through `{__acUs:"mainWorld"}` directly from the USER_SCRIPT world
  (that channel already targets `frameIds` correctly and is the one B46 now pins). Either variant
  must be verified with `node Test/cdp_frameid_probe.js --order child` in a fresh profile: the
  assertion is a dialog whose CDP `frameId` is the child's and whose text carries
  `tag=child`/`sentinel=PAGE-SENTINEL-child`, and the `[AC-PROBE] inject` line then showing
  `frameIds:[<child>]`.
* **`ACtl.include` from a child never returns and runs nothing** (measured once, §16.6 F7: no
  dialog on any session, `caller={"raw":"{\"__cdpTimeout\":32000}"}`). The cause is visible in the
  shipped implementation rather than in the browser: `sw_core_bundle.js` `case "include"` loads the
  URL and then runs the text through the **legacy** tab-level API —
  `_Yk.tabs["executeScript"](k.id, {code:m, runAt:"document_start"}, cb)` — so the request is
  tab-scoped, is aimed at `document_start` on an already-loaded document, and has no frame and no
  answer path back to a subframe caller. A diagnosis-only next step (no fix proposed here): drive
  the same call with `--order` on a case of its own while the `inject`/`apiResp` probes are live, and
  record whether a callback ever arrives, for `data:` and `http:` URLs and for a top-frame caller —
  that separates "the callback never fires" from "the callback fires in a frame nobody is waiting
  in", which is the distinction a fix would have to respect.

### 17.9 Not verified / limits

* The two builds were compared **as shipped** (`git archive` copies, `--keep-key`); the copies are
  instrumented, so the byte-for-byte identity claim is about the three routing functions, measured
  as exact text, not about the whole file.
* `--keep-key` was required for native-host admission; with the key stripped the copy still runs
  user scripts but cannot reach the native host — the cases above do not need the native side, and
  none of them was used to decide the frame question.
* The `data:` scheme is the only `ACtl.include` payload measured (§16.6); §17.8 lists what a proper
  characterisation would cover.
* The `runInPageCtx` per-tab memoisation is a measured **effect** (a second, different-code call in
  the same tab answers without `inject`/`mainWorld-in`); the exact cache key inside the obfuscated
  bundle was not decoded.

## 18. Can a SCRIPTED cursor replace the hand for the hover/element-chain tests? — measured (2026-12-31)

`Test/README.md` has long stated the physical-test rule ("the engine DROPS synthetic input, wheel
tests need a real hand"). That sentence bundles three separable things — the **cursor position**
(the engine reads it from Windows, type 330), the **engine's input decision** (the hook may drop
injected input, gated by `advOpts.ignInjInp`) and the **hover cache/region classification**. This
section separates them by measurement and quotes the chains, using the new driver
`Test/cdp_scripted_cursor_proof.js` (sections A–E, `[PASS]/[FAIL]/[GAP ]`, `probesEmitted`/
`cursorInView` printed in the `Test/cdp_v6_nested_test.js` convention).

* Run context: Chrome Dev `162.0.8222.0`, Windows 10, 150% display (`devicePixelRatio 1.5`), a
  **separate probe instance** — a pristine `git archive HEAD` copy of `mv3-build` installed with
  `Extensions.loadUnpacked` into a **new** profile on port **9224** (`--launch`), leaving the
  hand-started 9223 instance untouched. Verdict of the final run: `SUMMARY: 21 pass, 0 known gaps,
  0 FAIL` (reproduced on a fresh profile minutes later).

### 18.1 Preconditions are measurements, not assumptions

* **A dev-mode extension left unused gets auto-disabled by Chrome.** Measured on the 9223 dev
  instance: no `service_worker` target, `chrome` undefined **on the extension's own pages**, and
  `chrome.developerPrivate.getExtensionInfo` reported `state=DISABLED` with
  `disableReasons.unsupportedDeveloperExtension: true`. An absent SW target is also what an evicted
  worker looks like, so `/json/list` alone answers nothing. Consequence for every live test in this
  repo: **"the run did not start" must never be read as "the run passed"**. The driver now proves,
  before every section, that the item is ENABLED (via `chrome.developerPrivate`), that its `path`
  is the directory under test, that "Allow user scripts" is on, and that the SW answers
  `Runtime.evaluate` — per section, not once.
* **The SW console is silent by design on a fresh profile.** A new profile has no `advOpts`, and
  the port replaces the console methods (`console.warn === function(){}`) until `advOpts.logSw` is
  on: `Runtime.evaluate` answered `2` for `1+1` while no `Runtime.consoleAPICalled` ever arrived.
  Liveness is therefore proven by evaluate; log-based assertions first turn the product switch on
  (`--label` runs show the "turned the product switch on" line) and restore the byte-exact snapshot
  at the end (`remove` when the key was absent — `chrome.storage.local.set({})` is a no-op).

### 18.2 A — the scripted cursor IS the position the engine reports

`SetCursorPos` (via `Test/_probe_mouse.ps1`, DPI-aware) + `GetCursorPos` read-back vs native
**type 330** through the shipped `_Lk(330,8,…)`:

    move->(520,420)  OS={"x":520,"y":420}  engine330={"mouse":{"x":520,"y":420},"win":{"h":1990,"w":1830,"x":119,"y":145}}
    move->(760,520)  OS={"x":760,"y":520}  engine330={"mouse":{"x":760,"y":520},...}

Measured physical/engine ratio **1.000 / 1.000** (two-point delta, not assumed): the engine reports
OS **physical** pixels; CSS px = `(mouse − win)/devicePixelRatio` with `win` from 330 itself — exactly
the mapping `file43` uses. Aiming from `Browser.getWindowForTarget` DIPs plus a fixed 1.5 guess is
wrong twice (DIP vs physical, and window-chrome offset); the sweep therefore aims through 330 and
verifies with the page's own `elementFromPoint` at the engine-reported point.

### 18.3 B/C — the chain sweep: three known targets, distinct chains, empty control

All chains quoted verbatim from the shipped `_3e(true,false)` → `file43` path (each target: ≥2 s
settle, 2 rounds, both identical; `probesEmitted=8/8`):

    top-link-alpha    [["A","http://127.0.0.1:18791/__TOP_ALPHA__.png","http://127.0.0.1:18791/ac_cursor_sweep.html"]]
    top-link-beta     [["A","http://127.0.0.1:18791/__TOP_BETA__.png","http://127.0.0.1:18791/ac_cursor_sweep.html"]]
    child-link-gamma  [["A","http://127.0.0.1:18791/__CHILD_GAMMA__.png","http://127.0.0.1:18791/ac_cursor_sweep_child.html"],
                       ["IFRAME","http://127.0.0.1:18791/ac_cursor_sweep_child.html","http://127.0.0.1:18791/ac_cursor_sweep.html"]]
    plain-no-target   []

`distinct first-chains = 4 of 4`, the control answered **empty in every round**, and the child-frame
target was answered by the **child document** (its URL in the chain entry) — the per-probe-token
relay in `file43` at HEAD does answer from inside the frame. `cursorInView=3/4` counts the targets
whose chain names the owning document; the control is the fourth. **Verdict: for the case 6 element
chain, a scripted cursor replaces the hand** — given the DPI rule (18.2) and the ≥2 s cache settle.

### 18.4 D — foreign window is not our browser region

Notepad parked under the cursor: `Test/window_at_point.ps1` (WindowFromPoint → `Edit`, GA_ROOT →
`Notepad`, FOREGROUND = Notepad), native **340** → `{"hWnd":…,"inCache":false}` (not the extension's
window cache), `__acTest.zoneAsk` → `[0]`, `_3e` → `{"chain":[]}` with `probesEmitted=0`. All four
agree: the point is not over our browser.

### 18.5 E — what `ignInjInp` really buys (the physical rule is a CONFIG property)

Measured setting first: a fresh profile stores **no `advOpts.ignInjInp` key** (the UI then shows
"Don't ignore"). Test trigger 9611 (region 3 Web page, event **512**, action reload) added through
`Test/zone_add_test.js`, config pushed by opening/closing `main.html` (the shipped `_lr/_Gf` → type 60
path — SW evidence `Native type 60 (config) … blocked: 3 | list: 11`). The setting was changed through
the **real settings UI** (`main.html#options`, then the shipped lazy `<advOpts>` click, then
`select[name=ignInjInp]` + its `change` handler; read back from storage each time):

| stored value | TRIG(9611) | page evidence |
|---|---|---|
| **absent** (default, "Don't ignore") | **fired** — `← Trigger 750 id=30428 (handshakeSk=20817 → triggerId=9611)`, `TRIG trigger=9611`, `trig 9611: zones=[3,1] ∩ [3]` | engine consumed the wheel (no scroll, `combins.block:1`) |
| `"no"` (explicit) | **fired** (same 750 → 9611 mapping) | same |
| `"all"` (Ignore all) | **not fired** — zero SW lines for the injection | **`scrollY 0→300`** — Chrome itself handled the injected wheel, the engine ignored it |

The decompilation agrees with the live matrix: in `Test/native-disasm/decomp/00413cd0_FUN_00413cd0.c`
the injected-input branch is skipped only when `DAT_004a2424/25 != 0`, and `FUN_004291a0` (the type-60
parser) writes those bytes only for `"kbd"/"mse"/"all"` — the engine default is **do not ignore**.
So: **on default settings a scripted wheel DOES reach a trigger**; the Test/README "needs a real hand"
rule holds for configurations that set the ignore flags, not universally. The scroll under `'all'`
also proves the injected wheel was real (Chrome scrolled it) while the engine ignored it — the
failure mode is engine-side filtering, not injection.

Two facts that cost a debugging cycle each, both now in the driver header:

* a wheel trigger must be registered at **event 512** (`sw.js` comment: "512=down/1536=up");
  `Test/zone_add_test.js`'s header comment claims the opposite ("512 = wheel up") — with 1536 the
  scripted wheel-down never fires anything, which looks exactly like "the engine drops it";
* the Options panel renders Advanced Options **lazily on the `<advOpts>` click** (`file30`
  `.on("click","advOpts") → _pa()`); querying `select[name=ignInjInp]` without that click finds
  nothing and reads as "UI path unavailable".

### 18.6 Verdict lines

* **Case 6 element-chain assertions: YES, scripted cursor replaces the hand** (18.3 chains, per-target
  difference, empty control, child frame included), provided: DPI-aware positioning, aiming through
  330 (never through DIP guesses), ≥2 s settle per move, and the SW-console precondition (18.1).
* **Trigger/wheel: scripted wheel fires triggers on the DEFAULT config** (`ignInjInp` absent or
  `"no"`); under `"all"` nothing but a hand reaches the engine. `"all"` is a NON-DEFAULT
  configuration — tests that set it must restore it and prove the restore, as section E does
  (byte-exact snapshot + sha256).
* **Still needs a real hand:** trigger ACTION end-to-end (the reload action did not visibly execute
  in the measured 2.6 s window — action execution is unverified here), real gestures/hotkeys, any
  "felt responsive" judgement, and wheel-trigger runs on setups whose stored `ignInjInp` ignores
  mouse input. A `[GAP ]` from this driver (no cursor in view, silent console, missing SW) is never
  a pass.

### 18.7 Re-run

    node Test/cdp_scripted_cursor_proof.js --selftest
    node Test/cdp_scripted_cursor_proof.js --status 9224
    node Test/cdp_scripted_cursor_proof.js --launch --cdp 9224 `
      --ext-dir "$env:TEMP\opencode\ac-probe-head\mv3-build" `
      --profile "$env:TEMP\opencode\ac-probe-profile-<ts>" --label LIVE --rounds 2

The `--ext-dir` copy is rebuilt from a rev by `git archive <rev> mv3-build | tar -x -C <dir>` (the
`--keep-key` note in §17 applies: keep the manifest `key` so the native host admits the copy).
Against the hand-started instance: `node Test/cdp_scripted_cursor_proof.js 9223` (no reload, no
re-enable — the driver refuses to touch the switch and says so).

### 18.8 Not verified / limits

* Single machine, single display (150%); the physical/engine 1.000 ratio is measured here, not a
  constant — the driver re-measures it per run.
* `keybd_event` (the keyboard side of `ignInjInp`, `DAT_004a2425`) was not exercised — only the
  mouse path is measured; the reader is `FUN_00412e10` by decompilation, unverified live.
* The trigger ACTION (reload) execution stays unverified (18.6); only 750 delivery and the zone
  intersection are proven.
* Sections were run on HEAD `4009408`+? — precisely: the probe copy is `git archive HEAD mv3-build`
  taken at 2026-12-31, `file43.js` sha256 `37A85EE82BED397A`; while `mv3-build/file43.js`/`file70.js` are being edited
  `mv3-build/file43.js`/`file70.js` (case 6 rewrite in flight) these numbers describe HEAD-as-shipped,
  not the working copy.

## 19. Live record — the case 6 hover probe on the post-closure bytes (BOTH HALVES EXECUTED 2026-12-31:
### the SCRIPTED half ran (§19.7, ~01:10); the PHYSICAL half ran §19.15 (09:26–09:31, a real hand)

This is the plan, not a record: nothing in this section is measured yet. It exists so the live session
runs ONE pass and comes back with everything the 2026-12-28 case notes asked for, instead of two
half-runs. Do not delete or reword it as if it were a result; when the run happens, add the measured
section (§19.7) and mark this one as executed with its date.

Harness: `node Test/cdp_v6_nested_test.js <cdpPort> <serverPort>` (rewritten 2026-12-31 to score the
**shipped** wire: answers counted in each frame's ISOLATED world, page view counted by the parse-time
observers in `Test/ac_v6_nest.html` / `ac_v6_nest_a.html` / `ac_v6_nest_b.html`). Server:
`node Test/ac_test_server.js Test 18788`. Bytes: this repo's `mv3-build/` — the driver hashes
`file43.js`/`file70.js` **from the browser** (`fetch(chrome.runtime.getURL(…))`) and reports
`[GAP ]` if they differ from `mv3-build/`, so a stale unpacked copy cannot masquerade as a result.

### 19.1 Preconditions the run must print, not assume

* Browser build + OS and the extension id, from `/json/version` (the driver prints them).
* The loaded-bytes hashes (above) and the probe bounds read out of the **loaded** `file70.js`
  (`__acProbeSettleMs`/`MaxMs`/`MaxHops`/`MaxEntries`/`MaxStr`/`MaxUnable`) plus
  `__acMaxRelayPosts` from the loaded `file43.js`.
* SW console capture proven by a canary round-trip at start and at end (a dead SW target still appears
  in `/json/list`).
* Per-frame console canaries (MAIN world of top/A/B) proven delivered — the
  `Unchecked runtime.lastError` scan is scored only on contexts whose capture is proven.
* `advOpts` snapshot printed and restored at the end; `advOpts.logSw` is toggled by the run itself
  (live via `storage.onChanged`, no reload).

### 19.2 The physical half (a human hand; `Test/ac_v6_nest.html` → `_a.html` → `_b.html`)

1. Cursor held on `#deep-link` in the innermost frame (`href` `__deep_real__.png`). Record the
   resolved chain **verbatim** for at least three rounds, deepest-first: index 0 must be the innermost
   entry and the `ac_v6_nest_b.html` document, with the A and top IFRAME entries behind it.
2. The probe must close on the **contiguous** path, not on the 250 ms settle timer: the resolved
   latency of a full chain is measured inside the SW and compared with `__acProbeSettleMs`.
3. Two probes back to back with no reload: **both** must resolve the full chain — this is the regression
   guard for the per-frame `__acRelayN` budget reset (zeroed by the `{acProbeTok}` broadcast and by the
   top start), the most likely thing the last round could break.
4. Cursor off the fixture: idle probes must resolve (never hang), within `__acProbeMaxMs`.

**Status of these four rows (updated 2026-12-31 09:31): MEASURED — rows 1, 2 and 4 are `[PASS]` with a
real hand, row 3 is `[FAIL]`, reproduced in both hand runs; all numbers, the verbatim chain and the
classification of the FAIL are in §19.15.** The paragraph below is the pre-measurement plan kept for
chronology. It matters because the record must keep the two GAP classes apart:
`[GAP ] not-attempted` (no observation was made — nothing is implied about the product or the
procedure) is not `[GAP ] attempted, marker absent` (the only kind that would justify changing the
procedure or the fixture). Row 3 is now the second kind. The card sent on 2026-12-31 was answered
reflexively while the user was packing up to sleep, so it is not an observation of either kind; see §19.7.

### 19.3 The page-side controls, each canary-scored (RE-AIMED 2026-12-31, re-audit pass 2)

Each control is armed by the driver per round and fires **inside the child's own capture listener**
(`ac_v6_nest_b.html` records the post at parse time and calls `parent.__AC_ONCAP`), before the
extension's isolated-world listener can mark the capability used — the strongest payload a page can
deliver to that hop. Every "the page bought nothing" verdict is PASS only if, in the same round,
(a) the frame's own observer counted the injected posts (count printed) and (b) the extension's own
relay answer for that capability was accepted (reply `{ok:1,…}`, quoted). Missing either ⇒
`[GAP ]`, never PASS (`canaryVerdict` in `Test/cdp_v6_nested_test.js`).

**Why the old §19.3 was wrong, and is gone.** It armed `{viewportPoint:'x', smartMode:true,
acCap:<observed>}` — a 50-post flood of **string** points — as the blanking control. Since S-4 shipped,
`r()` rejects a non-array point, a point of the wrong length and non-numeric coordinates inside the
frame (no walk, no answer, no round trip), so that control measures the lever the closure **removed**:
its "the page bought nothing" verdict is a tautology, and its "accepted `{ok:1,unable:1}` never exceeds
`__acProbeMaxUnable`" expectation is unreachable from a junk point, because `unable` is now produced
only by a frame that genuinely cannot walk (dead/detached document), never by a malformed payload. A
string-point round is still run, but it is scored as a COST measurement ("0 walks, 0 answers, 0
`sendMessage`"), never as blanking.

* **Well-formed flood, two-sided boundary (the live replacement).** The parent posts
  `{viewportPoint:[x,y], smartMode:true, acCap:<invented, unique per post>}` — well-formed, because
  `r()` cannot tell a minted capability from an invented one, so every such post is a real walk and
  consumes one slot of the frame's per-probe `__acMaxRelayPosts` allowance (distinct strings per post:
  repeats of an already-answered capability are dropped by `__acUsed` before the counter). Both sides
  are scored:
  - **< `__acMaxRelayPosts`** (the driver uses 3): the resolved list is **byte-identical** to the
    unarmed run, with the deepest entry at index 0, and the frame really counted the injected posts.
  - **≥ `__acMaxRelayPosts`** (read from the loaded `file43.js`, 4): the child's hop is **gone** — no
    deepest entry at all, and index 0 is the **parent's** entry, i.e. the eviction the header comment
    promises (3 such posts leave room for the one real relay, 4 drop it). An unarmed baseline chain must
    have been taken in the same run or this line is a GAP.
* **`unable` is provoked by destroying the frame, not by junk.** A round navigates the innermost frame
  the moment the capability arrives (`__AC_ARM=5`), so the document and its isolated world die
  mid-probe. What is scored: the probe still **resolves**, on the settle window (`__acProbeSettleMs`,
  read from the loaded bytes — 250 ms) and **not** by waiting for `__acProbeMaxMs` (1500 ms); the frame's
  own observer recorded the navigation; accepted `{ok:1,unable:1}` replies per capability stay ≤
  `__acProbeMaxUnable` (2) — and if zero `unable` replies appear, the line says so instead of pretending
  the path was measured.
* **A frame that missed the `{acProbeTok}` broadcast must not silently lose a hop.** The innermost
  iframe is destroyed and re-appended (the state a frame created after the broadcast is in), the new
  document is verified to be a NEW context, answers are counted in ITS OWN isolated world (a fresh
  `chrome.runtime.sendMessage` wrapper) and **two** probes must both return the full chain. If the
  rebuilt frame produces no accepted answer of its own the verdict is `[GAP ]`, because a chain missing
  that entry and a chain from a stale document look identical.
* Flood budget (kept, correctly aimed): well-formed plus junk posts into the child cost that frame at
  most `__acMaxRelayPosts` `chrome.runtime.sendMessage` calls **per probe**, and the chain is unchanged.
* Legacy shapes: `{elemsFromPoint:[…], token:<cap>}` and `{viewportPoint, probeSeq, last}` (no
  `acCap`) posted at the same flood size must be inert — the deleted 2026-12-28 design's vocabulary must
  buy nothing on the shipped wire.
* Legitimate duplicate: the parent re-posts the **same** capability with a well-formed point → the
  frame's used-store must drop it (a capability may be redeemed once).
* Source shapes: a MAIN-world **self-post** (`e.source === window`) and a **grandparent** post
  (`e.source` = top) carrying a real capability must produce 0 answers.
* **Negative control on the pre-fix bytes (before-picture, separate artefact).** The same control run
  against the pre-closure bytes must **blank** the hop (the deepest entry disappears). Note honestly
  what is and is not the pin: `%TEMP%\v6_armed_control.js` loads its **own** `file43_pre.js` /
  `file70_pre.js` pair (bytes of `b3c09ec`) and is therefore **a before-picture,
  not the regression pin** — the pin is `mh_test` B68, which runs the shipped files. Pass
  `--expect-bytes <dir>` so the record states which bytes produced the blanking.
### 19.4 What a page can and cannot see

* `window.__acProbeTok` is `undefined` in every MAIN world (top/A/B) while each ISOLATED world holds a
  `_p`-prefixed token — and the capability string **is** visible in the recipient's MAIN world (the
  parent→child relay post is the one step the page can see, which is why a page can pre-empt a hop but not
  invent one).
* No `Unchecked runtime.lastError` in any frame console or the SW console.

### 19.5 `__acProbeListenerOk` in both logging configurations

Measured twice, with `advOpts.logSw` OFF and ON: `__acProbeListenerOk === true` and no
`probe answer listener NOT registered` line. Each configuration's scan is scored only if a directly
emitted `console.error` was delivered in that configuration (the canary), and the OFF side must show
`console.log`/`console.warn` swallowed while `console.error` still arrives — that contrast is the
reason the registration line is on `error`.

### 19.6 Reporting rule for the session

Per `Docs/CHANGE-HANDOFF.md`: the change note states the browser build + OS, the **physical** action
(hold the cursor on `#deep-link`, release, re-hover) and the observed marker (chain contents, answer
counts, latency numbers, canary counters). A green harness or a diff read is not a live run. Anything
the run could not measure stays `[GAP ]` with what it would have needed.

### 19.7 Execution record (2026-12-31, ~01:10 local) — SCRIPTED half RAN, PHYSICAL half not

**Status, in one line each.**
* **SCRIPTED** (`--scripted`, driver moved the cursor): **RAN**, and it produced the load-bearing
  observation (a full chain closing on the contiguous path). Everything quoted below in this section is
  SCRIPTED evidence — see §18 for what a scripted cursor may and may not prove.
* **PHYSICAL** (a human hand, §19.2): **`[GAP ]` — NOT ATTEMPTED, no observation was made.** The user was
  asked on screen (card) while packing up to sleep at 3 a.m. and answered it reflexively; the pass was
  never deliberately run, so the button press says nothing about the rig, the procedure or the product.
  No physical row is PASS, and none is recorded as "tried and failed" either.
* The run that is quoted here predates the contamination guard (§19.8), so its rounds are labelled with
  the gate state as far as the driver could see at the time; the restart (§19.9) re-runs with the guard.

**Instance (this run only; it dies with the machine).**
`browser=Chrome/162.0.8222.0`, `os=Windows NT 10.0; Win64; x64`, CDP port **9231**, own private profile
`%TEMP%\opencode\ac-v6-profile-1798679369998`, extension loaded unpacked from **this repo's
`mv3-build/`** (`Extensions.loadUnpacked`, id `lkaihdpfpifdlgoapbfocpmekbokmcfd`), fixtures served by
`node Test/ac_test_server.js Test 18792` (`http://127.0.0.1:18792/ac_v6_nest.html`).
Cursor source printed by the driver: `SCRIPTED — Test/_probe_mouse.ps1 (SetProcessDpiAware+SetCursorPos),
position read back from the OS and from native 330. NOT a hand.`

**Loaded bytes (read from the browser, not from disk)** — `file43.js` sha256
`EF11E06FB566FA2F1AF042E244601A2EA05B6688A7E29FA54895FAAEE2A7C82B` (12841 B), `file70.js` sha256
`EFAA8A13E0F1BD96D9CEA8D1E5AA44ED8AE8C7831A815CBED583E9CBB55BE33E` (25368 B); the driver's own verdict
line: `[PASS] the browser runs the bytes this run claims to test — loaded == mv3-build/`. Probe bounds
read from the loaded SW: `{"settleMs":250,"maxMs":1500,"maxHops":16,"maxEntries":32,"maxStr":2048,"maxUnable":2}`;
frame side `__acMaxRelayPosts = 4` (loaded `file43.js`).

**What was captured, verbatim (the load-bearing rows).**

```
#5 [legacy]         T+32.7s p1=5ms  chain=3 deep=Y p2=261ms deep2=n | B ans=1 send+1 unable=0 | … relay=1 caps=["_p6084684325…"]
#6 [dup]            T+36.8s p1=4ms  chain=3 deep=Y p2=262ms deep2=n | B ans=1 send+2 unable=0 | … relay=1 caps=["_p8279132173…"]
#7 [self]           T+40.9s p1=255ms chain=1 deep=n p2=4ms  deep2=Y | B ans=1 send+3 unable=0 | … relay=1 caps=["_p5583629639…"]
#8 [self forged]    T+45.0s p1=258ms chain=2 deep=n p2=4ms  deep2=Y | B ans=1 send+4 unable=0 | … relay=1 caps=["_p9859548959…"]
#10 [detach-deepest] T+53.4s p1=8ms chain=3 deep=Y p2=271ms deep2=n | B ans=BLIND
#11 [plain]         T+57.4s p1=4ms  chain=3 deep=Y p2=3ms   deep2=Y | B ans=BLIND
```

Reading of those rows, restricted to what the numbers say:
* With the cursor provably on the innermost link (`hit={"c2":{"id":"deep-link","tag":"A"}}` and
  `hit cx,cy == 234,174` = the link centre), `_3e` resolved a **3-entry chain containing the deepest
  document in 4–8 ms** — i.e. on the **contiguous** path, an order of magnitude inside the 250 ms settle
  window and far inside `__acProbeMaxMs = 1500`. That is §19.2 items 1–2 (scripted variant), and rows
  #11/#7 show the second probe of the same round also reaching the deep entry (`deep2=Y` at 3–4 ms),
  which is the `__acRelayN`-reset guard (§19.2 item 3) in the scripted form.
* The same rounds record `B ans=1 … relay=1` — the innermost frame's OWN isolated world counted the
  extension's relay post and produced one accepted answer. The chain and the answer are therefore two
  independent readings of the same event, not one number twice.
* Rounds whose aiming did not land read `chain=1 deep=n` at ~254–268 ms: that is the *settle-timer*
  path (nobody answered), and it is exactly what an unaimed round looks like. They are **not** counted
  as product evidence, and the reason is §19.8.

**Physical rows (§19.2): `[GAP ]` — NOT ATTEMPTED.** No observation was made. The on-screen card was
answered during a late-night pass, and the reply (nothing worked, no detail) is recorded here as
what was pressed, not as what was seen: there was no deliberate attempt behind it, so it licenses no
conclusion about the fixture, the procedure, or the product. Two classes must stay distinguishable in
this file: **`[GAP ]` not-attempted** (this row, tonight) versus **`[GAP ]` attempted, marker absent**
(which alone would justify reworking the procedure). No `Input.dispatchMouseEvent`/CDP-synthesized
pointer is behind any physical row, because no physical row exists yet.

### 19.7.1 State at the end of the 2026-12-31 session (nothing here is a result)

A second scripted run (`node Test/cdp_v6_nested_test.js 9231 18792 --scripted --settle 2100 --max 8`,
log `%TEMP%\opencode\v6_run3.out`) was started to re-measure with the §19.8 contamination guard and the
context re-mapping. **It hung: the log stops at 03:18 local (01:18:12Z) with 1279 bytes and no verdict
block, and the file did not grow in the next 31 minutes** while the two node processes sat at ~0.05 s
CPU. This is not the machine sleeping — the system event log shows no sleep/resume since 21:57 the
previous day, and the user had only switched the **monitor** off. The cause is §19.10. Those 12 lines are
**not evidence** and must not be quoted as a run; the driver was killed, the log kept.

The run's own `ROUNDS (scripted=…): SCORED=n CONTAMINATED=n OFF-TARGET=n HAND=n` line is what makes a
run quotable, and until that line exists the scripted rows above (§19.7) remain the only measured
numbers.

### 19.11 The guarded run that finally completed (04:07 local, fresh instance) — and what it did not prove

`node Test/cdp_v6_nested_test.js 9232 18792 --scripted --settle 2100 --max 6` (own private instance,
port 9232, own profile `ac-v6-profile-2-61895214`, extension from this repo's `mv3-build/`), log
`%TEMP%\opencode\v6_run8.out`. Final line: `V6 NESTED: 12 pass, 4 fail, 14 gap`. SCRIPTED numbers only.

What was measured well:

* The rig-liveness gate passed with real timings: `browser target 1+1=3ms`, `sw 1+1=1ms value=2`,
  `sw setTimeout(200)=213ms`, `page 1+1=0ms value=2`, `page setTimeout(200)=202ms`,
  `page visibilityState=1ms value="visible/visible"` — so the §19.10 silence belonged to that one frozen
  instance, not to the machine.
* The aiming gate worked and is now the thing that decides what counts: `aim[round 1 plain] #2 …
  asked physical=[470,406] set+read={"x":470,"y":406} before-probe …=470,406 drift-from-other=0
  engine330={"x":470,"y":406} hit={"cx":234,"cy":174,"c2":{"id":"deep-link","tag":"A"}} => GATE set=OK
  quiescent=OK engine=OK hit=OK (Δcss=0,0) → ATTRIBUTED`. `ATTRIBUTION #1 → SCORED`.
* **The deep hop did NOT reproduce in this run**: the one SCORED `plain` round resolved `chain=1 deep=n`
  at 263/266 ms (the settle path), with `relay=0` — the frame never saw a capability post. The
  position explanation is measured out, not assumed: the driver asked A's own isolated world what is
  under the point the probe used and got `{"point":[351,261],"tags":["IFRAME#f2","HTML"]}`, i.e. at
  that point A's document does have the inner iframe under it. So the missing hop is not (yet)
  explained by the cursor.
* Two facts in that line matter for tomorrow. The start post carried `viewportPoint=[351,261]`, which I at
  first read as "physical minus engine window origin, **without** the `devicePixelRatio` division" — that
  reading was **wrong** and §19.12 corrects it: `234×1.5=351`, `174×1.5=261`, so the posted pair was the
  correct device-pixel input for a path that divides, and `file43` does divide on that path. The 4 `FAIL`s
  are: capability visible in the recipient MAIN world, `console.error` with Log-SW OFF, the
  rebuilt-innermost-frame chain, and the end-of-run SW canary — the last one means the SW console capture
  was already gone when the final phases ran, so those last verdicts are under-evidenced rather than
  results. Each of the four is classified in §19.13.

Verdict on this run: **12 PASS lines stand** (liveness, loaded bytes, aiming, idle probe never hangs,
S-2 unable budget, token invisible to MAIN worlds, no `lastError`, listener-registered in both logging
configurations); the §19.3 page-control and flood verdicts are `[GAP ]` because too few rounds reached a
SCORED chain, **not** because the controls were disproved. §19.7 remains the measured scripted record of
the contiguous-close claim.

### 19.12 The decisive coordinate measurement (04:12 local) — the three readings agree, so the lost hop is not a aiming/coordinate bug

The question was put to me squarely: `_3e` in `file70.js` does not trust a caller point — it opens
`let _3e=_we(function*(a,b=!1){let {mouse:c,win:d}=yield _Vy(_Ua, …`, i.e. it takes the **engine's**
cursor position and the **engine's** "window under the cursor", and the posted point is derived from
those two. So only three readings can explain `chain=1 / relay=0` while the page hit-test says the cursor
is on `#deep-link`: the engine's mouse, the engine's window, and what the TOP frame hit-tests at the point
the probe used. `node Test/cdp_v6_nested_test.js 9232 18792 --scripted --settle 2100 --max 2` (fresh
instance, own profile), log `%TEMP%\opencode\v6_run9.out`, prints all three for one SCORED round
(`DECISIVE #1`, 02:12:44.691), verbatim:

```
DECISIVE #1 engine330 mouse={"x":470,"y":406} win={"h":1990,"w":1830,"x":119,"y":145} | mouse−win=[351,261]
  | posted viewportPoint=[351,261] | want css={"x":234,"y":174,"w":220,"h":60,"dpr":1.5} | dpr=1.5
  | page hit={"cx":234,"cy":174,"hit":{"id":"f1","tag":"IFRAME"},"c1":{"id":"f2","tag":"IFRAME"},"c2":{"id":"deep-link","tag":"A"}}
GEOMETRY (TOP MAIN) {"dpr":1.5,"vw":[1220,1326],"f1Top":[40,40,524,384],"f2InA":[20,60,444,264],
  "deepInB":[60,40,220,60],"aHref":"http://127.0.0.1:18792/ac_v6_nest_a.html","bHref":"…/ac_v6_nest_b.html"}
```

The three readings side by side, and they agree: **engine mouse** `(470,406)` (which equals what
`SetCursorPos` was asked for and what the OS read back), **engine window** origin `(119,145)`, so
`_3e`'s derived point is `(470−119, 406−145) = (351,261)` — exactly the pair the driver posted, and
`351/1.5 = 234`, `261/1.5 = 174` = the CSS centre of `#deep-link`, which is also where the browser's own
per-document hit-test puts `f1 → f2 → #deep-link` (`cx=234, cy=174`). There is no divergence between "the
point the driver believes it aimed at" and "the point `_3e` computed".

`elementsFromPoint` **in the TOP frame, both readings, both worlds** (same run, 02:12:44.692–693):

| world / point | `[351,261]` (device px) | `[234,174]` (CSS px) |
|---|---|---|
| TOP MAIN | `{"top0":"IFRAME#f1","tags":["IFRAME#f1","HTML"]}` | `{"top0":"IFRAME#f1","tags":["IFRAME#f1","HTML"]}` |
| TOP ISOLATED (extension world) | `{"top0":"IFRAME#f1","tags":["IFRAME#f1","HTML"]}` | `{"top0":"IFRAME#f1","tags":["IFRAME#f1","HTML"]}` |

At the TOP document **both** readings put an `IFRAME` at `[0]`, so the top-level walk cannot be blamed on
the reading — the question, if it were a coordinate question, could only live one level down. It is not
there either: the geometry says the CSS chain is the consistent one (`234,174` ∈ `f1[40,40,524,384]`;
A-local `(194,134)` ∈ `f2[20,60,444,264]`; B-local `(174,74)` ∈ link `[60..280]×[40..100]`), the
device-pixel chain breaks only at the last hop (`311,221` is still inside `f2`, `291,161` falls **outside**
the link) — and what the product actually posts into the child is recorded in the run: the innermost
frame's MAIN-world observer counted a relay post carrying `{"vp":[170,70],"src":"parent"}`, and
`170,70` is precisely the **centre of `#deep-link` in B's own CSS space** (`60+220/2, 40+60/2`). The relay
posts child-local CSS px, i.e. the dividing path is what the product uses end to end. That is also why the
`A isolated elementsFromPoint([351,261]) = ["IFRAME#f2","HTML"]` line in §19.11 proves nothing: the driver
asked A's document — a CSS-px space — with a device-px number.

**Answer to the question asked: run8's lost deep entry was NOT a harness coordinate bug.** The engine
mouse, the engine window and the top-frame hit-test agree, and the relay carries the correct child-local
CSS point. What the same run then shows is that the hop is **timing-dependent, not position-dependent**:
in `v6_run9.out` round `#2 [junk…]` the first probe resolved `chain=1 deep=n` at 256 ms and the **second
probe of the same round, 250 ms later, resolved `deep2=Y` in 5 ms** with `relay=1` and one accepted answer
from `B`; in round `#1 [plain]` both probes stayed `chain=1 deep=n, relay=0`. Same cursor, same verified
geometry, same document — one probe misses, the next gets the whole chain on the early path. What is still
unexplained is **why A does not relay to `f2` on the first probe** (`relay=0`, B's observer counts zero
posts) while it does 250 ms later; that is the open item, and it is a product/timing question, not a
`Test/_probe_mouse.ps1` question.

### 19.14 Why the hop is missing, measured (04:16–04:20 local) — it is not the cursor, not the coordinates, and not the relay budget

Four more single-round scripted runs against the same instance (`--max 1`, logs
`%TEMP%\opencode\v6_run12_1.out`, `v6_run12_2.out`, `v6_run13_1..3.out`), with the driver now printing the
frame state at the instant of a missing hop and the hit-tests at both candidate points. The rounds are all
SCORED (`gate={"setOk":true,"quiescent":true,"engOk":true,"hitOk":true,"dxC":0,"dyC":0}`). What came out:

| round | probe 1 | probe 2 (250 ms later) |
|---|---|---|
| `v6_run9` #1 | `chain=1 deep=n` @255 ms | `deep2=n` @266 ms, `relay=0` |
| `v6_run9` #2 | `chain=1 deep=n` @256 ms | **`deep2=Y` @5 ms**, `relay=1` |
| `v6_run10` #1 | `chain=1 deep=n` @266 ms | **`deep2=Y` @5 ms**, `relay=1` |
| `v6_run11` #1 | **`chain=3 deep=Y` @4 ms** | `deep2=n` @267 ms |
| `v6_run12_1` #1 | **`chain=3 deep=Y` @4 ms** | **`deep2=Y` @4 ms** |
| `v6_run12_2` #1 | `chain=2 deep=n` @263 ms | `deep2=n` @264 ms, `relay=0` |
| `v6_run13_1` #1 | **`chain=3 deep=Y` @4 ms** | **`deep2=Y` @5 ms** |
| `v6_run13_2` #1 | `chain=1 deep=n` @262 ms | **`deep2=Y` @4 ms**, `relay=1` |
| `v6_run13_3` #1 | **`chain=3 deep=Y` @4 ms** | **`deep2=Y` @4 ms** |

So the outcome is **not deterministic per probe**: the same instance, the same page, the same verified
cursor position gives the full chain on the contiguous path at 4–5 ms in some probes and `chain=1 deep=n`
on the 250 ms settle path in others, in either order. "The first probe always misses" is therefore also
dead as an explanation.

In the missing probes the frame state, read immediately after that probe (`STATE AFTER PROBE 1`,
`v6_run13_2.out` 02:19:20.235), is:

```
{"A":{"href":"http://127.0.0.1:18792/ac_v6_nest_a.html","relayN":0,"tok":"string len 30","used":"(undefined)",
      "maxPosts":"absent","obsPosts":null},
 "B":{"href":"http://127.0.0.1:18792/ac_v6_nest_b.html?late=…","relayN":0,"tok":"string len 30",
      "used":"(undefined)","maxPosts":"absent","obsPosts":null}}
```

and the hit-tests in A's document, both worlds, both candidate points (`v6_run12_2.out` 02:17:32.5):

```
elementsFromPoint A MAIN      (CSS chain point)    [194,134] => {"top0":"IFRAME#f2","tags":["IFRAME#f2","HTML"]}
elementsFromPoint A MAIN      (device chain point) [311,221] => {"top0":"IFRAME#f2","tags":["IFRAME#f2","HTML"]}
elementsFromPoint A ISOLATED  (CSS chain point)    [194,134] => {"top0":"IFRAME#f2","tags":["IFRAME#f2","HTML"]}
elementsFromPoint A ISOLATED  (device chain point) [311,221] => {"top0":"IFRAME#f2","tags":["IFRAME#f2","HTML"]}
```

Read the two blocks together with §19.12: **A holds the token** (`tok: "string len 30"`, so it is not a
token-broadcast miss), **A's relay counter is 0** (`relayN: 0`, so the `__acMaxRelayPosts` budget is not
the reason — nothing was spent), **A's own document puts `IFRAME#f2` at `[0]` under every candidate point
in both worlds** (so the walk could not have missed it by position), and yet **no post reached B at all**
(`B posts … relay=0`, `B ans=0`). `__acUsed` and `__acMaxRelayPosts` are not reachable as globals in the
isolated world (`"(undefined)"` / `"absent"`), which is a fact about the injection, not about the probe.

The byte that gates the post is in `file43` (parent→child relay):

```
if(child&&resp&&"string"==typeof resp.acCap){try{child.el.contentWindow&&child.el.contentWindow.postMessage(
  {viewportPoint:child.point,smartMode:child.sm,acCap:resp.acCap},"*")}catch(x){}}
```

with the shipped comment above it saying that when the capability does not come back "this hop simply does
not happen, and the SW's own settle/cap timers end the probe". A missing post with `relayN=0` is exactly
that shape: **the parent never had a capability to post**. The driver's own numbers match — the rounds that
resolved carry `caps=["_p…"]` and `relay=1`, the missing ones carry `caps=[]` and `relay=0`.

**Conclusion, stated plainly because it decides what is left to fix: run8's lost deep entry is product
behaviour, not a harness coordinate bug.** The aiming/coordinate hypothesis is measured out (§19.12), the
token hypothesis and the relay-budget hypothesis are measured out here, and what is left is on the
extension side: whether a capability is returned for that frame in that probe is not deterministic
probe-to-probe, and the unmeasured part is now precisely "why the capability is absent on that probe"
(the SW's cap path in `file70`, not `Test/_probe_mouse.ps1`, not `file43`'s walk). Nobody should re-run the
DPR/coordinate theory: the relay posts the child's own CSS centre (`vp=[170,70]` for a link at
`[60,40,220,60]`) and the top frame hit-tests an `IFRAME` at `[0]` for both readings.



**Dated follow-on to that open question — 2026-12-31 04:35 local, read-only code reading, UNTESTED HYPOTHESIS, not a finding.** From the shipped bytes, a frame can hold a broadcast token and still never be asked to post, because the capability is never pre-allocated: `_3e` (file70 @22221) does `let {mouse:c,win:d}=yield _Vy(_Ua,(b?_hs:_Ae)|_Qi)` (the type-330 mouse + window-under-cursor round trip), then the tab lookup `_aj` and `yield _wj(g,{allFrames:!0,matchAboutBlank:!0,file:"file43.js"})`, then `let h=[c.x-d.x,c.y-d.y]`, mints `tk="_p"+(Math.random()+"").slice(2)+(Date.now()+"").toString(36)`, **awaits** the broadcast `sendMessage(g,{acProbeTok:tk},{},fin)` (with `setTimeout(fin,250)` as its own cap) and only then `__acProbeBegin(g,tk,f)` + `{acProbeStart:1,viewportPoint:h,…}` to `{frameId:0}` — so ordering is inject → token broadcast → start, and per-hop minting happens **after** the start, lazily, in exactly one place: `__acProbeAnswer`'s `if(Array.isArray(m.relay)&&2===m.relay.length&&"number"==typeof m.relay[0]&&Number.isFinite(m.relay[0])&&…&&seq<__acProbeMaxHops){const cseq=seq+1,cc=p.id+"."+cseq+"."+__acProbeRand();p.caps[cc]=cseq;reply={ok:1,acCap:cc}}`. The parent posts only on the strength of that reply (`file43`: `if(child&&resp&&"string"==typeof resp.acCap){…postMessage({viewportPoint:child.point,…})}`), and `child` exists only if `host&&"IFRAME"==host.tagName` with a finite rect/border/padding arithmetic (`ans.relay=child.point;ans.last=0`), else `ans.last=1` and no relay field, or the surrounding `catch` sets `ans.unable=1` and calls `__acSend(ans,cap,rp,null)` — `child=null`, **no post at all**. That single shape reproduces every measured number in §19.14 (token held, `relayN=0`, zero posts reaching the child, the answer still accepted so the frame keeps its chain entry, the probe ending on the 250 ms settle timer), and it is the only one consistent with the outcome flipping probe to probe in either order on a warm instance, because both branches are taken from `try` blocks the shipped comment itself labels "a document that cannot answer (detached, mid-navigation)". Of the three candidate races: (i) the mint table not yet populated is ruled out by the byte above — `p.caps[cc]` is written synchronously *before* `ans(reply)`, and the parent's post happens in the `sendMessage` callback after that reply, so no answer can arrive before its own capability exists (`__acProbes` is also per tab and `p.caps` is fresh per probe: `const __acProbes={};/* tabId -> the probe of that tab */`); (ii) a stale mark / the 64-reset is ruled out because that reset belongs to `file43`'s repeat table (`Bounded (reset at 64)`, @7122) keyed by the minted capability string, which carries `__acProbeRand()` and cannot collide across probes, and because such a drop happens in the child *after* the post is delivered — the child's observer would still have counted it, and it counted zero; (iii) the `unable` path is the survivor and is **not** excluded by the existing data, because the driver counts `unable` only for the innermost frame (`unable=' + (ans.B && …)`), so an `unable` from A is invisible in every log line above. Cheapest distinguishing observation, no product change and no new counter: print, for a missing round only, the answer wrapper's already-recorded per-frame tally for **A** (the same `{cap,unable,reply}` objects the S-2 check already reads, plus `firstRelayPointInto('A', obs)`, which already returns the `vp` A was given) — `unable:1` on A's answer settles (iii); `unable:0` with `reply.ok:1` and no `acCap` moves it to the `m.relay` gate, in which case evaluating `c[0].tagName`, `getBoundingClientRect()` and `getComputedStyle().borderLeftWidth/paddingLeft` at that `vp` in A's isolated world shows whether the arithmetic produced a finite pair or the head was not an `IFRAME`.

**Implemented 04:27, NOT YET RUN.** The first of those two readings is now in the driver: in a
round whose first probe misses the deep entry, `Test/cdp_v6_nested_test.js` prints, at the same
instant as the frame state, the answers each of `top`/`A`/`B` put on the wire for that probe
(`STATE AFTER PROBE 1 … AAnswers/BAnswers/topAnswers`, the `{cap,unable,last,relay,reply}` fields
`INSTALL_ANS` already records — a print, no new counter and no shipped byte touched). It has never
run against a live browser, so it decides nothing yet; `AAnswers` showing `unable:1` on A settles
the hypothesis, `reply:{ok:1}` with no `acCap` refutes it and points at the `m.relay` gate instead.



### 19.13 The four `[FAIL]` lines of §19.11, classified (no untriaged FAIL left)

All four are reproducible: `v6_run8.out` and `v6_run9.out` fail the same lines.

1. **"the capability IS visible in the recipient MAIN world" — harness scoring, not a product defect.** The
   line's own data says the assertion is satisfied (`innermost MAIN world recorded 1 relay posts carrying an
   `_p`-prefixed acCap, sample=[{"cap":"_p…","vp":[170,70],"src":"parent"}]`) and the reason it is printed as
   FAIL is the clause after it: `canary: the innermost frame's observer saw no post at all` — the driver
   refuses to accept a MAIN-world observation whose canary did not fire, and reports FAIL instead of GAP.
   Reading the rule as written: the product behaviour holds (a page in the child's MAIN world does see the
   capability, which is the documented step the page can see), the harness just cannot sign for it in a
   canary-blind round.
2. **"`console.error` stays live while `console.log/warn` are no-ops (Log SW OFF)" — harness expectation, not
   a defect.** Measured `errorProbe=1 warnProbe=1 logProbe=1`: with the Log-service-worker setting OFF this
   Chrome build still delivered `warn` and `log`, so the contrast the check asserts is
   build/configuration-dependent. The shipped code does not depend on that contrast being measurable — it
   puts its registration line on `console.error` because error survives, which is the part that stayed true.
3. **"a rebuilt innermost frame still produces the FULL chain" — documented limitation, scored FAIL for the
   canary reason.** `file43`'s own comment is the byte that decides it: `…means this hop simply does not
   happen, and the SW's own settle/cap timers end the probe` — a frame created **after** the last token
   broadcast cannot know the capability, so the chain silently stops. The run's own numbers match
   (probes=2, deepest entry=1, accepted answer from the NEW document=1) and the FAIL is the canary clause
   again. Live confirmation that the path is otherwise real: `rebuilt-frame probe #1: ms=4 deep=Y
   chain=[["A","http://127.0.0.1:18788/__deep_real__.png",…]]` with `reply="drop:sender"` for the post that
   did not come from the parent — `a.source != parent` is enforced live.
4. **"postcondition — SW console capture still alive at the end" — rig/harness, and it qualifies other
   verdicts.** The closing canary (`AC-CANARY-SW-close-…`) was not delivered in either run, so from the last
   phases on the driver could not prove the SW log path was alive. Verdicts that rest on SW console lines
   after that point are therefore **silence, not evidence**: in both logs those are the phases whose lines
   print `CANARY DID NOT FIRE` — the earliest-path timing check (`deep-chain latencies=[]`), the ordering
   check (`SCORED deep rounds=0/N`), and the per-mode page-post inertness checks (junk / legacy / dup /
   wflood). They are all already `[GAP ]`, so no PASS in either run depends on the dead canary; the correct
   reading is "not measured", and it must not be upgraded to "measured and negative".


### 19.10 Measured: an unattended machine (display off) freezes the page target — silence is not a result

Run at 03:53 local with the monitor off and nobody in front of the machine, against the same private
instance (CDP 9231), with a hard timeout on every step (`%TEMP%\opencode\v6_throttle_probe2.js` /
`v6_throttle_probe3.js`; the first version had no clock on the WebSocket open and hung there, which is
itself how the 03:18 run died):

| step | result |
|---|---|
| `Target.getTargets` | answered in 2–3 ms |
| `Target.activateTarget <page>` | answered in 5 ms, `result {}` |
| `Browser.getWindowForTarget` | answered in 2 ms (`{left:83,top:0,width:1235,height:1067,windowState:"normal"}`) |
| `Browser.setWindowBounds normal` / `maximized` | answered in 0–6 ms |
| `Target.attachToTarget(page)` | answered in 1 ms (sessionId issued) |
| **page `Runtime.enable`** | **UNRESPONSIVE > 6000 ms** — before *and* after activation |
| **page `Runtime.evaluate` `1+1` / `setTimeout(200)` / `visibilityState`** | **UNRESPONSIVE > 6000 ms** — before and after activation |
| SW `Runtime.evaluate 1+1` | 0 ms, `value=2` |
| SW `setTimeout(0)` / `setTimeout(200)` | 1 ms / 207 ms (so SW timers are not the frozen thing) |

What that proves, and what it does not: the browser process, the CDP browser endpoint and the service
worker stay responsive while the **renderer target goes silent** and `Target.activateTarget` does not
bring it back. It does **not** prove the mechanism (occlusion tracking vs the display being off) — no
attempt is made to name it. What matters for this file is that **a silent target and "the extension did
not answer" are indistinguishable from the caller's side**, and an untimed `send`/`WebSocket.open` waits
forever: that is what stalled the 03:18 run, and what would have turned into a fake "no chain" result if
the run had got as far as probing.

Consequences, implemented in `Test/cdp_v6_nested_test.js` (not just written down):

* `connect()` has a **6 s open timeout** and every raw `send` an **8 s deadline**; a frozen target now
  produces `THROTTLED/UNRESPONSIVE` with the measured number instead of a silent hang.
* A **RIG LIVENESS** block runs before anything is measured: timed round trips to the browser, the SW
  (`1+1`, `setTimeout(0)`, `setTimeout(200)`) and the page (`1+1`, `setTimeout(200)`,
  `visibilityState`), each with a 4 s budget, printed as one line, e.g.
  `["browser target 1+1=2ms","sw 1+1=0ms value=2","sw setTimeout(0)=1ms","sw setTimeout(200)=207ms value=\"t200\"","page 1+1=UNRESPONSIVE>5500ms@evaluate",…]`.
  Unresponsive ⇒ `[FAIL]` + `RIG NOT MEASURABLE — stopping before any hand is asked` and exit 3, so a
  hand is never wasted on a dead rig (measured exactly so, 03:54:58, with the display off).

**Practical rule for whoever runs this next:** do not run the live pass with the display off or with the
target window occluded — until someone measures that it does not matter, treat "display on, target
window is the foreground window" as a precondition, and read the `RIG LIVENESS` line before believing any
`[GAP ]` about missing chains. (Same trap noted in `Docs/CDP-DEBUGGING.md`, where the liveness traps of
this repo live.)


### 19.8 Harness finding: the scripted cursor was contaminated by the user's hand (defect in the aiming path)

Measured, not assumed: `Test/_probe_mouse.ps1` moves the **one global OS cursor**
(`SetProcessDPIAware()` + `SetCursorPos`) and reads it back with `GetCursorPos`. While the run above was
aiming, the user was using the mouse. Consequences, both real:

1. **The correction loop chased the hand.** Requested physical and OS readback diverged
   (`want css=(234,174) physical=[433,252] os={"x":607,"y":488}`, later
   `physical=[-1476,-1668] os={"x":1528,"y":1666}`), and each failed attempt "corrected" toward where
   the hand happened to leave the cursor, so `physical` ran away to nonsense coordinates.
2. **A negative physical coordinate is silently clamped.** `SetCursorPos` outside the virtual desktop
   does not fail, it clamps, which is why a request of `[-305,417]` read back as `[0,417]`. Combined
   with (1) this produced aiming attempts in another window entirely.

So "several rounds lost the deep entry" was **contamination, not the capability model**, and the fix is
in the harness, not in the product:

* the mover gained `-Action movepos` — `SetCursorPos` + `GetCursorPos` **in the same process**, printed
  as `asked X,Y cursor x,y`, so the set/read pair has no gap a hand can slip into;
* every aim now samples the cursor **before the set, immediately after the set, and again immediately
  before the probe** (and once after both probes). If the cursor moved between samples while the driver
  issued no mover call, the round is **`CONTAMINATED`**, printed with the three samples, and re-aimed —
  never scored, never averaged with real rounds;
* the window origin is re-read per attempt from the engine (native type 330) and cross-checked with CDP
  `Browser.getWindowForTarget`; a disagreement > 96 px is reported as `stale-rect` and retried, and a
  target outside the window is reported as `outside-window` — so a negative coordinate is now rejected
  instead of clamped;
* rounds are tallied in a line the record quotes: `ROUNDS (scripted=true): SCORED=n CONTAMINATED=n
  OFF-TARGET=n HAND=n`, and only SCORED rounds carry a product verdict;
* **phase separation**: during the scripted phase the hand must not touch the mouse; during the physical
  phase the driver must not move the cursor at all, which is asserted by counting mover calls
  (`moverCalls`) and printing them (`mover calls during the SCRIPTED phase: N` /
  `the PHYSICAL run issued ZERO driver cursor moves`).

Also fixed in the same pass: after the `detach-deepest` round the innermost frame's document (and the
isolated world the answer wrapper lived in) was gone, and every later round printed `B ans=BLIND`. The
driver now probes each recorded context with a trivial evaluate before a round and re-maps + re-installs
the wrapper when a context is dead (`context check[round N]: B:iso=dead(cid 3) → re-mapping (a dead
context is not a missing answer)`).

### 19.9 Restart (one command) and what to clean after a hibernation

```
node Test/ac_test_server.js Test 18792          # fixtures, if not already up
node Test/cdp_v6_nested_test.js 9231 18792 --scripted --settle 2100      # SCRIPTED half, hand off the mouse
node Test/cdp_v6_nested_test.js 9231 18792       # PHYSICAL half, driver never touches the cursor
```

The Chrome instance (own private profile on 9231) is started from this repo's `mv3-build/` by the
temp-only launcher used tonight; after a hibernation detect leftovers with
`Get-Process chrome | ?{$_.CommandLine -match 'ac-v6-profile'}` and
`node -e "const n=require('net');[9231,18792].forEach(p=>{const s=n.createServer();s.once('error',()=>console.log(p,'BUSY'));s.listen(p,'127.0.0.1',()=>{console.log(p,'free');s.close()})})"`.
A dead-but-listed SW target is the trap: the driver's SW canary and its `Runtime.evaluate` liveness
check fail the run rather than let an empty log count.

**Start the fixture server FIRST.** `node Test/ac_test_server.js Test 18792` has to be answering before
anything asks a hand for anything: a dead server on 18792 and a hover that "does nothing" look identical
from the operator's side, and that is exactly how an unfounded negative answer gets invented. The driver does not ask for the
cursor until it has proved, in this order, that the rig is alive: it fetched
`http://127.0.0.1:<port>/ac_v6_nest.html` and the page answers `Runtime.evaluate`; the page console
canary round-trips; `Runtime.evaluate` in the SW returns a value (a dead target stays in `/json/list`
and answers nothing); the SW console canary is delivered; the bytes it is about to credit are the bytes
the browser loaded (`loaded == mv3-build/`, otherwise the verdict is `[GAP ]` and it says so); and the
`top`/`A`/`B` MAIN contexts plus the isolated worlds exist, or the answer verdicts announce themselves
blind. Only then does the "hold the cursor on DEEP LINK" banner appear, and the physical pass also has to
show `mover calls = 0` — proof the driver never touched the cursor it claims only to have observed.

**If the answer is that nothing worked, record what was seen, not the button.** A bare button press is not an
observation. The card asks for the three things that separate a dead rig from a dead hover — the URL in
the address bar, whether `http://127.0.0.1:18792/ac_v6_nest.html` loads at all in that window, and what
was on screen (the red round banner / the green link visible or not) — and the record keeps those
answers in reported form; a bare negative reply without them stays in the `not-attempted` class, never in
`attempted, marker absent`.

### 19.15 PHYSICAL half MEASURED (2026-12-31, 09:26–09:31 local, fresh instance) — three chain rows PASS with a real hand; the second-probe row FAILs reproducibly

**What ran.** `node Test/cdp_v6_nested_test.js 9231 18792 --no-arm --kill-on-freeze`, twice — run 9
(09:26:26–09:27:33) and run 10 (09:29:03–09:30:10), logs `v6_run_hand9.out` / `v6_run_hand10.out` —
against a fresh disposable instance (temp-only launcher, Chrome Dev `Chrome/162.0.8222.0`,
`Windows NT 10.0 Win64 x64`, extension `lkaihdpfpifdlgoapbfocpmekbokmcfd`) loaded unpacked from this
repo's `mv3-build/`. The driver hashes the bytes fetched through `chrome.runtime.getURL` and they
matched disk in both runs (`file43.js` sha256 `EF11E06F…A7C82B` 12841 B, `file70.js` `EFAA8A13…5BE33E`
25368 B, `sw.js` `0B783C0A…3A990F` 271173 B — the `[PASS]` "the browser runs the bytes this run claims
to test" line). **Physical action:** a real human hand held the cursor on the green `DEEP LINK` inside
the innermost box for the round window, then moved it off the fixture for the idle probes; the driver
made ZERO cursor calls in both runs (`Test/_probe_mouse.ps1` mover calls: 0 — the `[PASS]` line that
proves the hand alone owned the cursor).

**The four §19.2 rows, as measured:**

| row | verdict | numbers |
|---|---|---|
| 1. deepest entry at index 0 | `[PASS]` both runs | SCORED deep rounds **18/40** (run 9), **15/40** (run 10); wrong-index-0 **0**, wrong order **0**; the per-round canary (B answering for the round's own capability) fired in every deep round |
| 2. closes on the contiguous path, not the settle timer | `[PASS]` both runs | every deep resolution resolved in **4–5 ms**; `at-or-after-settle=0` against settle 250 ms / cap 1500 ms |
| 3. two back-to-back probes BOTH resolve | **`[FAIL]`, reproduced in both runs** | probe 1 resolved the chain 18 (run 9) / 15 (run 10) times; BOTH resolved **9** times in each run; lost on probe 2: 9 and 6 |
| 4. idle probe resolves, never hangs | `[PASS]` both runs | 3/3 resolved per run, 3–10 ms, empty chain |

Verbatim chain, identical in every deep round of both runs (as printed by the driver):

```
[["A","http://127.0.0.1:18788/__deep_real__.png","http://127.0.0.1:18792/ac_v6_nest_b.html"],
 ["IFRAME","http://127.0.0.1:18792/ac_v6_nest_b.html","http://127.0.0.1:18792/ac_v6_nest_a.html"],
 ["IFRAME","http://127.0.0.1:18792/ac_v6_nest_a.html","http://127.0.0.1:18792/ac_v6_nest.html"]]
```

(The `18788` in the marker URL is verbatim: the fixture's `<img>` src is a never-served unique string;
what matters is that the DEEPEST document is index 0 with A and the top behind it.)

**Negative controls.** deep=Y was bought by the aimed hover and nothing else: rounds with the cursor not
on the link resolved chains WITHOUT the deep entry (`#1 [plain] … chain=2 deep=n`, `elementsFromPoint`
top0 `IFRAME#f1`), the idle probes resolved with EMPTY chains, and deep(p1) was 18/40 and 15/40 — a
non-deep majority while the same hand was near-but-not-on the target.

**Row 3 — the one finding, and what the data does and does not say.** In EVERY lost round probe 2
resolved at **256–267 ms** — the settle window — WITHOUT the deep entry, and the round's innermost frame
recorded exactly ONE accepted relay post (`B ans=1 … relay=1`); in every both-resolved round it recorded
TWO (`B ans=2 relay=2`, probe 2 resolving in 3–4 ms). So probe 2 did not time out: the innermost frame
accepted the first probe's parent→child relay and rejected (or never got) the second. That does NOT
confirm the §19.2 hypothesis "the `__acRelayN` budget is not reset" — the same scenario PASSES offline:
`mh_test` B68's `flood-budget` case asserts two back-to-back probes both resolve the full chain and the
harness is green, so the reset exists in the shipped model. What is unexplained is a live-only consumer
or dedup the model does not exercise (candidates: a second consumer of the per-frame `__acRelayN` budget
in the real document, or the `__acUsed()` capability dedup rejecting the second relay because the SW
minted/reused the capability across the two probes). Until it reproduces offline the row-3 reading is
**"attempted, marker absent" — a recorded open question, not a proven product defect**. Note the
contrast with §19.12 (scripted runs): there the FIRST probe missed the hop and the second resolved it;
the live hand inverts that — probe 1 always resolves in 4–5 ms, the second sometimes loses the hop.
(§19.14's open question about the unmeasured SW capability path stays open; the `posted viewportPoint`
readings in these logs are not aimed at the link centre and remain unreliable.)

**Rig findings of this session (documented as part of the same change).**
* Seven earlier hand attempts (09:0x–09:2x, `v6_run_hand1..7.out`) all died the same way: page-target
  CDP calls answering `__cdpTimeout stage:"send"` after ~14 rounds, while the SW and browser targets kept
  answering. The run-7 heartbeat (`__AC_HEARTBEAT`, setInterval+rAF in top MAIN) kept ticking THROUGH the
  timeout (`n=22, stalled=0`) — the renderer was alive and the dead channel was the CDP pipe, starved by
  the driver's own page-side flood. Ruled out by controlled runs: GPU (`--disable-gpu`), the native
  component (`--no-native`), occlusion/backgrounding flags, machine sleep. What survives is `--no-arm`
  (no page-side junk/legacy/dup/self/gp flood) — both measured runs completed all 40 rounds. The §19.3
  page-control/flood lines are therefore `[GAP ]` (CANARY DID NOT FIRE, arms off) in both measured runs:
  the very traffic that starves the pipe is what those lines measure; they need a rate-limited injector
  before a hand can pin them. Full write-up: `Docs/CDP-DEBUGGING.md` (starvation bullet).
* `--no-logsw` (added this session) is too aggressive: with `advOpts.logSw` left OFF the SW-console
  canary is never delivered and the run dies at `[FAIL] precondition — SW console capture PROVEN alive`
  before any round (run 8, `v6_run_hand8.out`). Keep `logSw` ON for hand runs; the flag stays in the
  driver for isolation experiments that do not need SW console proofs.
* The two other `[FAIL]` lines of runs 9/10 (`console.error` contrast with Log SW OFF; the closing
  SW-console canary) are the lines already triaged in §19.13 (items 2 and 4) — same signature, same
  reading (build-dependent contrast; capture died after the last phase that leaned on it). No PASS in
  runs 9/10 rests on either.

**Status after this record.** §19.2 rows 1, 2, 4 measured `[PASS]` with a real hand; row 3 measured
`[FAIL]`, reproducible, open (§19.14-style follow-up: reproduce the lost second probe offline, then
decide product vs rig). `advOpts` was `null` before both runs and was restored to `null` after each.



## 20. "Disable page scripting (JS API)" measured against page-side bytes that never got their fix (2026-12-31)

Measured 2026-12-31 on Chrome Dev `162.0.8222.0` / Windows 10 with the new `Test/ac_asifunfixed_build.js` +
`Test/ac_asifunfixed_test.js` (sets materialized OUTSIDE the repo from git objects only — `git archive` /
`git show`, never a checkout, so `git status --porcelain mv3-build` stays empty — each set loaded as its own
unpacked extension in its own throwaway Dev instance, every reading printed with its `contextId` and `origin`):
`arm-s-pre` 15 pass 0 fail, `arm-s-head` 17 pass 0 fail, `control` arm S 16 pass 0 fail, `arm-w` 16 pass 2 fail,
`control` arm W 18 pass 1 fail — and those fails are one measured fact, not a flake: with the option ON the
worker's own `chrome.tabs.executeScript` shim still puts `file43.js` into the page, because `__acExecScriptFile`
(`mv3-build/sw_prelude.js:318`) calls `chrome.scripting.executeScript` without asking `__acJsApiGate`. The full
reading, including what stays unverified: `Docs/FEATURES-MV3.md` §9.

**§20 follow-up (same day, 2026-12-31) — the finding is FIXED and re-measured.** `sw.js` publishes the gate's
three read-only accessors on the worker global before `importScripts`, and `__acExecScriptFile` /
`__acInjectCode` / the `chrome.tabs.insertCSS` shim now decide through `__acJsApiGuardInject` (`sw_prelude.js`)
before any `chrome.scripting` call (mechanism + pins: `Docs/GOTCHAS.md`, `Docs/FEATURES-MV3.md` §9). Re-run with
the same tools on Chrome Dev `162.0.8222.0` / Windows 10, each in its own throwaway Dev instance on its own
CDP/server ports (the hand-started instance untouched): the `arm-w` set rebuilt with the fixed bytes — the
working tree snapshotted via `git stash create` (no ref moved, nothing committed) and fed to the builder's
`--base <sha>` custom mode, `file43.js` still from before `b3c09ec` — now ends **`AS-IF-UNFIXED: 20 pass,
0 fail`**; with the option ON the page never receives `file43.js` (isolated-world marker stays `"undefined"`,
zero posts) and exactly one `refused execScriptFile` marker line is printed per injection, and the driver's
info line prints `consults the option gate=true` for BOTH helpers (was false). The `--vintage current` control
tree built from the same fixed bytes ends **`AS-IF-UNFIXED: 19 pass, 0 fail`** (was 18 pass 1 fail). What these
runs did NOT do: a physical cursor (the driver drives `_wj` directly, as in §19.15) and the `insertCSS` live
branch (its only caller passes `{code}`; the chrome.scripting side of that path is measured in-process by
`mh_test` B79 instead).
