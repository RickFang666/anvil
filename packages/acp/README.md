# @anvil-agent/acp

Anvil as an Agent Client Protocol agent: an editor launches the process, opens a session per conversation and drives it over stdio. It speaks version 1 of the protocol, and every message, tool call and permission request reaches the client before the prompt's response.

## Install

npm install @anvil-agent/acp

## Use

```ts
import { createAcpAgent, serveAcp } from "@anvil-agent/acp";

// Stdout carries protocol frames and nothing else, so a run's own output goes to stderr.
await serveAcp({
  logger: (message) => process.stderr.write(`[acp] ${message}\n`),
  create: (connection) =>
    createAcpAgent({
      connection,
      cwd: process.cwd(),
      // What a run takes for the model and the budget; the client supplies the prompt and the workspace.
      run: { gatewayUrl: "http://127.0.0.1:8787", model: "your-model-id" },
    }),
}).done;
```

- `createAcpAgent(options)` answers `initialize`, `session/new`, `session/load`, `session/list`, `session/prompt`, `session/set_mode`, `session/set_config_option` and `session/cancel`. Its `run` is a run's options minus the prompt, the workspace, the session and the permission mode, which the client supplies; `defaultMode` is the mode of a session the client set none for.
- `serveAcp(options)` is the transport both sides of ACP share: newline-delimited JSON-RPC 2.0, an id echoed with the type the client used, a notification never answered. `create` builds the handlers once the connection can talk back.
- `createClientHost(connection, sessionId, capabilities)` turns a client that advertises `fs.readTextFile`, `fs.writeTextFile` or `terminal` into the host of the workspace tools, so a read sees the editor's unsaved buffer and a write lands in its history.
- `renderPrompt(blocks)` turns text, `resource_link` and embedded `resource` blocks into one prompt string; `parseClientCapabilities(value)`, `modesOf(mode)`, `configOptionsOf(mode)` and `toolKind(tool)` build the v1 shapes.
- `AcpError`, with `INVALID_PARAMS`, `METHOD_NOT_FOUND`, `RESOURCE_NOT_FOUND` and `TURN_IN_FLIGHT`, answers a request with a JSON-RPC code.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
