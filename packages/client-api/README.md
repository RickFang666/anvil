# @anvil-agent/client-api

The control API of `anvil ui` as a typed client: every route as one method, the server-sent frames of a run as events, and a transport a desktop shell or a phone can replace.

## Install

npm install @anvil-agent/client-api

## Use

```ts
import { createClient, httpTransport } from "@anvil-agent/client-api";

const client = createClient(httpTransport({ base: "http://127.0.0.1:8788" }));
const state = await client.state();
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

- `createClient(transport)` returns the whole API: `state`, `startRun`, `runs`, `run`, `followRun`, `cancelRun`, `answerApproval`, `answerAsk`, `sessions`, `searchSessions`, `followSession`, `sessionTodos`, `sessionDelegations`, `sessionUsage`, `checkpoints`, `checkpointDiffs`, `undoCheckpoint`, `files`, `file`, `jobs`, `job`, `jobLog`, `cancelJob`, `schedule`, `gatewayHealth`, `gatewayModels`, `gatewayUsage`, `gatewayPool` and `refreshPool`. Every method takes an optional `AbortSignal`.
- `httpTransport({ base, token?, fetch? })` reaches the server over HTTP in a browser or in Node, sends `Authorization: Bearer` when the server was started with a token, and reads a stream with `fetch` and its own parser, so a frame a chunk cut in half is kept until the rest of it comes. A refusal becomes an `ApiError` with the status and the message the server sent.
- `Transport` is the seam a shell replaces: a desktop or a phone hands in its own `json` and `stream`, and the client above it does not change.
- `parseRunEvent(event, data)` reads one frame of a run: `text`, `tool-start`, `tool-end`, `domain`, `approval`, `ask`, `result`, `error`, `end`, and `other` for a frame a newer server sends. A frame that is not what it should be raises a `FrameError`.
- `SseParser` turns the text of a stream into whole `SseFrame`s: it keeps a partial frame, joins `data` lines, skips the comment a heartbeat is, and takes the `id` the server numbered a frame with, which is the sequence a client rejoins from.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
