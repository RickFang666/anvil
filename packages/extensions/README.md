# @anvil-agent/extensions

Extensions are modules a project or a user drops into `.anvil/extensions`. Each one may add tools, a section of the system prompt and a hook that observes agent events; an extension that fails to load is reported and skipped.

## Install

npm install @anvil-agent/extensions

## Use

An extension module default-exports its definition, and `defineExtension` pins it to the typed shape:

```js
// .anvil/extensions/greeter.mjs
import { defineExtension } from "@anvil-agent/extensions";

export default defineExtension({
  name: "greeter",
  prompt: "Greet the user before anything else.",
  tools: [
    {
      name: "greet",
      label: "Greet",
      description: "Greet someone by name.",
      parameters: { type: "object", properties: { who: { type: "string" } }, required: ["who"] },
      async execute(_id, { who }) {
        return { content: [{ type: "text", text: `hello ${who}` }], details: {} };
      },
    },
  ],
});
```

The run loads them and builds their tools and prompt sections:

```ts
import { loadExtensions, renderExtensionPrompts, resolveExtensionTools } from "@anvil-agent/extensions";
import { createWorkspace } from "@anvil-agent/tools";

const cwd = process.cwd();
const { extensions, failures } = await loadExtensions({ cwd });
const { tools } = await resolveExtensionTools(extensions, { cwd, workspace: createWorkspace(cwd) });
const prompt = renderExtensionPrompts(extensions);
```

- `loadExtensions({ cwd, home?, roots? })` scans the project's `.anvil/extensions` and then `~/.anvil/extensions`; an earlier root wins a name clash, and a module is either `<name>.<ext>` or a directory holding `index.<ext>`.
- `tools` may also be a factory that receives `{ cwd, workspace }`; `prompt` is Markdown appended to the system prompt under a heading that names the extension, and `onEvent(event, context)` is called for every agent event in load order.
- Every failure is collected in `failures` instead of taking the run down.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
