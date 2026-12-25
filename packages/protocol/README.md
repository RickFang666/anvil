# @anvil-agent/protocol

The shared domain types every layer of Anvil speaks: the session tree, the event envelope, and the routing decisions of the gateway. It has no dependencies, so the CLI, the server, the gateway and any future client can import it without pulling in a runtime.

## Install

npm install @anvil-agent/protocol

## Use

```ts
import { MAX_GATE_DIFF_BYTES, type DomainEvent, type ModelSwitchGate, type RouteDecision, type WireProtocol } from "@anvil-agent/protocol";

function describeRoute(client: WireProtocol, decision: RouteDecision): string {
  return `${client} -> ${decision.accountId} (${decision.protocol}, ${decision.reason})`;
}

/** A refused model switch carries a bounded diff, never the transcript. */
function gateFits(gate: ModelSwitchGate): boolean {
  return Buffer.byteLength(gate.diff) <= MAX_GATE_DIFF_BYTES;
}

function describeEvent(event: DomainEvent): string {
  switch (event.type) {
    case "tool.finished":
      return `${event.tool} ${event.isError ? "failed" : "finished"}`;
    case "policy.denied":
      return `${event.tool} refused in ${event.mode} mode: ${event.reason}`;
    default:
      return event.type;
  }
}
```

- `SessionEntry`, `SessionMetaPayload` and `SummaryPayload` describe the session tree: every entry names its parent, so a compaction summary can replace everything before `firstKeptEntryId` while the original entries stay in the file.
- `DomainEvent` is the event envelope: `seq`, `sessionId` and `timestamp` beside the payload of one event type (`session.created`, `run.started`, `tool.finished`, `policy.denied`, `hook.failed`, and the rest).
- `WireProtocol`, `UpstreamProtocol`, `WireAuth` and `ModelRef` name the protocols a client may speak, the protocols an account can speak, how a key is presented and which model a session uses.
- `RouteDecision` says which account served a request and why; `ModelSwitchGate` with `MAX_GATE_DIFF_BYTES` and `MAX_GATE_TEST_OUTPUT_BYTES` bounds what a cross-provider switch may carry.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
