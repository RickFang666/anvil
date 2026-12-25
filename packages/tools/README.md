# @anvil-agent/tools

The workspace tools the kernel exposes: `read`, `write`, `edit`, `bash`, `glob` and `grep`, every one of them confined to a workspace root. A host that owns the files and the shell takes over the parts it owns, so the same tools work behind an editor as they do on disk.

## Install

npm install @anvil-agent/tools

## Use

```ts
import { createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

const workspace = createWorkspace(process.cwd());
// read, write, edit, bash, glob, grep
const [read] = createWorkspaceTools(workspace);

const result = await read.execute("call-1", { path: "package.json" });
console.log(result.content);
```

- `createWorkspace(cwd)` is the root every tool resolves paths through: `assertInside(path)` refuses a path that escapes it, `relative(path)` gives the `/`-separated path a message shows.
- `createWorkspaceTools(workspace, host?, options?)` returns all six tools; `createReadTool`, `createWriteTool`, `createEditTool`, `createBashTool`, `createGlobTool` and `createGrepTool` build one each. `read`, `write`, `edit` and `bash` take an optional `WorkspaceHost` that reads, writes and runs commands in their place; `glob` and `grep` always walk the local tree, because a host cannot list one.
- `read` returns text as numbered lines and a png, jpeg, gif or webp as an image block, up to `MAX_IMAGE_BYTES`; `readImageFile(path)` reads one off disk as a content block. `edit` applies exact-text replacements and comes back with the diff. `glob` matches `**/*.ts`, `{a,b}` and `[abc]`; `grep` answers `path:line: text` and skips binary files, files over 2 MB, `.git`, `node_modules` and build output.
- `createGlobMatcher(pattern)` is the glob predicate on its own, `walkFiles(root, options?)` walks a tree in a stable order and skips `IGNORED_DIRECTORIES` by default, and `truncateTail(text, options?)` bounds what a command returns.
- `textResult`, `errorResult` and `errorMessage` are the result helpers a tool of your own can reuse.
- The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
