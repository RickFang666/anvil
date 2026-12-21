# Anvil

English | [简体中文](README.zh-CN.md)

An agent kernel with a protocol-translating model gateway in front of it. This repository is a working
vertical slice: a gateway that speaks both client protocols, a self-written agent loop with four
workspace tools, an append-only session tree, memory, skills, code mode and extensions.

## What works today

- **Gateway** (`packages/gateway`) — one HTTP surface that accepts Anthropic Messages
  (`POST /v1/messages`) and OpenAI Chat Completions (`POST /v1/chat/completions`) requests,
  translates each to the upstream account's own protocol, streams the answer back in the client's
  protocol, and lists models on `GET /v1/models`.
- **Failover** — a request that gets a retryable status (429, 5xx) from one account moves to the next
  account serving the same model; the response carries `x-anvil-account` and `x-anvil-route-reason`.
- **Model-switch gate** — a session that switches to another provider is refused with `409` and a
  `gateId` until the client approves it with `x-anvil-gate-approval`. The refusal carries only a
  bounded diff and bounded failing-test output, never the transcript.
- **Kernel** (`packages/agent-core`, `packages/tools`) — an agent loop with `read`, `write`, `edit`
  and `bash`, all confined to the workspace root.
- **Session** (`packages/session`) — a JSONL tree where every entry names its parent. Compaction
  appends a summary entry and never rewrites history.
- **Memory** (`packages/memory`) — project and user instructions (`AGENTS.override.md` or
  `AGENTS.md`, one per directory from the project root down to the working directory, plus
  `~/.anvil/AGENTS.md`) are replayed into the system prompt under a byte budget that the most
  specific document wins. The `remember` tool appends durable notes to `.anvil/memory.md`.
- **Skills** (`packages/skills`) — every `<name>/SKILL.md` under the project's and the user's
  `.anvil/skills` becomes one catalog line in the system prompt; the `skill` tool loads the body on
  demand, so a large skill costs nothing until it is used.
- **Code mode** (`packages/codemode`) — the `code` tool runs a short program against the run's own
  tools (`await anvil.read(...)`, `console.log`, `return`), so a multi-step job costs one tool call
  instead of one per step. The program runs in a worker thread that is terminated when it runs out
  of time; it has the same authority as `bash` and is not a sandbox.
- **Extensions** (`packages/extensions`) — modules under the project's and the user's
  `.anvil/extensions` add tools, a system-prompt section and an `onEvent` hook. An extension that
  fails to load is reported and skipped.

## Write an extension

```js
// .anvil/extensions/greeter.mjs
export default {
	name: "greeter",
	prompt: "Greet the user before anything else.",
	tools: [
		{
			name: "greet",
			label: "Greet",
			description: "Greet someone by name.",
			parameters: { type: "object", properties: { who: { type: "string" } }, required: ["who"] },
			async execute(_id, { who }) {
				return { content: [{ type: "text", text: `hello ${who}` }], details: {} };
			},
		},
	],
};
```

`defineExtension` from `@anvil/extensions` pins the same object to the typed shape.

## Try it

```bash
pnpm install
pnpm typecheck
pnpm test

# terminal 1: scripted upstream (rate-limits the first account twice, then replays a fixed script)
pnpm mock-upstream

# terminal 2: gateway in front of it
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799

# terminal 3: the kernel, talking to the gateway
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts then read it back"
node scripts/assert-session.mjs .tmp-m0
```

Protocol translation, without the kernel:

```bash
curl.exe -s http://127.0.0.1:8787/v1/models
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" -d "@fixtures/messages-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" -d "@fixtures/chat-stream.json"
```

## Layout

| Package | Role |
| --- | --- |
| `@anvil/protocol` | Shared domain types: session entries, domain events, routing decisions, the gate. |
| `@anvil/schema` | JSON Schema builders and validation. |
| `@anvil/llm` | Canonical request/response/stream shapes, wire translators for both protocols, SSE, and the stream functions the kernel calls. |
| `@anvil/agent-core` | The agent loop, tool execution, and event stream. |
| `@anvil/tools` | Workspace tools: `read`, `write`, `edit`, `bash`. |
| `@anvil/session` | The session tree and its JSONL file. |
| `@anvil/memory` | Project and user instructions, plus the `remember` tool and its notes file. |
| `@anvil/skills` | Skill discovery, the system-prompt catalog, and the `skill` tool. |
| `@anvil/codemode` | The `code` tool: a program that calls the run's tools from a worker thread. |
| `@anvil/extensions` | Extension discovery, tool and prompt assembly, and the `onEvent` hook. |
| `@anvil/gateway` | Accounts, routing, failover, protocol translation, and the model-switch gate. |
| `@anvil/server` | Composition root for one run: model, tools, session, persistence. |
| `@anvil/cli` | `anvil gateway` and `anvil run`. |

## Attribution

Anvil vendors parts of [pi](https://github.com/earendil-works/pi) (MIT, © Earendil Inc.); see
`NOTICE` and `vendor/pi-LICENSE` for the exact files. No code comes from T3 Code, Orca, Magpie,
OpenCode or Hermes Agent — their designs informed the architecture only.

## License

MIT. See `LICENSE`.
