# TODO — `ACtl` from a background script never settles (2026-12-31)

**Status:** ⬜ open — found by the ACtl conformance suite
(`node Test/ac_api_conformance.js`, record in `Test/ac_api_conformance.findings.md`
§1b), **not** part of the 2026-12-28/29 hardening scope. User-visible: a Run Script scoped
to **background** runs its code and cannot use any API.

**Classification: PORT GAP (settled from code, 2026-12-31).** MV2 answers the same
call because `ext-mv2/unpacked/file48.js` wires BOTH channels into one handler with
a **real** event source:
`window.addEventListener("message", a => m(a.data, {id:0}, c => a.source.postMessage({result:c, pongId:a.data.pingId},"*")))`
next to `runtime.onMessage.addListener((a,c,d)=>{m(a,c.tab,d);return !0})`, and
`m()` owns the `else if (c && "userAPI" == a.type) … _Yh(a,c)((...p)=>d(...p))`
branch. MV3 kept the bundle line but replaced the event with a stub, so MV2 works
and MV3 does not. `Docs/MV2-MV3-coverage.md` must be restated with the fix.

## Measured (Chrome Dev 162.0.8222.0, extension from `mv3-build/`)

- In the `file23.html` sandbox world (the background-script world):
  `typeof ACtl === "function"`, every name of the documented API set is a function
  (31 names per `Docs/SCRIPTING-API-SUMMARY.md`; the conformance suite checks them
  at runtime), `ACtl.TAB_ID === 0`, both STOP constants are correct — and
  **every call hangs**: `getTabIds`, `getTabInfo`, `sleep`, `var`, `runInPageCtx`
  all time out while plain harness code in the same document runs and answers. A
  hang, not an error: nothing rejects, so a user script just stops there.
- `__acSandboxMsgListeners.length === 1` in the live SW, and that one listener is
  **file48's**, not file42's.

## Root cause (read from the shipped bytes, corrected the same day it was written)

1. The request **does** arrive. The sandbox posts to the offscreen document, which
   forwards `chrome.runtime.sendMessage({cmd:"sandboxMessage", data: ev.data})`
   (`offscreen.js:249`; measured inner shape, verbatim from the live SW:
   `{type:"userAPI", pingId:40, pongId:null, prop0:"getTabIds",
   scriptId:"acconf-bg-…"}` — `pongId` is the correlation key the sandbox side fills
   in and a fix MUST preserve, which is also why the reply has to carry
   `{result, pongId}` and not just a result). The SW `switch (msg.cmd)`
   (`sw.js:3717`, `case "sandboxMessage"` at `sw.js:3726`) hands `msg.data` to
   `self.__acDispatchSandboxMessage(msg.data)` (`sw.js:3730`).
2. A listener **is** registered. file48 keeps its MV2 line
   `window.addEventListener("message", a => m(a.data, {id:0}, c => a.source.postMessage(…)))`,
   and the prelude's shim routes exactly that registration into
   `__acSandboxMsgListeners` (`sw_prelude.js:376-384`:
   `if (type === 'message') { __acSandboxMsgListeners.push(fn); return; }`).
   ⚠ The first version of this note said "nothing is listening for that type" —
   that was wrong; `file42`'s sandbox-side `u()` having no `userAPI` branch is
   irrelevant, because file48 is the handler.
3. **The answer is thrown away.** `__acDispatchSandboxMessage` builds a fake event
   whose reply channel is a no-op:
   `const fakeEvent = { data, source: { postMessage: () => {} } }`
   (`sw_prelude.js:405`). file48's `m()` runs `_Yh` and calls
   `a.source.postMessage({result, pongId})` — into a stub. The waiting script never
   receives `{result, pongId}`, so the promise never settles: **the dead direction
   is SW → sandbox, not sandbox → SW.**

The suite measures this with numbers rather than asserting it: listener count and
source identity, how many answers were produced, and whether the call resolves once
`source.postMessage` is made to forward into the frame (`Test/ac_api_conformance.js`,
case `worlds.background.apiCallIsAnswered`).

## Still to measure before designing the fix

1. **MEASURED 2026-12-31 — the gap is the reply channel.** The conformance suite
   replaced the dispatcher with one that really forwards (`answers 1, errors 0`,
   `{"pongId":40,"hasResult":true,"resultType":"object"}`) and the hanging
   `ACtl.getTabIds` then resolved with a real value (`"yes"`); hand-injecting the
   missing `{pongId, result}` from outside also resumed the waiting script. What is
   **still open** is whether the `pongId` correlation holds under TWO concurrent
   calls (the dedup/collision history in `Docs/GOTCHAS.md` says this is where double
   answers used to appear).
2. **Find out why the stub exists.** Read the prelude comment above it before
   changing it: results for script execution travel the same channel, so something
   must already consume them (the `Run Script` background path works). Whatever
   consumes them cannot be the same no-op — identify that consumer first, or the
   "fix" will double-deliver.
 3. **Measure through the right handle.** `__acSandboxMsgListeners` is a top-level
    `const` of a classic script, so `self.__acSandboxMsgListeners` is `undefined`
    and probing via `self` reads "missing" (it already produced one wrong
    measurement). Read the binding from the SW's own script scope.

## Shape of the fix (not designed; do not start from this text)

Give the fake event a real reply channel: a `source.postMessage` that routes back
through the offscreen document into the `file23.html` iframe (`offscreen.js` is
already the relay in the other direction), preserving `{result, pongId}`. Keep the
2026-12-28 sender gate intact, do not deliver the same message twice, and prove the
answer path rather than assuming it.

## Acceptance

A background Run Script that calls `getTabIds`/`getTabInfo`/`sleep` returns real
values; a call that cannot be answered reports a **timeout with a message** instead
of hanging forever; `node Test/SCRIPTING-API-TEST.js` 23/23 and
`node Test/ac_api_conformance.js --baseline <file>` show no regressions in the other
worlds; `node Test/mh_test.js` green with a pin that fails when the sandbox answer is
dropped again — behavioural, not a source grep (`mh_test` B46 is the lesson).
