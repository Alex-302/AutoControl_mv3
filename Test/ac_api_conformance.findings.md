<!-- ac_api_conformance.findings.md - measurements taken while building
     Test/ac_api_conformance.js (the ACtl API conformance suite). Every claim here names the
     build it was measured against and the command that reproduces it. Code facts are quoted
     from the shipped bytes, not from comments. -->

# ac_api_conformance findings (2026-12-31)

Evidence collected while building `Test/ac_api_conformance.js`. Nothing here changes
`mv3-build/`; these are measurements against the shipped build, with the exact way to
reproduce each one.

## 1. Background scripts cannot call the ACtl API (calls never settle)

Environment: Chrome Dev `Chrome/162.0.8222.0`, private instance on CDP 9225, extension
loaded from a pristine `git archive HEAD mv3-build` extract (id
`lkaihdpfpifdlgoapbfocpmekbokmcfd`), "Allow user scripts" ON, native component installed.

Measured through the shipped relay only (`runtime.sendMessage {cmd:"sandboxPost"}` into the
offscreen document, answer awaited as `{cmd:"sandboxMessage", data.pongId}`):

| What was run in the `file23.html` sandbox | Result |
|---|---|
| harness funcCode `return {ok:1}` | answered with the pong |
| `typeof ACtl` | `"function"` (in the USER_SCRIPT world it is `"object"`) |
| `Object.keys(ACtl)` | `[]` (the API is not own-enumerable) |
| `typeof ACtl.<name>` for every documented method (31 documented names minus the 3 documented constants = 28) | `"function"` for every one |
| `ACtl.TAB_ID` | `0` (number) |
| `ACtl.STOP_CHAIN.break` / `ACtl.STOP_FULL_SEQ.break` | `"inner"` / `"outer"` |
| `await ACtl.getTabIds("#allTabs")` | never settled (> 20 s) |
| `await ACtl.sleep(400)` | never settled |
| `await ACtl.var(key, 5)` | never settled |
| `await ACtl.getTabInfo()` (no tab spec) | never settled |
| `await ACtl.runInPageCtx(() => 1)` | never settled |

So: **the background world can run code and read the ACtl surface, but every ACtl call from
it hangs**. A passive listener in the SW saw the outbound requests
(`{cmd:"sandboxMessage", data:{type:"userAPI", pingId:9}}`) and no matching answer ever
arrived back into the frame; the only `pongId` messages in that log were the harness's own.

Cause, as read from the shipped bytes and confirmed by the measurements in §1c (this section's
first draft said the single listener was file42's `u()`; the live measurement in §1c corrects that
- the array holds exactly one listener and it is file48's window handler):
a `userAPI` request from the sandbox reaches the SW through `sw.js` `case "sandboxMessage"` ->
`__acDispatchSandboxMessage` (`sw_prelude.js`), which feeds `__acSandboxMsgListeners` and hands the
handler a **fake event whose `source.postMessage` is `() => {}`**. The handler is file48's MV2
window listener, `m()` is reached, the answer is computed - and is then passed to that no-op stub.
The frame's pong map (`file42.js` `u()`: `if(a.pongId) r[a.pongId](a.result), delete r[a.pongId]`)
therefore never resolves and the call hangs. `sw.js` also refuses `userAPI` on the runtime channel
(`if (msg.type === "userAPI") return false;`), so there is no second way back, and
`parent` does not exist in the SW (measured `typeof parent === "undefined"`), so the callback that
would answer into the frame cannot post by itself either.

How this relates to the docs: `Docs/FEATURES-MV3.md` (table, "file23.html sandbox iframe")
records that background scripts run in the sandbox and work without the settings page, and
`Docs/MV3-ARCHITECTURE.md` ("Background scripts run in the file23.html sandbox IFRAME...")
records where they run. Neither records that an `ACtl.*` **call** from that world is
unanswerable, so the suite reports it as `[FAIL]` with the cause, not as a documented gap.
Related: `Docs/TODO-subframe-injection.md` (`runInPageCtx` / `include` in subframes) is a
different problem (frames, not the background world).

Reproduce (against a running instance loaded from the build under test):

```
node %TEMP%\opencode/ac_api_probe_bg_surface.js 9225
node %TEMP%\opencode/ac_api_probe_bg_calls.js 9225
node %TEMP%\opencode/ac_api_probe_listeners.js 9225
```

or with the suite itself:

```
node Test/ac_api_conformance.js 9225 --ext-dir <dir under test> --case worlds.background
```

Expected today: `[PASS] worlds.background.runsCodeAndSeesAcctl` (the world runs code and reads
the constants) and `[GAP ] worlds.background.apiCallIsAnswered` with the reason
`userAPI never answered (see Docs/TODO-background-actl-hang.md)`. That case is a **pin**: while
the defect stands it is `[GAP ]` with exactly that string, it goes `[FAIL]` if a value ever
arrives although `__acDispatchSandboxMessage` saw no request (a fabricated answer), and it turns
`[PASS]` when the route really works - so the fix shows up in a `--baseline` diff as a change of
verdict on an existing case.

## 1b. Classification: port gap, not an upstream defect

Read-only comparison with `ext-mv2/unpacked/` (no second browser was needed; the code
settles it). In MV2 `file48.js` the background page wires **both** channels into the same
handler `m()`:

```
window.addEventListener("message", a => m(a.data, {id:0}, c => a.source.postMessage({result:c, pongId:a.data.pingId},"*")));
_Yk.runtime.onMessage.addListener((a,c,d)=>{ m(a, c.tab, d); return !0 });
```

`m()` is the function that contains `else if (c && "userAPI" == a.type) { ... _Yh(a,c)((...p)=>d(...p)) }`.
So in MV2 a `userAPI` request posted by the `file23.html` iframe was delivered to the
`userAPI` branch by the **window "message" listener**, and answered by
`a.source.postMessage({result, pongId})` back into the frame; the sender argument was
`{id:0}` (truthy), which is what the branch requires. In MV2 `file42.js` registers the
iframe-side half only (`y = !m.runtime || !m.runtime.onMessage` is true in the sandbox), and
`file48.js` is the only place with `BGScript`/`file23.html` handling.

MV3 replaced that window with `__acDispatchSandboxMessage`, which feeds only
`__acSandboxMsgListeners` (file42's `u()`), and `sw.js` refuses `userAPI` on the runtime
channel. One sentence for the record: **background `ACtl` is a port gap - MV2 answers it
because the background page's window message listener routes sandbox traffic into file48
`m()`, MV3 drops it because that listener no longer exists.** Fixing it should also restate
`Docs/MV2-MV3-coverage.md` and the `file23.html` row of `Docs/FEATURES-MV3.md`, as
`Docs/TODO-background-actl-hang.md` asks.

## 1c. Which direction is dead: measured, with numbers

Recorded run `rmyau5975` (pristine HEAD build `294c590`, Chrome Dev 162.0.8222.0, CDP 9225). The
suite instruments the route from both ends and prints the result as a precondition line.

| Measurement | Value |
|---|---|
| requests seen by `__acDispatchSandboxMessage` | `1` |
| the request | `{"type":"userAPI","pingId":40,"pongId":null,"prop0":"getTabIds","scriptId":"acconf-bg-a55dpr9x"}` |
| did the background call settle on its own | `"no"` (the shipped reply never came) |
| injecting the answer the SW should have sent (`{cmd:"sandboxPost", data:{pongId:40, result:...}}`) | **the waiting script resumed** (`manual pong resumed the script="yes"`) |
| replacing `self.__acDispatchSandboxMessage` with a dispatcher whose `source.postMessage` forwards into the frame | `relay install="installed"`, `requests delivered to the forwarding relay: 4`, `relay saw 1 listener(s)`, `answers ... 1 (across 1 record(s), listener errors 0)`, and **`call resolved with a real value: "yes"`** |
| that answer record, verbatim | `{"type":"userAPI","pingId":40,"prop0":"getTabIds","answers":[{"pongId":40,"hasResult":true,"resultType":"object","resultPreview":null}],"errors":[]}` |
| the registered listener, verbatim from the running worker | `a=>m(a.data,{id:0},c=>a.source.postMessage({result:c,pongId:a.data.pingId},"*"))` |

That is the whole case in two lines: the request arrives and file48's handler is reached, and the
only thing missing is the reply - give `source.postMessage` a real implementation (or inject the
reply the SW failed to send) and the background `ACtl` call resolves.

So: the request direction works, the SW-side handler is reached, and the ONE missing thing is the
reply travelling back into the frame. Injecting exactly that reply makes the call resolve, which
locates the failure in the answer direction and not in `W()`, not in the tab APIs and not in the
frame's promise map (`file42.js u()` resolves `r[a.pongId]` with `a.result`).

The shipped bytes say why the reply cannot travel, and they do NOT say it is a missing listener:

- `sw_prelude.js` intercepts `window.addEventListener("message", fn)` and pushes into
  `const __acSandboxMsgListeners = []`, so file48's MV2 handler IS registered there:
  `window.addEventListener("message", a => m(a.data, {id:0}, c => a.source.postMessage({result:c, pongId:a.data.pingId},"*")))`
  (`file48.js`).
- `sw_prelude.js` `__acDispatchSandboxMessage(data)` builds
  `const fakeEvent = { data, source: { postMessage: () => {} } }` and calls those listeners.
  `m()` computes the answer and hands it to that callback, so **the computed answer is thrown away
  by a no-op stub** - `a.source.postMessage` goes nowhere.
- `sw.js` `case "sandboxMessage"` calls `self.__acDispatchSandboxMessage(msg.data)`;
  `offscreen.js` relays SW -> iframe (`sandboxPost`, stamping `acTok`) and iframe -> SW
  (`window.addEventListener("message", ...)` from the `BGScript` iframe only).

Two corollaries that matter to anyone fixing this:

- `__acSandboxMsgListeners` is a **top-level `const` of a classic script**: it lives in the global
  *lexical* environment, so `Object.getOwnPropertyNames(self)` does not list it and
  `self.__acSandboxMsgListeners` is `undefined`, while the bare identifier resolves normally.
  Probing it through `self` reports "missing" and has already misled a measurement.
- The reply has to reach the frame with the offscreen document's `acTok` (file42's sandbox
  listener drops a message without it), so a fix must post through the same path
  `offscreen.js` uses, not just call `postMessage` on a detached object.

## 2. Offscreen document is created lazily (suite-side fact, not a defect)

`chrome.offscreen.hasDocument()` is `false` in a fresh profile until the product creates it
(`sw.js` `_acEnsureOffscreen`, called from the `_Uu` BGScript proxy). A test that posts
`sandboxPost` before that gets `{ok:true}` as an ack and no answer, which looks exactly like
a dead API. The suite therefore proves the relay with a canary
(`canary.backgroundRelayAlive`) and creates the document with the product's own url,
reasons and justification when it is missing.

## 3. Suite weaknesses found and fixed while writing the first live run

Not product defects - all three were the harness being wrong:

- the background timeout option was used as milliseconds while documented in seconds, and
  the pong listener was registered in the same tick as the post, so a fast answer could be
  lost; the client now registers, then posts, then collects;
- `ACtl` in the sandbox is a `function`, so judges that demanded `typeof ACtl === "object"`
  failed a working constant read;
- moved functions (`runInTab` / `runInPageCtx` / `include`) must be self-contained: passing
  a function that used the harness's own `__ty` helper produced "g is not defined" and was
  being reported as an API failure. `runInPageCtx(url, true)` was also used where the docs
  default (`again` omitted = false) is what the case name claimed to test.

## 4. Measured API shapes that the archived docs do not spell out (2026-12-31)

All measured through the real Run Script transport against the pristine HEAD build
(`git archive HEAD mv3-build`, Chrome Dev 162.0.8222.0, CDP 9225).

- `ACtl.getTabInfo` resolves to an **array of `[id, TabInfo]` pairs whose first element is the
  tab id as a STRING** (measured `[["719774699",{...}]]`). That matches the documented shape
  ("an object of [tabID, TabInfo] pairs ... iterable, so it can be destructured like an
  array" - `getTabInfo_tabInfo.htm`, and the doc's own example destructures it): object keys
  are strings. A test that compares pair keys with `===` against a number never matches, which
  is how three cases first failed.
- `TabInfo` carries the documented fields, with `favIconUrl` and `openerTabId` **absent** for a
  tab that has no favicon / was not opened by another tab. The build passes `chrome.tabs.Tab`
  through, so this is Chrome's own optionality, not an API gap; the suite reports the two keys
  but does not fail on their absence (it still fails on a wrong type).
- `ACtl.closeTab` does close the tab (`closed=1`) but `ACtl.getTabInfo(deadId)` still answers
  `[["99999999",null]]`. Proving "the tab is gone" therefore goes through
  `chrome.tabs.get` in the SW, not through the API under test.

## 5. `getTabInfo` does not exclude a non-existent id when only one tab was asked for

`getTabInfo_tabInfo.htm`: "If tabSpec contains non-existent tab IDs, those IDs are excluded
from the returned object."

Measured: `{ ok: 1, v: [["99999999", null]] }` for `ACtl.getTabInfo(99999999)` - the pair is
**returned** with a null TabInfo - while `ACtl.getTabInfo([myTab, 99999999])` correctly returns
only the existing tab. So the documented exclusion holds for a multi-id tabSpec and not for a
single id.

Code cause (read from the shipped bytes, `mv3-build/file77.js`, `case "getTabInfo"`):

```
a = a ? yield p(a) : [k.id]; _Jr = yield _O(_yl(a)); let b = {}, c = 0;
for (let f of a) { let l = yield Y(f, !c++); if (l || 1 == a.length) b[f] = l }
return z(J, [b])
```

`if (l || 1 == a.length)` keeps the entry when exactly one tab was requested, which is exactly
the case the documentation says is excluded. The suite's `tabs.getTabInfo.nonexistentTabExcluded`
measures both paths and keeps this as `[FAIL]` (product/doc mismatch), naming which path
contradicts the doc.

## 6. Two more harness bugs that faked product failures

- **The bundle comparator was asymmetric.** `worlds.swBridge.bundleMatchesSource` reported
  `missing=["import"]` against the pristine HEAD build. The disk-side extractor accepts
  `case "x":d[1]=...`, the code injected into the SW did not, and the shipped build writes the
  import case as a fall-through: `case "import":d[1]="module";case "getFile":{...}`. Both sides
  now share ONE pattern list (`DISPATCH_PATTERNS` / `DISPATCH_SCAN_SRC`), so the comparison
  cannot drift again. (Checked independently: HEAD's `sw_core_bundle.js` contains all 48 case
  labels of HEAD's `file77.js`; the pristine copy's bundle is byte-identical to HEAD's.)
- **`val()` did not unwrap far enough.** The transport envelope exposes the injected code's
  fields flat, and a case whose injected code returned `{r}` therefore left `ev.r` one level
  too deep; `val(ev.r)` gave `{r: ...}` and a family of correct product answers
  (`getTabIds("#currWinTabs")`, presets, `openURL`, `runInTab`, `runInPageCtx`) scored FAIL.
  `val()` now peels provable wrappers only (envelope `{ok,v}` / `{ok,e}`, transport
  `{kind:'value',value}`, single-key `{r:...}`) up to 8 levels and refuses to guess at
  anything else. Payload fields are read from `ev` directly - the rule is written above the
  helper in `Test/ac_api_conformance.js`.
- **The fixture's `frames` mode grew without bound.** `mode=frame` appended another
  `mode=frame` iframe unconditionally, so the "known frame tree" reached ~212 frames and the
  `runInFrames` count case could not be judged. Now a frame tags itself `X-deep` and stops
  there: 1 top + 2 children + 2 grandchildren.

## 7. The three remaining [FAIL]s are code-vs-doc mismatches, with a classification

Verdict lines are from the recorded run `rmyau5975` (`API CONFORMANCE: 105 pass, 3 fail, 10 gap`,
baseline `Test/ac_api_conformance.baseline.json`). The same three FAILs reproduce in `rmyatk18c`,
`rmyatqtyq` and `rmyau5975`. Each row
quotes the authors' own page from `Docs/autocontrol.app-site/https@www.autocontrol.app/scripting/`,
the measured answer, and whether the shipped MV3 bytes differ from the `ext-mv2/unpacked/`
baseline (they are compared as text, no browser involved).

| Case | Doc says | Measured | Classification |
|---|---|---|---|
| `tabs.getTabInfo.nonexistentTabExcluded` | "If tabSpec contains non-existent tab IDs, those IDs are excluded from the returned object." | `ACtl.getTabInfo(99999999)` -> `[["99999999",null]]`; `ACtl.getTabInfo([myTab,99999999])` correctly returns only the live tab | **upstream code vs its own doc** - `case "getTabInfo"` is byte-identical to MV2, including `if (l \|\| 1 == a.length) b[f] = l`, which keeps the entry whenever exactly one tab was requested |
| `tabs.getTabIds.arrayOfSpecifiers` | mergeGroups "Default: true ... Pass true to merge all groups into a single array of IDs" | `getTabIds(["#currentTab", TAB_ID])` -> `[[id], id]` for default and for `true`; `false` -> `[[[id]], [id]]` | **upstream code vs its own doc** - `case "getTabIds"` (`let [a,b=!0]=d; return yield p(a,b)`) is byte-identical to MV2, and the resolver it calls (`D=_we(function*(e,d=!0,h,k,t=!0){...})`, `file77.js`) never uses `d` in the array branch: `for(let v of e) p=yield D(v,t,h,k), p.length&&n.push(p)` pushes the sub-array, so groups stay nested |
| `screenshot.clipboard.htmlVariant` | `ACtl.setClipboard({html:[,sourceURL:]})` - "HTML code to put in the clipboard as formatted text" | rejects with `ACtl.setClipboard: DOMParser is not defined.` and `getClipboard("format")` still says `"text"` | **port gap** - the code is byte-identical to MV2 (`f.text=(new DOMParser).parseFromString(c,"text/html").body.innerText`), but MV2 ran `W()` in the background PAGE (`file63.html`, a document with DOM APIs) and MV3 runs it in the service worker, where `DOMParser` does not exist. Same bytes, different environment |

Two rules the rows above follow, so a [FAIL] is never a guess:

- a case names the doc sentence it enforces, verbatim;
- "port gap" is used only when the MV3 bytes equal the `ext-mv2/unpacked/` bytes AND the failing
  environment is one the port changed (service worker vs background page). Otherwise the
  mismatch is reported as upstream code vs the authors' own documentation, which is what the
  conformance suite exists to expose.

## 8. Environment facts that are NOT product defects (reported, never failed)

Measured in the same runs; the suite turns each of these into `[GAP ]` with a reason instead of
`[FAIL]`, because the product was not the thing that could not answer:

- **Incognito is a browser toggle.** `chrome.windows.create({incognito:true})` resolves `null`
  when the extension is not allowed in incognito, so `newWindow:"incognito"` cannot be judged from
  the API answer alone. The case asks Chrome first (`chrome.extension.isAllowedInIncognito()`) and
  reports the toggle instead of failing the product.
- **`captureVisibleTab` is throttled** by Chrome (about two calls per second per extension). The
  shipped code turns a throttled capture into a null pair (`_Aw()?1==a.length&&(c[f]=null)`, see
  `Docs/DECODE.md`), so the return-type sweep paces itself (`await __t(700)` per type). Without
  pacing, 6 of 7 documented return types looked broken.
- **`#clpbrdPaste` needs the OS foreground window** (native SendInput). The suite focuses its own
  tab and, when the field stays empty, says so in a `[GAP ]` rather than claiming the action is
  wired wrong.
- **`history` navigation is Chrome's own.** For `#goBackTabs` the case measures two controls:
  `chrome.tabs.goBack` (the call the shipped action makes, `_Is` -> `_Ik` -> `_Yk.tabs.goBack`) and
  the page's own `history.back()`. Measured: `history.back()` moved the tab to `mode=histA`,
  `chrome.tabs.goBack` and the preset both left it on `mode=histB`. While Chrome's own call is a
  no-op here, the preset is not distinguishable from it, so this is a `[GAP ]` naming both controls
  - and it is a lead worth checking against `Docs/chromium-bugs` style notes.
- **`ACtl.on` never rejects for ANY of the three documented throw conditions** (measured, not
  assumed). `on.htm` says: "Throws Type: string Error description if: eventTypes contains an invalid
  event type. tabSpec is not a valid Tab Specifier. listener is not a function." All four probes were
  run in the user-script world and all four reported `{"pending":1}` while the page stayed
  `readyState="complete"` and the firing call answered in 5 ms:
  `outcome(badName)`, `control(nonFunctionListener)`, `control(badTabSpec)`,
  `control(knownNameNoListener)`. With no rejection observable for the non-function-listener form
  either, "the invalid name was accepted" cannot be distinguished from "an `on()` rejection never
  reaches the script", so the case is a `[GAP ]` that prints all four numbers instead of a `[FAIL]`.
  What would settle it (open lead): count `userAPI` requests by `prop0` in the service worker, so the
  measurement can say whether the call ever reaches `case "on"` in `file77.js` at all - the bytes say
  `A()` must throw for a non-`FUNC` listener (`b=b?yield p(b):[0];if(c&&c.FUNC){...Z(f)...}A()`), so
  either the page-side `ACtl` proxy never sends it, or a throw inside that case is not reported.
- **Settings-writing cases stay `[GAP ]` by design** (`customActionRuns`,
  `stopChain.stopsActionChain`): creating an action or an action chain is a user-settings write,
  and the suite is non-destructive.

## 9. Where the harness, not the product, was wrong (round 4-12)

Kept because they are the failure modes this suite will otherwise reproduce:

- **Reading payload fields off the wrong object.** A case body that returns `return { r, ... }`
  hands `runCase` an object whose `r` field IS the transport envelope
  (`{kind:"value", value:<what the injected code returned>, ms, ...}`), and the transport spreads
  the injected code's fields onto THAT envelope. Judges that read `ev.out` / `ev.docs` were reading
  a field the case body never returned, so correct product answers ("every documented event type is
  accepted", "runInTab answered with 42") scored `[FAIL]`. The file now has one helper per read:
  `envelopeOf(ev)` / `payloadOf(ev)` (unpeeled) / `val(ev.r)` (value checks only). Judges that ask
  "did it reject?" must use `payloadOf`, because `val()` deliberately unwraps an answer envelope and
  so removes the `ok` field.
- **"Settled" is not "answered".** `ctx.bg()` resolves with its own `{kind:"timeout"}` envelope, so
  a test written as `if (!settled) tryManualPong()` never ran the injection for the case it exists
  for. The condition is now `!answered(v)`.
- **A probe may not await a documented wait.** `on(eventTypes)` with no listener returns a promise
  that resolves when the event happens, so awaiting it is a hang BY DESIGN; acceptance is raced for,
  and the listener form `on(eventTypes, tabSpec, listener)` is what the cases use.
- **A pending call proves nothing alone, and a control must be proven to be able to fire.**
  `events.on.invalidEventName` needs a rejection from the SAME dispatcher case before a pending
  unknown name means anything; the first control chosen (a bad TabSpec) never rejects either, so it
  proved nothing. The measured answer (§8) is that none of the three documented `on()` throw forms
  rejects, so the case is a `[GAP ]` with four numbers, not a `[FAIL]`.
- **A probe may not sit on the channel it is measuring.** Awaiting the four `ACtl.on` outcomes inside
  one Run Script body made that body's own answer never arrive (45 s timeout, no numbers at all);
  running the same four calls concurrently made each answer `{}`. What works, and is now the shape:
  fire the probes without awaiting them (that call answered in 5 ms), record the outcomes into a
  global of the script world, and read the global back with a second transport call.
- **A DOM attribute is not a message bus between worlds.** Writing the probe outcomes to
  `document.documentElement` from the user-script world and reading them with CDP produced an empty
  read while the page was demonstrably alive (`readyState="complete"`) and the writer had run. Keep
  probe results inside the world that ran them and read them back through that world's own channel.
- **Teardown must run while its own transport still exists.** The clipboard restore and the
  suite-variable cleanup travel through the Run Script transport, whose target is a tab the run owns.
  They used to run AFTER the tabs were closed, and the record run printed
  `teardown: clipboard={"ok":false,"error":"Could not establish connection. Receiving end does
  not exist."}` and `suite vars left=undefined` - i.e. the run ended having changed the user's
  clipboard. Both now run first; the same run afterwards prints
  `clipboard={"ok":true,"match":true}` and `suite vars left=[] pub=[]`.
- **"We changed the source" is not "the browser ran different code".** The live teeth mutations
  edited `file77.js`, and both printed `NO TEETH [live]` with the target case still `PASS`, because
  the dispatcher the browser runs is `sw_core_bundle.js` (which the suite's own
  `worlds.swBridge.bundleMatchesSource` case proves). Live mutations now edit every file that carries
  the text and the harness refuses to score a mutation that did not reach `sw_core_bundle.js`.
- **`__tytypeof` / other moved-function helpers** must be self-contained when they are injected into
  the page or the sandbox; that produced `ReferenceError` verdicts against a working build.

