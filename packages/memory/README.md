# @anvil-agent/memory

The instructions a run replays into its system prompt: the user document, one project document per directory from the project root down to the working directory, and the notes file the `remember` tool appends to.

## Install

npm install @anvil-agent/memory

## Use

```ts
import { createRememberTool, loadMemory } from "@anvil-agent/memory";
import { createWorkspace } from "@anvil-agent/tools";

const cwd = process.cwd();
const memory = await loadMemory({ cwd });

console.log(memory.text); // the rendered documents, already inside the byte budget
for (const section of memory.sections) console.log(section.label, section.file);
if (memory.truncated) console.log("dropped:", memory.dropped.join(", "));

const remember = createRememberTool(createWorkspace(cwd));
const result = await remember.execute("call-1", { note: "The release branch is release/2026-12." });
console.log(result.content);
```

- `loadMemory({ cwd, home?, filenames?, rootMarkers?, maxBytes? })` reads `~/.anvil/AGENTS.md`, then `AGENTS.override.md` or `AGENTS.md` in every directory from the project root down to `cwd`, then `<project root>/.anvil/memory.md`. It returns the documents that made it into the prompt (`sections`, each with `file`, `label` and `text`), the rendered `text`, whether it was `truncated` and the `dropped` labels. The default budget is 32768 bytes and the most specific document wins it.
- `findProjectRoot(cwd, markers?)` is the closest ancestor holding a root marker (`.git` by default), or `cwd` itself when there is none.
- `createRememberTool(workspace)` is the `remember` tool: it appends the note as one `- ` bullet to `.anvil/memory.md` inside the workspace, creating the directory when it is missing, and refuses an empty note.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
