# @anvil-agent/checkpoints

Workspace checkpoints for a run: before a `write` or an `edit` changes a file, the file as it was is copied next to the session's checkpoint index, so the change can be undone and diffed without git.

## Install

npm install @anvil-agent/checkpoints

## Use

```ts
import { checkpointDir, createCheckpointStore, diffCheckpoints, withCheckpoints } from "@anvil-agent/checkpoints";
import { createWorkspace, createWriteTool } from "@anvil-agent/tools";

const cwd = process.cwd();
const workspace = createWorkspace(cwd);
const store = createCheckpointStore(checkpointDir(cwd, "session-1"), workspace);

// Wrap the tool before the policy gate: a call the policy refuses must leave no checkpoint behind.
const write = withCheckpoints(createWriteTool(workspace), store, workspace);

await write.execute("call-1", { path: "notes.md", content: "first draft\n" });
await store.undo(); // puts notes.md back, or removes it when it did not exist before

for (const change of await diffCheckpoints(store, workspace)) {
  console.log(change.path, `+${change.added} -${change.removed}`);
}
```

- `createCheckpointStore(dir, workspace)` keeps an append-only `index.jsonl` and one `<id>.bak` copy per changed file under `<cwd>/.anvil/checkpoints/<sessionId>`; a path that did not exist is recorded as missing instead of copied.
- `withCheckpoints(tool, store, workspace, onRecord?)` wraps the `write` and `edit` tools and returns any other tool untouched.
- `store.list()` returns the checkpoints oldest first; `store.undo(id?)` restores the newest one, or the one named, and answers `undefined` when there is nothing to undo.
- `diffCheckpoints(store, workspace)` returns one unified patch per path, from before the session's first checkpoint of it to the file as it is now.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
