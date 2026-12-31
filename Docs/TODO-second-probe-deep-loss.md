# TODO — second back-to-back probe loses the deep hop (`__acRelayN`) (2026-12-31)

**Status:** ⬜ open — **OPEN QUESTION, not a proven product defect.** Measured with a
real hand, reproducible in two independent runs, and it does NOT reproduce offline:
`mh_test` B68's `flood-budget` case pins the same scenario (two back-to-back probes
both resolve the full chain) on the shipped bytes and is green. So the live loss is
something the offline model does not exercise. Nothing in the shipped behaviour was
changed while it was being measured.

**Why this file exists:** `Test/LIVE-BASELINE.md` §19.2 row 3 ("two probes back to
back, no reload, BOTH resolve the full chain") is the one physical-hover row that
FAILs. Recording it only in the baseline log risks the next session reading it as a
confirmed bug (or "fixing" product code for a rig artefact). Do not change product
code before the offline reproduction below says which side it is.

**Evidence (read before touching the code):** `Test/LIVE-BASELINE.md` §19.15 (the
physical half of §19, measured 2026-12-31 09:26–09:31 on Chrome Dev
`Chrome/162.0.8222.0`, `Windows NT 10.0 Win64 x64`, extension loaded unpacked from
this repo's `mv3-build/`); driver logs `%TEMP%\opencode\v6_run_hand9.out` and
`v6_run_hand10.out`. The offline side of the same scenario is
`Test/mh_test.js` B68 (`flood-budget`).

## 1. What was measured

Fixture: `Test/ac_v6_nest.html → _a.html → _b.html`, hand held on `#deep-link` in the
innermost box. Rows 1, 2 and 4 of §19.2 are `[PASS]` with the hand (deepest entry at
index 0, the contiguous close, the idle probe). Row 3 is `[FAIL]`, reproduced in both
runs:

| run | probe 1 resolved the chain | BOTH probes resolved | lost on probe 2 |
|---|---|---|---|
| 9 | 18 | **9** | 9 |
| 10 | 15 | **9** | 6 |

The two sides of a round are cleanly separated in the frames' own counters:

- **Lost round:** probe 2 resolves at **256–267 ms** — i.e. through the 250 ms settle
  window — WITHOUT the deep entry, and the innermost frame records exactly ONE accepted
  relay post (`B ans=1 … relay=1`). So probe 2 did not time out: that frame accepted the
  first probe's parent→child relay and rejected, or never received, the second.
- **Both-resolved round:** probe 2 resolves in **3–4 ms** and the same frame records TWO
  (`B ans=2 relay=2`).

**Contrast with §19.12 (scripted runs):** there the pattern is inverted — the FIRST
probe missed the hop and the second resolved it. With a live hand probe 1 always
resolves in 4–5 ms and the SECOND sometimes loses the hop. Any explanation has to
account for the direction flip, not just for the loss.

## 2. Candidates (from §19.15 — none is confirmed)

The reset exists in the shipped model, so the §19.2 hypothesis "`__acRelayN` is not
reset" cannot be the whole story. The unexplained part is a live-only consumer or a
dedup the model does not exercise:

1. a **second consumer of the per-frame `__acRelayN` budget** in the real document
   (the budget is `__acMaxRelayPosts = 4` posts per frame per probe; something outside
   the probe path spends it, so the second probe's relay arrives at an exhausted frame);
2. the **`__acUsed()` capability dedup** rejecting the second relay because the SW
   minted or reused the same capability across the two probes (the capability is
   `probeId.seq.rand` and is bound to a depth, not to a frame).

## 3. Required next step (do this BEFORE calling it a defect)

Reproduce the loss **offline on the shipped `file43.js` / `file70.js` bytes** — the
`vm` model of `mh_test` B68 (extract the shipped functions, run them in process, as
B68 already does). Drive two back-to-back probes against the same frame tree with the
same budget and read the frame-side counters.

- If the offline model reproduces `ans=1 / relay=1` on probe 2, the budget/dedup claim
  is real in the product: fix it there, with a B68 case that goes RED on the old bytes
  (prove teeth with `node Test/ac_pin_mutation_test.js`).
- If it stays green (as today), the loss is live-only: keep looking on the rig side —
  per-probe `{cap, unable, last, relay, reply}` printed from top / A / B at the instant
  of the missed hop, plus the counter value of `__acRelayN` at the arrival of probe 2.
  Until one of those prints, the row-3 reading stays "attempted, marker absent".

Related but separate: `Test/LIVE-BASELINE.md` §19.14's open question about the
unmeasured SW capability path stays open, and the `posted viewportPoint` readings in
the run-9/10 logs are not aimed at the link centre, so they remain unreliable.
