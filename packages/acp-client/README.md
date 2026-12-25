# @anvil-agent/acp-client

Anvil as an Agent Client Protocol client, with the transport both sides of the protocol share: another vendor's agent becomes a sub-agent that reads, writes and runs commands through Anvil, so it never gets more authority than the run that delegated.

## Install

npm install @anvil-agent/acp-client

## Use

```ts
import { probeOutsideAgent, promptOutsideAgent } from "@anvil-agent/acp-client";

const agent = { command: "codex", args: ["acp"] };

// A check sends no prompt, so nothing is spent and nothing is written.
const probe = await probeOutsideAgent({ agent, cwd: process.cwd() });
if (!probe.ok) throw new Error(probe.error);

const answer = await promptOutsideAgent({
  agent,
  cwd: process.cwd(),
  prompt: "Port the parser to the new tokenizer and make the tests pass",
  mode: "approval-required",
  approve: (request) => (request.effect === "execute" ? "deny" : "allow"),
});

console.log(answer.text, answer.stopReason, answer.toolCalls.length);
```

- `promptOutsideAgent(input)` starts the program, sends `initialize`, `session/new` and `session/prompt`, and answers the agent's `fs/*`, `terminal/*` and `session/request_permission` requests from the mode, rules and approver of the run that delegated. It returns the agent's text, its stop reason, the tool calls it reported and every permission decision.
- `parseOutsideAgents(value)` reads the `agents` setting — a name mapped to `command`, `args`, `env` and `description` — and throws an error that says what is wrong with an entry.
- `OUTSIDE_AGENT_PRESETS` and `outsideAgentPreset(name)` know the ACP command, the install line and the sign-in step of Claude Code, Codex CLI, GitHub Copilot CLI, Gemini CLI, Goose and OpenCode; `installOutsideAgent(preset)` and `signInToOutsideAgent(preset)` run the commands a preset carries.
- `probeOutsideAgent({ agent, cwd })` completes the handshake and opens a session, then stops the process again.
- `serveAcp(options)` is the newline-delimited JSON-RPC transport, with `AcpConnection`, `AcpHandlers`, `AcpError` and the error codes; `spawnProgram(command, args, options)` starts a program, running a `.cmd` or `.bat` shim through `cmd.exe` on Windows.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
