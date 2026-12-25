# @anvil-agent/hooks

Commands a workspace runs around the agent's own lifecycle: before and after every tool call, and once the run is over. A hook observes and cannot fail a run; a `beforeTool` hook that asks to be a gate is the one exception and may refuse the call.

## Install

npm install @anvil-agent/hooks

## Use

The `hooks` setting of `.anvil/config.json` is an array of hook objects; `parseHookConfigs` validates it and `runHooks` runs the hooks of one event:

```ts
import { parseHookConfigs, runHooks } from "@anvil-agent/hooks";

const hooks = parseHookConfigs([
  { event: "afterTool", tools: ["write", "edit"], command: "pnpm prettier --write ." },
  { event: "runFinished", command: "node scripts/notify.mjs", timeoutSeconds: 10 },
]);

const runs = await runHooks({
  event: "afterTool",
  sessionId: "session-1",
  cwd: process.cwd(),
  tool: "write",
  toolCallId: "call-1",
  args: { path: "src/index.ts" },
  hooks,
});

for (const run of runs) console.log(run.hook.command, run.ok ? "ok" : run.failure);
```

- Each hook runs in the workspace directory, one after another, reads its payload as JSON on stdin and finds `ANVIL_HOOK_EVENT`, `ANVIL_SESSION_ID`, `ANVIL_CWD` and, for a tool event, `ANVIL_TOOL` and `ANVIL_TOOL_CALL_ID` in its environment.
- `selectHooks(hooks, event, tool?)` picks the hooks of one event in configuration order; a hook that names `tools` only runs for one of them.
- `runHooks` never throws: a hook that cannot start, fails or hangs is one failed `HookRun`, bounded by `timeoutSeconds` (default 30) and 8 KiB of output.
- `firstDenial(runs)` returns the first gate that refused; a gate that failed, timed out or could not start refuses as well.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
