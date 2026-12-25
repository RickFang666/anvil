# @anvil-agent/lsp

Language servers on stdio: what the project's own servers say about a file, as a tool the run can call and as a note appended to the answer of every file it writes or edits.

## Install

npm install @anvil-agent/lsp

## Use

```ts
import { createLspTool, LspPool, parseLspServers } from "@anvil-agent/lsp";

// The `lsp` section of .anvil/config.json, as configuration.
const servers = parseLspServers({
  typescript: { command: "typescript-language-server", args: ["--stdio"], extensions: [".ts", ".tsx"] },
});

const pool = new LspPool({ cwd: process.cwd(), servers });
const answer = await pool.diagnostics("src/index.ts");
await pool.close();

const tool = createLspTool(pool);
```

- `parseLspServers(value)` reads the `lsp` setting — a name mapped to `command`, `args`, `env` and the `extensions` it answers for — and throws an error that says what is wrong with an entry. `handles(server, path)` is the test it applies: a server that names no extensions is asked about every file.
- `LspPool` starts a server the first time a file needs it, asks every server that handles the file in configuration order and stops them all on `close()`. `diagnostics(path, only?)` returns what each server published plus one line for each server that could not answer, and refuses a path outside the workspace by name.
- `createLspTool(pool)` is `lsp_diagnostics`, a read-only tool that opens one file in the servers, waits for what they publish and closes it again, so nothing on disk changes.
- `withDiagnostics(tool, pool)` wraps a `write` or an `edit` so its answer ends with what the servers found in the file it left behind; a clean file, a file no server handles and a server that could not be asked add nothing at all.
- `startLspServer(options)` and `LspClient` are one server: the handshake, a document opened long enough to be diagnosed, and a shutdown that leaves no process behind. `probeLspServer({ server, cwd })` does the handshake alone, which is what `anvil lsp` reports.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
