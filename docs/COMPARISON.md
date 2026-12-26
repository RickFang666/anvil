# Agent tools, compared

English | [简体中文](COMPARISON.zh-CN.md)

This page compares Anvil with the agent tools it was built against: what each one does well, what it
does not do at all, and where Anvil is still behind. It exists so that a reader can check the claims
in [README.md](../README.md) against the state of the field instead of taking them on trust.

**How this was checked.** Every fact below was read from a primary source on 2026-12-24: repository
files, raw `README`/`LICENSE`, official documentation, and the npm, PyPI or Go registry. `api.github.com`
answered `403` for most of the research, so star, fork and issue counts come from GitHub's HTML pages,
atom feeds and shields.io badges; treat them as approximate, and read them as a sign of momentum
rather than as exact numbers. Where a tool's own documentation makes a claim that could not be confirmed independently it
is marked *claimed*; where a capability was looked for and not found it is marked *none found*, which
is not the same as *does not exist*.

## The tools at a glance

| Tool | What it is | License | Ships models | Surfaces |
| --- | --- | --- | --- | --- |
| [Claude Code](https://github.com/anthropics/claude-code) | Coding agent from Anthropic | Proprietary (Anthropic Commercial Terms) | No — Anthropic models only | CLI, desktop, VS Code, JetBrains, web, iOS, Android, Chrome, GitHub Actions, GitLab CI, Slack |
| [Codex CLI](https://github.com/openai/codex) | Terminal agent from OpenAI, in Rust | Apache-2.0 | No — OpenAI models | TUI, `codex exec`, IDE extension, desktop app, mobile, Codex Web, SDKs |
| [OpenCode](https://github.com/anomalyco/opencode) | Terminal agent with its own multi-protocol wire layer | MIT | No | TUI, desktop (beta), web UI, SDK, VS Code (early) |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Terminal agent from Google | Apache-2.0 | No — Gemini models | TUI, VS Code companion, ACP, headless |
| [Aider](https://github.com/Aider-AI/aider) | Git-native pair programming in the terminal | Apache-2.0 | No | Terminal |
| [Goose](https://github.com/aaif-goose/goose) | Agent from the Agentic AI Foundation (Linux Foundation) | Apache-2.0 | No | Desktop, CLI, Rust library, ACP server |
| [Crush](https://github.com/charmbracelet/crush) | Terminal agent from Charmbracelet | FSL-1.1-MIT (source-available, not OSI open source) | No | TUI, client/server mode, ACP |
| [Amp](https://ampcode.com) | Coding agent plus hosted development environment | Commercial (license text not verified) | No | CLI, desktop and mobile apps, web threads, cloud sandboxes, SDK |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | General-purpose personal agent runtime from Nous Research | MIT | No | CLI/TUI, desktop, iOS and Android apps, messaging gateway |
| [T3 Code](https://github.com/pingdotgg/t3code) | Control plane that hosts other coding agents | MIT, with a trademark policy | No | Desktop (Electron), server, web, mobile |
| [pi](https://github.com/earendil-works/pi) | Minimal, extensible agent harness and CLI with libraries; the source of Anvil's vendored kernel | MIT | No — `pi-ai` is a multi-provider client | CLI/TUI, print and JSON modes, RPC, TypeScript SDK |
| [Orca](https://github.com/stablyai/orca) | Desktop "agent development environment" that runs other vendors' CLI agents side by side | MIT | No — it runs agents you already use | Desktop (Electron), iOS and Android, CLI, terminal panes, built-in browser and editor |
| [Magpie](https://github.com/yetone/magpie) | Local model gateway and agent-config host that pools keys and subscriptions | MIT | No — it can download a local model for PII masking | Menu-bar app, window, TUI, web UI, CLI, Docker |
| Anvil | Agent kernel with a protocol-translating model gateway in front of it | MIT | No | CLI, `anvil chat`, local web UI, MCP server, ACP agent and client |

## Sessions and history

| Tool | Resume | Fork | Compaction | Checkpoints or undo | Export |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `--continue`, `--resume` | `--fork-session`, `/branch`, `/fork` | `/compact` and automatic | `/rewind` (`/undo`), 100 checkpoints, swept after about 30 days | `/export` |
| Codex CLI | `codex resume --last`, `--all` | `codex fork`, `/fork` | `/compact` and automatic | None found; the docs point at git | None found |
| OpenCode | `--continue`, `--session` | `POST /api/session/:id/fork` | Automatic and manual, keeps 15,000 tokens by default, optional separate model | `/undo`, `/redo`, revert to a message; per-step snapshots in an internal git object database | `session export [--sanitize]`, `session import` |
| Gemini CLI | `--resume`, `/resume` | Not confirmed | `/compress`, with a `PreCompress` hook | `/restore` (off by default, shadow git repository), `/rewind` | None found |
| Aider | Chat history files | Not confirmed | Not confirmed | Git: automatic commits and `/undo` | None found |
| Goose | `session --resume`, `--session-id` | `--fork` (not for ACP providers) | Claimed in the bindings | None found | None found |
| Crush | `-C/--continue`, `-s/--session` | Not confirmed | Thresholds, "compacts a long session into a checkpoint" | None found | None found |
| Amp | `amp threads continue T-…` | Not confirmed | Not confirmed | None for the CLI; the IDE has its own undo | Sharing a thread |
| Hermes Agent | Not confirmed | None found | Not confirmed | Off by default, opt in | None found |
| T3 Code | Thread sidebar | Not confirmed | Not confirmed | "Snap-shot" documentation; details not confirmed | Portable handoffs (claimed) |
| pi | `--continue`, `--resume` | `--fork`, `/tree`, `/fork`, `/clone` | On by default (reserve 16,384, keep recent 20,000) | Session labels and editor-text undo; git checkpointing is an extension example (claimed) | Not confirmed |
| Orca | Agent Session History indexes about 20 CLIs and runs each agent's own resume command | "Resume in New Terminal", which is not session branching (claimed) | Left to the agent | "Worktree checkpoints" are status comments and card status, not snapshots or undo | Not confirmed |
| Magpie | Lists other agents' conversations with cost and title and reopens them; none of its own (not confirmed) | None found | Sets "Compact at" for Codex and Claude Code and records compaction events | None found | Not applicable |
| Anvil | `--resume`, `anvil sessions` | `--fork`, `--fork-entry` | Automatic, cut on a user message, originals kept | Checkpoints before every write, `anvil undo`, `anvil diff` | `anvil export` (Markdown or JSON), `anvil search`, session tools over MCP |

## Control

| Tool | Permission modes | Default posture | OS sandbox | Hooks |
| --- | --- | --- | --- | --- |
| Claude Code | `default`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`, plus allow, deny and ask rules | Asks before changes | Bash sandbox, off by default, macOS, Linux and WSL2 only; the docs say it "isn't a security boundary" | `PreToolUse`, `PostToolUse`, `SessionStart`, `SessionEnd`, `Stop` |
| Codex CLI | `read-only`, `workspace-write`, `danger-full-access`, approvals `on-request`, execpolicy rules | Presets "Auto" and "Read Only" | Enforced by the OS: Seatbelt on macOS, bubblewrap on Linux and WSL2, a native sandbox on Windows; network off by default | Ten events, including `PreCompact` and `SubagentStop` |
| OpenCode | Ordered rules over action, resource and effect, plus managed policies | Allows everything; asks only for `*.env` reads | Not confirmed; the shell runs with host authority | Hooks as plugin callbacks |
| Gemini CLI | `/permissions`, `/policies`, trusted folders | Asks | Docker, Podman, `sandbox-exec`, `runsc` or `lxc` | Twelve events, including `BeforeModel` and `PreCompress` |
| Aider | None found | Git decides what lands | None found | None found |
| Goose | Completely Autonomous, Manual Approval, Smart Approval | **Completely Autonomous** | None found | Extensions |
| Crush | `normal`, `yolo`, `sysadmin`, `plan`; `allow`, `deny`, `safe`, `block`, `unblock` | `normal` | Read-only safeguards on Bash; plugins are unsigned, unsandboxed Bash scripts | Hooks; Claude Channels events |
| Amp | No permission modes; a plugin or an isolated environment is the control | **Never asks before running a tool** | Cloud sandboxes ("orbs") | Plugin callbacks |
| Hermes Agent | Not confirmed | Gateway hooks run on placement alone | None: hooks are trusted by where they sit, and safe mode does not skip the loader | Gateway hooks |
| T3 Code | Permission modes (claimed) | Not confirmed | Not confirmed | Not confirmed |
| pi | None: no tool-approval system, only project trust for project-local `.pi` and `.agents/skills` (`-a/--approve`, `-na/--no-approve`) | Does not ask before every tool call | None built in; the docs prescribe Gondolin, Docker or OpenShell | Extension events: `session_start`, `project_trust`, `before_agent_start`, `context`, `turn_end`, `bash` `spawnHook` |
| Orca | Yolo or Manual, per agent | **Yolo**: it pre-fills each CLI's bypass flag | None for agents — "a worktree is an isolated checkout, not a security sandbox" | Worktree setup hooks and Orca-managed status hooks |
| Magpie | Not applicable: no tool approvals; gateway keys carry daily, weekly and monthly token and cost limits | Not applicable | Not confirmed | Plugin middleware (`onRequest`, `onEvent`, `onResponse`) and plugin auth hooks |
| Anvil | `read-only`, `plan`, `approval-required`, `auto-edit`, `full-access`, with a ceiling a sub-agent cannot widen, plus an ordered list of `allow`/`deny`/`ask` rules over tool, path and command that cannot widen a mode | `full-access` unless asked otherwise | Opt-in (`--sandbox auto`): Seatbelt on macOS, bubblewrap on Linux, probed before a run trusts it, network closed unless the mode is `full-access`; nothing on Windows, and only the local shell | `beforeTool`, `afterTool`, `runFinished`, observe only, except a `beforeTool` hook that asks to be a gate and may refuse the call |

## Reach

| Tool | MCP client | MCP server | ACP | Protocol translation | Any OpenAI or Anthropic endpoint |
| --- | --- | --- | --- | --- | --- |
| Claude Code | stdio, Streamable HTTP, WebSocket, SDK | Not confirmed | Not confirmed | No: a gateway must forward Anthropic-format requests, `anthropic-beta` pairs included | Through Bedrock, Google Cloud Agent Platform, Foundry, Claude Platform on AWS |
| Codex CLI | `codex mcp`, `/mcp` | Removed (`codex mcp-server`) | An experimental app-server that is explicitly not an MCP server | `model_providers` with `base_url` and `env_key`; `wire_api` responses or chat | Yes, plus `--oss` for Ollama and LM Studio |
| OpenCode | stdio, Streamable HTTP with OAuth | HTTP API (`opencode serve`), not MCP | `opencode acp` | Yes: seven wire protocols in its own layer, about 38 providers | Yes |
| Gemini CLI | stdio, SSE, Streamable HTTP | Not confirmed | Through the ACP Agent Registry | Model routing with a fallback model | Vertex and others through its provider layer |
| Aider | **No MCP** (open issue #3314) | No | No | Through litellm | Yes, anything litellm reaches |
| Goose | stdio, Streamable HTTP | No | `goose acp`, `goose serve`; drives Claude Code, Codex, Amp and Cursor as ACP providers | Through provider SDKs | Yes, a long provider table |
| Crush | stdio, SSE, HTTP | HTTP API with SSE (`crush server`) | `crush acp` | Custom providers typed responses, completions or messages | Yes, plus Bedrock, Vertex and local models |
| Amp | `amp mcp add`, `amp mcp remote`, an enterprise registry allowlist | No | Not confirmed | Ordered connections; a limited subscription is skipped, never replaced by an API key | Yes |
| Hermes Agent | Yes; the docs add Codex CLI as a server | Now a plugin, not built in | Not confirmed | None found | Through the providers it hosts |
| T3 Code | Not confirmed | Not confirmed | Yes: its provider registry and `outside-agents` documentation | Hosts Claude Code, Codex, Cursor, Kiro, Muse, OpenCode and pi as providers | Through those providers |
| pi | stdio and Streamable HTTP, no legacy SSE | Not confirmed | Not confirmed | None inbound; outbound custom providers with OpenAI- or Anthropic-compatible base URLs, plus extension-registered virtual models | Yes |
| Orca | Settings, per host, with a catalog and one sign-in (`orca mcp list --json`) | Not confirmed | Not confirmed | None; it configures each agent's own base URL | Through the agents it hosts |
| Magpie | Claimed: the Claude path bridges your agent's tools over MCP | Yes: `/mcp/magpie/hub` and `/hub/{agent}` over Streamable HTTP, behind a toggle | Not its own; it supplies models to ACP agents | Yes: OpenAI Chat, OpenAI Responses over SSE and WebSocket, Anthropic Messages with `count_tokens`, Gemini `generateContent`, audio, and Ollama-shaped endpoints | Yes, and it pools subscriptions as well as keys |
| Anvil | stdio and Streamable HTTP, tools deferred behind `tool_search` | Yes: `anvil mcp` serves the workspace tools, three read-only session tools, the sessions as resources and the project's commands as prompts | Both ways: `anvil acp` serves v1 to an editor, and `delegate` drives the agents configured under `agents` over it, with six checked presets and a handshake check | Yes: four client protocols in, seven upstream protocols out, from one adapter registry | Yes: `.anvil/gateway.json`, keys from the environment, from a `tokenCommand` that mints a fresh one, or from the provider's own device sign-in that `anvil login <account>` walks, spread by `--route` with weights, a concurrency limit, a cooldown and a quota window that tries an account that has spent what its plan allows last, with names a client may ask for mapped to the model each account serves |

## Scale

| Tool | Subagents | Git worktrees | Retries | Failover | Cost reporting |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Agent tool, agent teams, workflows, background agents | `--worktree`; `isolation: worktree` for a subagent | Up to ten, exponential backoff, `--fallback-model` | To the fallback model | `/usage`, `/cost`, `--max-budget-usd`, OpenTelemetry |
| Codex CLI | On by default, parallel, custom agents | `--worktree`, `/worktree`, `codex fork --worktree` | `request_max_retries`, `stream_max_retries` | Not confirmed | `/status`, `/usage`; per-session dollars not confirmed |
| OpenCode | `build`, `plan`, `general`, `explore`, always in the background | `worktree_create`, `list`, `remove`; `--worktree` | Exponential; timeouts three times | Not confirmed | Tokens and dollars per message, `opencode stats` |
| Gemini CLI | `codebase_investigator`, `@name`, `/agents` | Experimental | Not confirmed | Model routing to a fallback model | `/stats` and stored per-session tokens; dollars not confirmed |
| Aider | None | None | Not confirmed | Not confirmed | `/tokens` |
| Goose | Yes, but disabled outside autonomous mode | Not confirmed | Per-provider environment variables only | No built-in cross-provider failover | A context meter; no dollar cost found |
| Crush | Yes, with a step limit | None found | Not confirmed | Not confirmed | Catalog prices or your own, `crush stats` |
| Amp | Task subagent, "oracle", "librarian"; plugins define their own | Not confirmed | Not confirmed | The routing order skips a limited connection | The thread shows what it cost; credits are charged per thread |
| Hermes Agent | Yes; approvals for a background subagent surface in the parent chat | Not confirmed | Not confirmed | Not confirmed | Not confirmed |
| T3 Code | Subagents and workflows (claimed) | Not confirmed | Not confirmed | Not confirmed | Usage documentation (claimed) |
| pi | Deliberately none: the README skips sub-agents and plan mode | Not confirmed | Yes: three attempts, 2 s backoff; provider retries default to 0 | Not confirmed | Footer usage and cost, `/session` per model |
| Orca | Orchestration runs, tasks, supervised workers, gates, `--retry-of` | Core: agents run side by side in worktrees | Retries for workers | Account hot-swap; model failover not confirmed | Rate limits, reset timers and balances; cost from a local price table, "not a live bill" |
| Magpie | None found | None found | Per-account and per-key failover | Routing groups (smart, order, rotate, usage, pace), nested | Tokens, cache, reasoning, list or custom price, quota windows, per-session cost, OTLP export |
| Anvil | `delegate` into a worktree, which a sub-agent cannot delegate further; `agent` hands the worktree to an outside agent over ACP | Create, merge, discard, on `anvil/*` branches | Bounded, honours `retry-after` | Across accounts that serve the same model, then a client retry | Per run, per assistant message, and a gateway ledger that survives a restart |

## Maintenance

Counts are approximate (see the note at the top). Claude Code's and Codex's issue counts look capped
by GitHub at 5,001.

| Tool | Stars | Forks | Open issues | Latest release |
| --- | --- | --- | --- | --- |
| OpenCode | 235,727 | 32,549 | 3,255 | 2.6.7, 2026-12-22 |
| Orca | about 209,000 (badge; the site header shows 208,500) | about 14,000 | about 8,100 | v1.4.321, 2026-12-23 |
| Hermes Agent | about 276,000 (badge) | about 63,000 | about 22,000 | v1.1.0, 2026-12-23 |
| Claude Code | 160,265 | 24,850 | 5,001 | 2.1.358, 2026-12-24 |
| Codex CLI | 139,806 | 22,147 | 5,001 | 0.180.0, 2026-12-23 |
| pi | about 129,000 | about 17,000 | 282 | 1.11.0, 2026-12-21 |
| T3 Code | 110,034 (API) | not recorded | not recorded | not recorded |
| Gemini CLI | 110,215 | 15,203 | 558 | 0.74.1, 2026-12-17 |
| Goose | 58,148 | 6,835 | 467 | v1.64.0, 2026-12-17 |
| Magpie | about 52,000 | about 4,900 | about 7,600 | v0.1.7363, 2026-12-24 |
| Aider | 50,584 | 5,203 | 1,456 | 0.86.2, 2026-02-12 |
| Crush | 29,831 | 2,445 | 287 | v1.1.0, 2026-12-20 |
| Amp | no public repository | — | — | 1,672 npm versions since 2026-05-12 |

## Notes on each tool

**Claude Code.** The most complete surface of the field: terminal, IDE, desktop, web, mobile, CI and
Slack, all against the same session format. `/rewind` is the most polished checkpoint story, and the
permission modes are the most expressive. The traps are that the Bash sandbox is off by default, does
not cover the file tools, hooks or local MCP servers, does not exist on native Windows, and is
documented as not being a security boundary; that a gateway in front of it must forward
Anthropic-format requests; and that the repository holds no product source, so "open source" is not
the right word for it.

**Codex CLI.** The most carefully sandboxed of the terminal agents: the OS enforces the boundary, the
network is off by default, and `.git` stays read-only inside a writable root. Its `model_providers`
configuration made "any endpoint, any key variable" a normal thing to expect. The traps are that MCP
server mode was removed, that the app-server is experimental and explicitly not an MCP server, that
the `untrusted` approval policy is gone, that the install documentation still says WSL2 although a
Windows installer and a native sandbox exist, and that there is no built-in undo.

**OpenCode.** The one terminal agent that owns a protocol-translating wire layer (Anthropic Messages,
OpenAI Chat, OpenAI Responses, Gemini, Bedrock Converse, Cohere and Mistral) instead of delegating to
provider SDKs, and the one with the richest session story after Claude Code: fork, export, import,
snapshots with `/undo` and `/redo`, and a background server that owns sessions and permissions. The
trap is the default: permissions allow everything and ask only for `.env` reads.

**Gemini CLI.** Twelve hook events, a policy engine, an extension gallery, and model routing that
falls back when a model fails. The trap is in the README banner: it is for Gemini Code Assist
Standard and Enterprise licenses, has no free tier, is not optimized for Gemini 4 or later, and
checkpointing is off by default.

**Aider.** Git as the safety mechanism: every change is a commit, `/undo` is a revert, and the diff is
the review. It has no MCP support, no subagents and no worktrees, its "works best with" list is dated,
and the last release was 2026-02-12.

**Goose.** A desktop application with a CLI, a library and an ACP server, and the only tool here that
drives other agents as ACP providers. The traps are that autonomous mode is the default, that
subagents are disabled outside it, that there is no global retry setting and no cross-provider
failover, and that no dollar cost is reported.

**Crush.** A good terminal agent with a client/server mode and ACP, and a cost model that admits what
it cannot know ("Crush has no way to ask a provider what it charges"). The traps are the license
(FSL, source-available), a README that still mentions an "Ask" mode the documentation does not have,
and plugins that are unsigned, unsandboxed Bash scripts.

**Amp.** Server-hosted threads that follow you across CLI, desktop, mobile and web, and a routing order
over your own keys, subscriptions and gateways. The traps are that no public source or license text
could be verified, and that it does not ask for approval before running a tool by default.

**Hermes Agent.** A general-purpose runtime rather than a coding agent: a kernel with a CLI, a desktop
app, mobile apps that connect to your own gateway, browser automation and scheduled jobs. It brings no
models and hosts none of the other agents' runtimes. The traps are that checkpoints are off by
default, that gateway hooks run on placement alone with no sandbox, that MCP server mode is now a
plugin, and that older third-party documentation still says WSL2 is required on Windows.

**T3 Code.** A control plane rather than an agent: it hosts Claude Code, Codex, Cursor, Kiro, Muse,
OpenCode and pi through provider packages, with desktop, web and mobile clients, source-control
integrations, remote access over SSH and Tailscale, and a secret provider. The traps are the
trademark policy (a public fork must rebrand and say it is unofficial), the Effect-based stack, and
how much of it is Electron and hosted services.

**pi.** The harness Anvil's kernel was vendored from: a small agent loop, a multi-provider client, a
TUI and a set of libraries you extend with packages from npm or git. Its session tree is the one
Anvil kept — resume, fork, `/tree`, branch summaries, saved by default — and its compaction is on by
default. The traps are the ones Anvil's design answers: there is no tool-approval system and no
sandbox, so pi runs with the launching user's rights; sub-agents and plan mode are deliberately
absent; checkpoints are labels and editor-text undo, with git checkpointing left to an extension
example; the Google AI Ultra OAuth client is pi-only, so a fork has to register its own; the old
`@mariozechner/*` scope is deprecated at 0.73.1; and new contributors' issues and pull requests are
closed by default.

**Orca.** An IDE for agents rather than an agent: it runs the CLIs you already use side by side,
each in its own worktree, with Slack, Linear and GitHub bots, an orchestration CLI and a mobile
companion on top. The traps are that the default permission posture is Yolo — it pre-fills each
CLI's bypass flag — that its "worktree checkpoints" are status comments rather than snapshots or
undo, that a worktree is not a sandbox, that the bare `orca` cask and npm name belong to Plotly, and
that PostHog telemetry is on unless `DO_NOT_TRACK=1` or `ORCA_TELEMETRY_DISABLED=1` is set.

**Magpie.** The closest thing to Anvil's gateway: a local gateway on `127.0.0.1:3425` that rewrites
each installed agent's own config to point at it and pools API keys and subscriptions behind
routing groups with failover, plus a Library that writes instructions, skills, MCP servers and
subagents into each agent's files. It still translates shapes Anvil does not — audio and
Ollama-shaped endpoints among them — and reports cost with quota windows
and OTLP export. The traps are that PII masking is off by default, that subscription discovery
(reading Claude and Codex sign-ins, the Keychain and Credential Manager) is on by default unless
`MAGPIE_NO_ACCOUNTS=1` or `MAGPIE_NO_KEYCHAIN=1` is set, a daily "in use" ping unless
`DO_NOT_TRACK=1`, that the repository accepts no pull requests, that one account with no routing
group means no failover, and that the name collides with Blinue's Windows screen magnifier
(GPL-3.0, about 17,000 stars, v0.13.0): a "Magpie v0.13.0" download is the magnifier, not the
gateway.

## What Anvil takes, and from where

| Anvil capability | Where the idea comes from | What Anvil does differently |
| --- | --- | --- |
| Agent loop, wire layer, workspace tools, session tree | Vendored from pi-mono (MIT) | Kept as a small set of packages, with no framework runtime |
| Protocol-translating gateway, failover, usage ledger | OpenCode's wire layer, Codex's `model_providers`, Amp's routing order, Magpie's routing groups | Four client protocols and seven upstream protocols in one adapter registry, a per-account ledger on disk, keys that stay in the environment, and a gate for cross-provider switches |
| Session export and import | OpenCode's `session export` and `session import` | A dump keeps its entry ids, so compaction summaries survive the round trip, and the event log comes along renamed for the new session |
| Permission modes with a ceiling | Claude Code's modes, Codex's sandbox presets | Every tool declares an effect, and a sub-agent's inherited mode is narrowed to the ceiling instead of trusted |
| Opt-in OS sandbox for the shell | Claude Code's Bash sandbox, Codex's Seatbelt and bubblewrap, build-wrap's minimal Seatbelt profile | Off unless asked for, the policy comes from the permission mode (read-only leaves only temp dirs writable, the network opens only in `full-access`), the sandbox is probed before a run trusts it, and a machine without one says why instead of pretending |
| Checkpoints, `anvil undo`, `anvil diff` | Claude Code's `/rewind`, OpenCode's snapshots, Aider's git | No git required: a copy before every write, and a unified diff per session |
| Worktree delegation | Claude Code's `--worktree`, Codex's and OpenCode's worktree tools | Delegation, merge and discard are tools the model calls, delegations asked for together run side by side in worktrees of their own, `anvil delegations` lists every delegation of a session in one table, and a sub-agent cannot delegate again |
| Outside agents over ACP | T3 Code's and Orca's host of agents, Goose's ACP providers | An outside agent works in a worktree of its own and gets no more authority than the run that delegated: its reads, writes and commands go through Anvil, and its permission requests are answered by the run's policy; a registry of presets knows how to start, install and sign in to each agent and runs the install and sign-in commands it carries, `anvil agents check` proves a handshake without sending a prompt, and every delegation leaves a session of its own that `anvil sessions`, `anvil events`, `anvil search` and `anvil export` read |
| Compaction that never rewrites history | Every tool here | The cut always lands on a user message, and every original entry stays in the file |
| Deferred tool catalog | The cost of large MCP catalogs | `tool_search` and `tool_call` keep schemas out of the request until they are asked for |
| Prompt cache breakpoints, run budget | Claude Code's cost controls, Codex's `/status` | Three breakpoints per request on both wire formats, and a budget that stops the run between turns |
| MCP in both directions, plus session tools | Claude Code and Codex as clients, Goose and Crush as servers | `anvil mcp` also serves `session_list`, `session_read` and `session_search`, so another agent can read what a session did, hands it the sessions as resources and the project's commands as prompts, and a run reaches a server's resources, templates and prompts as tools beside its own |
| Memory files, skills, hooks, extensions | Claude Code, Codex, Gemini CLI, OpenCode | The same four shapes, in one config file, with hooks that observe — and a `beforeTool` hook that asks to be a gate may refuse a call, where a gate that cannot answer refuses too |
| Permission rules over a mode | Claude Code's allow/deny/ask rules, OpenCode's ordered rules, Crush's allow/deny, Codex's execpolicy | One ordered list of globs over tool, path and command: a `deny` rule refuses even in `full-access`, an `ask` rule asks even there, an `allow` rule only skips the question the mode would ask, a refusal names the rule it came from, a delegation inherits them, and they answer an outside agent's permission requests, writes and terminal commands as well |
| Project slash commands | Claude Code's `.claude/commands` | One Markdown file per command under `.anvil/commands`: the body is the prompt, `$ARGUMENTS` and `$1` to `$9` take what was typed, front matter may name a model, arguments the body never names are appended, a name that collides with a built-in is ignored and said so, and `anvil commands` lists what a project defines |
| Project subagent profiles | Claude Code's `.claude/agents`, Codex's custom agents | One Markdown file per profile under `.anvil/subagents`: the body is added to the sub-agent's system prompt, front matter may name a model and a `tools` allowlist, `delegate` takes the profile in `subagent` and says in its report which one ran, and `anvil subagents` lists what a project defines |
| Runs that keep working after the terminal is gone | Hermes's background and scheduled jobs, T3 Code's long-running threads | `anvil run --background` starts the same turn detached, with a record and a log under `.anvil/jobs`; the job writes how it ended into its own record, a record that says `running` while its process is gone reads as `lost`, `anvil jobs logs <id> --follow` follows the log, `anvil jobs wait <id>` blocks and exits non-zero unless the job ended `done`, and `anvil jobs cancel <id>` stops the job and every process it started |
| Reading and searching the web | Claude Code's `WebFetch` and `WebSearch`, Hermes's browser automation, Goose's fetch tools | Both tools are reads, so a read-only run may research; a fetch re-checks every hop of a redirect (http and https only, public hosts unless the project opts in, a byte cap, a timeout, text only), and a search needs a backend the project names — Brave with `BRAVE_API_KEY`, or an endpoint of its own — instead of a vendor account |
| Images in a run | Image input in Claude Code and Codex CLI | `read` returns a picture as an image block the model sees instead of numbered lines (up to 5 MB), and `--image <file>`, repeated for more, sends pictures with the prompt; every wire protocol carries them, and a host that owns the workspace serves one through `readBytes` |
| A checklist the run keeps | Claude Code's and Codex's todo tools, T3 Code's task list | `todo_write` replaces the whole list in one call, at most one item may be in progress, and writing it counts as a read so a read-only run may plan; the last list a session wrote is read back out of its messages on a resume and put into the system prompt again, the run prints a line as the model changes it, `result.todos` carries the final list, and `anvil todos` reads a session's list back |
| Runs on a schedule | Hermes's scheduled jobs, T3 Code's workflows | `.anvil/schedule.json` is a file a project edits by hand or with `anvil schedule add`; `anvil schedule run` is one pass a system scheduler can call and `--loop` stays in the foreground, a due entry starts as an ordinary background job with a record and a log, an entry whose last job is still running is left alone, and `--now <iso>` makes a pass reproducible |
| A question the run asks the person | Claude Code's and Codex's approval prompts, Hermes's background subagent approvals surfacing in the parent session | `ask_user` is a tool the model calls, so a question costs one tool call instead of ending the turn: it may carry two to five choices, a person answers with a number or in their own words, asking counts as a read so a read-only run may ask, approval prompts and questions wait in one queue, a run with no host to ask is never given the tool, and an unanswered question is reported plainly so the run goes on with what it assumed |
| An installed agent pointed at the gateway | Magpie rewriting each installed agent's config | `anvil route <claude\|codex\|gemini\|opencode>` writes only the settings that name the gateway and the model, leaves the rest of the file alone, keeps what it replaced as `<file>.anvil-backup` for `anvil route <name> --restore` (which also deletes a file the route had created), and refuses to write anything unless a gateway answers `/health` and `/v1/models`; Gemini CLI reads its endpoint from the environment, so the route writes `~/.gemini/.env` as well and prints what can still get in the way — and it covers four agents where Magpie rewrites every agent it supports |
| Diagnostics from the project's own language servers | The Language Server Protocol itself, which editors have used for years | `lsp` in `.anvil/config.json` names the servers a project already has and how to start them; `lsp_diagnostics` opens one file in the servers whose `extensions` cover it and reports what they publish, as a read, so a read-only run may check its own edits; every `write` and `edit` comes back with the same verdict appended, so the model reads a type error in the turn that caused it, while a clean file, a file no server handles and a server that cannot be asked add nothing; a server starts only when a file needs it and is stopped when the run ends, a server that cannot start or never publishes is reported as a failure the model can read, and `anvil lsp` proves which servers answer a handshake |

## Where Anvil is behind

- **A sandbox that is opt-in, partial and absent on Windows.** `--sandbox auto` wraps the local shell
  in Seatbelt or bubblewrap, but it is off by default, a command an ACP client runs in its own
  terminal, an MCP tool's process and an outside agent's process are not contained, and a Node
  process has nothing to enforce with on Windows, so a plan there is `none`. Codex CLI still leads:
  its boundary is on by default in its presets and covers Windows too.
- **No installed desktop or mobile application, and no IDE extension of its own.** `anvil ui`
  serves its conversation client in the browser under `/app/`, `clients/desktop` wraps it in a Tauri 2
  window that still has to be built from source, and an editor can drive Anvil over ACP,
  but nothing ships as an installed app yet.
- **A thin host of agents.** `delegate` can hand a worktree to another vendor's agent over ACP, and
  that agent reads, writes and runs commands through Anvil under the delegating run's policy.
  `anvil agents add` writes one of six checked presets into a project, `anvil agents install`
  runs the install command the preset carries, `anvil agents login` runs its sign-in command and
  `anvil agents check` proves that the agent answers a handshake without spending anything, and
  delegations asked for together run side by side in worktrees of their own, but an outside agent
  cannot delegate further and — unlike T3 Code and Orca — nothing shows the agents at work next to
  each other: `anvil watch` prints one line as each delegation starts and ends, and
  `anvil delegations` reads a finished session back as one table.
- **Pooling without subscriptions.** The gateway spreads requests over the accounts that serve a
  model (`--route round-robin|least-used|weighted`, a `weight` and a `maxConcurrent` per account, a
  cooldown after a rate limit), mints a fresh key for an account that names a `tokenCommand` when an
  upstream refuses the old one, signs an account in through its provider's own device flow
  (`anvil login <account>`, token kept in `.anvil/gateway-tokens.json` and renewed with its refresh
  token), tracks what a plan allows in a window of time (a `quota` per account, counted from the
  usage ledger, an account that has spent it tried last) and shows the pool with `anvil pool`, but it
  does not hold a vendor subscription's session; `anvil route <claude|codex|gemini|opencode>` rewrites
  an installed agent's own configuration to point at the gateway and `anvil route <name> --restore`
  puts it back, but only for Claude Code, Codex, Gemini CLI and OpenCode, while Magpie pools Claude,
  ChatGPT, Copilot, Gemini and Grok subscriptions and rewrites the config of every agent it supports.
- **No plugin marketplace, no signed plugins, no telemetry.** Extensions are local modules.
- **A release still needs a person.** The packages are on npm under `@anvil-agent/*`, but they were
  published with a granular token from a workstation: trusted publishing from GitHub Actions is not
  set up yet, so a new version is still a local `pnpm -r publish`; see [ROADMAP.md](../ROADMAP.md).
- **List prices, not a bill.** A run prices the model it uses from the `prices` map in
  `.anvil/config.json`, from `--cost-input` and `--cost-output`, or from `.anvil/prices.json`, the
  table `anvil prices --sync` reads from a published source (`https://models.dev/api.json` by
  default); `anvil usage` prices the gateway's ledger from the same table. A model nobody priced
  reports no cost, and what a run reports is a list price, never what an account was actually
  charged.

## Sources

- Claude Code: `github.com/anthropics/claude-code` (`README.md`, `LICENSE.md`), `code.claude.com/docs/en/*`,
  `registry.npmjs.org/@anthropic-ai/claude-code`
- Codex CLI: `github.com/openai/codex` (`README.md`, `docs/install.md`, `docs/license.md`),
  `learn.chatgpt.com/docs/codex/*`, `registry.npmjs.org/@openai/codex`
- OpenCode: `opencode.ai/llms.txt`, `opencode.ai/docs/*.md`, `github.com/anomalyco/opencode`,
  `registry.npmjs.org/@opencode/cli`
- Gemini CLI: `github.com/google-gemini/gemini-cli` (`README.md`, `LICENSE`, `docs/**`),
  `registry.npmjs.org/@google/gemini-cli`
- Aider: `github.com/Aider-AI/aider` (`README.md`, `LICENSE.txt`), `pypi.org/pypi/aider-chat/json`
- Goose: `github.com/aaif-goose/goose` (`README.md`, `LICENSE`, `Cargo.toml`, `docs/providers.md`)
- Crush: `github.com/charmbracelet/crush` (`LICENSE.md`, `README.md`, `docs/**`),
  `crush.charm.land/llms-full.txt`, `registry.npmjs.org/@charmland/crush`
- Amp: `ampcode.com/llms.txt`, `ampcode.com/docs/markdown/*`, `registry.npmjs.org/@ampcode/{cli,sdk}`
- Hermes Agent: `github.com/NousResearch/hermes-agent` (`LICENSE`, `README.md`), `hermesagent.com`,
  `hermes-agent.nousresearch.com`
- T3 Code: `github.com/pingdotgg/t3code` (`README.md`, `TRADEMARK.md`, `docs/**`, `package.json`),
  `api.github.com/repos/pingdotgg/t3code`, `t3.codes`
- pi: `github.com/earendil-works/pi` (`LICENSE`, `packages/coding-agent/docs/{sessions,security}.md`),
  `registry.npmjs.org/@earendil-works/pi-coding-agent`, `github.com/earendil-works/pi/releases.atom`
- Orca: `github.com/stablyai/orca` (`LICENSE`, `README.md`), `orca.dev/docs`,
  `orca.dev/docs/agents/supported`, `orca.dev/docs/cli/worktree-checkpoints`,
  `github.com/stablyai/orca/releases.atom`
- Magpie: `github.com/yetone/magpie` (`LICENSE`, `README.md`, `docs/reference.md`),
  `proxy.golang.org/github.com/yetone/magpie/@latest`,
  `github.com/yetone/magpie-releases/releases.atom`, `usemagpie.ai`
