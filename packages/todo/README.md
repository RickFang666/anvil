# @anvil-agent/todo

The checklist a run keeps of its own work: the `todo_write` tool replaces the whole list in one call, and the helpers that render the list and read it back out of a session's messages.

## Install

npm install @anvil-agent/todo

## Use

```ts
import { createTodoTool, renderTodos, todoSummary, todosFromMessages, type TodoItem } from "@anvil-agent/todo";
import type { Message } from "@anvil-agent/llm";

const messages: Message[] = []; // a session's messages, oldest first
const todos: TodoItem[] = todosFromMessages(messages); // the last todo_write call of the session

const tool = createTodoTool(todos, (items) => console.log(`[todo] ${todoSummary(items)}`));
await tool.execute("call-1", {
  todos: [
    { content: "Port the parser", status: "in_progress" },
    { content: "Run the tests", status: "pending" },
  ],
});

console.log(renderTodos(todos));
```

- `createTodoTool(state, onChange?)` returns the `todo_write` tool. It replaces the list held in `state`, so a resumed run keeps what its transcript holds, and calls `onChange` with the new list; a call with more than one item `in_progress` is refused and the list stays as it was, and an empty list clears it.
- The tool's effect is `read`: writing a list changes no file, so a read-only policy lets every call through.
- `renderTodos(items)` is the list as the model reads it back (`1. [>] Port the parser`) and `todoSummary(items)` is the one line for a status display: how many are left and which one is in progress.
- `todosFromMessages(messages)` reads the last `todo_write` call out of a transcript, `normalizeTodos(value)` validates an unknown value into `TodoItem[]` or `undefined` when it is not a list, and `TODO_TOOL` is the tool's name.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
