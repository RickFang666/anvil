# @anvil-agent/subagents

The sub-agent profiles a project defines: one Markdown file per profile under `.anvil/subagents`, whose body is what the sub-agent is told before its task. A run's `delegate` tool names a profile, and Anvil's own kernel runs the task with it.

## Install

npm install @anvil-agent/subagents

## Use

A profile is one Markdown file; the file name without `.md` is the name `delegate` asks for, and the body is the instructions:

```md
<!-- .anvil/subagents/reviewer.md -->
---
description: Review a branch and say what is wrong
model: claude-sonnet-4-5
tools: read, grep
---
Only report what is wrong. Do not change a file.
```

```ts
import { readFile } from "node:fs/promises";
import { loadSubagents, parseSubagent, subagentsDir } from "@anvil-agent/subagents";

const cwd = process.cwd();
for (const profile of await loadSubagents(cwd)) {
  console.log(profile.name, profile.model ?? "the run's model", profile.tools ?? "every tool");
}

const file = `${subagentsDir(cwd)}/reviewer.md`;
console.log(parseSubagent(await readFile(file, "utf-8"), file).instructions);
```

- `loadSubagents(cwd)` returns the profiles of a project; a project without `.anvil/subagents` has none, and a file that cannot be read or parsed is refused with a `SubagentError` that names it.
- `parseSubagent(text, file)` reads one profile: the name is the file name without `.md`, the body is `instructions`, and front matter may set `description`, `model` and `tools`, a comma-separated allowlist. An unknown key, a key set twice, a key without a value and a block that is never closed are all errors.
- `model` is the model the sub-agent's turns run on, and without it the delegating run's model is used; `tools` is the only tools it may use, and without it every tool of the run.
- `subagentsDir(cwd)` is where the profiles live. A profile shapes Anvil's own sub-agent only, so it cannot be named next to an outside `agent`.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
