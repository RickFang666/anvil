# Anvil

English | [简体中文](README.zh-CN.md)

[![CI](https://github.com/RickFang666/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/RickFang666/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.17-brightgreen)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

An agent kernel with a protocol-translating model gateway in front of it. One gateway speaks every
client protocol, pools your accounts and prices what they spend; one kernel runs the agent loop on top
of it, with sessions you can resume and fork, checkpoints you can undo, and tools that stay inside
your permission rules.

## Install

```bash
npm install -g @anvil-agent/cli
anvil demo
```

No key and no configuration: `anvil demo` puts a gateway in front of a scripted upstream and runs one
whole turn through the kernel — a tool call that writes a file, a tool call that reads it back, the
answer, the session it recorded and the tokens it spent — and leaves the workspace on disk.

![anvil demo](docs/demo.svg)

From a clone the same two commands are `pnpm install` and `pnpm anvil demo`. For a real provider,
`anvil gateway --upstream <a provider's base url>` in one terminal and `anvil chat` or `anvil ui` in
another; [docs/QUICKSTART.md](docs/QUICKSTART.md) walks from a key to a gateway in front of several
accounts, an installed agent pointed at it, and the ledger of what it spent.

## The client

`anvil ui` serves a conversation rather than a dashboard. One session is one thread: the answer streams
in, the tool calls that follow each other fold into a group you open to read the arguments, the patch and
the result, an approval or a question is answered where it appears, and a message sent while the run
works either steers it or waits for the turn to end.

![A session in the client, with a tool call opened and the changes it made beside it](docs/screenshots/client.png)

| A new session | The files of the workspace |
| --- | --- |
| ![An empty session, with tasks to start from](docs/screenshots/client-empty.png) | ![The files panel, browsing the workspace](docs/screenshots/client-files.png) |

- **Sessions on the left**, newest first, grouped by day and searchable; `Ctrl+B` hides the column.
- **The run in the middle**: text as it streams, the reasoning behind a fold, tool calls with their
  arguments, patch and result, and the todo list the run keeps. It follows the newest row until you
  scroll away, and one button brings you back.
- **Approvals and questions in place**: allow once, allow for the session or deny, with a note for the
  run; answer a question with a choice, in your own words, or not at all.
- **A run you can steer**: a message sent during a run turns it or queues a follow-up for the end of the
  turn, and `Esc` stops it.
- **A panel on the right**: what the session changed, as a diff per file with the newest checkpoint
  undone in one click, the files of the workspace, and the tokens and cost it spent; `Ctrl+J` hides it.
- **The model and the permission mode** are chosen beside the composer and remembered; `Ctrl+I` focuses
  the box, `Enter` sends and `Shift+Enter` starts a line.
- **It picks up where it left off**: the address bar carries the session, a reload reopens it, a run that
  is still working is joined, and a stream the server no longer holds says so instead of losing rows.

```bash
anvil ui --cwd <a project>      # then open http://127.0.0.1:8788/app/
```

`clients/desktop` opens the same client in a Tauri 2 window, and [docs/CLIENT.md](docs/CLIENT.md) covers
the control API behind it — the one a script or a phone drives.

## Why Anvil

- **The gateway is part of the product, not a setting.** One HTTP surface accepts Anthropic Messages,
  OpenAI Chat Completions, OpenAI Responses and Gemini `generateContent`, translates each request into
  the upstream's own protocol — also Bedrock Converse, Cohere Chat v2 and Mistral's dialect — and
  streams the answer back in the client's. Accounts read from a file form a pool: they fail over,
  cool down, respect a concurrency limit and a quota, and every request lands in a usage ledger that
  `anvil usage` prices per model.
- **Other agents can run on it, and it can run them.** An installed Claude Code, Codex, Gemini CLI or
  OpenCode can point at the gateway (`anvil route <agent>`), and Anvil can hand a worktree to an
  outside agent over ACP while its own permission rules still decide what that agent may write or run.
- **Keys stay yours.** A key lives in an environment variable, or is minted by a command when it
  expires, or comes from a provider's own device sign-in; nothing has to be pasted into a file.
- **A run leaves a trail you can replay.** The session is an append-only tree you can resume, fork,
  search, export and import, and every write is checkpointed, so `anvil diff` shows what changed and
  `anvil undo` puts it back.
- **A client, not only a page.** `anvil ui` serves a React client under `/app/`: a conversation per
  session, with the tool calls, approvals and questions of the run in it, the sessions of the workspace
  on the left and what the run changed on the right. It speaks a control API that
  `@anvil-agent/client-api` wraps as typed methods, `clients/desktop` puts it in a Tauri 2 window that
  loads it from the server, and a phone or a script of your own drives the same routes.
- **Small and local.** MIT, TypeScript, two runtime dependencies (`diff` and `partial-json`), no native
  modules, no account, no telemetry — a CLI, a local web UI, MCP in both directions and an ACP agent
  for editors.

## What's in the box

| Area | What you get |
| --- | --- |
| Gateway | Four client protocols in, seven upstream dialects out; pooled accounts with failover, cooldown, concurrency and quotas; model aliases; a model-switch gate; a usage ledger that `anvil usage` prices. |
| Agent loop | Workspace tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`), code mode, subagents, a todo list, a question the run can ask, web fetch and search, images, language-server diagnostics. |
| Context | Project memory, skills, extensions, your own slash commands, deferred tool exposure, prompt cache breakpoints, automatic compaction, a token and cost budget, bounded retries. |
| Sessions | An append-only tree: resume, fork, search, export, import, an event log, and checkpoints behind `anvil diff` and `anvil undo`. |
| Control | Permission modes and rules, an approval gate, lifecycle hooks, an opt-in OS sandbox for shell commands. |
| Interop | MCP client and server, an ACP agent for editors, and outside agents that either run on the gateway or take a worktree as a delegate. |
| Interfaces | `anvil chat`, `anvil run`, the local web UI (`anvil ui`) with its conversation client under `/app/`, a Tauri 2 desktop shell around that client, scheduled runs and background jobs. |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) goes through each part, file by file, and lists every
package.

## The commands, in one screen

```bash
anvil demo                        # no key: one whole turn through the kernel
anvil init                        # a starter .anvil/config.json, .anvil/.gitignore and AGENTS.md
anvil doctor                      # node, config, model access, git, the sandbox, MCP
anvil gateway --upstream <url>    # the gateway, in front of one provider or a pool of accounts
anvil chat                        # an interactive session; /help lists the slash commands
anvil ui                          # the local UI: the client under /app/, and / sends you there
anvil sessions                    # what runs recorded; anvil run --resume <id> continues one, --fork branches
anvil diff                        # what the last run changed; anvil undo puts a file back
anvil route claude                # point an installed agent at the gateway (codex, gemini, opencode too)
anvil mcp                         # serve the workspace tools to another agent over MCP
anvil acp                         # let an editor drive Anvil over the Agent Client Protocol
```

Every command with its flags: [docs/COMMANDS.md](docs/COMMANDS.md).

## Extending it

An extension adds tools and prompts, a hook runs on a lifecycle event, a permission rule allows,
denies or asks, and a project can define its own slash commands and subagents; MCP servers and
language servers plug in, and a worktree can be handed to an outside agent.
[docs/EXTENDING.md](docs/EXTENDING.md) shows each one.

## How it compares

Anvil was built against Claude Code, Codex CLI, OpenCode, Gemini CLI, Aider, Goose, Crush, Amp, Hermes
Agent, T3 Code, pi, Orca and Magpie. [docs/COMPARISON.md](docs/COMPARISON.md) compares them feature by
feature, says which source each fact came from, and lists where Anvil is still behind.

## Documentation

| Page | What it covers |
| --- | --- |
| [QUICKSTART.md](docs/QUICKSTART.md) | From a key to a gateway in front of several accounts. |
| [COMMANDS.md](docs/COMMANDS.md) | Every command with a one-line comment. |
| [CLIENT.md](docs/CLIENT.md) | The conversation client `anvil ui` serves under `/app/`, the desktop shell around it, and the control API behind it. |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | What each part does, and the package table. |
| [EXTENDING.md](docs/EXTENDING.md) | Extensions, hooks, rules, commands, subagents, MCP, language servers, delegation. |
| [ACP.md](docs/ACP.md) | Anvil as an ACP agent for editors, and as an ACP client. |
| [COMPARISON.md](docs/COMPARISON.md) | Anvil against the other agent tools. |
| [ROADMAP.md](ROADMAP.md) | What comes next. |

Every page has a Simplified Chinese version beside it.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the package layout, the conventions and what CI
runs on every push and pull request; [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) is the same page
in Chinese. [ROADMAP.md](ROADMAP.md) lists what comes next, and
[ROADMAP.zh-CN.md](ROADMAP.zh-CN.md) is the same page in Chinese. Issues and pull requests have
templates under `.github`. [SECURITY.md](SECURITY.md) says how to report a vulnerability without
making it public, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) is the short set of rules everyone
who takes part agrees to; both have a Chinese version beside them.

## Attribution

Anvil vendors parts of [pi](https://github.com/earendil-works/pi) (MIT, © Earendil Inc.); see
`NOTICE` and `vendor/pi-LICENSE` for the exact files. No code comes from T3 Code, Orca, Magpie,
OpenCode or Hermes Agent — their designs informed the architecture only.

## License

MIT. See `LICENSE`.
