# @anvil-agent/agent-core

The agent kernel: a stateful `Agent` that owns the transcript, runs tool calls and emits lifecycle events, on top of a low-level loop a host can drive itself. It has no provider of its own — every model request goes out through a stream function you pass in.

## Install

npm install @anvil-agent/agent-core

## Use

```ts
import { Agent, type AgentTool } from "@anvil-agent/agent-core";
import { createStreamFn, type Model } from "@anvil-agent/llm";

const model: Model = {
  id: "claude-sonnet-4-5", name: "claude-sonnet-4-5", api: "anthropic-messages", provider: "anthropic",
  baseUrl: "https://api.anthropic.com", input: ["text"], reasoning: false, contextWindow: 200_000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

const now: AgentTool<any> = {
  name: "now", label: "Now", description: "Return the current time.", parameters: { type: "object", properties: {} },
  execute: async () => ({ content: [{ type: "text", text: new Date().toISOString() }], details: {} }),
};

const agent = new Agent({
  streamFn: createStreamFn("anthropic-messages"), getApiKey: () => process.env.ANTHROPIC_API_KEY,
  initialState: { model, systemPrompt: "Answer in one line.", tools: [now] },
});

agent.subscribe((event) => {
  if (event.type === "tool_execution_end") console.log(event.toolName, event.isError ? "failed" : "ok");
});

await agent.prompt("What time is it?");
```

- `Agent` holds `state` (system prompt, model, thinking level, tools, messages), queues `steer()` and `followUp()` messages, and reports every step as an `AgentEvent` to `subscribe()` listeners, from `agent_start` and `message_update` to `tool_execution_end` and `agent_end`.
- `AgentTool` is what a tool looks like: `name`, `label`, `description`, a JSON Schema `parameters` and an `execute` that returns an `AgentToolResult`. `beforeToolCall` and `afterToolCall` hook every call to a tool the agent has, and `toolExecution` picks `"parallel"` (the default) or `"sequential"`.
- `agentLoop(...)` and `runAgentLoop(...)` are the loop without the state, for a host that owns the transcript, and `runToolCall(toolCall, options)` runs one call on its own. `streamProxy(model, context, options)` is a stream function for a server that holds the keys, and `setDefaultStreamFn(streamFn)` installs the fallback an `Agent` uses when no `streamFn` is passed.

The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
