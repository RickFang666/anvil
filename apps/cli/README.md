# @anvil-agent/cli

The `anvil` command: an agent kernel with a protocol-translating model gateway, in one terminal program. It starts a gateway in front of your accounts, runs one turn or an interactive session against it, and serves the same runs to a browser, to an MCP client and to an editor.

## Install

npm install -g @anvil-agent/cli

## Use

```bash
anvil demo        # one turn in the terminal, no key
anvil demo --ui   # the same turn in the browser at http://127.0.0.1:8788/app/, no key
```

No key and no configuration: `anvil demo` puts a gateway in front of a scripted upstream and runs one whole turn through the kernel — a tool call that writes a file, a tool call that reads it back, the answer, the session it recorded and the tokens it spent. `anvil demo --ui` keeps that gateway and workspace up behind the local client until Ctrl+C (`--open` opens the browser, `--port` moves it).

With a real provider, start the gateway in one terminal and talk to it from another:

```bash
anvil gateway --upstream <url>   # terminal 1: http://127.0.0.1:8787
anvil chat                       # terminal 2: one turn per line, /help lists the commands
anvil ui                         # or the same runs in a browser on http://127.0.0.1:8788
```

- `anvil doctor` checks node, the workspace, the configuration, the gateway, model access, agent routes, git, the sandbox and the MCP servers, one item at a time, and names the thing to fix.
- `anvil run --cwd <dir> --prompt "<text>"` runs a single turn and leaves a session under `.anvil/sessions`; `anvil sessions`, `anvil diff` and `anvil undo` read what it did and put a file back.
- `anvil usage` prints what the gateway spent per account and model, and `anvil pool` shows who is carrying what and who is benched.
- `anvil mcp` serves the workspace tools to another agent, `anvil acp` lets an editor drive Anvil, and `anvil route <claude|codex|gemini|opencode>` points an installed agent at the gateway.
- `anvil agents run <name> --prompt "<text>"` hands one prompt straight to a configured outside agent over ACP, under the project's permission mode and rules, and records it as a session like any other run.

`anvil --help` lists every command with its flags.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
