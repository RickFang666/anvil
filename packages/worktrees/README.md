# @anvil-agent/worktrees

Git worktrees as the unit of isolation for parallel work: a delegated task gets its own checkout and its own `anvil/<name>` branch, so two runs never write the same files and a result can be reviewed as a diff before it is merged.

## Install

npm install @anvil-agent/worktrees

## Use

```ts
import { createWorktree, listWorktrees, mergeWorktree, removeWorktree } from "@anvil-agent/worktrees";

const repo = process.cwd();
const worktree = await createWorktree({ repo, name: "port-parser" });
console.log(worktree.path, worktree.branch); // the checkout, and anvil/port-parser

for (const entry of await listWorktrees(repo)) console.log(entry.name, entry.path);

await mergeWorktree(repo, "port-parser", "Merge the parser port");
await removeWorktree(repo, "port-parser", { discard: true });
```

- `createWorktree({ repo, name, base?, dir? })` adds a checkout on a new `anvil/<name>` branch, from `HEAD` unless `base` names another commit-ish, under `<repo root>/.anvil/worktrees` unless `dir` says otherwise. `isValidName(name)` and `branchOf(name)` are the rules it enforces.
- `listWorktrees(repo)` returns the worktrees Anvil manages, that is the ones on `anvil/*` branches, sorted by name; `branchExists(repo, name)` says whether the branch is already there.
- `mergeWorktree(repo, name, message?)` merges that branch into the branch checked out in `repo`, with `--no-ff`; a conflict is an error.
- `removeWorktree(repo, name, { discard? })` removes the checkout. Without `discard` a worktree with uncommitted changes is refused and the branch stays; with it, everything the worktree produced is thrown away.
- `repoRoot(repo)` and `gitCommonDir(repo)` answer where the repository and its shared git directory are.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
