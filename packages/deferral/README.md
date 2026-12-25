# @anvil-agent/deferral

Deferred tool exposure: a run with many tools pays for every schema in every request, and the schemas crowd out the conversation. Here the model sees a fixed, small tool set instead: the tools it may call directly, plus `tool_search` to find a hidden one and `tool_call` to run it.

## Install

npm install @anvil-agent/deferral

## Use

```ts
import { createDeferralTools, renderDeferredPrompt, splitDeferral } from "@anvil-agent/deferral";
import { createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

const tools = createWorkspaceTools(createWorkspace(process.cwd()));
const { direct, hidden } = splitDeferral(tools, { hidden: ["bash"] });

const exposed = [...direct, ...createDeferralTools({ hidden })];
const promptSection = renderDeferredPrompt(hidden);
```

- `splitDeferral(tools, option?)` decides what the request lists: by default every `mcp__*` tool is deferred, `{ direct }` and `{ hidden }` name the tools themselves, and `false` defers nothing.
- `createDeferralTools({ hidden, maxResults?, schemaBudgetBytes? })` returns the `tool_search` and `tool_call` tools. A search ranks an exact name first, then a name that contains the query, then a description that does, and spends its byte budget on input schemas first.
- Hidden means unlisted, never unreachable: `tool_call` validates the arguments against the target's own schema and runs the target itself, so a tool the policy gates stays gated.
- `renderDeferredPrompt(hidden)` is the system-prompt section that tells the model the hidden tools exist and how to reach them.
- `sanitizeToolName(name, isTaken?)` makes a name a provider accepts: at most 64 characters of `[A-Za-z0-9_-]`, with a hash suffix when it is too long or already taken.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
