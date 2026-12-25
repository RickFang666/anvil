# @anvil-agent/ask

The `ask_user` tool: a run that meets a decision only a person can make stops and asks instead of guessing, and the answer comes back as the tool result, so the run continues in the same turn.

## Install

npm install @anvil-agent/ask

## Use

```ts
import { createInterface } from "node:readline/promises";
import { ASK_TOOL, createAskTool, parseAnswer, renderQuestion } from "@anvil-agent/ask";

const rl = createInterface({ input: process.stdin, output: process.stdout });

const tool = createAskTool(async (request) => {
  const line = await rl.question(`${renderQuestion(request)}\n> `);
  return parseAnswer(request, line);
});

const result = await tool.execute("call_1", { question: "Which database?", choices: ["postgres", "sqlite"] });
console.log(tool.name === ASK_TOOL, result.details);
```

- `createAskTool(ask, onEvent?)` builds the tool. `ask` is whoever answers — a terminal, a chat, an editor — and returning `undefined` means nobody answered: the result then tells the model to decide and say what it assumed, so a run without a person keeps working instead of stopping on an error.
- `renderQuestion(request)` is the question as a host prints it: the question, then the two to five choices the model offered. `parseAnswer(request, raw)` reads what a person typed, where a number picks the choice it counts and an empty line means no answer at all.
- The tool's `effect` is `read`, so a read-only policy lets every call through, and `onEvent` receives an `ask.requested` and then an `ask.answered` event.
- `ASK_TOOL` is the tool's name, `ask_user`, and `AskDetails` is what a call reports beside the answer the model reads.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
