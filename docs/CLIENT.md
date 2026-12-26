# The client

English | [简体中文](CLIENT.zh-CN.md)

`anvil ui` serves a client under `/app/`: one conversation per session over the control API, written in
React and built by Vite. This page says how to open it, what each part of it does, which routes it talks
to, and how another program — a desktop shell, a phone, a script of your own — drives the same API.

## Open it

```bash
anvil ui --cwd <a project>      # then open http://127.0.0.1:8788/app/
```

The `@anvil-agent/ui` package ships the built client, so an installed `anvil ui` serves it without a
flag and prints where it is. `--assets <dir>` serves another build, `--port <port>` moves the
server, and a `--host` that is not loopback needs `--token <token>`: every route under `/api` then
wants it as `Authorization: Bearer <token>`. The client's own files are served without one, because
a browser has to load them before it can carry a token and they hold no workspace data. A server that
has a client sends `/` to `/app/`; one that ships none serves a single built-in page at `/` instead, so
an older package still opens.

From a clone, `pnpm build:client` builds `clients/web` into `apps/ui/client` first, and
`pnpm -C clients/web dev` serves it from Vite with `/api` proxied to a server on port 8788.

## The desktop shell

`clients/desktop` is that shell: a Tauri 2 window that asks which `anvil ui` to talk to, remembers the
answer, and then shows the client that server serves under `/app/`. It runs no agent of its own — the
kernel, the gateway and the workspace stay in the process the CLI started — and it carries no copy of
the client, so a shell and a server of different versions still agree.

```bash
pnpm anvil ui --cwd <a project>             # terminal 1: the server, and the client it serves
cd clients/desktop/src-tauri && cargo run   # terminal 2: the shell
```

The window asks for the server's address and, when the server was started with `--token`, for that
token; both are kept in `connection.json` in the application's own configuration directory, so the
next start has them filled in and deleting that file asks again. It needs a Rust toolchain, and on
Windows the WebView2 runtime that Windows 11 already carries. Bundling is off in `tauri.conf.json`
until a release decides its icons and its signing.

## What the client shows

| Part | What it does |
| --- | --- |
| The conversation | The rows of the session: what you sent, the answer as it streams with its reasoning behind a fold, the tool calls that followed each other as one group you open to read the arguments, the patch and the result, the approvals and questions of the run, and the notices it raised. It follows the newest row until you scroll away, and a button brings you back. |
| The composer | Starts a run, or sends a message to the one at work — `steer` turns it, `followUp` waits for the turn to end. The model and the permission mode are picked beside it and remembered, and the todo list the run keeps sits above it. |
| The sessions | Every session of the workspace, newest first, grouped by day, with a search over their titles. |
| The panel | What the session changed, as a diff per file with the newest checkpoint undone in one click; the files of the workspace, one directory and one text file at a time; the tokens and the cost the session spent. |

`Ctrl+B` hides the sessions, `Ctrl+J` the panel, `Ctrl+I` focuses the composer and `Esc` stops the run.
The address bar carries `?session=<id>`, so a reload or a link comes back to the same session, and
`?run=<id>` follows a run on its own. Opening a session another run still holds joins that run instead of
refusing it, and a stream the server no longer holds says which frames it lost and offers a reload.

## The control API

Everything the client does is one of these routes, under the same origin as the client itself.

| What | Route |
| --- | --- |
| The server's state | `GET /api/state` — the workspace, the model and the permission mode a run starts with, and the sessions. |
| Start a run | `POST /api/runs` with `{ prompt, model?, permissionMode?, resume?, fork?, forkEntry?, images? }`; answers `201 { runId }`, or `409 { error, runningRunId }` when the session it resumes is already at work. |
| The runs it keeps | `GET /api/runs`, `GET /api/runs/<id>` — what each was asked, how it stands, and which frames it still holds. |
| Follow a run | `GET /api/runs/<id>/stream?since=<n>` — server-sent events, from the sequence `n` on. |
| Stop a run | `POST /api/runs/<id>/cancel`. |
| Queue a message | `POST /api/runs/<id>/messages` with `{ text, mode?: "steer" \| "followUp" }`; answers `202 { id, mode }`. `steer` turns the run, `followUp` waits for the turn it is in to end. |
| Answer an approval | `POST /api/runs/<id>/approvals/<aid>` with `{ decision: "allow" \| "deny", scope?: "once" \| "session", comment? }`; `session` allows that tool and effect for the rest of the session. |
| Answer a question | `POST /api/runs/<id>/asks/<qid>` with `{ answer? }`; no answer lets the run go on with what it assumed. |
| Sessions | `GET /api/sessions`, `GET /api/sessions?q=<text>`, `GET /api/sessions/<id>/tail?since=<n>`, `GET /api/sessions/<id>/transcript?entry=<id>` — the branch from the root to that entry, every entry with its id — and `GET /api/sessions/<id>/todos`, `/delegations` and `/usage`. |
| Models | `GET /api/models` — what the gateway serves, or the one model the server was started with when there is no gateway. |
| Checkpoints | `GET /api/checkpoints?session=<id>`, `GET /api/checkpoints/diff?session=<id>`, `POST /api/checkpoints/undo` with `{ session, id? }`. |
| Files | `GET /api/files?path=<path>` for one directory, `GET /api/file?path=<path>` for one text file. |
| Jobs | `GET /api/jobs`, `GET /api/jobs/<id>`, `GET /api/jobs/<id>/log`, `POST /api/jobs/<id>/cancel`. |
| Schedule | `GET /api/schedule`. |
| Gateway | `GET /api/gateway/health`, `/api/gateway/models`, `/api/gateway/usage`, `/api/gateway/pool`, and `POST /api/gateway/pool/refresh` with `{ id? }`. |

A refusal answers with its status and a body of `{"error": "..."}`.

## A run's stream

The frames of a run are `text` (`{ delta }`), `tool` (`{ toolCallId, toolName, phase?, args?, result?, isError?, durationMs? }`),
`domain` (`{ type, ... }`, what the run did to the session), `approval` (`{ id, tool, effect?, mode?, params? }`),
`approval-resolved` (`{ id, decision, scope, comment?, auto? }`, how an approval was settled — `auto` when a session
that already allowed the call needed no answer), `queue` (`{ id, text, mode }`, a message the client sent while the
run worked), `ask` (`{ id, question, choices? }`), `result`, `error` (`{ message }`) and `end`
(`{ status, sessionId?, error? }`). Each frame carries the sequence number the server gave it as the
`id` of the event, so a client that loses the stream asks for `since=<the last sequence it read>`
and gets the frames after it; a run summary's `firstSeq` and `lastSeq` say which ones it still holds,
and `droppedThrough` the newest sequence the server no longer keeps. A client that asks for frames
the server dropped is told so with a `gap` frame (`{ from, to }`) instead of missing them in silence.

An approval or a question holds the run until the client answers it, so a client that shows neither
leaves the run waiting.

## Drive it from a program

`@anvil-agent/client-api` is the control API as a typed client: every route is one method, and a
run's frames arrive as events.

```ts
import { createClient, httpTransport } from "@anvil-agent/client-api";

const client = createClient(httpTransport({ base: "http://127.0.0.1:8788" }));
const { runId } = await client.startRun({ prompt: "what does this project do?" });

await client.followRun(
	runId,
	0,
	(event) => {
		if (event.kind === "text") process.stdout.write(event.delta);
		if (event.kind === "approval") console.log(`\n${event.approval.tool} wants to run`);
	},
	AbortSignal.timeout(120_000),
);
```

- `httpTransport({ base, token?, fetch? })` reaches the server over HTTP in a browser or in Node,
  sends the token when the server was started with one, and reads a stream with its own parser, so a
  frame a chunk cut in half is kept until the rest of it comes. A refusal becomes an `ApiError` with
  the status and the message the server sent.
- `Transport` is the seam a shell replaces: a desktop or a phone hands in its own `json` and
  `stream`, and the client above it does not change.
- `parseRunEvent(event, data)` reads one frame, and keeps a frame it does not know as `other`, so a
  newer server is not a broken one. A frame that is not what it should be raises a `FrameError`.
- `SseParser` turns the text of a stream into whole frames: it keeps a partial one, joins `data`
  lines, skips the comment a heartbeat is, and takes the `id` the server numbered a frame with.

## Where the code is

- `clients/web` — the client: `src/client.ts` builds it from `@anvil-agent/client-api`, `src/store.ts`
  holds what it shows, `src/components` one file per part, and Tailwind for the styling. The bundle loads
  no inline script or style, which is what the server's content security policy allows.
- `packages/client-api` — the typed client, its HTTP transport, its frame parser, and `conversation.ts`:
  the rows a client shows, as a pure reducer over a run's frames and over a transcript.
- `apps/ui` — the server: the control API under `/api`, the client's files under `/app/`, and the
  built-in page at `/` for a build that carries no client.
- `clients/desktop` — the Tauri 2 shell around the client: `shell/` is the connect screen, and
  `src-tauri/` the application, its window and its two commands.
- `experiments/nsh-client` — a native Rust client over the same API, kept as an experiment.

## What comes next

A phone client loads this same client instead of a copy of it; [ROADMAP.md](../ROADMAP.md) lists the
order the work is planned in.
