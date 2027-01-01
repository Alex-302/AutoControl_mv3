# AutoControl MV3 — Feature Status & Port Compatibility

> **Single source of truth** for the MV2→MV3 port (SW-brain architecture): what is
> ported, what is degraded, what is broken (tracked in §7 with links back
> to this doc), and what is **impossible in MV3 by design** (not tracked).
>
> Verified **2026-08-03** by byte-level comparison of the MV2 baseline
> (`../ext-mv2/unpacked/`, the tree extracted from the original Web Store
> crx in `ext-mv2/`) against `../mv3-build/`, plus official Chrome platform docs
> (webRequest/MV3, `chrome.extension`, `externally_connectable`, favicon).

> **Usage requirement: the MV3 build runs ONLY as an unpacked extension**
> (chrome://extensions → Developer mode → Load unpacked → `../mv3-build/`).
> Not packaged, not Web-Store ready; dev-mode freedoms (userScripts in
> unpacked contexts) are assumed.

Legend: **✅** ported (logic byte-identical to MV2, or an equivalent replacement) | **⚠️** degraded / limited | **❌** broken → §7 (fixable via an MV3-appropriate approach) | **🔒** impossible in MV3 by design (NOT tracked)

---

## 0. Architecture — areas of responsibility

```mermaid
flowchart TB
    subgraph NATIVE["Native host hrich.autocontrol"]
        N1["hotkeys / gestures / wheel / joystick /\nmenus / clipboard / SendInput / file IO"]
    end
    subgraph SW["Service worker sw.js — THE BRAIN"]
        S1["native port + handshake 10→20→67→72→60→21"]
        S2["config chain _lr→_Gf→_6s→_zj→_no → type 60"]
        S3["trigger dispatch z[750] + action queue _2y"]
        S4["window/tab state (file62_mv3, file37 cache)"]
        S5["execUserFunc / userScripts bridge + ACtl (file77)"]
        S6["keepalive: alarms + self-waker + native port"]
    end
    subgraph PAGE["Settings page main.html — UI only"]
        P1["all editors, import/export, script editor"]
    end
    subgraph OFF["Offscreen document"]
        O1["sandbox iframe file23.html → Run Script bkgrnd"]
    end
    subgraph CS["Content script file42 + userScripts worlds"]
        C1["script execution, ACtl bridge, events"]
    end
    subgraph AUX["Auxiliary extensions"]
        A1["TOOLBAR-BUTTON-*-MV3, BOOKMARKS-MV3"]
    end
    NATIVE <-->|native protocol| SW
    SW -->|broadcasts / replay buffer| PAGE
    SW <-->|sandboxPost / sandboxMessage| OFF
    SW <-->|execUserFunc / private userScript messaging + port| CS
    AUX <-->|onMessageExternal TBBtn*| SW
```

**Relationship rules (who is responsible for what):**

1. **The SW is ALWAYS the leader** — config chain and trigger execution live only
   in the SW (`window._leader='sw'`); the settings page is UI-only and never
   executes triggers (`isLeader()` gate in `mv3_native_shim.js`).
2. **Native ↔ SW** speak the original MV2 protocol (constants from `file61.js`;
   `mv3_native_shim.js` + `sw.js` implement the same wire format).
3. **SW → page**: every native message is broadcast (with `_sw` flag, so the
   page's own handlers skip it) and replayed from a buffer to late-connecting
   pages; the page renders UI state only.
4. **Run Script** executes in three worlds: USER_SCRIPT (main path; private
   chrome.runtime messaging + port, never a window.postMessage the page can see
   since the 2026-12-28 bridge fix), sandbox iframe in the offscreen doc
    (background), MAIN world (runInPageCtx — since 2026-12-31 `runInPageCtx(func)` runs the function **inside the injection** and takes its value back as the injection's completion value (tagged envelope), so the call no longer crosses the page's own window at all; the 2026-12-29 `{funcName,args}`/`{response}` round trip with its per-call token is superseded and the `funcExecLstnr` that answered it is no-oped. Details and the serialization traps in `GOTCHAS.md`). All runtime listeners (SW, bundle `file48 m()`, `file42`) accept only senders from this extension, and the script-sandbox page is no longer web-accessible (`web_accessible_resources` has no `*.html`).
5. **Auxiliary extensions** talk to the SW via `onMessageExternal`
   (TBBtnInit/TBBtnClick/btnProps) — works in MV3 without `externally_connectable`.

**File map (../mv3-build/):**

| Area | Files |
|---|---|
| SW glue | `sw.js`, `sw_prelude.js`, `sw_core_bundle.js`, `offscreen.js/html` |
| Native bridge (SW-side file61 replacement) | `mv3_native_shim.js` |
| Core engine (bundle) | file67, file91, file10, file32, file17, file13, file34_mv3, file56, file57, file74, file47, file73, file70, file25, file8, file95, file15, file48, file77, file37, file3, file24, file18, file41, file45, file50, file52, file59, file89, file93, file62_mv3, file26, file49 |
| Scripting engine | `file42.js`, `file23.html` (sandbox), userScripts `jsCode` in sw.js |
| Settings UI | `main.html`, `mv3_shim.js`, file78/78_mv3, file87, file0, file12, file30, file75, file68, file72, file80, file90 (local CodeMirror), file44, file28, file39 |
| Dynamic / not in bundle | file53 (playAudio — ✅ §7-1; the OFFSCREEN document loads it — the SW routes actions there), file43 (injected into tabs on demand), file2 (page-only subscriptions) |

---

## 1. Area A — Native integration

### 1.1 Incoming message types (z handlers, same set as file61.js)

| Type | Purpose | MV3 | Notes |
|---|---|---|---|
| 750 | trigger event (hotkey/gesture/…) | ✅ | `_pg` transform → `_qt` enrichment → `_6y` execution |
| 760 | raw gesture/action stream | ✅ | `y(actionType, actionSpec)` callback |
| 70 | joystick order | ✅ | |
| 721 | window mapping (hWnd) | ✅ | |
| 730 / 740 | clipboard list / format | ✅ | |
| 735 | window minimize/unminimize | ✅ | |
| 710 | callback resolution (e + l) | ✅ | `postWithCb` matches `e` |
| 800 | errors | ✅ | special classification ported 2026-08-10 (no-hook-notice → notifications with buttons, invalidExtId, APDL→`_r`, segFault→`_uf`) — §7-4 |
| 810 | chunked data (text/list/bin) | ✅ | `_Yi` |
| 704 / 705 | native version / browser name | ✅ | `_Ie`, `_Jh`/`_Kd` |
| 715 | settings sync | ✅ | `_tg` |
| 765 | file size result | ✅ | |
| 905 | keepalive | ✅ | no-op |

### 1.2 Outgoing types & handshake

Handshake order matches MV2 exactly: **10** (file check) → **20** (init) → **67**
(monitors, SW-side `chrome.system.display`) → window enum (335/400) → **72**
(switch states) → **60** (config) → **21** (startup, LAST). Key outgoing types:
40 raw capture, 60 config (mapKey = keyId+22025), 90 gesture icons, 240 file
save dialog, 260 run command, 285/286 clipboard, 300 SendInput, 315 input lock,
905 keepalive, 920 ping. Wire details: `NATIVE_PROTOCOL.md`.

### 1.3 Native component lifecycle

| Feature | MV3 | Notes |
|---|---|---|
| Auto-reconnect with exponential backoff | ✅ | `scheduleRetry` in sw.js — fast loop caps at `__acMaxNeverConnectedFailures` (8) consecutive failures, then a SLOW 60 s retry (2026-10-11): the host coming back (reinstall in another browser registers all branches) is picked up automatically, no Emergency Repair. The pre-2026-10-11 "stop forever" was ineffective (`onConnError` scheduled its own fast retry — user log showed 90+ attempts every ~9 s) |
| **Auto-update of the native .exe** (file check `2` → write `file76.dat` content) | ✅ | `sw.js doHandshake` unpacks the bundled engine (type 250) → poll on the same port → clean reconnect; user-verified 2026-08-04 (~8s). NOTE: the trigger is answer `2` (engine missing/starting), NOT a version comparison — the version arrives separately (type 704/705), same as MV2 `D()` → §7-3 |
| forfiles cleanup of old `.tabs`/`.sess` files | ✅ | `__acForfilesCleanup` in sw.js (2026-08-05): `forfiles /m *.tabs|*.sess /d -10 /c "cmd /c del /F /Q @path"` via type 260, once per SW session (MV2 `!G++`), skipped on `noStupEvt` — engine cmd CWD verified == data dir (§7-11) |

---

## 2. Area B — SW brain: triggers & actions

All trigger compilation (file3/`_mh`), URL transform (`_pg`/`_su`), dispatch
(file37/`_6y`, file8, file25, file95) and all 52 action editors (`file72.js`)
are **byte-identical** to MV2 → full parity, except the items listed below.

### 2.1 Triggers

| Trigger family | MV3 | Notes |
|---|---|---|
| Keyboard shortcuts (incl. sequences, hold, repeats) | ✅ | native-recognized |
| Mouse buttons / clicks (L/R/M/4th/5th, double-click) | ✅ | native |
| Wheel (up/down, vertical/horizontal) | ✅ | native; eventId 512/1536 |
| Mouse gestures (RCM drag etc.) | ✅ | native pattern recognition + MV3 fixes v6/v7 (`Docs/archive/RIGHT-CLICK-ISSUE.md`) |
| Rocker gestures | ✅ | native |
| Joystick | ✅ | native (type 70); not live-tested |
| Voice | ✅ | native; not live-tested |
| Bookmark shortcuts (folder / URL) | ✅ | |
| Browser events (tab open/close/audio, window events) | ✅ | file62_mv3 listeners → type 750 |
| Omnibox (address-bar shortcuts) | ✅ | native |
| Startup | ✅ | |
| Closed tabs / tab lists / MRU | ✅ | |
| Hover-sensitive regions | ✅ | **SOLVED 2026-09-12** — the ORIGINAL engine cannot classify the browser chrome on Chrome 148+ (MSAA tree activation + a hover cache that never refreshes over the tabs; RE report in `archive/NATIVE-REVERSING-2026-08-31.md`). Fix: patched engine v19 (the region check is a table lookup) + an external zone helper; ALL 12 regions verified live — see §7-12 and `Docs/TODO-mouseover-zones.md`. Both components are bundled and deployed automatically since 2026-10-10 (`Docs/BUILD-NATIVE.md` §D). 2026-10-25: fixed the stale-table false positive on a fast tab→page move and the missed notch when moving along the tab strip (helper watcher + zone-aware invalidation; SW burst share 15 ms) |
| Clipboard change | ✅ | |
| Binary switches (incl. context-menu items) | ✅ | |
| Timer | ✅ | |
| Action menus / menu selection | ✅ | |
| Wildcard combos | ✅ | advOpts: none / other devices / any device |
| Preconditions (URL/domain/path, chromeState, caretState, menuState, mouseOver, keyStateChange, actionState, prevSeqStep, tab filters) | ✅ | compiled into type 60 |

### 2.2 Actions

**Tabs:** Activate ✅, Reload ✅, Go back/forward ✅, Go upper URL ✅, Load URLs ✅,
Highlight/select ✅, Pin ✅, Zoom ✅, Mute ✅, Move ✅, Detach ✅, Group ✅,
Duplicate ✅, Open in incognito ⚠️ (requires incognito access — same as MV2),
Close ✅, Reopen/undoClose ✅ (sessions), Unload/discard ✅, Favorite lists ✅,
Alter target tabs ✅

**Windows:** Focus ✅, Move/Resize ✅ (native 400/335), Fit to grid ✅, Tile ✅,
Minimize/Maximize/Restore ✅, Fullscreen ✅, Hide ✅, Scroll ✅, Stay on top ✅,
Send to bottom ✅

**Bookmarks:** Open bookmarks ✅, Bookmark tabs ✅, Bookmark URL ✅

**Menus:** Open menu ✅ (native-rendered; icon pipeline re-implemented in SW with
OffscreenCanvas), Close menu ✅, Move item mark ✅, Select menu item ✅

**Clipboard:** Cut/copy ✅, Paste ✅, Put ✅, Copy hovered URL ✅, Copy selected
URLs ✅, Extract URLs ✅, Text to URL ✅, Erase duplicate lines ✅ — all via
native types 285/286/730/740, same as MV2 (no DOM needed; the old "requires
offscreen" note was wrong)

**System:** Volume ✅, Show desktop ✅, Screen brightness ✅, Screen saver ✅,
Turn off screen ✅

**Other:** Continue chain if ✅, Set switch state ✅, Wait ✅, Insert text ✅,
SendInput ✅ (type 300), Stop sendInput ✅, Run command ✅ (type 260), Run script
⚠️ (see §3), Screenshot ✅ (same as MV2 — `captureVisibleTab` on the activated
visible tab), **Save URL ✅ (all methods — DNR session rules, §7-2)**,
**Play audio ✅ (offscreen doc — §7-1)**, Named actions ✅

### 2.3 MV3-specific brain additions (not port losses)

- Companion-trigger dedup (native fires 14+34 pairs; identical action signature
  dropped in a 300 ms window), action-queue overflow cap + 5 s watchdog
  (replaces the MV2 "stuck action" dialog — 🔒 no dialogs from the SW)
- Window-enumeration cache (1500 ms, `chrome.windows.getAll` is ~1 s in SW)
- `storage.onChanged` → live config rebuild (`_Gf`) — script/action edits apply
  without an extension restart
- RCM fixes: v6 `STRIP_RBTN_BLOCK` (soften key 2/1026 blocks) + v7 `RBTN-ESC`
  (synthetic Esc after a gesture) — `Docs/archive/RIGHT-CLICK-ISSUE.md`
- Native message buffer replayed to pages that connect late

---

## 3. Area C — Scripting engine (Run Script + ACtl API)

### 3.1 Execution paths

| Path | Used for | MV3 | Notes |
|---|---|---|---|
| `chrome.userScripts.execute`, world `USER_SCRIPT` | main path for page scripts | ✅ | requires Chrome 120+ and the "Allow user scripts" toggle (ON for unpacked); works on strict-CSP sites; toggle-off cached, no retries |
| `file23.html` sandbox iframe (eval allowed) | background scripts (`bkgrnd`) | ⚠️ **partial (measured 2026-12-31)** | hosted in the offscreen document → `eval` works without the settings page, and `typeof ACtl === "function"` with every documented name present — but **every `ACtl.*` call from a background script never settles** (measured: `getTabIds`, `getTabInfo`, `sleep`, `var`, `runInPageCtx` all time out; harness code in the same world runs and answers). Root cause read from the shipped bytes: the request arrives (`{cmd:"sandboxMessage", data:{type:"userAPI",…}}` → `__acDispatchSandboxMessage`) and file48's listener is the registered one, but the worker invokes it with a fake event whose reply channel is a no-op (`sw_prelude.js:405`: `source: { postMessage: () => {} }`), so the computed `{result, pongId}` is discarded and the caller hangs. **PORT GAP:** MV2 fed the same handler a real event source, so MV2 answers and MV3 does not. Tracked in `Docs/TODO-background-actl-hang.md`; `Docs/MV2-MV3-coverage.md` must be restated with the fix |
| `scripting.executeScript` + MAIN-world eval wrapper (`__acInjectCode` → `runEval`) | fallback inside the MAIN-world injection helper when the `userScripts` call reports the toggle off | ⚠️ | Reachable only from paths the SW itself starts (`chrome.tabs.executeScript` shim with `code`, MAIN-world injection requests) — with the toggle off the page-side API has nothing to fall back **to**, because the `USER_SCRIPT` world that requests those injections does not exist, and `execUserFunc` (the Run Script path) has no fallback at all: it reports the error. `matchAboutBlank` is NOT a valid target. CORRECTED 2026-12-31: "only on pages without strict CSP" was the `<script>`-element era; this wrapper is an API-injected `func` + `(0, eval)`, so page CSP is not expected to block it — **not measured with the toggle off** |
| `userScripts.execute`, world `MAIN` | `runInPageCtx` | ✅ | CSP-safe (TamperMonkey-style; API-injected code bypasses the page's inline-CSP check) |

### 3.2 ACtl API — full compatibility table

| Method | Purpose | MV3 | Notes |
|---|---|---|---|
| `sleep(ms)` | pause | ✅ | |
| `var(name[, value])` / `pubVar` | user variables (get/set/delete, publish) | ✅ | |
| `getScript(name)` | return script source | ✅ | |
| `include(path[, type][, again])` | inject css/js into the page | ✅ | |
| `import(path)` | load an ES module | ✅ | rounds 12–13: world CSP (`blob:`/`data:`) + module transport marker |
| `getFile(path[, format])` | load file: text/json/xmlDoc/htmlDoc/html/css/module | ✅ | |
| `saveFile(path, data[, opts])` | write file (native type 220) | ✅ | |
| `saveURL(url, path)` | download URL (native write) | ✅ | NOT affected by the GUI saveUrl gap (§7-2) |
| `getTabIds(spec[, includeHidden])` | resolve tab specifier → ids | ✅ | |
| `getTabInfo(spec)` | map tabId → info | ✅ | |
| `runInTab(spec, func[, args])` | run code in tab(s) | ✅ | fixed rounds 5–7b (x.__cur chain + noWait): returns the real result (e.g. URL); requires file42 in the target tab (manifest content script since round 8, on-demand fallback otherwise) |
| `runInFrames(spec, filters, func[, args])` | run code in frames | ✅ | fixed 2026-08-10 (`sender.frameId` → `frameIds:[frameId]`): subframes run in their own frame; per-frame dedup keys + cold-start retry (live-verified 2026-12-29: `ACtl.runInFrames(...,depth:1)` draws its dialog in the CHILD frame with the child's own frameId — `Test/LIVE-BASELINE.md` §17). ⚠ `runInPageCtx` **inside** a runInFrames func is NOT fixed: the "fixed 2026-08-12" claim was corrected 2026-12-29 — it still runs in the TOP frame (measured; §7 row 5 + §17) |
| `runInPageCtx(func[, args] \| url[, again])` | run in the page MAIN world | ✅ | execution ✅ (incl. strict-CSP sites); return value **CLOSED 2026-12-31** — `runInPageCtx(func)` runs the function inside the injection and returns a tagged envelope as the completion value of `chrome.userScripts.execute`, so no post or listener the page can see is involved and a page hooking `window.postMessage` can neither break nor fake the call. History: round 16 (2026-08-06) single-injection proxy, VM 21:52 PASS 2; token round trip 2026-12-29 (superseded); closed 2026-12-31 (`9dd589f`) |
| `openURL(url(s)[, opts])` | open tabs / window (normal/popup/incognito, left/right of) | ✅ | |
| `closeTab(spec)` | close tabs | ✅ | |
| `setTabState(spec, states[, mode])` | activate/focus/select/pin/mute/minimize/maximize/restore/fullscreen/hide/topmost | ✅ | |
| `execAction(name\|RegExp[, spec])` | run a configured action / find by title | ✅ | |
| `favoriteTabs(listId[, oper][, spec])` | favorite tab lists | ✅ | |
| `runCommand(cmd[, dir][, show])` | run an external program | ✅ | native type 260 |
| `getClipboard([type][, returnType])` | read clipboard: text/html/files/image | ✅ | via native (285) |
| `setClipboard(data[, format])` | write clipboard: text/html/files/image | ✅ | via native (286); serialization via window-name bridge |
| `captureTab(spec[, returnType])` | screenshot tab(s) | ✅ | same behavior as MV2 (activated visible tab, `captureVisibleTab`) |
| `on(events[, spec], func)` | subscribe to events | ✅ | returns an event Promise; callbacks relayed across worlds (`acEvt`) |
| `off(events[, spec][, func])` | unsubscribe | ✅ | |
| `expand(expr[, spec][, mode])` | placeholder expansion | ✅ | |
| `switchState(name[, state])` | binary switch get/set | ✅ | |
| `getEnv(...)` | environment values / `eventData` | ✅ | |
| `natMsg(...)` | native message | 🔒 | no-op stub in MV2 as well — not a port loss |

### 3.3 Specifiers, events, formats (all ✅, identical to MV2)

- **Tab specifiers**: numeric ids, `#currentTab` / `#lastTab` / `#prevUsedTab` /
  `#leftmostTab` / `#rightmostTab` / `#selectedTabs` / `#mruTabs`, named tab
  selections (TSEs), arrays, `{not | intersect | sameWinAs | <field>:…}` filters.
- **Events (`on`/`off`)**: tabOpen, tabClose, tabActivate, tabUnload, tabLoadBegin,
  tabLoadEnd, tabAudioBegin, tabAudioEnd, tabUrlChange, winOpen, winClose,
  winFocus, winUnfocus, winMinimize, winUnminimize, tabFocus, tabUnfocus,
  tabDeactivate, clipboardChange.
- **File formats (`getFile`/`import`)**: text, json, xmlDoc, htmlDoc, html, css, module.
- **Return types (binary data)**: bin, binary, blob, base64, file, objectUrl,
  dataUri, image, canvas.

### 3.4 Verification

`../Test/SCRIPTING-API-TEST.js` (23 in-browser tests, run via RUN SCRIPT on a non-CSP
page) + `../Test/mh_test.js` (SW harness: bundle load, `_Yh` lexical binding,
XHR shim, userAPI dispatch). Known end-to-end-verified chains: "Download all
images" and "Take a shot" (captureTab → setClipboard → openURL → on →
setTabState → execAction → clpbrdPaste).

---

## 4. Area D — Settings UI (main.html)

| Feature | MV3 | Notes |
|---|---|---|
| All trigger/action editors | ✅ | file68/file72 byte-identical; the temporary "⚠ broken in Chrome 148+" marks on the five region options were REMOVED 2026-09-13 — the zones work with the patched engine |
| Script editor (CodeMirror + jshint) | ✅ | local `/res/codemirror/` instead of CDN (CSP/offline-safe) |
| Gesture test / combo editor | ✅ | type 40 raw capture + 760 stream |
| Toolbar button editor (up to 8, icons, title) | ✅ | icon pipeline (`_Fh`/`_zr`/`_Ve`/`_Pk`; NOT `_6t`) re-implemented in sw.js (OffscreenCanvas) + startup push fixed 2026-08-08 (`_Pk` in configLoaded + button-side `TBBtnInit` retry, mh_test B29). `_6t` is the gesture-display type 90 pipeline — §7-18 |
| Local sync (off/same browser/all browsers) | ✅ | storage.local copying |
| Remote sync (off/on/compressed) | ✅ | storage.sync |
| Import/Export settings (.acs/.dat), open settings file | ✅ | + import merge fix (file17: entities missing from the imported file are kept) |
| Optional-permission requests | ⚠️ | bookmarks/sessions/notifications/downloads ✅; `background` 🔒 (permission does not exist in MV3) |
| Uninstall native component / Emergency repair / context-menu switches | ✅ | Emergency repair = SW repair broadcast (§8) |
| Toasts / `_Cr` badge | ✅ | badge on the toolbar icon works in the SW (Emergency Repair Wait/OK/Error); the file71.html floating popups work from the SW since 2026-08-12 (`_Fo` → `scripting.executeScript` into the popup tab — §7-15: `_Kg`/`_Ht` REPAIR COMPLETE diagnostics, `_Lh`, `_Uk`); z[800] no-hook uses chrome.notifications by design (proven pattern); chrome.notifications also in use (saveUrl notif, protected-page hint). Remaining: z[800] classification → §7-4 (closed 2026-08-10) |
| Live config apply | ✅ | `storage.onChanged` → `_Gf` in SW — no restart |
| Donation button + panel, Help-tab “rate us” box | ➖ removed | **Deliberate deviation** (2026-09-13, user request): the upstream project is abandoned, so the port neither asks for money nor for Web Store ratings. Gone: `<contribBtn>` (file2.js `n()`, with its 60 s bounce animation), `<template id=contribPanel>` (PayPal / buymeacoffee), the `${#rateUs}` include + `<template id=rateUs>`, and the dead CSS in file46.css/file40.css. `ext-mv2/` keeps the originals as the reference — do not re-copy. mh_test **B54** |

## 5. Area E — Data & persistence

Config (`trigActList`, `customEntities`, `sections`), `switchStates`, local/remote
sync, settings-file write via native, managed `policySchema.json` — all ✅,
storage keys and formats identical to MV2. **2026-08-04 (round 18)**: storage
write-back safety — the `_Qj` patch must never fabricate missing keys (a
fabricated `customEntities={}` was written back by `_Mi` and wiped all saved
scripts; fixed + test A14 in mh_test.js).

## 6. Area F — Auxiliary extensions

Toolbar buttons (MV3 builds: `TOOLBAR-BUTTON-MV3`, `TOOLBAR-BUTTON-Pin-MV3`,
`TOOLBAR-BUTTON-Duplicate-MV3`, `TOOLBAR-Tools-MV3`, `BOOKMARKS-MV3`) — ✅:
`TBBtnInit` / `TBBtnClick` / `btnProps` over `onMessageExternal` work in MV3
without `externally_connectable` (per Chrome docs: without the key, all
extensions can connect). Deviation: clicking the **main extension's** toolbar
icon also opens the settings page (two `onClicked` listeners) → §7-7 (fixed 2026-08-08).

---

## 7. Port gaps — broken / degraded

| # | Feature | Status | Notes |
|---|---|---|---|
| 1 | Play audio (GUI action) — hangs the action chain | ✅ | **fixed 2026-08-09** — the bundle's `_7r` lazy-loads file53.js via `_9w` (document.head.appendChild — a NO-OP in the SW): the onload never fired → the generator hung → the action chain + queue `_2y` stalled. And file53 needs AudioContext/speechSynthesis — not in a worker. ⚠ `_Du` is DEEP-FROZEN (file62_mv3.js ends with `_Oo(_Du);` — same as MV2 file62.js): `_Du.action.playAudio.value = …` THROWS, so the runner is intercepted at the LOOKUP — file37 `_rf` reads every action via `_w(name, params)` (writable bundle global, same mechanism as the `_Uu` patch); sw.js wraps `_w` for `"playAudio"` with a runner that completes the action immediately (MV2 semantics) and plays in the **offscreen document** — the REAL file53.js engine is loaded there (lazy: file67.js + polyfills + file53.js) with Web Audio + speechSynthesis; offscreen reasons now include `AUDIO_PLAYBACK` (116+, DOM_SCRAPING fallback). Voice-text templates (`<title>`, clipboard, ...) are pre-expanded IN THE SW (the `_Tt/_up/_ai/_qd/_Yp` machinery lives in the bundle); the offscreen gets the final plain text + usesTabs:false. Native calls from the offscreen (type 255 file reads via the bundle `_If` — chunked reassembly is bundle-internal; type 294 system sounds raw) bridge via `{cmd:"acPlayNative"}`. Polyfill gotchas: `_we` is a `const` (lexical — NOT `window._we`); `_ai` must return a callback RUNNER (yield machinery); `_If` failure resolves `{content:""}` (a falsy d would throw inside the sound queue and stall it). mh_test A5/A5b (incl. runtime probe); sims: `Test/_ac_audio_smoke.js`, `Test/_ac_voice_sim.js`. NO bundle rebuild (sw.js + offscreen.js outside the bundle) |
| 2 | Save URL, methods `notif`/`copy` (method `dwnlApi` works) | ✅ | **fixed 2026-08-09** — MV2 spoofed the Referer header via blocking webRequest (onBeforeSendHeaders + `"blocking"`), unavailable in MV3 (no webRequest/webRequestBlocking permissions) → the listener line THREW in the SW → file49 `H()` returned `{}` → EVERY notif/copy save failed with httpError. FIX: `H()` now installs a **declarativeNetRequest SESSION rule** (`modifyHeaders` → `set` Referer = `_1u(u)||_xu(u)`) before the fetch and removes it in `finally` — DNR rules DO apply to `fetch()` made in the extension's own service worker (Chrome docs, "Interactions with service workers"). Requires `declarativeNetRequestWithHostAccess` permission in the manifest (no new install warning — `<all_urls>` host perms already present). If DNR is unavailable/rejected the fetch proceeds WITHOUT the referer (plain download) instead of `{}` — still an improvement. file49.js IN the bundle → rebuilt (240719, arrow OK). mh_test A6 (source checks + manifest permission + removeRuleIds cleanup). VM-verified 2026-08-09 (user) |
| 3 | Native component auto-update (version mismatch → bundled exe write) | ✅ | engine auto-install ported 2026-08-03: `sw.js doHandshake` answers file check `2` by unpacking `file76.dat` (since 2026-10-10 the payload IS the patched v19 build) and writing the engine via type 250; **clean rewrite 2026-08-04**: removed the `del /Q /F AutoCtrl_*.exe` (native acks type 260 when cmd.exe STARTS, ~7ms — the async del deleted the fresh engine: "flashed and vanished"); flow is now poll → unpack → poll on the SAME port (MV2 D(true) style) → one clean reconnect → give up with guidance. No del/nuke/reload/infinite loop; verified end-to-end ~8s. **NATIVE BUNDLE SYNC (2026-10-10)**: after each handshake the SW also compares the DEPLOYED engine/helper with the payloads (type 255 read) and replaces an outdated/foreign engine (taskkill + write + reconnect) or helper (write + `reg add` for all vendor branches); a failed deploy raises a file71 popup + notification. **Uninstall is done by the extension itself (2026-10-10)**: one cmd chain deletes all 16 host keys, stops every helper/engine/Zero (all browsers) and removes the whole `%LOCALAPPDATA%\AutoControl` folder — the original installer is no longer used (it removed only the Chrome key and failed on locked files; live test procedure in `Docs/GOTCHAS.md`). Protocol: `Docs/BUILD-NATIVE.md` §D; mh_test B61/B62. Zero-proxy chain stays: manifest MUST point at `AutoControlZero.exe` (proxy/launcher, spawns the engine with arg 152) — no-Zero is impossible (engine crashes standalone). |
| 4 | z[800] error classification: no-hook-notice dialog, invalidExtId, APDL→`_r`, segFault→`_uf` | ✅ | **fixed 2026-08-10** — full MV2 `E()` port into mv3_native_shim.js z[800]: no-hook-notice → `_uf` counter + a **chrome.notifications notice with buttons** after 5 notices in 15s (unless disabled via noHookConflictMsg; localStorage is in-memory in the SW → the notice can re-arm after an SW restart — rare path, acceptable). ⚠ UPDATED 2026-08-12: the MV2 `_Lh` file71.html popup NOW works from the SW (`_Fo` → `scripting.executeScript` — §7-15); z[800] keeps chrome.notifications by design (proven pattern, buttons + no DOM needed). `_Zw` (monitor map) is populated at startup via `_Sf` (VM 22:13 fix). invalidExtId → `_2u()` install-age gate; APDL → sets `_r` (idle type-790 ping stops); NH-error 0xC0000005 → `_uf("segFault")`; everything else → `_Ot` (telemetry — sender removed 2026-10-11). Bundles rebuilt (248016 → 248785 → 250736, arrow OK). mh_test A2b: source checks + runtime smoke (78 pass / 0 gaps / 0 FAIL; the smoke surfaced a HARNESS bug — storage.local.get stub returned a node-realm `{}` without file67's Object.prototype.sc → _Mi flush crashed; the stub now returns an in-realm object) |
| 5 | `ACtl.runInFrames` — subframes silently skipped | ✅ the headline, ⚠ **OPEN sub-item** (2026-12-29) | **fixed 2026-08-10** — root cause: a subframe's file42 → FN (eval forbidden in isolated worlds, Chrome 133+) → SW `execUserFunc` → `userScripts.execute({frameIds:[0]})` → the funcCode ran N times but ALWAYS in the TOP frame. Fix (sw.js only, no bundle rebuild): `sender.frameId` → `frameIds:[frameId]` — subframe calls execute in their own frame; plain script runs (frame 0) unchanged. mh_test B37. **2026-08-12 (follow-up)**: `runInPageCtx` INSIDE a runInFrames func also ran in frame 0 — sw.js `execMainWorld` now passes `sender.frameId` (`injectDetails = {frameIds:[frameId]}`) and `__acInjectCode` (prelude) supports `details.frameIds` (frameIds and allFrames are mutually exclusive in the target). The return path was already frame-correct (file42 posts `acMainWorldRes` to its own window). Bundle rebuilt (258113 → 258498, arrow OK). **⚠ CORRECTED 2026-12-29 — the 2026-08-12 follow-up does NOT fix what it claims.** Measured with `Test/cdp_frameid_probe.js` + `Test/ac_probe_build.js` on Chrome Dev 162.0.8222.0 (logs `%TEMP%\opencode\probe_head_child1.log`, `probe_pre_child1.log`; record `Test/LIVE-BASELINE.md` §17): a subframe's `ACtl.runInPageCtx` is an ACtl **API** message (`{__acUs:"api", props:["runInPageCtx",…]}`) and `__acHandleUserApi` (sw.js) builds its request from `type/scriptId/props/args/targetTabs/trigInstId` **only — no frame identity at all**, so the bundle asks for the *tab* and the MAIN-world request is issued by the frame-0 dispatcher. Chrome DOES report the subframe (`sender.frameId=16` on the request, `documentId` + child URL verbatim in the log); the product then produces `mainWorld-in … frameId=0` → `chrome.userScripts.execute` target `{tabId, allFrames:false}` → `[AC-MV3-EXEC-MAIN] res=object frame=0`, and the dialog the code draws carries the **TOP** document (`tag=top`, top MAIN sentinel) on the **top** frameId. `{frameIds:[n]}` was never produced by a single live call in either build. Same measurement at `09c7e93` (before the 2026-12-28/29 hardening rounds `bd2d4fe`) is identical and the three functions that own the decision (`__acHandleUserApi`, `__acHandleUserMainWorld`, `__acInjectCode`) are byte-identical there → **PRE-EXISTING, not a regression**; the `frameIds` support is real code that nothing in the ACtl path can reach. B46 was a source-text grep pin + a runtime block that only logged: with the mechanism regression `frameId := 0` applied to a copy it stayed **[PASS]** (proof recorded in §17). B46 REWRITTEN 2026-12-29 as a behavioural pin that extracts the shipped `__acHandleUserApi` / `__acHandleUserMainWorld` / `__acInjectCode` and asserts the `chrome.userScripts.execute` target (`{tabId, frameIds:[7]}` for a child sender, `{tabId, allFrames:false}` for the top one) plus a pin of the measured frame-blind API channel; teeth proven by `Test/ac_pin_mutation_test.js` cases `b46-mainworld-ignores-sender-frame` and `b46-api-channel-carries-frame`. Fixing the gap itself (pass the frame through the ACtl API channel and aim the injection at it) is still OPEN — see §17 "what would close it" |
| 6 | `ACtl.runInPageCtx(func)` — return value (FUNC branch) | ✅ | **CLOSED 2026-12-31 (`9dd589f`)** — the FUNC branch runs the user function **inside the injection** and returns a tagged envelope (`{ok:1,v}` / `{ok:0,error}`) as the completion value of `chrome.userScripts.execute` (which does await a thenable, measured `Test/LIVE-BASELINE.md` §7); values cross via `__acEncVal`/`__acDecVal`. No page post, no page listener, so a page hooking `window.postMessage` can neither break the call nor fake the result; `undefined` still resolves `undefined` (tagged), a throw surfaces as `runInPageCtx: <message>`, and `null` keeps meaning "no answer" alone. `funcExecLstnr` kept but no-oped in sw.js; the `var m=` proxy / `__acMsgNonce` / `__acPendingVar` chain is now **unreachable legacy shape** (marked in sw.js: a `{code:"var …"}` caller plus the page-postable invoke would have to come back together to revive it). HISTORY: 2026-08-06 round 16 replaced the MV2-impossible `var m=<fn>` injection with a single-injection `/*AC-MV3-PROXY*/` answering `{response,funcName}` (VM 21:52 `PASS 2` +14ms, 23/23 after reinstall); 2026-12-29 added a per-call token authenticating the ANSWER only (page could still trigger the call); 2026-12-31 removed the round trip. Pins: mh_test B13 (proxy text), **B69** (behavioural `vm` run over the shipped bytes), teeth via `Test/ac_pin_mutation_test.js` |
| 7 | Toolbar icon click always opens the settings page too | ✅ | **fixed 2026-08-08** — sw.js onClicked listener REMOVED; the bundle file62_mv3.js is the single handler (trigger if `brwrAction.trigActId` assigned — legacy key, not reachable via the current UI — else `_sh()` → settings = MV2 semantics). mh_test B25. **VM-VERIFIED**: `trigActId=5` (Next tab) → icon click switches tab, settings do NOT open |
| 8 | file:// URL conditions — SW hardcodes `isAllowedFileSchemeAccess=false` | ✅ | **fixed 2026-08-10** — the prelude passes the REAL `chrome.extension.isAllowedFileSchemeAccess` through (it EXISTS in the MV3 SW; the old shim hardcoded false) → `_id`/`_es`/`_As` (file13) + `Q()` (file77) now exclude file:// tabs from runInTab/runInFrames targets ONLY when the "Allow access to file URLs" toggle is OFF (MV2 parity); toggle ON → file:// targetable. sw.js "fileAcc"/"incogAcc" get real values too. ⚠ The gate is read once per SW load — reload the extension after toggling (MV2 parity). Bundle rebuilt (245807, arrow OK). mh_test A4: GAP → PASS |
| 9 | Toolbar button icons (`_6t` empty set) | ✅ | fixed 2026-08-08: icon generation re-implemented in sw.js (OffscreenCanvas, `swGenGestureIcons`); startup delivery: `_Pk()` on every config-chain completion (configLoaded) + all 5 MV3 buttons retry `TBBtnInit` (2s × 30). mh_test B29, user-confirmed |
| 10 | Page toasts invisible when the settings page is closed | ✅ | **closed 2026-08-09 as obsolete, CORRECTED 2026-08-10, UPDATED 2026-08-12** — `_Cr` is the BADGE (works in the SW); the file71.html popup mechanism (`_Lh`/`_Uk`/`_Kg`/REPAIR COMPLETE) now WORKS from the SW since 2026-08-12 (`_Fo` → `scripting.executeScript` into the popup tab, result via `acPopupResult` message — §7-15); `_nt("showNotif")` is a localStorage flag bridge, not a toast; chrome.notifications in use (saveUrl §7-2, protected pages, z[800] no-hook notice §7-4). Real remainder = z[800] classification → §7-4 (closed) |
| 11 | forfiles cleanup of old `.tabs`/`.sess` files | ✅ | ported 2026-08-05: `__acForfilesCleanup` in sw.js (`forfiles /m *.tabs|*.sess /d -10 /c "cmd /c del /F /Q @path"`, once per SW session, `noStupEvt` skip). Engine cmd CWD verified == data dir via type-260 getStdout listing (`432423.sess` test found) |
| 12 | Hover regions on Chrome 148+ | ✅ | **SOLVED 2026-09-03, COMPLETE 2026-09-12 — ALL 12 action-editor areas VERIFIED by the user on a live browser** (Browser window · Web page · Title area · Browser tab · Tab's close button · Tab's speaker icon · New tab button · Toolbar · Omnibox · Bookmark button · Browser menu button · Any menu item; each tested with a physical wheel, evidence in the SW log `zones=[…] ∩ […] → executing`, negative controls silent — `Docs/TODO-mouseover-zones.md`; ⚠ the 8 INDIVIDUAL menu-item kinds (41-51) are implemented but not verified per kind — LOW PRIORITY, `Docs/TODO-menu-items.md`) — root cause (2026-08-31): MSAA tree activation (honey pot + accName — the engine never queries accName) + the engine's hover cache never refreshes over the tab strip + fresh MSAA from the LL-hook DEADLOCKS (RE doc §12). FIX: (1) patched engine **v19** (`1A10EDD191B80A806DF66558B2B1E78BE8D6AD81E93EEAC772D13F222E212C3E`, `AutoControl_native/patches/patch_zones_v19.js`, SUPERSEDES v18 — **2026-09-12 later that day**): v18 (every region below 60 matches) turned out to also break INPUT CONSUMPTION — the matcher's return value IS the "consume the input" decision, so a wheel trigger with any mouse-over condition ate the wheel everywhere and pages stopped scrolling. v19 moves the decision into a **zone table** the helper writes into the engine's memory (`alive` flag + 64 slots, one per region): the cave trampoline at `FUN_004156f0` reads `table[region]` and matches only when the helper reports the cursor over that region; regions ≥ 40 keep the engine's own logic and a missing helper (alive=0) falls back to the v18 behaviour. VERIFIED LIVE with real OS input: page wheel scrolls (scrollY 800→1100→2100, zero false 750s) with the zone-12 trigger enabled, wheel over the tab strip fires it (`zones=[12,4,1] ∩ [12] → executing`). ⚠ **CORRECTION (2026-09-12, user-verified): regions ≥ 21 and the menu items DO work** — omnibox (`[21,20,4,1] ∩ [21]`), bookmark star (`[33,20,4,1] ∩ [33]`), browser-menu button (`[30,20,4,1] ∩ [30]`) and "Any menu item" (region 40, the engine's own verdict — fired over the OPEN menu only, silent over the page/tab strip/beside it). The earlier "unsupported" note was measured while the engine's MOUSE hook was dead after a forced restart (a dead mouse hook looks exactly like "this zone is not detected" — always re-run a known-good control first); (2) external zone helper `ac_zone_helper.exe` (native host `com.autocontrol.zonehelper`, source `Test/ac_zone_helper.cs`, no hooks) classifies the cursor region via MSAA from a normal process; (3) sw.js `__acDispatchTrigger750` gate dispatches mouseOver-gated triggers ONLY when the trigger's regions intersect the helper's SET. (2) external zone helper `ac_zone_helper.exe` (native host `com.autocontrol.zonehelper`, source `Test/ac_zone_helper.cs`, no hooks) classifies the cursor region via MSAA from a normal process; (3) sw.js `__acDispatchTrigger750` gate dispatches mouseOver-gated triggers ONLY when the trigger's regions intersect the helper's SET. Supported 2026-09-12: **1** window · **3** page (role 15) · **4** title area · **12** tab (role 37 / strip gap 60) · **15** close (43 under a PAGETAB, right half) · **16** new-tab "+" (43 under the PAGETABLIST) · **17** speaker (43 under a PAGETAB, left half) · **20** toolbar (role 22 in the ancestry) · **21** omnibox (42, or the lock 57 under the GROUPING) · **30** menu button (square button hugging the window's right edge — the kebab is exposed in the a11y tree as role 57 "Chrome"; the earlier "missing" report was made on an outdated Chrome 150 and could not be re-checked then) · **33** bookmark star (43 inside the GROUPING in the toolbar). NOT implemented in the helper: menu items 40-51 (the native tracks the hovered item — type 185 — so the SW-side path is the cheaper one) — since 2026-09-12 the gate PASSES such triggers through to the engine's own verdict (`__AC_ZONE_KNOWN` filter; before that every menu-item trigger was silently skipped). Also 2026-09-12: all 750s of one input burst shared ONE helper answer (the old 120 ms cache, removed 2026-10-25) — Chrome can scroll the tab strip between them, so the burst used to see different regions for one physical wheel ("wheel over the close button does nothing"). Verified live with real OS wheel through the native hook: `trig 41: zones=[12,1] ∩ [12] → executing` (tab, control), `trig 92: zones=[15,1] ∩ [15] → executing` (close button ✅), `trig 96: zones=[16,1] ∩ [16] → executing` ("+" ✅), `trig 95: zones=[30,20,1] ∩ [30] → executing` (update pill = menu button ✅), `zones=[3,1] ∉ … → skipped` (page); per-point helper answers for all supported regions in the TODO §2d. ⚠ A browser RESTART makes the extension import `settings.dat` into storage (MV2 startup behaviour) — live test triggers are replaced by the file's content. ⚠ Deployment: the helper exe lives in `%LOCALAPPDATA%\AutoControl\` (reload the extension after rebuilding it); if Chrome loads this extension from a COPY of the repo folder, `sw.js` must be updated in that copy too (a stale copy silently runs the old gate). 2026-10-25: fixed the stale-table false positive on a fast tab→page move and the missed notch when moving along the tab strip (helper watcher + zone-aware invalidation; SW burst share 15 ms) |
| 13 | `ACtl.runInTab(func)` — returns `[null]` (result lost in relay) | ✅ | fixed 2026-08-05: nested execUserFunc carried the PARENT `trigInstId` without a `~`-suffix → SW dedup key collided with the in-flight parent → BLOCK → `[null]`; `_A` (file48) appends `~`+random to trigInstId IN the message (n() retry keeps the same key → still deduped; the nested call gets a unique key). Bundle rebuilt 233106 |
| 14 | **round-18 storage wipe (FIXED)** — `_Qj` patch used to fabricate `customEntities={}`; `_Mi` wrote it back → ALL scripts/triggers/gestures deleted from storage after `ACtl.var`/`pubVar` | ✅ | fixed 2026-08-04: patch only fills `binSwtch` inside existing `customEntities`; test A14 |
| 15 | file71 popups from the SW (`_Lh`/`_Uk`/`_Kg`/`_Ht`) + post-repair diagnostics (stuck keys / foreign profile) | ✅ | **fixed 2026-08-12** — two independent blockers: (1) MV2 `_Fo` (file70, IN bundle) filled the popup via `chrome.extension.getViews({windowId})` — ABSENT in the MV3 SW (prelude stub `[]`) → TypeError → empty window. FIX (rev 2): `mv3_native_shim.js` overwrites `window._Fo` with `__acMv3Popup` — `windows.create` with a `?runId=N` URL + **content-bridge**: the popup page (`file71.html` + new `file71_bridge.js`, an extension page with full `chrome.runtime` access) requests its content via `chrome.runtime.sendMessage({type:"acPopupContent"})` → sw.js → `__acPopupGetContent` (shim), renders it, auto-sizes the window, and reports the button result via `{type:"acPopupResult"}` → sw.js → `__acResolvePopup` (MV2's getViews+onunload equivalent). ⚠ Rev 1 used `scripting.executeScript` into the popup tab — Chrome REFUSES injection into chrome-extension:// pages ("Extension manifest must request permission to access this host", user VM 2026-08-12 → the window flashed EMPTY). Do NOT go back to executeScript. `onloaded` key-name conversion (`<key>N</key>` → `_Je`) is pre-computed IN the SW. Revives ALL four popups. (2) repair diagnostics DIED with the SW: `showNotif`/`diagnostics` live in the in-memory localStorage shim → `chrome.runtime.reload()` (repair) wiped them → the fresh SW's file34 `_nt("showNotif")` branch never ran. FIX: `__acEmergencyRestartNative` reads the one-shot flags via `_j` BEFORE the reload and persists `__acRepairDiag` to `chrome.storage.local`; the fresh SW (proceedAfterFileCheck) shows `_Kg` (stuck keys + wildcard/Ignore-synthetic-input advice) or `_Ht` (foreign-profile window + report advice) — MV2 semantics. NOTE (user, 2026-08-12): the stuck-keys list is REAL — the user triggered the repair while holding buttons and they were listed. ALSO fixed: the "Emergency repair" context-menu item VANISHED after every config-chain — the `contextMenus.removeAll` patch recreated it via the PATCHED create(), which returns 0 for reloadExtn while `__acCtxMenuOwned` → the recreation was silently dropped; it now uses the ORIGINAL create. Bundle rebuilt (252720 → 258454 → 257053, arrow OK). mh_test B40/B41 (runtime flow) + B42 (persistence). z[800] no-hook keeps chrome.notifications by design (proven) |

| 16 | Site bridge (Import/View/redirSttgs on the site pages) — hostname gate `_mo` only | ✅ | **fixed 2026-08-29** — the `webSettgs` bridge is injected only when the tab hostname matches `_mo` (`www.autocontrol.app`); the site mirror lives on `https://alex-302.github.io/AutoControl_mv3/...` → no interception (and the original domain is dead/bought out). FIX (fork): the gate accepts `_9n="alex-302.github.io"` (file10) via `hostname.in(_mo,_9n)` (file62_mv3); the bridge script is injected with `chrome.scripting.executeScript` + `world:"ISOLATED"` — the port's `_wj`→`__acInjectCode` path runs MAIN-world (userScripts), where `chrome.runtime` is absent and `sendMessage` would throw; ISOLATED restores MV2 semantics (tabs.executeScript). ⚠ FOLLOW-UP (2026-08-29, user test: still dead on an already-open tab): (a) at `document_start` `document.head` can be NULL → `_Zr` now uses `(document.head || document.documentElement)` + try/catch (listener registers first); (b) MV2 re-injected the bridge into ALREADY-OPEN tabs after the config load (`_zg({url:"*://www.autocontrol.app/*"})(c=>c.forEach(d=>_Zr(d.id)))` in file62.js) — the MV3 port lost that block → a tab opened before the SW start (or before an extension reload) never fires onUpdated "complete" again. sw.js `__acReinjectSiteBridge()` (SW start, after importScripts) queries both hosts and `_Zr`-injects each matching tab (github.io filtered to `/AutoControl_mv3/`). ⚠ FOLLOW-UP 2 (2026-08-29, user test: View opens a new tab — correct MV2 semantics — but Import does nothing): file48 `m()` handles `{imprtSttgs:<url>}` via `window._ja(url)`; `_ja`/`_kp`/`_uw`/`_lj` live in file78.js (settings-page UI, NOT bundled) → `window._ja` undefined in the SW → TypeError in the onMessage listener, silent failure. The bundle contains the UI-free pipeline (`_9i` load, `_K` dedupe/renumber, `_4p` merge-add, `_bd` save, `_ku` rebuild → native type 60, `_1p`/`_mg` fetch shim) — sw.js now defines `window._ja` with it (download → JSON.parse → `_Qj({}.add(_2d,data))` → `_K(l,merged,true,true)` → `_4p(l,merged,false)` → `_bd` → `_ku`). No toast in the SW (page-side `_lj` not ported) — import applies silently; settings appear after rebuild. ⚠ FOLLOW-UP 3 (2026-08-29): even with `window._ja` defined, Import still died — file48 `m()` routed `{imprtSttgs}` through `l=_Es(-700,a=>_0j()(c=>_Xp(c)._ja(a)))`; `_0s()` resolves the SETTINGS-PAGE window via `chrome.extension.getViews({tabId})[0]` — EMPTY in the MV3 SW → TypeError before `_ja` is called (silent). `m()` now calls `(window._ja||l)(a.imprtSttgs)` directly (bundle rebuilt 258648 → 258662). ⚠ FOLLOW-UP 4 (2026-08-29, user SW log): `scripting.executeScript` REJECTS `runAt` (only `tabs.executeScript`/`contentScripts.register` accept it) — the bridge injection threw `Unexpected property: 'runAt'` SYNCHRONOUSLY (the `.catch` never fired) → `ACtlExt` never appeared → Import/View silently fell back to the page (download/alert). `_Zr` now uses `injectImmediately:true` (Chrome 102+, the ScriptInjection equivalent of run_at document_start; bundle 258662, arrow OK). SW side (file48 `m()`): `imprtSttgs:<url>` → settings import, `viewSttgs:<url>` → open `main.html?file=…` (new tab → in-tab "Settings File Editor" dialog — MV2 semantics), `redirSttgs:<url>` → update current tab. Bundle rebuilt (258591 → 258648 → 258662, arrow OK). mh_test B47. **⚠ GATED 2026-12-31 by `advOpts.noJsApi`** ("Disable page scripting (JS API)", §9): `_Zr` is the only injector of this bridge and it calls the scripting API directly, so the gate lives at the top of `_Zr` itself (both triggers — `tabs.onUpdated` "complete" and sw.js `__acReinjectSiteBridge()` — run through it) and reads `self.__acNoJsApi` at call time; while the very first `advOpts` read has not resolved the call waits (6 × 250 ms) instead of injecting blind. `mh_test` B76 |

| 17 | Clipboard action `copyLinks` ("Copy selected URLs") - silent failure in MV3 | ✅ | **fixed 2026-10-09** (found live 2026-10-06): root cause confirmed - `_E` (file95) read the selection-as-HTML via `_Uu` (file67), whose `a instanceof DocumentFragment` guard throws in the SW (no DOM global) BEFORE its `document.createElement`; the action died with a telemetry `event=error` (repro: Canary 156, physical hotkey, `data:` + example.org). FIX: DOM-free `_hB` extraction over the HTML string (same selectors/order/priority href>src>`<source>`>background), bundle rebuilt (259912 → 260633, arrow OK), mh_test B60. Also kept (MV2 parity): no focused CF_HTML (`{}`) → the action writes an EMPTY clipboard with OK. `extractURLs` re-verified live (page text / textarea / omnibox cases); native 490 documented in `Docs/NATIVE_PROTOCOL.md`; details in `Docs/GOTCHAS.md` (Actions (misc)) |
| 18 | Gesture display (on-screen direction HUD) never shown | ✅ | **fixed 2026-10-15** — the SW `_6t` gate was `!b.enabled`, so a setting that has never been saved (the settings UI shows such a checkbox as TICKED — file30 `_ga`: `null == a.enabled ? true`) sent type 90 with `icons: []` and the native had nothing to draw the HUD with; MV2/file3 clears the icons only on `0 == b.enabled`. FIX: the MV2 gate, `enabled` always sent explicitly, type 90 re-pushed after the config chain (icon generation is async and raced the native port) and on `mouseGest` storage changes (the settings page cannot generate the icons itself in MV3 — its `_6t` needs the `gestureDirs` @font-face that MV2 kept on the background page; added to file46.css). Reproduced live (Canary 156, real profile): with `mouseGest` deleted the engine received `icons: 0` before the fix and 10 icons after; a storage change re-pushed without an extension restart. mh_test A7c + B64 |
| 19 | `ACtl` from a **background** script: every call hangs (port gap, **OPEN**) | ⚠ **open** | Measured 2026-12-31 with `node Test/ac_api_conformance.js` (Chrome Dev 162.0.8222.0): in the `file23.html` sandbox world `typeof ACtl === "function"`, every documented name is a function, `ACtl.TAB_ID === 0` — and `getTabIds`/`getTabInfo`/`sleep`/`var`/`runInPageCtx` never settle. The request arrives (`{cmd:"sandboxMessage", data:{type:"userAPI", pingId:40, pongId:null, prop0:"getTabIds", scriptId:…}}` → `__acDispatchSandboxMessage`) and file48's `m()` — the handler that owns the `userAPI → _Yh` branch — IS the registered listener; what is dead is the **answer**: `__acDispatchSandboxMessage` invokes it with a fake event whose reply channel is a no-op (`sw_prelude.js:405`, `source: { postMessage: () => {} }`), so `{result, pongId}` is computed and discarded. Forwarding it really does fix the call (measured: `answers 1`, `{"pongId":40,"hasResult":true}`, `call resolved with a real value: "yes"`). PORT GAP, settled from code: MV2's `file48.js` wires the window listener into the same `m()` and MV2 fed it a real `a.source`. Pin: suite case `worlds.background.apiCallIsAnswered` (`[GAP ]` with the reason while it stands, RED if a value ever arrives unanswered). Root cause, remaining measurements, acceptance: `Docs/TODO-background-actl-hang.md` |
| 20 | `ACtl.setClipboard({html})` fails (port gap, **OPEN**) | ⚠ **open** | Measured 2026-12-31 (conformance suite, case `screenshot.clipboard.htmlVariant`): `ACtl.setClipboard: DOMParser is not defined.`, and the read side refuses it (`ACtl.getClipboard: 'html' is not a valid format.`). The bytes are byte-identical to MV2 (`f.text=(new DOMParser).parseFromString(c,"text/html").body.innerText`, `file77.js`) — MV2 ran that code in the background PAGE (a document with DOM APIs), MV3 runs it in the service worker, where `DOMParser` does not exist and nothing in `sw.js`/`sw_prelude.js`/`offscreen.js` shims it (grep: 0 hits). Two ways out: DOM-free tag stripping in the SW, or route the html branch to the offscreen document. Text and image variants measured OK |

## 8. Impossible in MV3 (by design)

These cannot exist in MV3 in any form. Each has an MV3-appropriate substitute
already in place — or the *feature* it served is planned via a different path
(then it is a §7 item; the constraint itself is not).

| Item | Why impossible in MV3 | Substitute in place / planned |
|---|---|---|
| Blocking `webRequest` (`webRequestBlocking`) | permission unavailable for non-policy MV3 extensions | `declarativeNetRequest` — **done for saveUrl (2026-08-09, §7-2)**: session-scoped `modifyHeaders` rule sets the Referer for the extension's own SW fetch (DNR applies to service-worker fetches); `chrome.downloads` for dwnlApi |
| `eval`/`new Function` in the SW or in content scripts | extension CSP + isolated-world CSP (no `unsafe-eval`) | `chrome.userScripts.execute` (done) |
| Persistent always-running background page with full DOM | MV3 SW lifecycle (SW can be suspended) | SW + alarms/self-waker keepalive + native port + offscreen doc (done) |
| `"background"` optional permission | does not exist in MV3 | SW keepalive (done); the UI request is silently skipped |
| `chrome.extension.getBackgroundPage()` / `getViews()` | removed in MV3 | SW-brain; page-side proxies (done); file71 popups now filled via `scripting.executeScript` into the popup tab instead of getViews (2026-08-12, §7-15) |
| `chrome.tabs.executeScript` / `insertCSS` / `browserAction` | removed in MV3 | `scripting` API + `action` (done) |
| `matchAboutBlank` in `scripting.executeScript` targets | invalid property in MV3 | `allFrames` (no about:blank matching) |
| Modal dialogs from the background context | no DOM/window in the SW | queue watchdog force-shift (done; MV2 "Stop waiting" dialog replaced) |
| Audio/speech APIs in the SW context | no media/DOM APIs in workers | offscreen document — **done for playAudio (2026-08-09, §7-1)**: the REAL file53.js engine + Web Audio + speechSynthesis live in the offscreen doc; the SW routes actions there |
| Old `chrome://favicon/` scheme without permission | requires the `favicon` permission | declared in the MV3 manifest (works) |
| Scripts on protected pages (`chrome://*`, Web Store, `chrome-extension://`, devtools, view-source) | Chrome blocks ALL injection there — content_scripts, `scripting.executeScript`, `userScripts.execute` (identical in MV2 — NOT a port regression; no bypass API exists) | **UX fix done 2026-08-09**: friendly hint instead of the silent FAIL — prelude `__acIsProtectedPage`/`__acProtectedMsg`/`__acNotifyProtected` (bundle top-level), `tabs.executeScript` shim pre-checks the tab URL (instant reject + `chrome.notifications` hint, guarded optional permission), sw.js `execUserFunc` fails fast on `sender.tab.url` + maps the raw rejection. mh_test B36 |

## 9. MV3-only additions (new capabilities)

- Live config rebuild on `storage.onChanged` — script/action edits apply without restart
- Action-queue watchdog (5 s), companion-trigger dedup (14/34), queue overflow cap
- Window-enumeration cache (1500 ms)
- Native message buffer + replay for late-connecting pages
- Offscreen-hosted sandbox → background Run Script works without the settings page
- RCM fixes v6/v7 (`Docs/archive/RIGHT-CLICK-ISSUE.md`)
- Local CodeMirror (offline/CSP-safe)
- `userScripts.configureWorld` — relaxed world CSP for `import` (blob:/data:)
- userAPI execution dedup (in-flight + completed LRU keys)
- **`advOpts.noJsApi` — "Disable page scripting (JS API)" (2026-12-31)**: one checkbox in
  Options → Advanced Options (stored in `chrome.storage.local advOpts`, absent = OFF) that stops
  the extension running ANY code in web pages. Every worker-side page-injection entry point asks
  the single decision point `__acJsApiGate()` first and answers `JS API disabled by option` with
  one `[AC-MV3] JS API disabled by option — refused <path>` line per refusal: `execUserFunc`
  (Run Script in a page), `execMainWorld` / the `USER_SCRIPT` `runInPageCtx` channel (MAIN-world
  injection), the worker side of the `chrome.tabs.executeScript` / `insertCSS` shim, and — since the
  same date — the prelude injection helpers themselves: `__acExecScriptFile`, `__acInjectCode` and the
  `chrome.tabs.insertCSS` shim of `sw_prelude.js` call `chrome.scripting` directly, so `sw.js`
  publishes the gate's three read-only accessors (`__acJsApiKnownOff` / `__acIsOwnExtensionTab` /
  `__acJsApiGate`) on the worker global BEFORE `importScripts("sw_core_bundle.js")` and a guard
  (`__acJsApiGuardInject`, `sw_prelude.js`) decides all three through that same gate (measured 2026-12-31:
  before this, with the option ON the hover-probe file still reached the page through this path — see the
  AS-IF-UNFIXED block below). The site bridge injector `_Zr` (file62_mv3) calls the scripting API
  directly and therefore reads the published flag `self.__acNoJsApi` itself. `file42.js` (the page-side
  bridge) reads the same value when it loads and installs nothing at all when it is on. What keeps working: hotkeys,
  mouse gestures, toolbar buttons, the native component and the settings page — they never enter
  a page. The switch never reloads a tab, so it is documented as applying to pages **after they
  are reloaded** (an already-injected page keeps the bridge it already has). Pins: `mh_test`
  B73 (file42 installs nothing) / B74 (every worker path refuses, defers, replays) / B75 (the
  popup exemption is keyed on the worker's own `tabs.get`) / B76 (the site bridge) / B77 (the
  checkbox renders and follows the stored value) / B78 (the help text and its reload rule) /
  B79 (the prelude helpers decide through the gate: refusal, own-origin exemption, known-off fast
  path and flag-unknown deferral are run in-process against the shipped bytes);
  teeth proven by in-place mutation of the shipped files with the tree restored byte-identical.
  User-facing wording: `README.md` §3.1/§3.2.

- **AS-IF-UNFIXED (measured 2026-12-31, `Test/ac_asifunfixed_build.js` + `Test/ac_asifunfixed_test.js`)** —
  the claim above was an argument until it was put against page-side bytes that never got their fix. The two
  tools build a scratch extension tree OUTSIDE the repo from git objects only (`git archive --format=tar` for
  the base, `git show <rev>:<path>` for any page file taken from another revision, never a working-tree
  checkout, so `git status --porcelain mv3-build` stays empty), graft the CURRENT option gate onto pre-fix
  page bytes by unique-anchor insertion (a missing or repeated anchor aborts the build; `node --check` gates
  the result), strip `manifest.key` so each set is its own extension with its own `chrome.storage.local`, and
  load each set as an unpacked extension in its own throwaway Chrome Dev instance (measured: Chrome Dev
  `162.0.8222.0`, Windows 10). Every reading is printed with the `contextId`/`origin` it was taken in, and the
  driver closes its browser with `Browser.close` and ends `AS-IF-UNFIXED: N pass, M fail`.
  **What the measurements say.** (a) The STATIC page file is covered: with the option ON, a pre-`09c7e93`
  `file42.js` carrying the same gate grafted onto its own bytes installs NOTHING in the extension isolated
  world (`window.FN`, `window.runInPageCtx`, `document.__acF42`/`__acF42T`/`__acF42I` all absent) and a
  page-posted `{type:"acUserApi"}` gets no `acUserApiRes` and does not move `document.__acF42T`; with the
  option OFF the same bytes reproduce the removed page-visible bridge — the reply arrives in MAIN and that
  post, and only that post, moves `document.__acF42T` (a junk post of the same shape left it still, which is
  what makes the move attributable). The shipped tree reports the opposite for those same shapes (`FN` /
  `runInPageCtx` present, no answer to a posted `acUserApi`), so the pre-fix shapes are vintage-only and not
  something the current build still does. (b) The WORKER is only PARTLY covered, and this is the new finding:
  the option-gated `{cmd:"execScript"}` case, driven by a real wire message from an extension page, answers
  `{"error":"JS API disabled by option"}` with its one `refused tabsExecuteScript` line and installs nothing —
  but the worker's OWN prelude shim does not ask at all: `__acExecScriptFile` (`mv3-build/sw_prelude.js:318`) and
  `__acInjectCode` (`mv3-build/sw_prelude.js:201`) call `chrome.scripting.executeScript` directly, so with the
  option ON `_wj` (`mv3-build/file70.js:20`, the call `_3e` makes at `file70.js:107`) still injects
  `file43.js` into the page — measured on the shipped tree AND on the as-if-unfixed one (`typeof
  window.__code_9843uhi3r8d383 === "boolean"` in the page's isolated world, and on the pre-fix bytes the
  page-visible `{elemsFromPoint,token}` answer arrived in the TOP frame MAIN world carrying the driver token and an
  entry only the child document can produce), with no refusal marker line because no refusal was asked.
  So "every worker-side page-injection entry point asks `__acJsApiGate()`" is true for the paths listed above
  and FALSE for the prelude shim; `mh_test` B74 pins the listed paths only, which is why a green harness did
  not see it. The shipped pattern for exactly this case already exists: the site-bridge injector `_Zr` reads the
  published `self.__acNoJsApi` itself (see the `_Zr` row of `Docs/DECODE.md`), because an injector that calls
  the scripting API directly has to decide for itself.
  **Unverified by these runs** (stated, not assumed): `_3e` end to end — it starts by asking the native engine
  for the cursor (type 330), so it needs a physical pointer over the tested window (the arms drive the gated
  injection step instead); the physical hover chain (`Test/LIVE-BASELINE.md` §14); the `acMainWorldRes` shape of the removed bridge
  (never answered in these runs, reported as INFO); the `insertCSS` branch of the same prelude shim.
  **FIXED the same day (2026-12-31), re-measured.** The (b) gap is closed: `sw.js` publishes the gate's three
  read-only accessors on the worker global before `importScripts("sw_core_bundle.js")`, and the new
  `__acJsApiGuardInject` (`sw_prelude.js`) makes `__acExecScriptFile`, `__acInjectCode` and the
  `chrome.tabs.insertCSS` shim decide through that SAME gate before any `chrome.scripting` call — the rules
  are the ones every other path follows (known-OFF fast path with one boolean call and no async work; queued
  while the first `advOpts` read is pending, the replay re-enters the guard so the flag is re-read at run
  time, never injected blind; own-origin exemption only through the worker's own `chrome.tabs.get` +
  `chrome.runtime.id`; exactly one marker line and exactly one caller answer per refusal). The FALSE above is
  therefore history. Re-measured with the same tools, same Chrome Dev `162.0.8222.0` / Windows 10, own
  throwaway Dev instances: the `arm-w` set built with the fixed bytes (`git stash create` snapshot as the
  builder's `--base`, `file43.js` still from before `b3c09ec`) reports **`AS-IF-UNFIXED: 20 pass, 0 fail`**
  (was 16 pass 2 fail) — with the option ON the page never receives `file43.js` and exactly one
  `[AC-MV3] JS API disabled by option — refused execScriptFile` line lands in the SW console, and the
  driver's info line now prints `consults the option gate=true` for BOTH helpers (was false); the
  `--vintage current` control tree built from the same fixed bytes reports **`AS-IF-UNFIXED: 19 pass,
  0 fail`** (was 18 pass 1 fail). The `insertCSS` shim is gated too (path `insertCSSFile`) — MEASURED
  in-process by `mh_test` B79 (shipped gate + shipped helpers run in 6 vm scenarios; teeth proven by 14
  in-process mutations of the shipped `sw.js`/`sw_prelude.js`, shipped bytes hash-identical afterwards); it
  stays live-unexercised because its only caller (the file77 `include` action) passes `{code}`, which that
  shim maps to an empty files list. `sw_prelude.js` is in the bundle list — `sw_core_bundle.js` rebuilt with
  it in the same change (`Test/cdp_bundle_sync.js` → `BUNDLE IN SYNC`).

## 10. MV3-only removals (privacy)

- **Telemetry removed entirely (2026-10-11)** — MV2 always POSTed anonymous
  usage data to `www.autocontrol.app/appEvent`; the port made it opt-in
  (2026-08-08) and then removed the sender completely (the domain no longer
  belongs to the original author). `_Ot` is a callback-only stub: nothing is
  sent under any setting, the Advanced Options checkbox is gone, and a
  `telemetry:true` flag in an imported settings file / managed policy is
  inert. `mh_test` B31 guards the removal.
- **The demo player no longer contacts the old domain (2026-10-11)** — its
  demonstration images load from the mirror `_Zl` (never archived → they 404,
  so the demos stay incomplete); `_Zo` was deleted from `file10.js`.

