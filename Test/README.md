# Test - live toolset, harnesses & diagnostics

> Moved from `AGENTS.md` (2026-10-04). Rules that gate changes stay in `AGENTS.md`.
>
> The **Tool inventory** at the bottom is GENERATED from the tools' own header
> comments - refresh it with `node Test/_tools_index.js` after adding or renaming a
> tool (`--check` verifies it; `mh_test` B59 fails the harness when it is stale).
> Never edit that block by hand: describe the tool in its own header instead.

- **`Test/mh_test.js`** — Node `vm` harness loading `sw_core_bundle.js`
  from `../mv3-build/` (the extension folder is addressed as `MV3` — the
  harness lives in `Test/` so the build folder stays clean; `__dirname` is
  `Test/`, never the extension) with stubbed `chrome`/DOM globals. Validates:
  bundle loads, `_Yk===chrome`,
  z-handler completeness (15 base types), prelude browserAction→action alias
  and onClicked listener count, `_As` scheme gate (file://), `_9w` inert
  loading (playAudio routed to the offscreen doc), webRequest absence (saveUrl
  via declarativeNetRequest), icon/menu machinery, `_mh` user-config
  compilation (wheel/gesture entries), global visibility (free-variable
  `_Yh` vs `self._Yh`), XHR-shim headers smoke, `_Yh` callback-style smoke,
  and userAPI dispatch (must be exactly 1 answering listener), the
  2026-12-28 bridge checks (no ACtl window-message relays the page can post
  into; private onUserScriptMessage/onUserScriptConnect + tagged JSON codec
  round-trip),
  the mouse-over
  zone gate (11 known regions / menu pass-through / 15 ms burst share /
  helper rules / the v19 patch builder + the table layout in the helper —
  B53), the removed donation/rating UI (file2.js / main.html / CSS — B54).
  Output
  `[PASS]`/`[FAIL]`/`[GAP ]`/`[FIXED?]`; exit 1 on FAIL. Path-independent
  (`__dirname`). Current: 135 pass / 0 gaps / 0 FAIL.
- **`Test/SCRIPTING-API-TEST.js`** — in-browser self-test of the whole ACtl
  API (23 tests), run via RUN SCRIPT on a normal page. 23/23 stable. Every
  failure prints an unmissable banner (`[AC-API-TEST: FAIL]`) + a final
  `[AC-API-TEST: FAILURES]` re-list. Known flake: the cold first
  `ACtl.on("tabLoadEnd")` on a fresh tab can exceed 15s on the VM (warm runs
  ~0.4s). `getFile` on a local file needs the "Allow access to file URLs"
  toggle.

---

## Physical-test sessions (when injected input IS ignored)

The engine CAN be configured to ignore injected input (`advOpts.ignInjInp` =
kbd/mse/all; the hook flags are written only by the type-60 parser — see
`LIVE-BASELINE.md` §18.5), and then a wheel / gesture test must be driven by a
real hand. Measured 2026-12-31 (`node Test/cdp_scripted_cursor_proof.js`,
§18): on DEFAULT settings the key is absent = "Don't ignore" and the SAME
injected wheel DOES fire a wheel trigger (750 → action), so this rule is a
property of THAT config, not of the engine — verify the stored `ignInjInp`
before declaring a scripted wheel negative. Everything below exists to squeeze
data out of a session — the tools themselves are in the generated inventory at
the bottom; these are the rules that make the data trustworthy:

- **Work with the MAXIMIZED window of the RIGHT process.** Chrome keeps SEVERAL
  top-level windows per process (one visible, others hidden), and a window with
  many tabs hides its close buttons — probing zone 15 there measures nothing.
  Never touch a minimized window. `_probe_winlist.ps1 -ProcId <pid>` lists the
  windows with their rects and the minimized flag.
- **Every cursor move must be DPI-aware.** Without `SetProcessDPIAware` a
  `SetCursorPos` call takes LOGICAL coordinates and lands at 1.5× the requested
  point on this 150% display — probes then measure a different spot and it looks
  like "a fresh helper misclassifies". Use `_probe_mouse.ps1`, not the shared
  `_ac_mouse.ps1` (which also hardcodes Chrome SxS and uses an ALT-hold
  foreground trick that OPENS the Opera menu and changes the zone answer).
- **Chrome evicts an idle service worker ~30 s after the last CDP client
  detaches** — that kills every runtime probe. Hold a session with
  `node Test/_probe_hold.js <port> <seconds> "<regex>"` in a second terminal
  while the user tests; it also prints the SW console live.
- **A browser you may NOT relaunch with a debug port can still be observed.**
  Chrome 136+ ignores `--remote-debugging-port` on a default profile anyway, so
  for the user's main browser: the action target is readable from the profile's
  LevelDB (`Local Extension Settings\<ext-id>\000003.log`, open it with
  `FileShare::ReadWrite`), and the SW can report to the helper, which appends to
  `%TEMP%\ac_zone_helper.log` (see `Docs/GOTCHAS.md`, the note-channel entry).
  ⚠ That log is opt-in since 2026-10-18: create the marker
  `ac_zone_helper.debug` next to the helper exe
  (`%LOCALAPPDATA%\AutoControl\`) before a run — commands in
  `Docs/BUILD-NATIVE.md` §A.5 "Enable the helper debug log".
- **Ask the browser-spawned helper, not a standalone one.** A standalone
  `zone_probe.ps1` / `zone_helper_smoke.js` run has no browser in its parent
  chain, so its "own window" gate is inert and it answers `[1]` for points over
  ANY window. For a real answer go through the SW:
  `node Test/cdp_eval.js <port> "__acTest.zoneAsk(1000)" --await` returns `[0]`
  when the cursor is not over that browser.

---

## Known-broken (dated)

A tool that stopped working stays in the folder with a dated note in its own header (the house rule:
describe a tool in its own header) and an entry here, so `--check` and the inventory keep covering it.

- **`cdp_import_live.js` — broken against the current `_ja` (measured 2026-12-31).** Run against the
  build under test it prints
  `IMPORT: {"result":"throw: Cannot read properties of undefined (reading 'next')","hasJa":true}`:
  `window._ja` exists but is no longer a generator, so the tool's `gen.next()` is what throws. Use
  the working pair instead, as done today: `node Test/cdp_lk_trace.js <port>` — it captured the
  type-60 config payload with `count:1` and keys `22027, 23051, 1536` — plus
  `node Test/cdp_native_check.js` for the native ping and the config-rebuild log.
- **`cdp_ext_reload.js` — can leave the item DISABLED (measured 2026-12-31).** After a run, the
  extension was `state:"DISABLED"` with no `service_worker` target. `node Test/cdp_ext_enable.js
  <port>` reports the state Chrome really holds and applies the recovery that was measured to work;
  the symptom, the dead ends and the working path are in `Docs/GOTCHAS.md`.

---

<!-- TOOLS:START -->
<!-- Generated by `node Test/_tools_index.js` - do NOT edit this block by hand.
     mh_test pins it (B59): a new tool without a refreshed inventory fails the harness. -->

**Tool inventory** (117 tools on disk). One line per tool, taken from its own header comment.

#### Validation (run before handing a change over)

- **`verify_all.js`** — one-command validation pass: the harness, the tool inventory
  `` node Test/verify_all.js            # harness + inventory (+ byte proof when native files changed)  |  node Test/verify_all.js --native   # always include the byte proof  |  node Test/verify_all.js --quiet    # verdict block only ``

#### CDP / SW-console tools (drive a browser through the DevTools port)

- **`ac_swlog_act.js`** — CDP: capture ONLY the SW console lines produced AFTER the injected action.
  `` node Test/ac_swlog_act.js 9223 "<powershell command line to run>"  |  node Test/ac_swlog_act.js 9223                      (no injection, just sit) ``
- **`ac_swlog_dump.js`** — READ-ONLY dump of the service-worker console (including
- **`ac_swlog_record.js`** — CDP: record the SERVICE WORKER console to a file (background recorder).
- **`cdp_action_probe2.js`** — CDP: wrap _w (action lookup) + _Lk (native send) + console; Esc first, then
- **`cdp_api_surface_test.js`** — live check that the tab/frame-facing ACtl surfaces (runInFrames per frame filter, captureTab, setClipboard/getClipboard) RETURN the right values on the build under test.
  `` node Test/cdp_api_surface_test.js [cdpPort] [serverPort] [--ext-dir DIR] [--ac-id ID] [--reload] [--timeout SECONDS] [--no-close]  |  Requires: Chrome Dev already running with --remote-debugging-port (never launched or killed by the tool), the extension loaded from mv3-build/, "Allow user scripts" ON, Test/ served (the tool starts ac_test_server.js itself when the port is closed).  |  Exit: [PASS]/[FAIL]/[GAP ] lines per case plus an "API SURFACE: N pass, M fail" verdict; 0 with 0 FAIL, 1 otherwise. Writes nothing in the repo; it DOES overwrite the clipboard (AC-SURFACE marker) and screenshots the fixture tab. ``
- **`cdp_api_test_run.js`** — live driver that runs the 23-case ACtl API suite (Test/SCRIPTING-API-TEST.js) over the REAL Run Script transport (SW -> file42 -> USER_SCRIPT world).
  `` node Test/cdp_api_test_run.js [cdpPort] [serverPort] [--test FILE] [--host PAGE] [--ext-dir DIR] [--ac-id ID] [--desktop DIR] [--reload] [--timeout SECONDS] [--no-close]  |  Requires: Chrome Dev already running on --remote-debugging-port (never launched or killed), the extension loadable, Test/ served (the tool spawns Test/ac_test_server.js itself and hard-fails when it never binds).  |  Exit: [PASS]/[FAIL]/[GAP ] lines plus "API RUN: N pass, M fail" and the verbatim SUMMARY line; 0 with 0 FAIL, 1 on any FAIL. Writes only AC-API-TEST.txt under --desktop; nothing in the repo. ``
- **`cdp_bg_run_test.js`** — live test of the BACKGROUND Run Script path (offscreen document -> file23.html sandbox) and of whether file42's ?acTok= sandbox token really filters posts.
  `` node Test/cdp_bg_run_test.js [cdpPort] [serverPort] [--ac-id ID] [--expect fixed|prefix] [--trials N]  |  Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, "Allow user scripts" ON, Test/ served (the Run Script control opens a tab from it). Never launches or kills a process; an offscreen document it creates is closed again.  |  Exit: [PASS]/[FAIL]/[GAP ] per claim plus "BG RUN: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measurement that could not be taken is [GAP ], never a pass. Writes nothing in the repo. ``
- **`cdp_break_postmsg.js`** — CDP: set a breakpoint on postMsg's type-60 branch in sw.js and capture the
- **`cdp_bundle_sync.js`** — Quick bundle-sync check: verify sw_core_bundle.js contains the committed
- **`cdp_capture_state.js`** — CDP: dump capture state + filter the SW log buffer for AC-CAPTURE lines.
- **`cdp_cleanup_test.js`** — CDP: restore the test trigger to the user's original state and unwrap _Lk.
- **`cdp_ctxmenu_watch.js`** — CDP: watch the active page for 'contextmenu' / 'mousedown'/'mouseup' events
- **`cdp_dialog_proof.js`** — VISIBLE-DIALOG proof of every shipped JS-injection path: each case makes the code raise a real alert() whose text names the world/frame it ran in, captured per CDP session.
  `` node Test/cdp_dialog_proof.js [cdpPort] [serverPort] [--ext-dir DIR] [--ac-id ID] [--reload] [--only C1,C5] [--no-close] [--mode auto|eyeball] [--shot DIR] [--pause MS] [--hold-short SECONDS] [--hold-long SECONDS] [--print-cases]  |  (--mode eyeball leaves every dialog on screen and PNGs it via --shot; --print-cases prints the paste-ready Run Script bodies and exits without a browser)  |  Requires: Chrome Dev already running with --remote-debugging-port (never launched or killed), "Allow user scripts" ON, Test/ served (ac_test_server.js is started when the port is closed).  |  Exit: [PASS]/[FAIL]/[KNOWN]/[GAP ] per case, then the captured dialogs verbatim and "DIALOG PROOF: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. Writes PNG screenshots under --shot; nothing in the repo. ``
- **`cdp_eval.js`** — CDP helper: evaluate an expression in the extension SW.
- **`cdp_ext_enable.js`** — report the extension's real state, and re-enable it after a tool left it DISABLED.
  `` node Test/cdp_ext_enable.js                       # report the state; recover only if it is not ENABLED  |  node Test/cdp_ext_enable.js 9223 --check-only     # report only, write nothing  |  node Test/cdp_ext_enable.js 9223 --force          # run the recovery even on a healthy item  |  node Test/cdp_ext_enable.js --ac-id <id> --ext-dir <dir> --timeout 60  |  Exit: 0 when the end state is ENABLED with a service_worker target, 1 when it is not,  |  2 when the port does not answer or the build directory is missing. ``
- **`cdp_ext_reload.js`** — CDP: reload the AutoControl unpacked extension via chrome://extensions
- **`cdp_foreign_ext_test.js`** — live case-3 test of the SW sender gate: a generated minimal second extension asks whether ANOTHER installed extension can message the service worker, and whether foreign senders are dropped and logged.
  `` node Test/cdp_foreign_ext_test.js [cdpPort] [--ac-id ID] [--ext-dir DIR] [--expect fixed|prefix] [--include-uninstall] [--keep-ext]  |  Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, the native component installed (the own-id control reads real native state). Never launches or kills a process; writes only the %TEMP% fixture.  |  Exit: [PASS]/[FAIL]/[GAP ] per probe plus "V3 FOREIGN EXT: N pass, M fail"; 0 with 0 FAIL, 1 otherwise (a 150 s watchdog kills a hung run as a fail). A measured non-reproduction is [GAP ], never a failure. ``
- **`cdp_frameid_probe.js`** — MEASURE, on the real browser, which frame a MAIN-world
  `` node Test/cdp_frameid_probe.js --launch --cdp 9224 --ext-dir <dirWithMv3Build> \  |  --profile <newDirUnderTemp> [--chrome <chrome.exe>] [--server-port 18777] [--label HEAD]  |  node Test/cdp_frameid_probe.js --cdp 9224 --ext-dir <dir> [--server-port 18777] [--label HEAD]  |  node Test/cdp_frameid_probe.js --kill --cdp 9224 ``
- **`cdp_full_trace.js`** — CDP: full trace of console + _Lk sends during a Ctrl+Tab hold.
- **`cdp_hold_menu.js`** — CDP: hold Ctrl+Tab, query menu state (185) WHILE holding, then release.
- **`cdp_import_live.js`** — CDP: import a settings file via the REAL SW _ja path (site-bridge import),
- **`cdp_import_sim.js`** — CDP experiment: run the exact _ja import pipeline in the SW with the real
- **`cdp_in_probe.js`** — CDP: probe the .in() membership helper at runtime in the SW.
- **`cdp_keytest2.js`** — CDP key test v2: multi-channel SW log capture + active tab before/after.
- **`cdp_lk_trace.js`** — CDP: wrap _Lk to intercept type-60 sends, run _Gf, report.
- **`cdp_logbuf.js`** — CDP: dump the SW's __acLogBuf (startup log buffer), filtered.
- **`cdp_menu_state.js`** — CDP: with the menu (hopefully) open — query the native menu state (type 185)
- **`cdp_native_check.js`** — CDP: ping native (type 920) + rebuild config and capture type-60 log.
- **`cdp_negate_probe.js`** — CDP: run _mh on a synthetic trigActList with menuState negate:true and
- **`cdp_page_eval.js`** — evaluate an expression in a PAGE target (not the SW).
- **`cdp_page_probe.js`** — live page-probe driver for the extension-private channel work
  `` node Test/cdp_page_probe.js                     # current mv3-build/ (default --expect=prefix)  |  node Test/cdp_page_probe.js 9223 --ext-dir <dir> --expect=prefix --trials 5  |  node Test/cdp_page_probe.js --only v2,v6 --expect=fixed  |  Requires: Chrome Dev already running with --remote-debugging-port, Node >= 21. ``
- **`cdp_payload_dump.js`** — CDP: build the type-60 payload in-memory (no native send) and dump the
- **`cdp_rbtn_block_test.js`** — CDP: compile the ISSUE #1 trigger (RMB, block:2 = block-up) in-memory and
- **`cdp_rbtn_gesture_test.js`** — CDP: compile the ISSUE #1 trigger (RMB block:2) WITH the rightButton gesture
- **`cdp_reload.js`** — CDP: reload the extension SW (chrome.runtime.reload), wait, reconnect.
- **`cdp_rmb_probe.js`** — CDP: install contextmenu listeners on the page, inject a REAL OS RMB click
- **`cdp_scripted_cursor_proof.js`** — Live proof that a SCRIPTED cursor (SetCursorPos + native 330) drives the case 6 element chain per target, and what advOpts.ignInjInp decides for wheel triggers; DPI and >=2 s cache rules enforced, [GAP ] never a pass.
  `` node Test/cdp_scripted_cursor_proof.js [cdpPort] [serverPort]  |  [--ac-id ID] [--settle 2200] [--rounds 2] [--label LIVE]  |  [--no-input] [--no-foreign] [--keep-server] [--selftest]  |  node Test/cdp_scripted_cursor_proof.js --status [cdpPort]      (what is loaded?)  |  node Test/cdp_scripted_cursor_proof.js --launch --cdp 9224 --ext-dir <dir>  |  [--profile <newDirUnderTemp>] [--chrome <chrome.exe>] [--reuse] [--keep-probe]  |  --launch starts a SEPARATE Chrome Dev with its own --user-data-dir and installs  |  --ext-dir with Extensions.loadUnpacked, so the operator's instance is never touched ``
- **`cdp_storage_dump.js`** — CDP diagnostic: connect to a Chrome/Canary with --remote-debugging-port
- **`cdp_sw_state.js`** — CDP: evaluate SW state (_ek/_if/_Lk) — quick global dump.
- **`cdp_swlog_rmb.js`** — CDP: capture SW console output while injecting a real RMB click.
- **`cdp_unwrap.js`** — CDP: restore window._Lk to its original (saved by cdp_lk_trace) or the
- **`cdp_v5_ui_test.js`** — live WAR test (web_accessible_resources: *.html is gone from the list, res/* still loads) plus the two UI surfaces that depend on extension resources.
  `` node Test/cdp_v5_ui_test.js [cdpPort] [serverPort] [--ac-id ID] [--ext-dir DIR] [--res <existing res/ file>]  |  Requires: Chrome Dev on --remote-debugging-port, the build under test loaded, and Test/ ALREADY served (node Test/ac_test_server.js Test <port>; this tool does NOT spawn it). Never launches or kills a process.  |  Exit: [PASS]/[FAIL]/[GAP ] per claim plus "V5 UI: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measurement that could not be taken is [GAP ], never a silent pass. Writes nothing. ``
- **`cdp_v6_nested_test.js`** — LIVE measurement of the shipped hover-probe protocol on a real three-level frame chain (physical cursor, page controls canary-scored).
  `` node Test/cdp_v6_nested_test.js [cdpPort] [serverPort] [--ac-id ID] [--window 45] [--lead 6]  |  [--max 40] [--flood 50] [--flood-low 3] [--flood-high N] [--deep-rounds 6] [--settle 2000]  |  [--scripted] [--no-arm] [--expect-bytes disk|<dir>]  |  [--no-native] [--kill-on-freeze] [--no-logsw] ``
- **`cdp_v7_toggle_test.js`** — live test of the case 7 / 7.1 "Allow user scripts" latch: Chrome's EXACT rejection text, the shipped matchers that must accept it, per-context strike keying, and TTL-bounded recovery with no reload.
  `` node Test/cdp_v7_toggle_test.js [cdpPort] [serverPort] [--ext-dir DIR] [--ext-id ID] [--expect fixed|prefix] [--repeats N] [--reload] [--no-restore] [--keep]  |  Requires: "Allow user scripts" ON at start (asserted) and Test/ served (ac_test_server.js is spawned when the port is closed). Flips the userScripts toggle and temporarily enables advOpts.logPage (restored after); a build loaded via --ext-dir is restored to the repo build on exit.  |  Exit: [PASS]/[FAIL]/[GAP ] per claim plus "V7 TOGGLE: N pass, M fail"; 0 with 0 FAIL, 1 otherwise. A measured non-reproduction is [GAP ], never a failure. The fatal path still restores the toggle to ON. ``

#### Probes & benchmarks (synthetic input is ACCEPTED on the shipped default — the engine ignores it only when advOpts.ignInjInp asks for it, so a PHYSICAL run is still what proves what a hand does)

- **`_bench_fg.ps1`** — Temporary probe (2026-09-20): foreground the Opera window WITHOUT leaving the
- **`_bench_watch.js`** — Wheel benchmark WATCHER (2026-09-20) - records what the extension does while
  `` --plan prints the pass plan (4 tabs x interval, 500 ms down to 50 ms) ``
- **`_probe_enginecache.ps1`** — Temporary probe (2026-09-20): read the ENGINE's hover-region CACHE
- **`_probe_enginecache2.ps1`** — Temporary probe (2026-09-20): read the engine's hover-region cache while the
- **`_probe_hold.js`** — CDP helper: HOLD a DevTools session on the extension service worker.
  `` node Test/_probe_hold.js [port] [seconds] [consoleRegex]  |  node Test/_probe_hold.js 9223 900 "AC-MV3-ZONE|AC-ACT" ``
- **`_probe_kbd.ps1`** — Temporary probe: name + keyboard shortcut of toolbar buttons (Opera).
- **`_probe_mouse.ps1`** — Temporary probe (2026-09-20): minimal mouse injector for a NON-Chrome window
  `` powershell -NoProfile -File Test/_probe_mouse.ps1 -Action move  -X 370 -Y 560  |  powershell -NoProfile -File Test/_probe_mouse.ps1 -Action lmb   -X 800 -Y 900  |  powershell -NoProfile -File Test/_probe_mouse.ps1 -Action wheel -X 370 -Y 560 -Ticks 1 -Delta -120  |  powershell -NoProfile -File Test/_probe_mouse.ps1 -Action pos  |  powershell -NoProfile -File Test/_probe_mouse.ps1 -Action movepos -X 370 -Y 560  |  -Action pos (2026-12-31) only reads the cursor back: it prints "cursor <x>,<y>" in  |  PHYSICAL pixels. A scripted-cursor test needs it — "the OS cursor is where we asked"  |  is a measurement, not an assumption.  |  -Action movepos (2026-12-31) sets AND reads in one process and prints  |  "asked X,Y cursor x,y": the set/read pair must be atomic, otherwise a human hand  |  moving the real mouse between two separate calls is mistaken for aiming error  |  (measured 2026-12-31: requested [-1476,-1668] read back at 1528,1666). ``
- **`_probe_names.ps1`** — Temporary probe: name-text dump of the Opera toolbar row (looking for a
- **`_probe_overlay.ps1`** — Temporary probe (2026-09-20): identify the element that WINS the a11y
- **`_probe_popup.ps1`** — Temporary probe (2026-09-20): dump the a11y children (WITH NAMES) of the
- **`_probe_racedump.js`** — CDP helper: dump the in-SW diagnostic log installed by the "race" probe
  `` node Test/_probe_racedump.js [port] [lineFilter]  |  node Test/_probe_racedump.js 9223 TAB        # only tab-related lines ``
- **`_probe_raceinstall.js`** — CDP helper: install the in-SW diagnostic log for the "wrong hovered tab"
- **`_probe_shot.ps1`** — Temporary probe (2026-09-20): screenshot a screen region to see what is
- **`_probe_strip.ps1`** — Temporary probe: role chains along the title-strip row of a browser window.
- **`_probe_tabinfo.js`** — Temporary probe (2026-09-20): ask the zone helper for the tab under the
- **`_probe_tablecheck.ps1`** — Temporary probe (2026-09-20): verify the ENGINE's zone table (patch v19)
- **`_probe_uia.ps1`** — UI Automation probe for browser chrome elements.
- **`_probe_winlist.ps1`** — List the top-level windows of a process (hwnd, rect, minimized, title).
  `` powershell -NoProfile -File Test/_probe_winlist.ps1 -ProcId 97972  |  powershell -NoProfile -File Test/_probe_winlist.ps1 -ProcId 97972 -MinWidth 200 ``
- **`_probe_zonegrid.js`** — CDP helper: walk a horizontal (or vertical) GRID of screen points and ask the
  `` node Test/_probe_zonegrid.js [port] [y] [x0] [x1] [step]  |  node Test/_probe_zonegrid.js 9223 30 140 700 20     # a row of the tab strip ``

#### Zone tools (test triggers, probes, the regression suite)

- **`zone_add_test.js`** — create/remove a temporary test trigger with a mouseOver
  `` node Test/zone_add_test.js <port> add    <id> <region> <eventId> [action] [sctnId]  |  node Test/zone_add_test.js <port> remove <id> ``
- **`zone_add_test12.js`** — add ONE test trigger for the v19 table check:
- **`zone_add_triggers.js`** — Add two test triggers to the DEV config:
- **`zone_add_zones.js`** — add TEST triggers for the zones under investigation.
- **`zone_e2e_test.ps1`** — end-to-end check of the SW zone gate.
- **`zone_fg_wheel.ps1`** — foreground a window BY HWND, move the cursor and inject
  `` powershell -ExecutionPolicy Bypass -File Test\zone_fg_wheel.ps1 -Hwnd 773928210 -Point "1200,700" -Notches 3  |  powershell -ExecutionPolicy Bypass -File Test\zone_fg_wheel.ps1 -Hwnd 773928210 -Point "1200,700" -Notches 3 -Alt  |  (find the HWND with Test\zone_window_binding.ps1 / Test\window_at_point.ps1) ``
- **`zone_helper_smoke.js`** — Smoke test for ac_zone_helper.exe (native messaging frame).
  `` (default: the DEPLOYED helper in %LOCALAPPDATA%\AutoControl\\)  |  Pass an explicit path to check a FRESH BUILD before deploying it. ``
- **`zone_probe.ps1`** — live probe of the deployed zone helper.
  `` powershell -ExecutionPolicy Bypass -File Test\zone_probe.ps1  |  powershell -ExecutionPolicy Bypass -File Test\zone_probe.ps1 -Points "tab,300,31;close,405,31" ``
- **`zone_proto.ps1`** — Zone prototype — explicit tab-strip detection via MSAA (no geometry).
  `` powershell -ExecutionPolicy Bypass -File Test\zone_proto.ps1  |  powershell -ExecutionPolicy Bypass -File Test\zone_proto.ps1 -Hwnd 620632946 ``
- **`zone_remove_test_triggers.js`** — remove leftover TEST triggers from storage
- **`zone_scan.ps1`** — MSAA signature scanner for AutoControl mouse-over zones.
  `` powershell -ExecutionPolicy Bypass -File Test\zone_scan.ps1 -Browser brave  |  powershell -ExecutionPolicy Bypass -File Test\zone_scan.ps1 -Exe "C:\Work\Portable\Vivaldi\Application\vivaldi.exe"  |  powershell -ExecutionPolicy Bypass -File Test\zone_scan.ps1 -Hwnd 123456 -Step 6 -NoAuto ``

#### Engine & patch tools (the v19 zone-table patch)

- **`engine_abi_dump.js`** — the ABI facts the v19 trampoline relies on, read out of
  `` (default: the deployed pristine backup) ``
- **`engine_find_cave.js`** — find usable code caves (runs of 0xCC / 0x00 padding)
- **`engine_window_binding.ps1`** — WHICH BROWSER does each running engine belong to?
  `` powershell -ExecutionPolicy Bypass -File Test\engine_window_binding.ps1  |  powershell -ExecutionPolicy Bypass -File Test\engine_window_binding.ps1 -BaseOff 0xA2514 ``
- **`engine_zone_write.ps1`** — write the v19 zone table into the running engine.
  `` powershell -ExecutionPolicy Bypass -File Test\engine_zone_write.ps1 -Zones "12,4,1"  |  powershell -ExecutionPolicy Bypass -File Test\engine_zone_write.ps1 -Dump ``
- **`patch_accname.js`** — Patch AutoCtrl_2025.4.22.0.exe v4: add a NEW executable PE section (.acp)
  `` node Test/patch_accname.js             → diagnostics OFF (default)  |  node Test/patch_accname.js --diag-on   → diagnostics ON (792 stream)  |  node Test/patch_accname.js --diag-off  → explicit OFF ``
- **`patch_bytes_verify.js`** — PROOF that the injected bytes mean what we claim.
  `` node Test/patch_bytes_verify.js [engine.exe]        # default: deployed  |  node Test/patch_bytes_verify.js <patched.exe> --orig <original.exe>  |  node Test/patch_bytes_verify.js --no-diff           # skip the byte diff ``
- **`patch_zones_v18.js`** — engine build v18: let the EXTENSION decide the zone.
- **`patch_zones_v19.js`** — engine patch that makes the mouseOver precond CONSULT
- **`patch_zones_v19diag.js`** — DIAGNOSTIC variant of the v19 patch.

#### Build & deploy

- **`build_native.ps1`** — reproduce BOTH native components bit-for-bit.
  `` powershell -ExecutionPolicy Bypass -File Test/build_native.ps1  |  powershell -ExecutionPolicy Bypass -File Test/build_native.ps1 -OutDir C:\build  |  powershell -ExecutionPolicy Bypass -File Test/build_native.ps1 -UpdatePatched  |  ... also refresh AutoControl_native/patched/ with the freshly built engine  |  powershell -ExecutionPolicy Bypass -File Test/build_native.ps1 -UpdateBundle  |  ... also refresh mv3-build/file76.dat + ac_zone_helper.dat with the fresh payloads ``
- **`dat_codec.js`** — encode/decode the .dat payload codec (file76.dat, ac_zone_helper.dat).
  `` node Test/dat_codec.js encode <in.exe> <out.dat>  |  node Test/dat_codec.js decode <in.dat> <out.exe>  |  node Test/dat_codec.js verify <file.dat> [--exe <reference.exe>] [--sha256 <hex>] [--dat-md5 <hex>]  |  node Test/dat_codec.js roundtrip <in.exe> ``
- **`deploy_patched_engine.ps1`** — deploys the patched v19 native engine (zone-table mouseOver fix) into %LOCALAPPDATA%\AutoControl with a SHA-256 verification of the copy on disk.
  `` powershell -ExecutionPolicy Bypass -File Test\deploy_patched_engine.ps1 [-KeepChrome] [-Force] [-Source <engine.exe>]  |  Requires: AutoControl_native\patched\AutoCtrl_2025.4.22.0.v19.exe to exist (rebuild: powershell -File Test\build_native.ps1 -UpdatePatched). -KeepChrome skips the SxS stop when you stopped the browser yourself.  |  Exit: prints "DEPLOYED OK" plus the relaunch/verify next steps and exits 0; Write-Error + exit 1 when the source is missing or the copied hash mismatches; an unknown hash without -Force is refused. ``
- **`native_process_chain.ps1`** — print the FULL ancestor chain of every native
  `` powershell -ExecutionPolicy Bypass -File Test\native_process_chain.ps1 ``
- **`native_uninstall.ps1`** — interactive dev cleanup of the AutoControl native component; also the "component absent" fixture for real-browser autotests (keys/files removed, the extension's stored flag kept).
  `` powershell -File Test\native_uninstall.ps1  |  Test\native_uninstall.cmd            (one-click launcher, bypasses the policy)  |  powershell -File Test\native_uninstall.ps1 -Force  |  powershell -File Test\native_uninstall.ps1 -KeepFiles -KeepProcesses ``

#### Input & state probes (keys, mouse, audio, settings audit)

- **`_ac_audio_smoke.js`** — TEMP simulation: verify the offscreen-document playAudio engine works.
- **`_ac_fgcheck.ps1`** — prints the foreground window (hwnd, title, class, pid and its process) so a probe run can PROVE focus was where it should be.
  `` powershell -File Test\_ac_fgcheck.ps1   (no arguments)  |  Exit: prints "fg hwnd=... title=... class=... pid=..." and, when resolvable, a "proc:" line; no verdict codes. ``
- **`_ac_honeypot.ps1`** — MSAA wake-up experiment: sends WM_GETOBJECT to the Chrome_RenderWidgetHostHWND page window, reads its root accName, and re-probes AccessibleObjectFromPoint before/after to see what changed.
  `` powershell -File Test\_ac_honeypot.ps1   (no arguments; expects a Chrome SxS window open - the one whose title matches "sxs" is used)  |  Exit: prints the before/after point probes (MSAA hr + role/name), "honey pot sent, lresult=..." and the root accName; always exit 0. ``
- **`_ac_keypress.ps1`** — injects a REAL Ctrl+Tab chord (keybd_event, not SendInput) into the Chrome SxS window - the tab-switch-menu gesture - or a single Esc.
  `` powershell -File Test\_ac_keypress.ps1 [-HoldMs N] [-Esc]   (HoldMs = how long Tab is held down; 0 = quick tap)  |  Exit: prints "OK ctrl+tab held=..." or "OK esc"; exits 1 when no Chrome SxS window with a main handle exists. ``
- **`_ac_keypress2.ps1`** — second-generation Ctrl+Tab injector that separates the chord variants Test/_ac_keypress.ps1 cannot express: hold duration, RELEASE ORDER (Tab up first vs Ctrl up first), and a repeat Tab press while Ctrl stays down.
  `` powershell -File Test\_ac_keypress2.ps1 [-HoldMs N] [-ReleaseFirst tab|ctrl] [-RepeatTab] [-Esc]  |  Exit: prints "OK ctrl+tab held=... release=... repeat=..." or "OK esc"; exits 1 when no Chrome SxS window with a main handle exists. ``
- **`_ac_mouse.ps1`** — injects ONE mouse action into the Chrome SxS window with mouse_event/SetCursorPos: rmb (optionally DRAGGED = gesture start), lmb, move to x,y, or wheel notches.
  `` powershell -File Test\_ac_mouse.ps1 [-Action rmb|lmb|move|wheel] [-X N] [-Y N] [-HoldMs MS] [-DragPx N] [-DragSteps N] [-Delta N] [-Ticks N] [-TitleFilter SUBSTR]  |  Exit: prints "fg OK", "cursor at ..." and "OK <action> done" (exit 0); exit 1 = no SxS window (or move without -X/-Y), exit 2 = the window never became foreground. ``
- **`_ac_msaa_probe.ps1`** — one-off MSAA probe from the hover-region/MSAA investigation: what oleacc AccessibleObjectFromPoint ANSWERS (role/name/state) at fixed screen points (titlebar / tabstrip / page).
  `` powershell -File Test\_ac_msaa_probe.ps1   (no arguments; edit the hardcoded $win handle to re-target)  |  Exit: prints one line per point (hwnd, class, MSAA hr, role/name/state); always exit 0. ``
- **`_ac_tabtap.ps1`** — Single quick Tab tap (down+up, 120ms) — for moving the menu mark.
- **`_ac_voice_sim.js`** — TEMP simulation: verify the SW-side voice-text pre-expansion
- **`_ac_win_probe.ps1`** — one-off Win32 probe: WindowFromPoint/GetClassName/GetWindowRect at fixed page/tabstrip/titlebar points, then a full EnumChildWindows class dump of the top-level ancestor.
  `` powershell -File Test\_ac_win_probe.ps1   (no arguments; the probed points are hardcoded)  |  Exit: prints the point lines ("page(...)/tabstrip(...)/titlebar(...) hwnd=... class=... rect=...") and the child-window list; always exit 0. ``
- **`_ac_win_sxs.ps1`** — one-off enumeration of every top-level window owned by the running Chrome SxS processes: hwnd, class, title and rect (EnumWindows filtered to the SxS pids).
  `` powershell -File Test\_ac_win_sxs.ps1   (no arguments; Chrome SxS must be running)  |  Exit: prints "SxS pids: ..." and one "hwnd=... cls=... title=... rect=..." line per top-level window; always exit 0. ``
- **`_ac_win_sxs2.ps1`** — one-off probe: EnumChildWindows class/rect dump of a HARDCODED window handle, plus WindowFromPoint class/rect at fixed titlebar/tabstrip/page points.
  `` powershell -File Test\_ac_win_sxs2.ps1   (no arguments; edit the hardcoded $win handle and points)  |  Exit: prints the children list ("children of ...", one line per child with class+rect) and the four point lines; always exit 0. ``
- **`ac_api_conformance.js`** — conformance suite for the ORIGINAL AUTHORS' ACtl JS API
  `` node Test/ac_api_conformance.js [cdpPort]                 full run + JSON report (scratch path printed)  |  node Test/ac_api_conformance.js 9223 --baseline <file>    run, then print ONLY the diff  |  node Test/ac_api_conformance.js --record-baseline         run, then save the baseline copy  |  node Test/ac_api_conformance.js --list                    print the case table, run nothing  |  node Test/ac_api_conformance.js --case <substr>           run only matching case ids  |  node Test/ac_api_conformance.js --selfcheck               prove every assertion can go RED ``
- **`ac_api_conformance.launch.js`** — starts a PRIVATE Chrome Dev instance for the ACtl API
  `` node Test/ac_api_conformance.launch.js [--cdp 9225] [--profile <newDirUnderTemp>]  |  [--ext-dir <dir with manifest.json>] [--chrome <chrome.exe>] [--close]  |  --close closes that instance (Browser.close) instead of launching one. ``
- **`ac_api_conformance.teeth.js`** — proves the ACtl API conformance suite can actually go RED.
  `` node Test/ac_api_conformance.teeth.js            static mutations only  |  node Test/ac_api_conformance.teeth.js --live     static + live mutations  |  node Test/ac_api_conformance.teeth.js --live --port-base 9330  |  Exit 0 only when every mutation produced the expected RED case. ``
- **`ac_asifunfixed_build.js`** — materialize "AS IF UNFIXED" extension sets OUTSIDE the repo, from git
  `` node Test/ac_asifunfixed_build.js --list                                  print the sets, build nothing  |  node Test/ac_asifunfixed_build.js --set arm-w                             build into %TEMP%\opencode\ac-asifunfixed\arm-w  |  node Test/ac_asifunfixed_build.js --set arm-s-pre --force                 rebuild over an existing set  |  node Test/ac_asifunfixed_build.js --set control --out D:\scratch\ctl      explicit output directory  |  node Test/ac_asifunfixed_build.js --base <rev> [--replace <relPath>:<rev>] [--graft <relPath>:<rev>] [--out DIR] [--force] [--keep-key]  |  (--base defaults to HEAD; --replace writes that revision's bytes as they are; --graft writes  |  them PLUS the grafted option gate; --keep-key leaves the manifest "key" in, which gives the copy  |  the repo's pinned id instead of a path-derived one)  |  Exit: 0 on success; 1 on a non-unique/missing anchor, a failed archive, or a grafted file that does  |  not parse; 2 on a usage error. Prints the revision, the anchor counts and the sha256 of every file  |  it wrote. ``
- **`ac_asifunfixed_test.js`** — live driver that measures the "Disable page scripting (JS API)" option
  `` node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\arm-w --arm w  |  node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\arm-s-pre --arm s  |  node Test/ac_asifunfixed_test.js --set %TEMP%\opencode\ac-asifunfixed\control --arm w --vintage current  |  node Test/ac_asifunfixed_test.js --set <dir> --arm s --state on          one state only  |  Options: --cdp 9245 --chrome <chrome.exe> --profile <newDirUnderTemp> --server-port 18795  |  --label TEXT --reuse (use a running instance on --cdp) --keep (leave the browser up)  |  --keep-server  |  Requires: Chrome Dev (Dev ONLY) and Node >= 21 (global WebSocket). The set directory comes from  |  `node Test/ac_asifunfixed_build.js --set <name>` and is a scratch tree outside the repo.  |  Exit: 0 with 0 FAIL; 1 on any FAIL; 2 when the run could not start (missing set, no browser, no SW  |  target). A measured non-reproduction is [GAP ], never a pass and never a failure. ``
- **`ac_keys.ps1`** — inject a key combination via keybd_event (goes through the
  `` powershell -ExecutionPolicy Bypass -File Test\ac_keys.ps1 -Combo "ctrl+m"  |  powershell -ExecutionPolicy Bypass -File Test\ac_keys.ps1 -Combo "alt+e77"  |  (vk numbers may be given directly: "162+77" = Ctrl + 'M') ``
- **`ac_page_bridge_test.js`** — OFFLINE self-test of the page-probe assets (no browser):
  `` node Test/ac_page_bridge_test.js  |  Prints [PASS]/[FAIL]/[GAP ] lines and `SEC TEST: N pass, M fail` (exit 1 on FAIL). ``
- **`ac_pin_mutation_test.js`** — mutation test for the 2026-12-28/29 scripting-bridge pins: breaks ONE shipped mechanism at a time in a %TEMP% copy of mv3-build and demands that the named mh_test check go RED.
  `` node Test/ac_pin_mutation_test.js                (all cases)  |  node Test/ac_pin_mutation_test.js <case-name>    (one case; an unmatched name exits 2)  |  Requires: no browser and no server. Reads mv3-build/ and Test/mh_test.js; writes only %TEMP%\ac-mv3-pin-mutation (AC_MUT_KEEP=1 keeps the mutated copies, AC_MUT_DIR relocates the scratch).  |  Exit: [PASS]/[FAIL] per case plus the "PIN MUTATION PROOF: ..." verdict; 0 when every mutation is caught, 1 when any escapes, 2 when no case matched. ``
- **`ac_probe_build.js`** — build an INSTRUMENTED, READ-ONLY copy of mv3-build from a git
  `` prints: PROBE BUILD OK <rev> <outDir>  + one line per inserted probe + sha256 of sw.js  |  Exit: 0 on success, 1 on an ambiguous/missing anchor or a failed archive. ``
- **`ac_test_server.js`** — the one static server every live harness in Test/ uses: serves fixtures from any root on 127.0.0.1 and records /__ac_hit pings so code inside a CDP-invisible sandbox frame is still measurable.
  `` node Test/ac_test_server.js [rootDir] [port]   (defaults: this folder, 127.0.0.1:18777)  |  Requires: none (plain http, no dependencies). Harnesses start it themselves with stdio ignored and hard-fail when the port never binds.  |  Exit: prints "listening <port> root=..." and serves until killed; no verdict codes, writes nothing. ``
- **`ac_zone_helper.cs`** — ac_zone_helper — AutoControl zone classifier helper (2026-09-03).
- **`acs_audit.js`** — audit an AutoControl settings file (.acs/.dat) for HIDDEN or
  `` node Test/acs_audit.js "C:\path\to\AutoControl settings.acs"  |  node Test/acs_audit.js            (defaults to Test/AutoControl-settings-test.acs) ``

#### Other

- **`_pe_imports.js`** — Quick PE import-table dump (no deps).
- **`hash_update.js`** — sweep/update the build hashes quoted across the repo.
  `` node Test/hash_update.js  |  node Test/hash_update.js --engine <sha64> --helper <sha64> --dat-md5 <md5-32> [--apply]  |  node Test/hash_update.js ... --apply --no-retire ``
- **`msaa_chain.ps1`** — dump the FULL MSAA chain under a screen point.
  `` powershell -ExecutionPolicy Bypass -File Test\msaa_chain.ps1  |  powershell -ExecutionPolicy Bypass -File Test\msaa_chain.ps1 -Point "300,31"  |  powershell -ExecutionPolicy Bypass -File Test\msaa_chain.ps1 -Point "300,31" -Depth 6 -Kids 1  |  powershell -ExecutionPolicy Bypass -File Test\msaa_chain.ps1 -Points "tab,300,31;page,300,500;menu,1800,88" ``
- **`window_at_point.ps1`** — WHAT is under a screen point (and where are the browser
  `` powershell -ExecutionPolicy Bypass -File Test\window_at_point.ps1  |  powershell -ExecutionPolicy Bypass -File Test\window_at_point.ps1 -Point "564,500" ``

<!-- TOOLS:END -->
- **`Docs/SCRIPTING-API-SUMMARY.md`** — API reference vs Chrome capabilities
  (status table, CSP rules, known limitations).

