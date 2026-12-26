# @anvil-agent/policy

The permission gate of a run: one mode decides which tool calls run, which need a human and which are refused, and rules on top of it decide what one particular call may do. A refused call never reaches the tool.

## Install

npm install @anvil-agent/policy

## Use

```ts
import { applyPolicy, createPolicy, parsePolicyRules } from "@anvil-agent/policy";
import { createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

const policy = createPolicy({
  mode: "approval-required",
  rules: parsePolicyRules([
    { tool: "write", path: "**/.env", effect: "deny" },
    { tool: "bash", command: "git push*", effect: "ask" },
  ]),
  approve: ({ tool }) => (tool === "bash" ? "deny" : "allow"),
  onDenied: (denial) => console.error(`${denial.tool} refused: ${denial.reason}`),
});

const tools = createWorkspaceTools(createWorkspace(process.cwd())).map((tool) => applyPolicy(tool, policy));

console.log(await policy.check({ name: "bash" }, { command: "git push --force" }));
```

- `createPolicy({ mode, effects?, approve?, rules?, onDenied? })` classifies every call as a read, a write or an execute (`effectOf`: a tool's own `effect` wins, then `effects`, then the built-in table) and lets the mode decide: `read-only` refuses changes, `plan` refuses changes too and ranks with read-only (no rule widens it), `approval-required` asks before every change, `auto-edit` lets writes through and asks before commands, `full-access` allows everything. `disposition(effect)` says which of the three applies, and `check(tool, params)` returns the reason a call is refused, or `undefined`.
- `applyPolicy(tool, policy)` wraps a tool so every call passes the policy first; a refused call comes back as an error result the model can read, with the denial in its details, and `onDenied` hears about it.
- `parsePolicyRules(value)` validates the `rules` array of a configuration file and throws an error naming the rule and the field; `matchRule(rules, tool, params)` returns the first rule whose every named field fits the call, and `describeRule(rule)` renders it for a message.
- `resolveMode({ requested?, ceiling?, inherited? })` keeps a delegated run from gaining authority: an inherited mode wider than the ceiling is narrowed, a mode asked for above the ceiling is refused.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
