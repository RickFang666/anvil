# Roadmap

English | [简体中文](ROADMAP.zh-CN.md)

Where Anvil goes next, in the order the work is planned. Everything under "Shipped" is in the
repository and covered by tests; the rest is design intent, and no item carries a date.

## Shipped

The gateway (three client protocols, accounts read from a file with their keys in the environment,
failover, the model-switch gate, a per-account usage ledger that `anvil usage` prints and that
survives a restart), the kernel and its six
workspace tools, the session tree with resume, fork, search and an event log, workspace checkpoints and
undo, automatic compaction, deferred tool exposure, prompt cache breakpoints, a run budget, bounded
client retries, memory, skills, code mode, extensions, lifecycle hooks, worktree delegation, permission
modes, MCP in both directions (the workspace tools and the three read-only session tools served to
another agent), project configuration with `anvil init`, `anvil doctor` and a per-model price catalog
(`anvil prices`), provider
presets, the interactive `anvil chat`, the local web UI (`anvil ui`), `anvil export`
(Markdown transcript, or entries and events as JSON) with `anvil import` to read such a dump back,
and `anvil diff` (every path a session
changed, as a unified diff). The ACP agent (`anvil acp`, protocol version 1) lets an editor open
sessions, stream every message and tool call, ask for permission and replay a stored session, and a
client that advertises `fs.readTextFile`, `fs.writeTextFile` or `terminal` backs the run with its own
buffers, its own file history and its own terminal. An
upstream account can also speak Gemini `generateContent`, Bedrock Converse or Cohere Chat v2, through
the gateway or through `--provider gemini`, `--provider bedrock` and `--provider cohere`. The same
protocol runs the other way: the
agents listed under `agents` in `.anvil/config.json` are started as child processes and driven over
ACP by `delegate`, each in a worktree of its own, with reads, writes and commands going through Anvil
and the run's permission mode deciding what they may do (`anvil agents` lists them). A registry of
presets knows the ACP command, the install line and the sign-in step of Claude Code, Codex CLI,
GitHub Copilot CLI, Gemini CLI, Goose and OpenCode, so `anvil agents add <preset>` writes one into a
project, `anvil agents install <preset>` runs the install command the preset carries, and
`anvil agents check [name]` proves that it answers a handshake without sending a prompt,
and every delegation to an outside agent leaves a session of its own that `anvil sessions`,
`anvil events`, `anvil search` and `anvil export` read like any other run.
Every package
also builds to its own `dist` and
packs into a tarball that installs and runs on its own (`pnpm build`, `pnpm -r pack`), so the
libraries and the CLI can be used outside this repository.
[README.md](README.md) describes each of them.

## Next

### 1. The rest of the wire layer

Mistral's own dialect, so an account can speak every protocol OpenCode translates, and the
per-protocol details the canonical shape cannot carry yet.

### 2. A full web UI — on hold

React and Vite in place of the single page `anvil ui` serves today: a file tree, a diff view, a
terminal and cost charts, on the same JSON API and the same run stream. Paused for now; the work
above comes first.

## Later

- An OS-level sandbox for the workspace tools: Seatbelt on macOS, bubblewrap on Linux, a Windows
  sandbox, with the permission modes deciding which commands may leave it.
- Signing in to an outside agent from Anvil itself, instead of printing how to do it, and a view
  that shows several delegations side by side instead of one report at a time.
- Pooling of keys and subscriptions across accounts, the way a routing gateway does, on top of the
  usage ledger that already exists.
- Desktop and mobile shells (Electron, Expo), with end-to-end encrypted sync between them.
- A built-in price table, once a provider publishes prices in a form that can be read and checked
  instead of copied by hand.

## Before the first public push

- Create the GitHub repository (`anvil`, or `anvil-agent` when the name is taken) and push `main`.
- Publish the packages with `pnpm -r publish`, so `anvil` can be installed from npm.
- Add the CI badge to both READMEs.
- Check that no commit carries an attribution trailer.

## Picking the work up

```bash
pnpm install                  # again after a new package is added, to relink the workspace
npx tsc --noEmit -p tsconfig.json
npx vitest run
```
