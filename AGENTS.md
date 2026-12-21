# NOtANide

Native WPF + WebView2 wrapper around `devin.exe acp` so the agent console
isn't bounded by the Electron renderer's ~4 GB V8 heap (the crash that
motivated this: renderer OOM at ~3.9 GB heap on a 64 GB machine).

## Build / run / verify

- `dotnet build NOtANide/NOtANide.csproj` (net9.0-windows; packages:
  Microsoft.Web.WebView2, Microsoft.Data.Sqlite)
- Run: `NOtANide/bin/Debug/net9.0-windows/NOtANide.exe`
- CDP UI driver for verification: `NOTANIDE_WEBVIEW_ARGS="--remote-debugging-port=9333"`
  env var before launch, then `node scripts/drive.mjs --eval "<js>"` /
  `--shot out.png`. `Page.captureScreenshot` works even when GDI
  `CopyFromScreen` fails ("handle is invalid" on this box — don't use it).
- **Verify before claiming done** (same rule as devinGUI): a clean build is
  not verification. Exercise the real path — send a prompt, click the card,
  check the wire log, count DB rows.
- State/logs/db: `%APPDATA%\NOtANide\` (state.json, logs\, webview2\).
  One-time migration: `Paths.EnsureDirs` moves the legacy
  `%APPDATA%\DevinSucks` dir across on first launch.
  Per-pane wire logs: `logs\acp-p<N>.log` — every ACP frame both directions.
- Devin's own data (read-only): `%APPDATA%\Devin\cli\sessions.db`,
  `session_locks\`, `%APPDATA%\devin\credentials.toml`.

## Architecture

- `AcpHost.cs` spawns one `devin.exe acp` child **per pane**, pumps NDJSON
  both ways, logs every frame. `MainWindow` bridges `chrome.webview` messages
  ↔ JS `Bridge` (request/response + fire-and-forget `kind`).
- `Paths.UiDir` prefers `NOtANide/ui/` source over `bin/.../ui` when running
  from a build tree — **JS/CSS edits take effect on page reload, no rebuild**.
  (Beware: before this existed, edits to source `ui/` were invisible because
  the app served the stale copy in `bin/` — symptom looked like caching.)
- `SessionsDb.cs` reads `sessions.db` read-only; `message_nodes` gives the
  transcript fallback for sessions locked by the real IDE.
- Each pane's session is a JS `Session` (ui/session.js) driving a `View`
  (render.js) + `Composer` (composer.js). Multiple panes = multiple children.

## devin.exe acp protocol facts (learned from wire logs — undocumented)

- `session/cancel` is a **notification** (no `id`). As a request it gets
  `-32601 Method not found` and silently does nothing.
- **`StandardInputEncoding` must be UTF-8.** Default ANSI stdin mangles
  non-ASCII (e.g. an em-dash) and chisel's jsonrpc reader exits(1) with
  `stream did not contain valid UTF-8` — kills the whole child mid-turn.
- `session/fork` does **not exist** in this build (3000.11.216). Capabilities
  are: list, delete, additionalDirectories, close(force). Removed from UI.
- `_cognition.ai/agent_stopped` carries `cause` + stats (toolCalls,
  filesChanged, totalTimeMs, modelLabel) — the "worked Ns" footer + the
  reliable turn-end signal.
- `session/request_permission` arrives as a **request with a string UUID id**
  — respond `{outcome:{outcome:"selected",optionId}}`. In smart mode most
  calls auto-decide via config policy ("auto-decided Some(Allow) by cog"),
  so it can take ~90 s to arrive while hooks evaluate.
- `session/load` response includes `modes` + `configOptions` (model,
  thought_level, speed, mode) — use it to populate pickers.
- `session/set_config_option` params: `{sessionId, configId, value}`.
- `session/new` + `session/prompt` + `session/load` + `session/delete` +
  `session/close` all verified working.
- **Authenticate must mirror the IDE exactly** or every spawn pops a real
  browser PKCE tab: `{methodId:"windsurf-api-key", _meta:{api_key,
  api_server_url}}` (both values live in `credentials.toml`; `_meta` is the
  wire key — a plain `meta` field is silently dropped, server logs
  `meta_keys=[]`, and `devin-browser` launches Chrome + leaves a dead
  callback tab open). Verified in `cli\logs\devin_*.log`: "API key provided
  directly via authenticate meta" and no PKCE flow.
- **Enter mid-turn = steer**: `midTurnPrompts` capability means a plain
  `session/prompt` during a running turn is accepted as steering input
  (verified: two prompts on the wire, no cancel). Ctrl+Enter = our local queue.
- **Session lock files** (`cli\session_locks\<sid>.lock`): the owner holds the
  file OPEN (sharing denied) for its lifetime. Contents = owner pid.
  - File held open → LIVE foreign lock (can't even read the pid) — `lockPid=-1`
  - File readable, pid alive → live lock
  - File readable, pid dead → **stale**; `session/load` reclaims it silently
    (no takeover needed)
  - Live foreign lock → `session/load` fails AND `session/close force` also
    fails (-32015 session_locked) — **no steal path exists**. Take over only
    works on stale locks; for live ones we show the read-only `db.tail`
    transcript view + banner telling the user to close it in the other app.
- Transcript links → `BrowserWindow` (reused single WPF+WebView2 viewer,
  shares the env/user-data). `linksExternal` state flag switches back to the
  default browser. A second `CoreWebView2Environment.CreateAsync` on the same
  user-data folder makes `EnsureCoreWebView2Async` fail → pass the main env in.
- `message_nodes.chat_message` is an OpenAI-style message
  `{role,content,tool_calls[],thinking:{thinking}}`; assistant rows are
  stored twice under one `message_id` (later copy wins — dedupe by id).
  `created_at` is **epoch seconds** — the History selector filters on it.
- **Home-card stats (`db.sessstats`)**: tokens/time come from
  `message_nodes.chat_message -> $.metadata.metrics` on assistant rows —
  `context_input_tokens` (=input+cache_read), `output_tokens`,
  `cache_creation_tokens`, `total_time_ms`. **Dedupe by `$.message_id` +
  `MAX(metric)` — each assistant message is stored ~15x as streaming
  snapshots; a naive SUM inflates ~5x.** Cost is `sessions.metadata`
  `total_acu_cost`/`total_credit_cost` (both 0 on this install — `meta` has
  NO token rollup, the scan is unavoidable). `CardStats` caches per session
  keyed on `last_activity_at`; a cold all-session scan takes ~20-30s so the
  bridge timeout is 60s.
- **MCP registry crawl** (`mcptools.js` → `registry.modelcontextprotocol.io
  /v0/servers`): `limit<=100` hard max, cursor chain, and rows are
  **per-version** — filter `_meta["io.modelcontextprotocol.registry/official"]
  .isLatest === false` + `status !== "active"` or the list is 15× duplicates.
  Full walk is hundreds of pages (~15k+ uniques at io.* halfway) — results
  persist to `notanide.db` `registry_cache` via `mcpreg.get`/`mcpreg.set`
  (7-day freshness; ⟳ clears). 18 client-side keyword categories in `CATS`
  (the API has no tags field) — `regRead` recomputes `cat` on every load, so
  CATS edits reclassify the whole cache without a recrawl; ordering is
  first-match, specific → broad. `regGen` token aborts stale crawls.
  `search=` is honored on page 1 but **cursor pages drop the filter** —
  `loadReg` re-verifies matches client-side (`matchQ`) and caps search
  crawls at 25 pages. Enriched fields (`repository.url`, `websiteUrl`,
  `icons[]`, `packages[]`, `publishedAt`) persist in `registry_cache.meta`
  (JSON TEXT col, guarded `ALTER TABLE` in `RegistryCache.Open`).
- **Library hub** (`ui/library.js`): one `.dbtools` overlay hosts
  Skills/Subagents/MCP as tabs. Providers `{id,title,icon,subtabs,facets,
  scan,item,drawer,...}` own data; the shell owns chrome — search box,
  sort select (source clusters groups via stable sort), facet chips, card
  grid, slide-in detail drawer, `reloadGen` guards racing scans.
  `Library.setItems` is the progressive-push channel (view+gen guarded).
  `ogBanner` lazily lifts `<meta og:image>` from repo URLs (cached in
  `App.lib.og` via `state.set`'s `lib` key). Facades `SkillTools/SubTools/
  McpTools.open()` → `Library.open(id)` — menu/shortcut wiring unchanged.
- **Skills provider** (`skilltools.js`): `devin skills list --json` via
  `shell.exec` is primary (covers `~/.agents`+`~/.claude` homes the fs scan
  used to miss; gives provider/triggers/warnings/base_dir); fs scan still
  runs for project+unregistered files and merges by normalized `base_dir`.
  Skill text reads lazily at drawer-open (`ensureText`). Built-in agent
  profiles (`subagent_general`/`subagent_explore`) are non-editable cards
  (`text:desc` so preview still renders).
- **Suggest tab** (`scanSuggest`): `db.promptsAll` bridge →
  `SessionsDb.AllPrompts` mines `message_nodes` (`LIKE '%"role":"user"%'`
  byte-scan + `ORDER BY row_id DESC LIMIT` — `json_extract` full-scans are
  ~40s+ on 285k rows, LIKE+early-LIMIT is seconds) merged with
  `prompt_history`, deduped. Clusters normalized prompt shapes (≥3 uses,
  ≥2 sessions) + `TOPICS` keyword buckets (≥5, ≥3). `SYSISH` regex skips
  agent-generated prompts (handoffs/subagent seeds repeat by design — a
  128× "conversation to summarize" shape was the tell). 5-min `sugCache`;
  dismiss persists in `App.lib.dismissed` + clears the cache.
- **`db.promptsAll` returns `{content,sid,title}[]`** newest-first;
  `PromptRow` record. JS timeout 90s — cold scans on huge DBs take ~40-60s.
- Modes from `availableModes`: `accept-edits`(Code), `smart`, `ask`,
  `plan`, `bypass`. `App.newSession(agentType, pendingMode)` → `openPane`
  rides `pendingMode` through `Session.open` → `setMode` after attach
  (Agents menu: "Plan session…"/"Ask session…" presets, `--agent-type
  review` for Review).
- **Bridge JSON is camelCase** (`Post` uses `JsonNamingPolicy.CamelCase`) —
  C# record fields like `MsgRow.RowId` arrive as `rowId`. Reading PascalCase
  in JS silently returns undefined (the db.tail was dead for weeks because
  of this — every row failed `row.chatMessage` → `{}` → early return).
- `TailMessages` returns the NEWEST `limit` rows (DESC+LIMIT+reverse) —
  ASC+LIMIT would show ancient history and drop the tail on capped queries.
- History selector (`#historySel`, `state.historyHours`): 0=all (ACP replay
  path, unchanged), else suppress replay during `session/load` and render
  `message_nodes` filtered `created_at>=since`; two deferred `tailOnce`
  sweeps catch mid-load live chunks. `ingestTailRows` renders newest 200
  rows sync then unshifts older in idle batches (unmounted — no DOM cost).
  mN modes are also a **rolling window**: `Session._enforceRetention` runs
  30s after `ingestTailRows`/`turnDone`, drops everything before the newest
  N message-groups (a group = a user/agent anchor block + its trailing
  tools/thoughts) from `view.blocks` + DOM + dedupe maps, then `idleTrim`s —
  live blocks (no rowId) are handled the same way since grouping is by
  block type, not row binding.
- WebView2 surface can lag the window on resize (dead space right/bottom):
  `SyncControllerBounds` reflects the WPF control's private
  `CoreWebView2Controller` field (found by field *type*, name-proof) and
  sets `Bounds` (DIPs) + `NotifyParentWindowPositionChanged` on every
  SizeChanged/LocationChanged/StateChanged + a deferred retry.
- **Pane docking** (`layout.js`): binary split tree — `{t:'leaf',pane,el}` |
  `{t:'split',dir:'r'|'c',kids,size[]}` rendered into `#lroot`; `size` are
  flex-grow weights. Sidebar rows + pane headers are `draggable`
  (`application/x-ds-session|x-ds-pane`); `Layout.zoneOf` maps cursor to
  l/r/t/b/c zones (22% edge bands), `.dz` overlay previews, drop splits or
  moves (re-parented, DOM/transcripts survive). Single-kid splits collapse.
  Persisted as `state.layout` keyed by sid/cwd → `restoreTree` on boot.
  Splitters work in both directions; dblclick equalizes.
  `.lsplit` is `overflow:auto` (not hidden): at narrow widths panes keep
  their 240px min and the split scrolls — `hidden` silently clips whole
  panes off-screen. MinWidth=700 in the XAML means the 480px CSS rail
  breakpoint is effectively unreachable — the scroll is the narrow-mode fix.
- **Memory**: `mem` tooltip = `native W (managed X) · webview Y · agents Z`.
  WebView2 floor is ~500 MB across 6 procs — that's the engine, not us
  (`--disable-gpu` via `NOTANIDE_WEBVIEW_ARGS` sheds ~96 MB if wanted).
  The managed heap only looks big because a 64 GB machine gives the GC zero
  pressure → gen2/LOH garbage (db.tail bursts) sits uncollected.
  `TrimIdle()` (GC.Collect + `EmptyWorkingSet`) runs on `kind:idleTrim`,
  on the 45 s idle cadence inside `SendMemory` when `AcpHost.NoLiveAgents`,
  and from JS on last-pane-close + empty boot.
- **Agent lifecycle**: page reload/navigation orphans every ACP child
  (JS dies → no `acp.kill`) — `CoreWebView2.NavigationStarting` → `KillAll()`
  is the deterministic cleanup (`beforeunload` sends `acp.killAll` as
  backup). `closePane` kills the child immediately — never sequence `kill`
  behind `closeSession`'s promise chain (a saturated event loop once
  delayed it 30 s → leaked devin.exe at ~95 MB). `Spawn` removes dead
  entries instead of returning `true` for them.
- **body.zoom ≠ 1 makes two px systems**: `getBoundingClientRect`, `clientX/Y`,
  `innerWidth/Height` are viewport px; `offsetWidth/Height` and `style.left/top`
  are zoom-space px. All popup/menu positioning must compute in viewport px
  and divide by `App._zoom` only at assignment — mixing them lands popups
  ~15% off and clips the window edge (the mode-menu bottom-runoff bug).
- **Ambient FX layer** — everything decorative (aurora `body::before`, glass
  `backdrop-filter` surfaces, `breathe` glow on `.sb-new`/`.c-send`, `.pane.focus`
  header sheen, `.eh-card` hover sheen) is gated behind `body.fx`. `App.animFx`
  (default on, persisted `state.animFx`) toggles it via `App.applyFx()`; gear menu
  item "Ambient FX". Reduced-motion media query still wins globally.
  `App.focusPane` also adds `.focus` class to the focused `.pane`.
- **Bump `?v=N` on every ui/ asset edit** — WebView2 caches by URL; the
  same `?v=` serves stale JS (once made a new select look dead).
- MCP panel (ui/mcptools.js): `mcp.write` REPLACES whole server entries —
  always read-modify-write `{...cfg}` spreads or unknown fields are lost;
  `{name:null}` deletes. Health probes: `fs.exists` for paths (`where.exe`
  rejects absolute paths, `cmd /c` mangles quoted `if exist`), `where.exe`
  for bare names, `http.get` for URLs. Registry API: `limit=100` max
  (200→422), dedupe by `server.name` (entries are per-version). Test-spawn
  pipes an MCP `initialize` JSON-RPC through `echo {...} | <cmd>` — real
  handshake verified (mcp-fetch answers with serverInfo). Esc in panel
  inputs must not close overlays — guard `e.target.closest("input,…")`.
- **DB tools** (`ui/dbtools.js`, `#dbsz` topbar chip): `db.stats` +
  `db.prune` bridge cases run on Task.Run. `SessionsDb.Prune` modes —
  `keep` (newest N msgs/session), `age` (created_at < cutoff), `dead`
  (message_nodes + live_row_times/tool_call_state/prompt_history/
  subagent_heads/rendered_commits for inactive sids). Protected = open
  panes ∪ live locks; `sessions` rows never deleted (usage stats live in
  `sessions.metadata` total_credit_cost/total_acu_cost). `message_search`
  FTS self-cleans via `message_search_after_delete`. Backup = `VACUUM INTO`
  `%APPDATA%\NOtANide\backups\`. **Checkpoint AFTER VACUUM too** — vacuum
  rewrites into the WAL; without a second `wal_checkpoint(TRUNCATE)` the
  -wal stays ~file-size.
- **Memory discipline**: locked (read-only) panes must `conn.kill()` on the
  lock error — a useless `devin.exe` child is ~100 MB each (`takeOver`
  respawns via `conn.spawn()+init()` when `!conn.alive`). `TrimIdle` sets
  LOH `CompactOnce` before `GC.Collect` — db.tail JSON bursts are LOH-sized
  and fragment without it. Minimize → `core.MemoryUsageTargetLevel=Low`
  (~-145 MB webview, verified); `TrySuspendAsync`/`IsSuspended` throw
  "disposed" — **the newer suspend interface isn't in this runtime**, don't
  retry it. Cache `_core = Web.CoreWebView2` at init — the property
  accessor is fine, TrySuspendAsync just misreports.
- **Unified titlebar**: `WindowStyle="None"` + `WindowChrome`
  (`CaptionHeight=0`, `ResizeBorderThickness=8` — keeps edge-resize and
  Aero Snap). The HTML `#topbar` is the caption: `app-region:drag` on it,
  `no-drag` on interactive elements only (controls stay draggable in their
  gaps). **`IsNonClientRegionSupportEnabled` must stay FALSE** — the
  webview child covers the whole window and on runtime ≥155 it answers
  WM_NCHITTEST itself in both modes (on=app-region, off=flat HTCLIENT);
  WindowChrome's `ResizeBorderThickness` therefore never gets a hit.
  ALL non-client behavior is JS-driven: `mousedown`/`dblclick` on
  non-control topbar → `win.drag`/`win.max`; **the outer 8px is a JS
  edge-resize zone** — `pointermove` sets `html.edge-*` cursor classes,
  `pointerdown` (skipping interactive targets: buttons/links/`.sb-item`/
  `.eh-card`/`.splitter`/`[draggable]`) → `win.resize` bridge →
  `SendMessage(WM_NCLBUTTONDOWN, HT*)` modal sizing loop. Both bridge
  paths use `ReleaseCapture` + `SendMessage` on the top-level HWND
  (verified by real SendInput drags; **CDP input can't test window
  drags — it never moves the OS cursor**, and `screenX/Y` are CSS px so
  physical points need a `devicePixelRatio` multiply, ~1.21 on this box).
  Caption buttons → `win.min/win.max/win.close` → `SystemCommands`;
  `winState` post swaps the ⬜/❐ glyph + sets `App._winMax`.
- **Process inspector** (`ui/memtools.js`, `#mem` topbar chip): `sys.procs`
  bridge builds Toolhelp trees rooted at every **top-most** `devin*` exe
  (our `acp` agents labeled `agent · <pane title>` via `AcpHost.AgentPids()`,
  else "external" — incl. `DevinOps.exe` and the IDE's `Devin.exe`) plus a
  `this app` section (our pid + `_browserPid` tree minus claimed devin pids).
  `SnapshotProcs()` returns `pid→(ppid,exe)` from ONE snapshot —
  `DescendantsOf`/`SampleProcCpu`/`SendProcs` all share it (never snapshot
  per-tree). CPU% needs a prior sample — `_cpuSamples` refreshes on the
  4 s `SendMemory` tick, so first-open shows `—`. cmdline via
  `System.Management` Win32_Process (package added — degrade silently).
  `.dbt-back` is the dim **backdrop** (click = close), `.dbt-panel` the
  centered dialog — panels must wrap in it or the backdrop eats the layout.
  Read-only by design: no kill affordance (mid-tool kill wedges the agent).
- **Management overlays** (dbtools/mcptools/skilltools/shortcuts.js): all
  share the `.dbtools` surface — **only one visible at a time** via
  `showOverlay(root)` (dbtools.js); earlier opens left siblings stacked
  because inner ids (`#libRows` etc.) are duplicated per panel — always
  query within the visible panel root. Bridge cases they rely on:
  `fs.list/fs.read/fs.write` + `shell.exec` + `http.get` (`FsBridge.cs`,
  local-user trust, output-capped), `db.setHidden` (archive →
  `sessions.hidden`, Devin-shared state), `db.subagents`, `db.prompts`.
- **Remote agent hosts** (`ui/remote.js`, gear → "Remote hosts…"): Devin
  Desktop parity — `devin acp` spawned over SSH. `acp.spawn {host:{target,bin}}`
  → AcpHost launches `ssh -T -o BatchMode=yes -o ConnectTimeout=10 <target>
  "<bin> acp"` instead of `devin.exe acp`; the NDJSON pump is identical
  (transport-agnostic). `-T` is required — a pty mangles the byte stream.
  BatchMode = KeeAgent-only auth, never a blocking password prompt.
  `remote.probe` runs `echo __ok & "bin" version || echo __nodevin` (the `&`
  separator works in BOTH cmd and sh remotes); `remote.list` runs
  `"bin" list --format json`. `Remote.sessions[hostId]` caches remote rows;
  `Session.host` threads host→spawn; `paneBySid` still keys bare sids.
  Remote-only caveats: db.tail skipped on remote lock (sessions.db is
  remote-side), dir chip → toast not Explorer, rename needs attached wire
  (local db fallback would miss). Sidebar groups render per host with server icon (I()),
  status dot (.rd up/down/nodev/probing), "+" = Remote.newSession (Popup.prompt
  needs a REAL anchor — CtxMenu.at() ghost for menu paths).
  **Windows remote setup (Oracle box, verified E2E 2026):** `dev-raab-ing` →
  `dev@129.146.27.227` — Windows images have NO `opc` user (Linux convention
  only); sshd debug reports `Invalid user` + `lookup_sid() failed: 1332` for
  unknown accounts. Auth = dedicated file key `~/.ssh/oracle_devin` wired via
  `IdentityFile`+`IdentitiesOnly` in `~/.ssh/config` (no KeePass needed —
  BatchMode can't type passphrases). Admin users must use
  `C:\ProgramData\ssh\administrators_authorized_keys` (Match Group
  administrators in sshd_config) with `icacls /inheritance:r /grant
  Administrators:F SYSTEM:F`. Gotchas hit: notepad saved the file as `.txt`
  (use `Out-File -Encoding ascii`); `sshd -d` handles ONE connection then
  exits — run it while the service is stopped, on port 22 (already open);
  `ssh-keygen -N '""'` in bash sets passphrase to literal `""` — server then
  logs "Accepted key / Postponed publickey" but the client dies signing
  (BatchMode can't prompt). Server-side log lines that matter:
  `trying public key file …` / `matching key found` / `Accepted key`.
  Remote devin = 3000.11.228; probe `devin version` works in cmd too.
  Probe response also carries `ver`/`os` (parsed from `devin version` +
  `uname -sm || ver`) shown in menu descs, dot titles, and `.rm-info`.
  **WSL hosts**: `wsl:<distro>` as target — `AcpHost.Spawn`/`FsBridge.RemoteExec`
  route through `wsl.exe -d <distro> -- <cmd>` (same NDJSON pipe); `wsl.list`
  bridge runs `wsl -l -q` (UTF-16 stdout → `Encoding.Unicode`) for click-to-add.
  **Auto-reconnect** (`Session.autoReconnect`): `agentExit` on a remote pane →
  single-flight (`_reconnecting`) chain: respawn ssh → `conn.init()` →
  `session/load` (240 s — a cold remote agent warms its whole MCP fleet
  before answering load). `conn` tracks `alive`/`ready` properly now —
  `markDead()` clears both on agentExit (the old `alive` flag was set at
  spawn-send and NEVER cleared, so it lied). `conn.ready` = init completed;
  retries only respawn/init what's missing, so a load-timeout retry reuses
  the live conn. **Terminal truth (verified E2E)**: bare-ssh remote sessions
  do NOT survive agent death — sshd kills `devin acp` when the channel drops
  and `devin list` on the remote shows zero persisted sessions, so
  `session/load` returns `session_not_found` even after a completed prompt.
  That error is treated as terminal: "session lost" card + `＋ new session
  here` (transcript stays rendered). Real resume = Devin's detached
  `acp-host` model (L3 — host binary `devin.exe` doesn't ship).
  `remote.exec`/`remote.flist` verified live (`hostname`→`DESKTOP-JT63KUS`).
- **Devin CLI panel** (`ui/clitools.js`, gear → "Devin CLI…" / ≡ → Panels):
  doctor (`doctor --json` → status rows), plugins (agent wire is the rich
  path — `{list,install,remove,refresh} {sessionId,pluginKey}` verified;
  raw `plugins` CLI needs interactive `auth login` the IDE creds don't
  satisfy — shown as read-only fallback), rules list/paths, update
  (arm-then-run — it really upgrades the shared devin.exe), migrate
  (hooks/workflows, cwd-scoped). All ops go through `shell.exec` on
  `App.devinExe` — the real bundled binary, not a reimplementation.
- **Focus is `App.focused` (a pane id), not `App.focusedPane`** — the
  latter never exists; `App.panes[App.focusedPane || ids[0]]` silently
  resolves to pane 0 (once wrote skill/agent files into the focused pane's
  cwd = Devin's own `bin/`).
- **Click = navigate/swap, drag = dock** (per user spec): clicking a
  closed sidebar session swaps it into the focused pane (`App.swapPane`,
  old session detached via the closePane path); mid-turn focus opens a
  new pane + toast instead. Explicit group-add = ctx-menu "Open in new
  pane" (`forcePane`) or drag-drop. Drops require intent: ≥120 ms zone
  dwell OR ≥150 px travel since dragstart (`App._d0`), else treated as
  a click — 4 px of drift used to split panes / append groups.
- **Devin-parity hotkeys** (composer.js + app.js): Enter send/steer
  (`midTurnPrompts`), Ctrl+Enter queue (chips remove themselves on
  `turnDone` drain), Shift+Enter/Alt+Enter/Ctrl+J newline, Esc cancel,
  ↑/↓ history recall (seeds from `db.prompts`), Ctrl+C two-stage
  (draft→clear, empty+running→cancel), Shift+Tab mode cycle, Alt+T
  thought-level cycle, Ctrl+R history picker, `!` bash mode
  (`shell.exec` → sysline block), `@` file autocomplete (`fs.list`),
  Ctrl+N new, Ctrl+W close pane, Ctrl+Tab/Shift+Tab pane cycle,
  Ctrl+M MCP, Ctrl+/ shortcuts overlay, F5 reload. Mid-queue textbox
  keys (G/B/D/L/Ctrl+O) intentionally skipped — differ or N/A.
- **Sidebar**: groups Pinned (`state.pins`) / In use / Recent / Archived
  (`sessions.hidden` — Devin-shared). Colors via `state.colors[sid]`,
  ctx-menu Pin/Color/Archive/Open-in-new-pane. `runStart` for
  already-running attaches lazily stamps on first running tick —
  epoch-0 produced `working… 29882903m`.
- **Transcript retention is bounded**: `view.blocks` capped at 900
  (`_capTranscript`), `_tailByMsg`/`toolIdx` capped at 4000 (drop oldest).
  The `earlier` button re-fetches from `message_nodes` via `db.tail`
  `{before,limit,since}` once retained blocks are exhausted — JS is the
  working set, the DB is the archive. Fetched-older blocks mount directly
  at stream top (bypass the tail-window model) with scroll preserved.
- Model list is ~112 options — the model picker needs its search box.
- fs.exists bridge: fs.read CANNOT be used as an existence probe on
  commands (reads file bytes); where.exe rejects absolute paths
  ("Invalid pattern") and cmd /c mangles quoted if-exists — probe paths
  via fs.exists, bare command names via shell.exec where.exe.
- mcptools probes: mcp.write REPLACES whole server objects — toggles/
  edits must read-modify-write the full entry or fields are lost.
  Registry API caps ?limit at 100 (200 → 422); follow metadata.next_cursor.
- Overlays (.dbtools panels) close on a document-level Escape listener —
  root-level keydown only fires when focus is inside the panel.
- One-shot coach marks go through Hints.show(id, anchor, {title,text,place})
  (localStorage ds_hint_<id>) — the first-run welcome anchors to #newSessionBtn.
- Topbar telemetry is split: #ram + #cpu + #dbsz + #mem are separate chips
  inside the `.tb-vitals` segmented pill. cpu → MemTools.open() (the
  sys.procs tree inspector); mem → MemTools.openBreakdown() (what composes
  the chip number: native / WebView2 children by --type= role / agent
  devin.exe vs their spawned tools). mem chip = me.WorkingSet64 + our
  descendants minus agent subtrees + agent devin.exe ws — NOT just
  DescendantsOf(browserPid), which silently missed the ~134 MB browser
  proc itself + crashpad. cpu carries a 48-sample sparkline canvas
  (`App._cpuHist`); mem's `.mfill` bar is scaled to the old 4 GB ceiling.
  Chips' text lives in sub-spans (`#cpu .ct`, `#mem .mt`) — a bare
  textContent write would wipe the canvas/bar children.
- Topbar structure: brand (`.tb-brand`, logo svg in index.html) → `#menuBtn`
  (≡ → flattened menubar sections via Popup headers, incl. a Panels section
  so MCP/Skills/Subagents survive <950px overflow) → Agents/nav/panels →
  centered `#palette` (Ctrl+K → `Popup.showSearch` over panes + sidebar
  rows + a command registry) → `#act` (`● N` running panes pulse, `⚠ N`
  pending permission cards — click jumps to the neediest pane; updated by
  `App.updateAct()` on the 4s memory tick + session flag flips) → vitals
  → gear → win btns. `#historySel` lives hidden in the topbar — the gear's
  `History ▸` submenu drives it via `select.value=` + `change` dispatch.
- `Popup.showSearch` has ↑/↓/Enter keyboard nav (`Popup._navIdx`, `.mi.on`
  highlight) — shared by palette, model picker, and every searchable popup.
- Session status + ctx meter live in the composer bar, NOT the stream:
  `.c-stat` is a static child of `.c-bar` (before `.c-send`); `status()`
  patches its `.slab`/classes in place and `view.statusEl` points at it.
  `.c-stat` carries `margin-left:auto`; `.c-send` must NOT (two autos split
  the free space and float the stat mid-bar). `status(live=false)` now
  clears the 1 s `_statusTick` — it used to run forever per session.

## UI polish-pass contracts (SWE2 final pass)

- `Hints.tour(id, [{sel,title,text}])` — one-shot guided walkthrough
  (scrim + spotlight + card, Back/Next/Skip/Esc). Skips steps whose anchor
  is missing OR zero-size (hidden `#act`). `App.startTour` fires once at
  1.4 s post-boot; `ds_hint_tour` localStorage gates it.
- `status()` toggles `.c-stat.run` on `this.running` (not the `live` arg —
  turnDone calls `status("ready", true)` so arg-based would stay lit).
  `turnDone` writes a `✓ done Ns` pulse into `.slab` for 2.8 s and calls
  `App.flashDone(sid)` **only when the pane isn't focused** — flashes the
  `.sb-item[data-sid]` + `App._ehCards` card (needs `it.dataset.sid = r.id`).
- Permission options use `.btn-pri/.btn-sec/.btn-danger` roles
  (allow_once/allow_always/reject_*) + `<kbd class="kh">N</kbd>`; a doc
  keydown maps 1..N while the card is connected and self-cleans on removal.
- WebView2 dropped `File` objects have **no `.path`** (Chromium, not
  Electron) — composer drop embeds non-images as ACP `resource` blocks
  (`{_text,_mime}` → `{type:"resource",resource:{text}}`), images go the
  existing `images[]` path. `.c-send` morph = two absolute spans
  (`g-up`/`g-stop`) built once in the ctor — `refresh()` only flips the
  `.stop` class or the transition never runs.
- The app-level `?` shortcut must sit BEFORE the `if (!mod) return` guard
  in app.js keydown — unmodified keys return early there.
- `.btn` primitives exist for new controls: `.btn-pri/.btn-sec/.btn-ghost/
  .btn-danger` + `.btn.busy` spinner. Old bespoke button styles are
  untouched; use these for anything new.
- Glass recipe tokens: `--glass-bg/--glass-bd/--glass-hi` applied to
  `#popup/#ctxmenu/.toast/.hint/.dbt-panel/.mcp-pop`. `kbd.kh` = key hint.
- Card $ cost (`.eh-card .ec-line`): `total_credit_cost` > `acu×price` >
  `modelMs/900000 × price` (tagged "est" — Devin meters ~1 ACU / 15 min).
  `App.acuPrice` (default 2.25) lives in state.json — **`saveSoon` is a
  fixed key list**, new persisted settings must be added to its JSON
  payload AND read at boot. Gear menu → "Agent cost / ACU…" (Popup.prompt).
- `NOTANIDE_WEBVIEW_ARGS` is this project's CDP env var — AGENTS.md's
  `DEVINSUCKS_WEBVIEW_ARGS` belongs to the sibling project and does nothing
  here.
- Logo (`.tb-brand`) → `App.goHome()`: overlays `#emptyHint` (`.ovl` =
  absolute inset:0 z20) over live panes — sessions stay attached. Esc or
  any card click dismisses (`openSession` → `hideEmpty`). `hideEmpty` must
  strip both `.hidden` and `.ovl`.
- Card tiles: `.ec-tile` gradient from `App.colors[sid]` (hex→darkened pair)
  or `tileHue(title)` hsl hash; status dot is a badge on the tile corner
  (box-shadow cutout, NOT border — `.dot.stale`'s amber ring needs border
  free). `.ec-s` holds `.ec-pill open|inuse|stale` or plain ago text.

## User's environment quirks

- `config.json` has hooks → `devin-notify.ps1`; spawn failures surface as
  agent-visible "Hook failed" text — environmental, not wrapper bugs.
- Sessions locked by the IDE show as "in use" — `session/load` and
  `session/close force` both fail while the IDE holds it; read-only
  `db.tail` view is the live option, takeover only works after it's closed
  there (stale lock).

## Rename / folders / children (added against build 3000.11.216)

- **Rename** = `_cognition.ai/session/rename {sessionId,title}` — cap
  `cognition.ai/sessionRename:true` — BUT only works for sessions loaded
  in that acp process (`Session not found` otherwise). `App.renameSession`
  tries the wire on the owning pane first, falls back to `db.rename`
  (writable `UPDATE sessions SET title`). Attached sessions repaint via
  `session_info_update` automatically.
- **`session/fork`, `session/moveToFolder`, `session/pin`, `session/share`
  are Method-not-found on this build** — they're server-side Devin-cloud
  features. Folders (`App.folders`/`App.folderOf`) and parent links
  (`App.parents`) are therefore local-only state in state.json, like pins.
- **Child session** = `session/new` inheriting the parent's `workspace_dirs`
  (`row.wdirs`, raw JSON) + `parentOf` link. Children nest indented under
  the parent in the sidebar (`nest()` in sidebar.js) and get a `↳` on cards.
- New sessions don't appear in `session/list`/`sessions.db` until their
  first turn persists them — sidebar nesting shows after that, not before.
- `CtxMenu.at()` = ghost anchor at last menu position for prompts launched
  from a closing ctx menu (Popup.prompt requires a DOM element).
- `it.sub` on a CtxMenu item = hover submenu in a separate `#ctxsub` float
  (the main menu's `overflow:auto` clips inline absolute children).
- Whole-label color: `.sb-item.has-c` + `--sc` var; the row bg is
  `color-mix(in srgb,var(--sc) 15%)` + title text in `--sc` (WebView2
  Chrome/155 supports color-mix).
- **Devin's sidebar annotations live in `state.vscdb`, not sessions.db** —
  `%APPDATA%\Devin\User\globalStorage\state.vscdb` `ItemTable`, keys
  `devin.desktopShell.localSessionAnnotations.<scope>` (JSON map
  `"devin-acp/devin-cli/<sid>" → {folder,archived,done,parent}`) and
  `devin.desktopShell.localFolderDirectory.<scope>` (JSON `["name",...]`).
  Scopes seen: `no-devin-account` + `org-<id>`. `IdeState.cs` reads all
  scopes merged and writes to every scope present so the IDE sees the same
  state. `parent` is stored as a full key (`devin-acp/devin-cli/<sid>`);
  `BareSid()` strips it on read. `db.annotate {sid,folder?,archived?,
  done?,parent?}` merges fields (pass `""` to clear folder/parent);
  `db.setFolders {names[]}` replaces the directory. `db.sessions` merges
  these onto each row (`folder`, `annArchived`, `done`, `parent`) and
  returns `ghosts` = archived sids with no sessions.db row (transcripts
  gone — shown dimmed, right-click → Unarchive) and `folders` = directory.
- `session/archive`, `session/fork`, `_cognition.ai/session/moveToFolder`
  are all `Method not found` on build 3000.11.216 — folders/archive/children
  are IDE-side annotation state, never wire calls.
- Sidebar toggle: `◧` button (`#sbToggle`) + Ctrl+B → `#sidebar.hidden`;
  `sidebar:false` in state.json persists it.
- **Model pricing** (`ui/models.js`): `Pricing.MODELS` = the live 112-option
  picker list captured from `session/new` configOptions (verbatim order).
  `Pricing.FAMILIES` = longest-prefix `$in/$out/$cached` per-1M defaults —
  published list prices (Adaptive, SWE-2, Claude, Gemini) get `src:"list"`,
  family guesses get `"est"`, user edits get `"you"`. `fusion-*` values price
  at the lead model (value between `fusion-` and `-sidekick-`); `*-fast`
  variants price 2× opus. Overrides persist as `state.modelPrices[value]` =
  `{i,o,c}`. Panel: gear → "Agent pricing…" (`.dbtools` overlay convention).
- `SessStat` carries `tokIn/tokOut/tokCache` (MAX-per-message_id sums of
  `input_tokens`/`output_tokens`/`cache_read+cache_creation` from
  `message_nodes` metrics). Card cost priority: real `credit` > real
  `acu`×`acuPrice` > token-priced (`Pricing.cost`) > modelMs/15min.
- **Sidebar filters** (`ui/filters.js`): `⧉`-funnel button `#sbFiltBtn` →
  Popup menu. Built-ins: All / Active–24h / In use; customs = `state.filters`
  `[{id,name,conds:[{field,op,val}]}]` ANDed. Fields: title/dir/model/folder/
  status(open|in use|stale|idle)/age(h,le|ge)/color/pinned/done. Selection
  persists `state.sbSpec`; active name shows as `· name` chip next to
  "Sessions". `Filters.predicate(openSids)` applies to non-archived AND
  archived groups. Builder panel: "Edit custom filters…" → `.dbtools`
  overlay; `renderPanel()` rebuilds DOM on every change (re-query elements
  after each edit — stale refs die).
- **Icon system** (`ui/icons.js`, loaded FIRST in index.html script order):
  `I(name, cls?)` → inline `<svg class="ic">` string, 24×24 stroke
  currentColor, lucide-adjacent. ~90 icons incl. vendor marks (claude asterisk
  / gpt hex / gemini sparkle / kimi moon / glm diamond / swe bolt), levels
  (lvl1/2/3 dots), focus corners, box/boxCheck. EVERY former emoji/glyph icon
  was swept to I() (PANE_HTML, tool rows, menu `icon:` fields, chips, carets,
  close ✕'s, remote server/wsl marks, model-vendor icons). Kept as text:
  `— · … ↑ ↓ ↵ → × +` in prose/kbd/labels and `● ○ ◐` color-classed status
  dots. Rules for new code: menu items take `icon: I('name')` (Popup renders
  it via innerHTML); buttons made with `el()` need `.innerHTML = I(...)` (el
  sets textContent); template literals interpolate `${I('x')}` directly —
  icons.js must stay first in script order since PANE_HTML/static maps eval
  I() at file load. Sizes live in the `.ic` block at the bottom of app.css.
