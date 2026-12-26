<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-horizontal.svg">
    <img src="docs/assets/brand/logo-horizontal.png" width="300" alt="Anvil">
  </picture>
</p>

# Anvil

English | [简体中文](README.zh-CN.md)

[![CI](https://github.com/RickFang666/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/RickFang666/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.17-brightgreen)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

**Anvil is the open-source control plane for coding agents** — host Claude Code, Codex, Gemini CLI and OpenCode
beside Anvil's own MIT agent: one workspace, one session history, permission rules, checkpoints you can undo,
web/desktop/mobile clients, and a built-in local gateway that pools your keys, fails over on 429 and meters
every request.

Claude Code, Codex CLI, Gemini CLI and OpenCode keep their strengths; Anvil runs them beside Anvil's own agent — one
session history, one permission policy, one control API behind web, desktop and phone. The gateway is one module of it.

```bash
npm install -g @anvil-agent/cli
anvil demo --ui        # zero keys, zero config: http://127.0.0.1:8788/app/
# or without installing:  npx -y @anvil-agent/cli demo --ui
```

`anvil demo --ui` starts a gateway in front of a scripted upstream with two pooled accounts: the first answers `429`
once, the gateway fails over to the second, the turn writes and reads back a file, and the client opens on the session
with the gateway console beside it (`--open`, `--port`, Ctrl+C; nothing leaves your machine, the workspace is temporary).

![The gateway console in the Anvil client: Claude Code, Codex CLI, Gemini CLI and OpenCode, one click from the gateway](docs/screenshots/gateway-agents.png)

## Three things you can check yourself

- **Host the agents you already use beside Anvil's own.** `anvil agents add claude` writes a preset into `.anvil/config.json`
  (six checked presets: Claude Code, Codex CLI, Gemini CLI, OpenCode, Goose, Copilot). In the web client, pick that agent in
  the composer instead of "Anvil agent": the run streams live in the same conversation, approvals and questions are answered
  in place, and it is recorded as a session like any other. From a script, `POST /api/runs` with `{ prompt, agent }`; from
  the terminal, `anvil agents run <name> --prompt "<text>"`. An outside agent blocked by a deny rule: [docs/EVIDENCE.md](docs/EVIDENCE.md).
- **Rules, checkpoints and undo for your agent and the outside ones.** One ordered list of `allow` / `deny` /
  `ask` rules over tool, path and command decides what Anvil's own agent and an outside agent may write or run: a
  `deny` rule refuses even in `full-access`, and the event log names the rule. Every write is checkpointed, so
  `anvil diff` shows what changed and `anvil undo` puts a file back ([docs/EVIDENCE.md](docs/EVIDENCE.md)).
- **A built-in gateway: pool your keys, fail over on 429, see the bill.** Accounts in `.anvil/gateway.json` name the environment
  variable their key lives in, the models they serve, and optionally a weight, a concurrency limit, a quota window and aliases.
  Accounts that serve the same model or alias are a pool: a `429` or `5xx` benches an account for the cooldown or its
  `retry-after`, the response carries `x-anvil-account`, and `anvil usage` prices every attempt per account and model. Reproduce
  it with no key via `anvil demo`, or with your own keys in [docs/POOL-CLAUDE-CODE.md](docs/POOL-CLAUDE-CODE.md).

## What is in Anvil

### Control plane

- **Host other agents over ACP.** `anvil agents add <preset>` (claude, codex, copilot, gemini, goose, opencode),
  `anvil agents install` and `anvil agents login` run the preset's own commands; `anvil agents check` proves the
  ACP handshake without sending a prompt or spending anything.
- **One conversation, one session history.** In the web client's composer, pick a configured outside agent instead
  of "Anvil agent": its tool calls, approvals and questions arrive as the same stream as Anvil's own runs, and
  `POST /api/runs` with `{ prompt, agent }` starts the same run from a script (`anvil agents run <name> --prompt
  "<text>"` does it in the terminal). Every run, own or outside, lands in `.anvil/sessions`, where `anvil sessions`,
  `search`, `export`, `import` and `events` read it; own runs also resume and fork.
- **Worktree delegation, same policy.** `delegate` hands a worktree on an `anvil/<name>` branch to a subagent or an
  outside agent, which cannot delegate further; the parent merges or discards it. An outside agent's reads,
  writes, commands and permission requests are decided by the run's mode and rules; a refused call and its rule
  are in the event log and the delegation report. `anvil delegations` lists them; `anvil watch` prints as each
  starts and ends. `anvil run --background` detaches a run with a record and a log (`anvil jobs`, `jobs wait`,
  `jobs cancel`); `anvil schedule` runs prompts on a schedule.

### Own agent kernel

- **The agent loop.** Workspace tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`), code mode, subagents, a
  todo list the run keeps, `ask_user`, web fetch and search, images, and language-server diagnostics after every
  write and edit.
- **Context.** Project memory, skills, extensions, your own slash commands (`.anvil/commands`) and subagent
  profiles (`.anvil/subagents`), deferred tool exposure (`tool_search`), prompt-cache breakpoints, automatic
  compaction that never rewrites history, a token and cost budget, bounded retries.
- **Control and sessions.** Five permission modes (`read-only`, `plan`, `approval-required`, `auto-edit`, `full-access`)
  with a ceiling a sub-agent cannot widen; one ordered list of `allow` / `deny` / `ask` rules over tool, path and
  command; an approval gate; lifecycle hooks, including a `beforeTool` gate that may refuse a call; an opt-in OS
  sandbox (`--sandbox auto`: Seatbelt on macOS, bubblewrap on Linux; nothing on Windows, and it says so).
  Sessions are an append-only tree — resume, fork, search, export, import, an event log — with a copy before every
  write: `anvil diff`, `anvil undo`.
- **Interop and size.** MCP both ways (`anvil mcp` serves the workspace tools, three session tools, sessions as
  resources and the project's commands as prompts), ACP both ways (`anvil acp` for editors; `delegate` and
  `anvil agents` as a client). Kernel vendored from [pi](https://github.com/earendil-works/pi) (MIT), TypeScript,
  two runtime dependencies, no native modules, no telemetry.

### Gateway — one module, not the whole of it

The same gateway is the model layer for Anvil's own agent, for a routed Claude Code, Codex, Gemini CLI or OpenCode, and for outside agents.

- **Four client protocols in, seven upstream protocols out, from one adapter registry** — Anthropic Messages,
  OpenAI Chat Completions, OpenAI Responses and Gemini `generateContent` in; those plus Bedrock Converse, Cohere
  Chat v2 and Mistral Chat out. Claude Code can run on a DeepSeek, Kimi, GLM or OpenRouter key.
- **A pool of accounts with a priced ledger.** `.anvil/gateway.json` holds accounts naming `apiKeyEnv` (or a
  `tokenCommand`, or the provider's own device `login`), `models`, `aliases`, `weight`, `maxConcurrent` and a
  `quota` window; `route` is `order`, `round-robin`, `least-used` or `weighted`. A `429` or `5xx` benches an
  account for `cooldownSeconds` or its `retry-after` and moves the request to the next account; `x-anvil-account`
  says who served it, `anvil pool` shows who is cooling. Every attempt lands in `.anvil/gateway-usage.jsonl` (it
  survives restarts) and `anvil usage` prices it from `.anvil/prices.json` (`anvil prices --sync`) or the `prices`
  map in `.anvil/config.json`.
- **Point an installed agent at it, or use the console.** `anvil route claude --model <id>` writes only the
  gateway settings into `~/.claude/settings.json`, keeps the old file as `settings.json.anvil-backup`, and `--restore` puts it
  back (`codex`, `gemini`, `opencode` too). In `anvil ui`, the gateway button opens **Agents** (route or restore
  the four agents), **Accounts** (edit `.anvil/gateway.json`; keys stay in environment variables), **Routing**
  (strategy, cooldown, the live pool, key refresh) and **Usage**; a saved edit applies at once through
  `POST /admin/reload`.

```bash
anvil gateway --cwd <a project>                            # terminal 1: http://127.0.0.1:8787
anvil route claude --model <a model the gateway serves>    # point Claude Code at it
anvil chat --cwd <a project> --model <the same model>      # terminal 2: a session, or `anvil ui`
anvil usage                                                # what the gateway spent, per account and model
```

| Accounts | Routing | Usage |
| --- | --- | --- |
| ![Accounts tab: add, edit and delete the accounts of .anvil/gateway.json](docs/screenshots/gateway-accounts.png) | ![Routing tab: strategy, cooldown, the live pool and key refresh](docs/screenshots/gateway-routing.png) | ![Usage tab: what the gateway spent per account and model](docs/screenshots/gateway-usage.png) |
| Add, edit and delete the accounts of `.anvil/gateway.json`. | Strategy, cooldown, the live pool and key refresh. | What the gateway spent per account and model. |

[POOL-CLAUDE-CODE.md](docs/POOL-CLAUDE-CODE.md) is the 5-minute walkthrough (two keys, `anvil route claude`, a
429, the ledger, plus DeepSeek / Kimi / GLM / OpenRouter examples).

### Clients

- **Web — `anvil ui --cwd <a project>`.** A conversation per session under `/app/`: the answer streams in, tool
  calls fold into a group you open to read arguments, patch and result, approvals and questions are answered in
  place, a message sent mid-run steers or queues, and the panel shows the diff per file with the newest checkpoint
  undone in one click, the workspace files, and the tokens and cost. `Ctrl+B` hides sessions, `Ctrl+J` the panel,
  `Ctrl+I` focuses the composer, `Esc` stops the run.
- **Desktop and mobile.** `clients/desktop` is a Tauri 2 window that loads the client the server serves and runs
  no agent of its own. `clients/mobile` is a React Native + Expo app on the same control API: Connect, Sessions,
  Conversation (live, with approvals), Settings, Gateway. On the computer run
  `anvil ui --cwd <a project> --host 0.0.0.0 --token <token>`; on the phone side
  `pnpm -C clients/mobile start`, then scan the QR code with Expo Go on the same network.
- **One control API.** `@anvil-agent/client-api` wraps every route as a typed method; runs stream as server-sent
  events that resume from the last sequence seen. Web, desktop and mobile all speak it;
  [docs/CLIENT.md](docs/CLIENT.md) has every route.

![A session in the client, with a tool call opened and the changes it made beside it](docs/screenshots/client.png)

| A new session | The files of the workspace | Connect | Sessions | Conversation |
| --- | --- | --- | --- | --- |
| ![An empty session, with tasks to start from](docs/screenshots/client-empty.png) | ![The files panel, browsing the workspace](docs/screenshots/client-files.png) | ![Phone: connect screen](docs/screenshots/mobile-connect.png) | ![Phone: sessions screen](docs/screenshots/mobile-sessions.png) | ![Phone: conversation screen](docs/screenshots/mobile-conversation.png) |

## How it compares

Anvil was built against Claude Code, Codex CLI, OpenCode, Gemini CLI, Aider, Goose, Crush, Amp, Hermes Agent,
T3 Code, pi, Orca and Magpie. The short version:

| Tool | Hosts other agents | Rules on outside agents | Checkpoints / undo | Key pool + 429 failover | Priced ledger | License |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | No — own agent, subagents | n/a | `/rewind` | No — Anthropic only, fallback model | `/usage`, `/cost` | Proprietary |
| Codex CLI | No — own agent | n/a | None built in | No — OpenAI only | `/status`, `/usage` | Apache-2.0 |
| OpenCode | No — own agent | n/a | `/undo`, `/redo`, snapshots | No | Per-message cost, `stats` | MIT |
| pi | No — own agent; no sub-agents | n/a | Editor-text undo; git via extension | No | Footer usage and cost | MIT |
| Hermes Agent | No — hosts no other agents' runtimes | Hooks trusted by placement | Opt-in, off by default | None found | Not confirmed | MIT |
| T3 Code | Yes — Claude Code, Codex, Cursor, OpenCode, pi and more | Not confirmed | Claimed, details not confirmed | No — drives your existing logins | Claimed, not confirmed | MIT + trademark policy |
| Orca | Yes — runs the CLIs you already use side by side | Yolo by default | Worktree status comments | Account hot-swap; model failover not confirmed | Local price table, "not a live bill" | MIT |
| Magpie | No — config host, no agent or sessions | n/a | None | Yes — keys and subscriptions, routing groups | Tokens, cost, quota windows | MIT |
| **Anvil** | **Yes — Claude Code, Codex, Gemini CLI, OpenCode, Goose, Copilot over ACP** | **Yes — same allow/deny/ask rules; deny wins in full-access** | **Every write, `anvil diff`, `anvil undo`** | **Yes — your keys, 429 failover, weights, concurrency, cooldown, quota, aliases** | **`anvil usage`, per account and model** | **MIT** |

Every fact, its source and the long form are in [docs/COMPARISON.md](docs/COMPARISON.md); read
[Where Anvil is behind](docs/COMPARISON.md#where-anvil-is-behind) before you decide.

## What Anvil is not

- **Not a subscription pool and not a way around a provider's terms.** Anvil pools only your own API keys, a `tokenCommand` that mints a fresh key, or a provider's own device sign-in. It does not read Claude Code's or Codex's login state, imitate OAuth clients, or promise free Claude.
- **Not a hosted service and not a cloud relay.** The gateway and UI bind to loopback by default. `--host 0.0.0.0` needs `--token`; anything beyond your LAN is yours to carry over Tailscale or SSH. No telemetry, no account, no Anvil server.
- **Not an installed app yet.** The desktop shell and the phone app build from source; there are no signed installers or push notifications yet. The browser client is the finished surface.
- **Not a finished Orca or T3 Code replacement yet.** No Slack, Linear or GitHub bots, no QR pairing or push notifications, and no TUI — the [roadmap](ROADMAP.md) lists the order (pairing, worktree-per-thread and PR, a needs-you inbox).
- **Not a sandbox on Windows.** `--sandbox auto` is opt-in and wraps the local shell in Seatbelt or bubblewrap; on Windows it reports that it cannot enforce one.
- **Not a bill, and not a benchmark contender.** `anvil usage` prices list rates from your price table, not what your provider charged; Anvil does not compare task scores with other agents, it measures its own gateway overhead only ([docs/EVIDENCE.md](docs/EVIDENCE.md)).

## Install and commands

```bash
npm install -g @anvil-agent/cli   # Node 22.17 or newer
anvil demo [--ui]                 # no key: one whole turn through the kernel, in the terminal or the browser
anvil init                        # a starter .anvil/config.json, .anvil/.gitignore and AGENTS.md
anvil doctor                      # node, config, model access, gateway and routes, git, sandbox, MCP
anvil gateway --cwd <dir>         # the gateway: accounts from .anvil/gateway.json, or --upstream <url>
anvil route claude --model <id>   # point Claude Code at the gateway (codex, gemini, opencode too)
anvil usage                       # what the gateway spent per account and model; anvil pool for the live pool
anvil chat                        # an interactive session; /help lists the slash commands
anvil ui                          # the local client at http://127.0.0.1:8788/app/
anvil sessions                    # what runs recorded; anvil run --resume <id> continues one, --fork branches
anvil diff                        # what the last run changed; anvil undo puts a file back
anvil agents add <preset>         # add Claude Code, Codex CLI, Gemini CLI, OpenCode, Goose or Copilot over ACP
anvil agents run <name> --prompt "<text>"  # hand one prompt to a configured outside agent, under the project's rules
anvil mcp                         # serve the workspace tools to another agent over MCP
anvil acp                         # let an editor drive Anvil over the Agent Client Protocol
```

From a clone, `pnpm install` then `pnpm anvil <command>` runs the same CLI. Every command and flag:
[docs/COMMANDS.md](docs/COMMANDS.md).

## Documentation

| Page | What it covers |
| --- | --- |
| [POOL-CLAUDE-CODE.md](docs/POOL-CLAUDE-CODE.md) | 5 minutes: two keys, a gateway, `anvil route claude`, a 429, the priced ledger. |
| [EVIDENCE.md](docs/EVIDENCE.md) | Four reproducible proofs: 429 failover, a deny rule on an outside agent, undo, gateway overhead. |
| [QUICKSTART.md](docs/QUICKSTART.md) | From a key to a gateway in front of several accounts. |
| [COMMANDS.md](docs/COMMANDS.md) | Every command with a one-line comment. |
| [CLIENT.md](docs/CLIENT.md) | The client under `/app/`, the desktop shell, the phone app and the control API. |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | What each part does, and the package table. |
| [EXTENDING.md](docs/EXTENDING.md) | Extensions, hooks, rules, commands, subagents, MCP, language servers, delegation. |
| [ACP.md](docs/ACP.md) | Anvil as an ACP agent for editors, and as an ACP client. |
| [COMPARISON.md](docs/COMPARISON.md) | Anvil against the other agent tools, with sources and where Anvil is behind. |
| [ROADMAP.md](ROADMAP.md) | What comes next; the machine-readable summary is [llms.txt](llms.txt). |

Most pages have a Simplified Chinese version beside them (`*.zh-CN.md`); [EVIDENCE.md](docs/EVIDENCE.md) is English only for now.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the package layout, conventions and what CI runs ([CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) is the same in Chinese). Issues and pull requests have templates under `.github`. [SECURITY.md](SECURITY.md) says how to report a vulnerability privately and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) is the short set of rules everyone agrees to; both have a Chinese version beside them.

## Attribution

Anvil vendors parts of [pi](https://github.com/earendil-works/pi) (MIT, © Earendil Inc.); see `NOTICE` and `vendor/pi-LICENSE` for the exact files. Apart from those, Anvil contains no third-party source code: the other tools named in this README and in [docs/COMPARISON.md](docs/COMPARISON.md) are referenced for feature comparison only, and their names and logos are not used.

## License

MIT. See `LICENSE`.
