# MV3 architecture & script execution (SW-brain)

> Moved from `AGENTS.md` (2026-10-04). Rules that gate changes stay in `AGENTS.md`.

## MV3 architecture (SW-brain)
> **IMPORTANT: the MV3 port MUST be used ONLY as an unpacked extension**
> (chrome://extensions → Developer mode → Load unpacked). It is a dev/
> work-in-progress build: it relies on dev-mode freedoms (userScripts in
> unpacked contexts, eval fallbacks) and has NOT been packaged for the Chrome
> Web Store.

- `sw.js` — main service worker (glue): native messaging, broadcasts, sandbox
  bridge, config refresh, keepalive, RMB fixes (v6 stripRightButtonBlocks, v7
  gesture Esc), `execUserFunc`/`userAPI` handlers, capture watchdog.
- `sw_prelude.js` — patched globals loaded BEFORE the bundle:
  `__acInjectCode` (userScripts → MAIN-world eval fallback),
  `chrome.tabs.executeScript` shim, `__acDispatchSandboxMessage`,
  protected-page helpers. **Never put `matchAboutBlank` in scripting
  executeScript targets** (invalid in MV3 — throws TypeError).
- `sw_core_bundle.js` — concatenation of core files (list in `Docs/BUNDLE-BUILD.md`),
  loaded via `importScripts` in sw.js. Contains the "brain" (trigger dispatch,
  `_if`, `_ek`, `_pg`, config chain `_lr`→`_Gf`→`_6s`).
- **SW is ALWAYS the leader**: window enum + config chain run only in the SW;
  the settings page is UI-only and must NOT run the config chain
  (`isLeader()` gate in `mv3_native_shim.js`).
- Page-side shims: `mv3_shim.js` (chrome.tabs shims, SW registration),
  `mv3_native_shim.js` (native stubs delegating to SW; `_Lk`/`_Vy` → SW).
- **Telemetry REMOVED (2026-10-11, user request)**: the MV2 analytics (`_Ot`
  ALWAYS POSTed to `www.autocontrol.app/appEvent`; the domain no longer belongs
  to the original author) is gone. `_Ot` stays ONLY as a callback-only stub —
  some call sites wait for it — nothing is sent, no payload is built, and a
  stored/imported `advOpts.telemetry:true` is inert. The 2026-08-08 default-OFF
  gate (`__acTel`) and the Advanced Options checkbox were removed with it.
- **Logging is OFF by default (MV2-like silence)** — publishing default.
  Options → Advanced Options → `logSw`/`logPage`/`logSettings` (applied LIVE
  via `storage.onChanged`; `console.error` always kept). Startup output is
  BUFFERED (`__acLogBuf`/`__acLogApplied`) until the advOpts read resolves.
- Offscreen document (`offscreen.js/html`): hosts the `file23.html` sandbox
  iframe (background Run Script) AND the playAudio engine — works even with
  the settings page closed.


## Script execution (Run Script) — MV3 rules
- Content scripts (isolated world) have their OWN CSP without `unsafe-eval`
  since Chrome 133: `eval`/`new Function` are FORBIDDEN there ALWAYS.
- Official way to run user code strings: **`chrome.userScripts.execute`**
  (Chrome 120+, permission `userScripts` + the "Allow user scripts" toggle on
  chrome://extensions).
- `file42.js` FN: sandbox/background (file23.html) has no `chrome.runtime` →
  use `eval` (sandbox CSP allows `'unsafe-eval'`); content scripts →
  userScripts bridge via SW (`execUserFunc`); toggle-off is cached
  (`__acUsOk=false`).
- **Private scripting bridge (2026-12-28):** the old
  `window.postMessage` bridge is GONE. The USER_SCRIPT world talks to the SW
  only via `chrome.runtime.sendMessage` (`onUserScriptMessage`: `__acUs =
  "api" | "mainWorld" | "execResult"`) and a private port
  (`connect({name:"ac-us-evt"})` -> `onUserScriptConnect` for ACtl.on/off
  events). execUserFunc results return SW -> file42 over private
  `chrome.tabs.sendMessage({type:"execUserFuncResult", id, enc}, {frameId})`.
  Values cross as tagged JSON (`__acEncVal`/`__acDecVal`); z-bundles are
  evaluated locally in the USER_SCRIPT proxy (`__acResolve`), so
  `configureWorld` also sets `messaging: true` and `'unsafe-eval'` for the
  isolated world (awaited by `__acEnsureWorld` before every execute).
- **`runInPageCtx` MAIN-world return value (CLOSED 2026-12-31).**
  `ACtl.runInPageCtx(func)` no longer crosses the page's own window: the FUNC
  branch injects a self-contained body that runs the user function and returns a
  tagged envelope (`{ok:1,v:__acEnc(result)}` / `{ok:0,error:…}`) as the
  completion value of `chrome.userScripts.execute`, and the SW reads that value
  back over its private channel. Before this it was the ONE ACtl call that did
  cross the page window, going out as `{funcName,args}` and coming back as
  `{response,funcName,acN}` (the 2026-12-29 design, superseded; `Docs/GOTCHAS.md`
  keeps the dated history and the remaining traps).
  Measured on Chrome Dev 162.0.8222.0 (`Test/LIVE-BASELINE.md` §7, cases A-N),
  which is what made the closure possible: `chrome.userScripts.execute` **does
  await a thenable completion value** and returns it (an async function returning
  `{ok:1,n:42}` came back 54 ms later, `results[0].result` = the value; a side
  effect written to `window` was read back by a second execute, so the code
  really runs in the page's MAIN world). Three constraints from the same probe
  are the reason the envelope is mandatory rather than cosmetic: a rejected
  promise, an async `throw` and a synchronous `throw` all come back as
  `result: null` with the execute promise **fulfilled** (no error field
  anywhere); a DOM node comes back as `{}` (silently emptied); `undefined`, a
  function and a Symbol come back as `null`. `null` is therefore ambiguous, and
  the shipped transport uses `null == c` for "no answer" (`file77.js`) - so
  "answered" vs "never answered" is decided by the envelope's own `ok` field,
  never by the value.
- Background scripts run in the `file23.html` sandbox IFRAME hosted in the
  **offscreen document** (created by the SW on demand — `_Uu` proxy routes
  BGScript iframe creation there).
- `matchAboutBlank` is NOT valid in `scripting.executeScript` targets.
- `chrome.userScripts` does NOT work on extension pages / chrome:// pages.

