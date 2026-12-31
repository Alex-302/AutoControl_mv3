# TODO — slow recovery after "Allow user scripts" is re-enabled (2026-12-29)

**Status:** ⬜ open — **accepted by the user 2026-12-29 as measured behaviour**,
tracked here so it is not "improved" blind. Not blocking: the pre-fix state was
strictly worse (the "user scripts unavailable" verdict stuck for the life of the
page or of the worker), and today's build recovers on its own.

**Problem:** after the **Allow user scripts** toggle is switched back ON, user
scripts can stay dead for about a minute. Measured in Chrome Dev 162.0.8222.0 /
Windows 10.0.19045: `recoveredAfter=67764ms` (`node Test/cdp_v7_toggle_test.js
9223 18788 --repeats 3 --reload`, ledger in `Test/LIVE-BASELINE.md` §9b) — longer
than the 60 s SW TTL, which is the number a reader would expect to be the bound.

**Why it takes that long (both sides are correct on their own):** the SW latches
`__acExecUsFailed` for `__acExecUsFailTtlMs` (60 s) after two toggle-proving
rejections from the same `tabId:frameId`, and while latched it answers from cache
(`userScripts API unavailable — … (Chrome 120+)`, `ms=0`) without calling
`chrome.userScripts.execute`. The page side has its own 15 s gate
(`__acUsBlocked` / `__acUsNoteFail` in `file42.js`). Every cached SW error that
reaches the page **re-arms the page gate**, so the two timers chase each other and
recovery only happens once the SW TTL has expired AND a fresh execute attempt is
made. Neither timer is wrong; the composition is slow.

**Do NOT touch while working on this:** the two-strike requirement, the
**exact-literal** comparison against
`'userScripts.execute' is not available in this context.` (in BOTH `sw.js` and
`file42.js`, worded identically), the `configureWorld` exclusion, and the per-
`tabId:frameId` strike keying. All four are pinned by `Test/mh_test.js` (B70/B71)
and mutation-proved by `Test/ac_pin_mutation_test.js`; a "quick cleanup" of the
matcher silently re-inerts the latch. The 3 s SW ack timeout, the 6 s cold-frame
retry and the 120 s result watchdog are also load-bearing — see `Docs/GOTCHAS.md`.

**Two options (both need a live before/after, a green harness is not enough):**

1. **Notify-and-clear (preferred).** When the SW latch expires or a
   `chrome.userScripts.execute` succeeds, push a one-way
   `chrome.tabs.sendMessage({type:"__acUsRelatched"})` (fire-and-forget, do NOT
   await, do NOT add a response channel) and have `file42` clear `__acUsBlocked`
   on it. Bounded, no new timers, keeps every existing TTL. Cost: one more
   message type on the `file42` listener, which must respect the existing
   `sender.id` gate.
2. **Shorter SW TTL.** Cheap, but it converts "fast-fail a dead toggle" into
   "retry a dead toggle every N seconds" on every tab; measured cost per call
   before choosing this.

**Verification recipe (must include the negative control):**
`node Test/cdp_v7_toggle_test.js 9223 18788 --repeats 3 --reload` — expect the
toggle-off markers to APPEAR while OFF (`[AC-MV3] userScripts reported disabled
twice — execUserFunc fails fast for 60000ms: …`, `[AC-F42] userScripts toggle
confirmed off (2x)`), the third call to fast-fail from cache, and a recorded
`recoveredAfter` that is better than the 67.8 s baseline. Two traps that produce
false results in this test: (a) the page-side marker is invisible unless
**Options → Advanced → "Log page scripts"** is enabled (`file42` silences
`console.warn` in its isolated world) — restore it afterwards; (b) a window with
no real cursor yields `probesEmitted=0`/`under=null` and must be scored as a gap,
not a pass.
