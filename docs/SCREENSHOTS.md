# NOtANide — page-by-page walkthrough

Every screen, panel, and menu, captured from a live instance driving real
`devin.exe acp` agents. (Sample prompt text in the skill suggester is
excluded for privacy; everything else is unretouched.)

## Contents

- [Home](#home)
- [Onboarding tour](#onboarding-tour)
- [Session pane](#session-pane)
- [Split panes](#split-panes)
- [Command palette (Ctrl+K)](#command-palette-ctrlk)
- [Composer menus](#composer-menus) — slash / mode / model / attach
- [Topbar menus](#topbar-menus) — main menu / settings
- [Library](#the-library) — Skills / Suggest / Subagents / MCP / Registry
- [Devin CLI panel](#devin-cli-panel)
- [Database tools](#database-tools)
- [Process inspector](#process-inspector)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Pane actions menu](#pane-actions-menu)
- [Remote hosts](#remote-hosts)

---

## Home

The empty-state home grid: sessions from the real Devin `sessions.db`,
grouped by working directory, with lock state (`in use — read only` when
the Devin IDE or another console holds the session lock, `stale lock —
opens normally` when reclaimable). Topbar: sidebar toggle, menu, pane
navigation, the MCP / Skills / Subagents library shortcuts, command
palette, live CPU/RAM/mem meters, ambient-FX toggle.

![Home](screenshots/home.png)

## Onboarding tour

First run walks the surface in six steps — start a session, the sidebar,
the composer, modes, panels, shortcuts. Dismissible; `?` reopens the
shortcut reference any time.

![Tour](screenshots/onboarding-tour.png)

## Session pane

One pane = one `devin.exe acp` child process = one session. The
transcript renders user messages, agent markdown (full GFM + code
blocks), collapsible thought blocks, tool-call rows with icons per tool
and expandable detail, and work rollups (`Worked for 1m 5s · 9 actions
+9` — file-change counters, `worked Ns · N tool calls · model` footer).

Composer: `+` attach, `/` slash commands, mode chip, directory chip,
model chip, context ring (percentage of window used, color-coded), and
the send/stop morph button. Enter sends — mid-turn it's steering input;
Ctrl+Enter queues; Shift+Enter newlines.

![Session](screenshots/session.png)

## Split panes

Drag a sidebar session (or pane header) onto the l/r/t/b edge zones of
any pane to split — arbitrary binary trees, drag splitters to resize,
double-click to equalize, layouts persist across restarts. Each pane is
fully independent: own agent process, own wire log, own composer state.
The toast at the bottom is the completion chime notification for
background sessions.

![Split](screenshots/split-panes.png)

## Command palette (Ctrl+K)

Every session and every command, fuzzy-searchable — open panes first,
then sessions from the database (with state: `pane`, `in use`, or plain),
plus app commands. `↑↓` navigate, `↵` select.

![Palette](screenshots/command-palette.png)

## Composer menus

### Slash commands

The full wire-advertised surface, grouped by category (Account, System,
Session, …) with argument hints inline. Nothing is hardcoded — the menu
is whatever the connected agent advertises, plus NOtANide's own client
commands (like `/steps`).

![Slash](screenshots/slash-commands.png)

### Mode picker

Code / Smart / Ask / Plan / Bypass Permissions — the agent's advertised
modes, Shift+Tab cycles them from the keyboard.

![Modes](screenshots/mode-picker.png)

### Model picker

Thinking level (Medium/High/Max), speed (Standard/Ultrafast), recent
models (wire-driven `reads/recentModelUids`), then the full catalog with
vendor icons — searchable.

![Models](screenshots/model-picker.png)

### Attach menu

Attach image (inline), attach file (reference), paste from clipboard,
mention file (`@` path autocomplete into the prompt).

![Attach](screenshots/attach-menu.png)

## Topbar menus

### Main menu

File (new session / close pane / exit), Edit, View (sidebar toggle, split
right, links-in-browser toggle, zoom), ACP console (raw frame inspector),
Reload UI.

![Main menu](screenshots/main-menu.png)

### Settings menu

History window selector, refresh sessions, remote hosts, Devin CLI panel,
logs folder, agent pricing reference, Ambient FX toggle (glass + breathing
motion), completion chime toggle, about. Header shows the detected Devin
CLI version.

![Settings](screenshots/settings-menu.png)

## The Library

One hub for MCP servers, skills, and subagent profiles — shared toolbar
(search, sort, facet chips, card/list toggle), shared detail drawer.

### Skills — grid view

Skills discovered through `devin skills list` merged with filesystem
scanning — covers the CLI's own skills plus `~/.agents/skills`,
`~/.claude/skills`, and project-local `.devin/skills`. Cards carry
provider (Devin/Claude/Builtin), trigger type (`/user`, `model auto`),
and scope. Facet chips filter by source and trigger.

![Skills grid](screenshots/library-skills-grid.png)

### Skills — list view

Same data, dense rows — toggle in the toolbar. Sort by name, source, or
recently modified.

![Skills list](screenshots/library-skills-list.png)

### Skill detail drawer

Click any card: full metadata (base dir, provider, triggers, source path
with an open link), the SKILL.md rendered as markdown, edit-in-place with
save-back to disk. Header actions create skills from scratch (`+ file`)
or with AI (`AI draft`).

![Skill drawer](screenshots/library-skill-drawer.png)

### Skills — Suggest

The suggester mines local prompt history (`prompt_history` + user message
nodes across all sessions) and clusters recurring workflows — "you keep
doing X, make it a skill" — with occurrence and session counts. Each
suggestion can be drafted into a real skill file by an AI agent, or
dismissed. Agent-generated prompts (handoffs, subagent seeds) are
filtered out so they don't masquerade as habits.

![Suggest](screenshots/library-suggest.png)

### Subagents

Built-in profiles (`subagent_general` — full tool access;
`subagent_explore` — read-only research) plus any custom file-backed
profiles. The drawer's Delegate action composes a prompt in the focused
session instructing it to use that profile.

![Subagents](screenshots/library-subagents.png)

### MCP servers — Configured

Every configured server across user/project/local scopes, grouped by
config file, with transport, health-probe status, and disabled state.
The live-view section shows what the focused session's agent actually
started (and offers auth actions for `auth_required` servers). The add
bar creates stdio or HTTP servers in any scope; import/export moves whole
configs as JSON.

![MCP configured](screenshots/library-mcp-configured.png)

### MCP server drawer

Transport, command, args, env, config file — plus every operation:
edit-in-place, enable/disable, move/copy between scopes, test spawn
(real MCP `initialize` handshake), remove.

![MCP drawer](screenshots/library-mcp-drawer.png)

### MCP servers — Registry

The full `registry.modelcontextprotocol.io` catalog, crawled and cached
locally (7-day freshness) with per-version dedupe. Client-side
classification into categories (ai, dev, sec, docs, files, data, …) with
count chips, transport facets, versions, and repository badges. The
detail drawer adds repository/homepage links, package install metadata,
and a GitHub social-preview banner — plus install-to-scope in one click.

![Registry](screenshots/library-mcp-registry.png)

## Devin CLI panel

Doctor (real `devin doctor --json` rendered as status rows), Plugins
(agent-wire list/install/remove/refresh), Rules, Update (arm-then-run —
it really upgrades the shared CLI), Migrate. All five tabs run the real
CLI or wire methods, no mocked output.

![CLI tools](screenshots/cli-tools.png)

## Database tools

sessions.db statistics (size, largest sessions) and pruning — keep-newest-N
per session, older-than-N-days, or full inactive-session transcript drops.
Protected sessions (open panes, live locks) are never touched; `sessions`
rows and usage stats are never deleted. Backup-before-prune via
`VACUUM INTO`, optional disk reclaim.

![DB tools](screenshots/database-tools.png)

## Process inspector

Everything Devin started, as process trees: this app (NOtANide + WebView2
children), each spawned agent labeled with its pane, external devin.exe
masters (the IDE, other hosts), with per-process RAM and CPU% — sortable.
Orphaned tool children lose their parent link and don't appear — read-only
by design, no kill button (mid-tool kills wedge agents).

![Processes](screenshots/process-inspector.png)

## Keyboard shortcuts

Ctrl+/ overlay: Devin-parity composer keys (Enter send/steer, Ctrl+Enter
queue, Esc cancel, Ctrl+C clear/cancel), mode keys, and the app's own
bindings (Ctrl+N new session, Ctrl+W close pane, Ctrl+Tab cycling, …).

![Shortcuts](screenshots/keyboard-shortcuts.png)

## Pane actions menu

Per-session operations: Steps (rewind/fork timeline — see note),
agent config viewer (rules/hooks/plugins live from the wire), rename,
export transcript (full conversation JSON via save dialog), share session
(real `app.devin.ai` share link copied to clipboard), copy session id,
fork session.

> **Note:** Steps targets the `_cognition.ai/revert/*` wire family, which
> devin.exe 3000.17+ no longer exposes on fresh sessions — the panel
> reports "steps unavailable" there. The menu entry remains for older/idle
> agents that still serve it.

![Pane menu](screenshots/pane-menu.png)

## Remote hosts

`devin acp` over SSH or WSL — sessions live on the remote machine's
filesystem. Hosts probe on add (reports remote devin version + OS),
connect-on-startup option, WSL distro discovery click-to-add. Remote
panes auto-reconnect when the ssh channel drops, and the app is explicit
when a session is genuinely lost (remote agents die with their channel —
true persistence needs a detached host the CLI doesn't ship).

![Remote](screenshots/remote-hosts.png)
