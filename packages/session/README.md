# @anvil-agent/session

The session a run keeps: an append-only JSONL tree where every entry names its parent, so compaction appends a summary and never rewrites history. Next to the tree sit its event log, the listing and search of a session directory, the Markdown and JSON exports, import, and three read-only tools.

## Install

npm install @anvil-agent/session

## Use

```ts
import { listSessions, loadExport, renderMarkdown, Session } from "@anvil-agent/session";

const dir = ".anvil/sessions";
const session = await Session.create({
  dir,
  cwd: process.cwd(),
  model: { provider: "anthropic", model: "claude-sonnet-4-5" },
  title: "First run",
});

await session.appendMessage({ role: "user", content: "List the files in src.", timestamp: Date.now() });
const messages = session.messages(); // the branch as a model receives it

console.log(renderMarkdown(await loadExport(session.file)));
for (const found of await listSessions(dir)) console.log(found.id, found.messages, found.title);
```

- `Session.create(options)`, `Session.open(file, options?)`, `Session.parse(text, file)` and `Session.fork(source, options?)` are the ways in; `appendMessage(message)` adds one entry, `compact(summary, firstKeptEntryId)` appends a summary that replaces everything before that entry on replay, and `transcript()` and `messages()` answer with the branch as the model sees it.
- Replaying never re-runs a tool: a tool call the session never answered comes back as a synthetic error result, and a turn that never finished is dropped.
- `subscribe(listener)` and `emit(init)` publish domain events; with `events: true` each one is also appended to `<id>.events.jsonl`, which `readEvents(file)` reads back.
- `listSessions(dir)`, `resolveSessionFile(dir, target)` and `searchSessions(dir, query, options?)` find a session; `loadExport(file, options?)` with `renderMarkdown` and `renderJson` writes one out, and `parseImport(text, where)` with `importSession(dump, options)` reads a JSON dump back as a new session.
- `createSessionTools(dir)` returns the read-only `session_list`, `session_read` and `session_search` tools; `listDelegations`, `pendingDelegations`, `watchDelegations` and `transcriptUsage` read what a run handed out and spent.

The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
