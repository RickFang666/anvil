# @anvil-agent/codemode

Code mode: one tool call that runs a small JavaScript program against the run's own tools, so a multi-step job costs one model turn instead of one per step. The program runs in a worker thread that is terminated when it runs out of time.

## Install

npm install @anvil-agent/codemode

## Use

```ts
import { createCodemodeTool } from "@anvil-agent/codemode";
import { createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

const workspace = createWorkspace(process.cwd());
const code = createCodemodeTool({ tools: createWorkspaceTools(workspace), timeoutMs: 30_000 });

const result = await code.execute("call-1", {
  code: `
    const files = await anvil.glob({ pattern: "src/**/*.ts" });
    console.log(files);
    return await anvil.read({ path: "src/index.ts" });
  `,
});
console.log(result.details.calls);
```

- The tool is named `code`. Its arguments are `code`, the body of an async function, and an optional `timeout` in milliseconds (default 30000).
- Inside the program, `await anvil.<tool>(args)` returns that tool's text output and throws when the tool fails, `anvil.call(name, args)` reaches a tool whose name is not an identifier, and `console.log` is captured.
- `CodemodeDetails` on the result holds the calls that were made, the logs, whether the program timed out and whether it returned a value.
- The program has the same authority as the bash tool and is not a sandbox, so build it from tools that are already gated.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
