# NOtANide

**The Devin agent console — without the 4 GB renderer ceiling.**

NOtANide is a native Windows (WPF + WebView2) console for the
[Devin](https://devin.ai) CLI agent. It wraps the real `devin.exe` in ACP
mode and reimplements the desktop console UI as a lightweight shell, so
long sessions aren't bounded by the Electron/V8 renderer heap that caps
Devin Desktop at ~4 GB — the crash that motivated this project: renderer
OOM at ~3.9 GB heap on a 64 GB machine.

Your sessions, authentication, and agent are the real Devin install's.
NOtANide is a console, not a reimplementation: it spawns `devin.exe acp`
per pane, speaks NDJSON JSON-RPC, and reads the same `sessions.db`.

![Home](docs/screenshots/home.png)

## Highlights

- **Multi-pane console** — binary-split docking layout (drag sessions onto
  pane edges), per-pane agents, tmux-style zoom, unread/attention badges.
- **Full ACP parity** — wire-driven slash commands with categories and arg
  hints, permission cards (incl. editable commands), plan-approval cards,
  `ask_user_question` elicitations, mid-turn steering, command queue.
- **Library hub** — one surface for MCP servers, skills, and subagent
  profiles: card grid + list view, faceted filtering, sort, search, and a
  detail drawer that's also the editor.
- **MCP registry browser** — crawls `registry.modelcontextprotocol.io`,
  classifies ~15k servers into categories, enriches with repository /
  homepage / icons / package metadata, installs to user/project/local
  scope in one click.
- **Skill suggester** — mines your local prompt history for recurring
  workflows and offers to draft a skill with an AI agent.
- **Remote agents** — sessions over SSH (`devin acp` on a remote host) and
  WSL, with auto-reconnect and honest failure modes.
- **Ops tooling** — sessions.db browser/pruner, process inspector
  (CPU/RAM per agent), Devin CLI panel (doctor/plugins/rules/update),
  step rewind/fork timeline, transcript export, session sharing.
- **Memory discipline** — idle trimming, minimized-window memory
  reduction, deterministic agent lifecycle. The shell itself idles around
  a few hundred MB regardless of session count.

## Screenshots

A full page-by-page walkthrough lives in
[**docs/SCREENSHOTS.md**](docs/SCREENSHOTS.md).

| | |
|---|---|
| ![Session](docs/screenshots/session.png) | ![Library](docs/screenshots/library-skills-grid.png) |
| ![Registry](docs/screenshots/library-mcp-registry.png) | ![Split](docs/screenshots/split-panes.png) |

## Build & run

```
dotnet build NOtANide/NOtANide.csproj     # net9.0-windows
NOtANide/bin/Debug/net9.0-windows/NOtANide.exe
```

Requires: Windows, .NET 9 SDK, WebView2 runtime, and a working
[Devin CLI](https://docs.devin.ai) install (NOtANide reuses its auth at
`%APPDATA%\devin\credentials.toml` and its session database — read-only).

## How it works

```
┌──────────────────────────── NOtANide.exe ────────────────────────────┐
│  WPF host (unified titlebar, WindowChrome)                           │
│  └─ WebView2 ── vanilla JS UI (ui/*.js)                              │
│       │   chrome.webview messages                                    │
│  MainWindow bridge — fs/shell/http/db/procs/registry-cache           │
│  AcpHost — spawns devin.exe acp per pane, pumps NDJSON both ways     │
└──────────────────────────────────────────────────────────────────────┘
         │ NDJSON JSON-RPC (stdin/stdout, UTF-8 — ANSI stdin kills it)
┌────────┴─────────┐   ┌────────────────┐   ┌─────────────────────────┐
│  devin.exe acp   │ ×N│ sessions.db    │ro │ registry.modelcontext…  │
│  (one per pane)  │   │ (Devin's own)  │   │ .protocol.io (MCP reg.) │
└──────────────────┘   └────────────────┘   └─────────────────────────┘
```

Notable protocol findings (learned from wire logs — undocumented
elsewhere) are collected in [AGENTS.md](AGENTS.md), which doubles as the
project's engineering notebook: session-lock semantics, the authenticate
handshake that avoids a browser PKCE tab, `session/cancel` being a
notification, bridge camelCase pitfalls, and more.

## Status / honest limitations

- **Steps (rewind/fork)** targets the `_cognition.ai/revert/*` wire
  family; newer devin.exe builds (3000.17+) don't expose it on fresh
  sessions, so the panel may report "steps unavailable".
- **Remote session resume**: bare `ssh devin acp` sessions die with their
  channel — true persistence needs Devin's detached `acp-host`, which the
  installed CLI doesn't ship. NOtANide auto-reconnects the transport and
  is honest when a session is genuinely lost.
- **MCP OAuth relay** is cloud-hosted-link territory; not available over
  the SSH transport.
- Windows-only. The VS Code IDE half of Devin Desktop is out of scope —
  this is the console.

## Legal / project positioning

Unofficial community project. Not affiliated with or endorsed by
Cognition AI. "Devin" is Cognition's product; you need your own Devin
install and subscription for NOtANide to talk to.
