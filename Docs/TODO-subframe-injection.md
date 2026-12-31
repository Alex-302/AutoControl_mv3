# TODO — subframe injection gaps: `runInPageCtx` and `include` (2026-12-31)

**Status:** ⬜ open — **DEFERRED by the user 2026-12-31** ("отложить в TODO").
Both gaps are measured, root-caused and reproduced on two builds; nothing in the
shipped behaviour changed while they were being diagnosed. Not blocking anything:
`ACtl.runInFrames` itself targets frames correctly, and both gaps need a compound
scenario (calling `runInPageCtx`/`include` from code that was asked to run in a
subframe).

**Evidence (read before touching the code):** `Test/LIVE-BASELINE.md` §16 (visible
`alert()` per injection path, all dialogs verbatim) and §17 (the frame-routing
measurement on `HEAD` and on the pre-hardening revision). Tools:
`Test/cdp_frameid_probe.js` + `Test/ac_probe_build.js` (builds instrumented copies
via `git archive`, own disposable profile — the user's own browser is never
targeted). Mechanism prose: `Docs/GOTCHAS.md` ("`ACtl.runInPageCtx` from a
SUBFRAME…", "`ACtl.include` called from a child frame…"). Status rows:
`Docs/FEATURES-MV3.md` §7 row 5 and the `runInFrames` row of the scripting table.

## 1. `ACtl.runInPageCtx` from a subframe runs in the TOP frame

**Measured:** Chrome reports the child correctly (`sender.frameId=16`, child URL,
child `documentId`), the product then logs `mainWorld-in … frameId=0`, issues
`chrome.userScripts.execute({tabId, allFrames:false})` and the injected code runs
in the TOP document (`[AC-MV3-EXEC-MAIN] res=object frame=0`; the dialog it draws
carries the top MAIN sentinel on the top frameId). `{tabId, frameIds:[n]}` was
produced by ZERO live calls in either build.

**Root cause (shipped code, not the platform):** a subframe's `ACtl.runInPageCtx`
is an ACtl **API** message (`{__acUs:"api", props:["runInPageCtx",…]}`) and
`__acHandleUserApi` in `sw.js` builds the request from
`type/scriptId/props/args/targetTabs/trigInstId` only — no frame identity — so the
bundle asks for the *tab* and the MAIN-world injection is issued by the frame-0
dispatcher.

**Not a regression:** the same probe against the revision before the 2026-12-28/29
hardening gives the identical result, and `__acHandleUserApi`,
`__acHandleUserMainWorld` and `__acInjectCode` are byte-identical between them.
Do not go hunting for a culprit commit.

**Shape of the fix (not yet designed, do not start from the old claim):** the frame
identity has to travel on the ACtl API channel — `sender.frameId` into the request
`__acHandleUserApi` hands to the bundle, and the MAIN-world path must then target
`{tabId, frameIds:[frameId]}` (recall `frameIds` and `allFrames` are mutually
exclusive in a target, and `frameId === 0` is falsy: top frame needs its own
explicit case). ⚠ The 2026-08-12 "fixed" claim was believed for 16 months because
`mh_test` B46 asserted the message **shape** and stayed green with the routing
deliberately broken. B46 is behavioural now (extracts the shipped functions, runs
them in a `vm`, asserts the target objects Chrome is handed) — keep that shape of
pin, and prove any new routing pin has teeth with
`node Test/ac_pin_mutation_test.js`.

**Verification a fix must satisfy:** a real `alert()` per frame (the §16 driver),
the child dialog carrying the CHILD document and its own frameId, the top case
still working, plus the "child answered first" ordering (the product memoises
`runInPageCtx` per tab, so ordering changes the outcome — see §17.2).

## 2. `ACtl.include` from a subframe never completes

**Measured:** no code runs and the awaited call hangs (`__cdpTimeout:32000`),
nothing is logged on any target.

**Root cause (shipped bundle, not Chrome):** `case "include"` goes through the
legacy tab-level `_Yk.tabs["executeScript"](id,{code,runAt:"document_start"},cb)`
— tab-scoped, aimed at `document_start` on an already-loaded document, frame-less,
and with no answer path back to a subframe caller.

**Required first measurement (do it before designing the fix):** instrument the
`inject`/`apiResp` path and record, per URL scheme (`data:` vs `http:`) and for a
TOP-frame caller, whether the callback ever arrives. That separates *"the callback
never fires"* from *"it fires in a frame nobody is waiting in"* — any fix aimed at
the wrong one of those two is a waste. `runAt` is also a trap on this path:
`scripting.executeScript` rejects it (only `tabs.executeScript` /
`contentScripts.register` accept it), see `Docs/FEATURES-MV3.md` §7-16.
