# Roadmap

English | [简体中文](ROADMAP.zh-CN.md)

Where Anvil goes next, in the order the work is planned. Everything under "Shipped" is in the
repository and covered by tests; the rest is design intent, and no item carries a date.

## Shipped

The gateway (three client protocols, failover, the model-switch gate), the kernel and its six
workspace tools, the session tree with resume, fork and an event log, automatic compaction, deferred
tool exposure, prompt cache breakpoints, a run budget, memory, skills, code mode, extensions,
worktree delegation, permission modes, MCP in both directions, project configuration with
`anvil init` and `anvil doctor`, provider presets, and the interactive `anvil chat`.
[README.md](README.md) describes each of them.

## Next

### 1. A local web UI (`apps/ui`, `anvil ui`)

The terminal is the only way to drive a run today. The first UI is deliberately small: a local HTTP
server with a single-page frontend that has no build step, so `anvil ui` opens a page in a browser
and nothing else has to be installed.

- The server listens on `127.0.0.1:8788` by default and serves one page plus a small JSON API:
  `GET /api/state` (working directory, model, permission mode, sessions), `GET /api/sessions/<id>`
  (the transcript, normalized for display), `GET /api/sessions/<id>/events` (the domain event log)
  and `POST /api/run`, which streams one run as server-sent events — `text`, `tool`, `domain`,
  `approval`, `result` and `error`.
- A tool call the permission mode does not allow on its own is asked about in the page: the run
  sends an `approval` event and waits until the page answers `POST /api/approvals/<id>` with `allow`
  or `deny`. Closing the connection cancels the run.
- The page shows the session list, the transcript with tool calls and their diffs, the event
  timeline, and the tokens and cost of the run. The composer sends a message with Enter and takes a
  newline with Shift+Enter.
- A session id taken from the URL is matched against `[A-Za-z0-9-]+` before it reaches
  `resolveSessionFile`, a request body is read up to a fixed limit, and the server never listens on
  a public interface unless it is asked to.
- Wiring: `anvil ui [--cwd <dir>] [--port <port>] [--host <host>]` in `apps/cli`, `@anvil/ui` added
  to `apps/cli/package.json` and to the root `package.json`, and `test/ui.test.ts` driving the server
  against the same fake gateway the other run tests use.

### 2. Workspace checkpoints and undo (`packages/checkpoints`)

A run that edits a file should be reversible without reaching for git.

- Every `write` and `edit` call is wrapped before the policy gate, so a call the policy refuses
  leaves no checkpoint behind. The wrapper copies the file as it was (or records that it did not
  exist) and appends `{ id, tool, path, createdAt, existed }` to
  `.anvil/checkpoints/<sessionId>/index.jsonl`; the copy is `<id>.bak` in the same directory.
- Ids are handed out by a promise queue, so parallel tool calls cannot take the same one.
- `undo(id?)` restores the newest checkpoint (or the one named), rewrites the index without it, and
  deletes the target file when the checkpoint says it did not exist.
- `RunOptions.checkpoints` turns the wrapper off, `RunResult.checkpoints` counts what it recorded,
  `anvil checkpoints` lists them, `anvil undo [--id <n>]` reverts one, and `/undo` does the same
  inside `anvil chat`.
- The package skeleton (`packages/checkpoints/package.json`, `src/index.ts`) exists but is not
  committed yet: `src/checkpoints.ts` is the first file to write, and it has to export
  `checkpointDir(cwd, sessionId)` for the CLI and the chat.

### 3. Retries in the client

A 429 or a 5xx from a provider ends the turn today. The client should retry with a bounded backoff,
honour `retry-after`, and give up with the same error a run reports now.

### 4. Hooks

Commands that run around a run's lifecycle — before a tool call, after a run finishes — configured
in `.anvil/config.json`, under the same rule extensions already follow: a hook that fails is
reported and skipped.

### 5. `anvil export`

Turn a session into something that can be read outside Anvil: a Markdown transcript, and a JSON dump
of its entries and events.

## Later

- A full web UI (React and Vite) with a file tree, a diff view, a terminal and cost charts.
- Desktop and mobile shells (Electron, Expo), with end-to-end encrypted sync between them.
- A published package on npm, so the gateway and the kernel can be used as libraries.

## Before the first public push

- Create the GitHub repository (`anvil`, or `anvil-agent` when the name is taken) and push `main`.
- Add the CI badge to both READMEs.
- Check that no commit carries an attribution trailer.

## Picking the work up

```bash
pnpm install                  # again after a new package is added, to relink the workspace
npx tsc --noEmit -p tsconfig.json
npx vitest run
```
