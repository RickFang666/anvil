# @anvil-agent/mcp

The Model Context Protocol in both directions: connect to the MCP servers a project configures and turn their tools, resources and prompts into ordinary kernel tools, or serve a run's own tools to another agent over JSON-RPC.

## Install

npm install @anvil-agent/mcp

## Use

A server is a `command` to spawn on stdio or a `url` that takes JSON-RPC over POST. The user's `~/.anvil/mcp.json` is read first, then the project's `.anvil/mcp.json`, and a project entry wins by name:

```json
// .anvil/mcp.json
{
  "mcpServers": {
    "docs": { "command": "docs-mcp", "args": ["--stdio"] },
    "issues": { "url": "https://example.com/mcp", "headers": { "authorization": "Bearer ..." } }
  }
}
```

```ts
import { connectMcpServer, loadMcpConfig, mcpPromptTools, mcpResourceTools, mcpTools } from "@anvil-agent/mcp";

const { servers, failures } = await loadMcpConfig({ cwd: process.cwd() });
for (const failure of failures) console.error(failure);

for (const config of servers) {
  const client = await connectMcpServer(config);
  const tools = [...(await mcpTools(client)), ...(await mcpResourceTools(client)), ...(await mcpPromptTools(client))];
  console.log(config.name, tools.map((tool) => tool.name));
  await client.close();
}
```

- `loadMcpConfig({ cwd, userFile?, projectFile? })` returns the servers it understood and one line per problem in `failures`; a file that is not there is not a failure.
- `connectMcpServer(config, options?)` picks the transport (`connectStdio` and `connectHttp` take one directly) and returns an `McpClient`; `options.timeoutMs` bounds every request (30000 by default) and every call takes an optional `AbortSignal`.
- `mcpTools(client)` names the server's tools `mcp__<server>__<tool>` (`{ prefix: false }` drops the prefix) and gives them the `execute` effect, so the permission mode still decides whether a remote tool may run. `mcpResourceTools` and `mcpPromptTools` add `list_resources`, `read_resource`, `list_prompts` and `get_prompt` as reads, and only for a server that declares the capability.
- The other direction: `createMcpServer({ name, version, tools, resources?, resourceTemplates?, prompts? })` answers `initialize`, `tools/list`, `tools/call`, `resources/*` and `prompts/*`; `serveStdio(server)` speaks newline-delimited JSON on stdin and stdout, and `serveHttp(server, options?)` serves one POST per message and returns the url and a `close`.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
