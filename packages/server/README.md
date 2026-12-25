# @anvil-agent/server

The composition root for one agent run: a model pointed at the gateway, the workspace tools, memory, skills, MCP servers, policy and hooks, and a session that records every message the run produces. `anvil run`, `anvil chat` and the web UI all go through `runPrompt`.

## Install

npm install @anvil-agent/server

## Use

```ts
import { runPrompt } from "@anvil-agent/server";

const result = await runPrompt({
	cwd: process.cwd(),
	prompt: "Read package.json and say which package this is.",
	gatewayUrl: "http://127.0.0.1:8787",
	model: "mock-anthropic",
	permissionMode: "read-only",
	onTextDelta: (delta) => process.stdout.write(delta),
});

console.log(`\nsession ${result.sessionId} -> ${result.sessionFile}`);
console.log(`${result.stopReason}, ${result.usage.totalTokens} tokens`);
```

- `runPrompt(options)` needs `cwd`, `prompt`, `model` and either `gatewayUrl` or `provider`; `model` is the id of a model that gateway serves. Everything else has a default: memory, skills, extensions, the web tools, the `code` and `todo_write` tools, deferred MCP tools, compaction, prompt caching, checkpoints and retries are on, and `delegate` is on when the workspace is inside a git repository.
- `RunOptions` carries the switches for those pieces (`memory: false`, `tools: ["read", "write"]`, `deferTools`, `budget`, `permissionMode`, `sandbox`, `hooks`, `mcp`, `lsp`, `onApproval`, `onAsk`, `onEvent`, `onDomainEvent`). `RunResult` reports what the run ended with: the session id and file, the text, the stop reason, the usage, the permission denials, the deferred tools, the worktrees, the todos, and everything that failed to load.
- `createOrchestrationTools(options)` returns the `delegate`, `worktree_merge` and `worktree_discard` tools: a self-contained task goes to a sub-agent working in a git worktree of its own, either Anvil's own kernel or an outside agent that speaks ACP.
- `recordOutsideRun(input)` writes what an outside agent did as a session of its own, so `anvil sessions`, `anvil events`, `anvil search` and `anvil export` read it like any other run.
- The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
