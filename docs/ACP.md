# Anvil as an ACP agent

English | [简体中文](ACP.zh-CN.md)

`anvil acp` speaks version 1 of the [Agent Client Protocol](https://agentclientprotocol.com) over
stdio, so an editor that drives agents over ACP can run Anvil next to its own diff view and
permission prompts. The transport, the methods and the shapes come from
[the v1 schema](https://raw.githubusercontent.com/agentclientprotocol/agent-client-protocol/main/schema/v1/schema.json);
this page says what Anvil answers, what it does not, and how a session maps onto an Anvil session.
The last section turns the table around: Anvil as the client that drives another vendor's agent.

## Start it

```bash
anvil acp --cwd <dir> [--gateway http://127.0.0.1:8787] [--provider <id>] [--model <id>]
          [--protocol anthropic-messages|openai-chat-completions|openai-responses]
          [--session-dir <dir>] [--permission <mode>] [--permission-ceiling <mode>]
```

Every flag `anvil run` takes for the model, the workspace and the budget works here too; a session
the client opens supplies the working directory. In Zed, add the agent under External Agents:

```json
{
  "agent_servers": {
    "anvil": {
      "command": "anvil",
      "args": ["acp"],
      "type": "custom"
    }
  }
}
```

## Transport

Newline-delimited JSON-RPC 2.0 on stdio: one message per line, no `Content-Length` framing. A
request id is echoed with the type the client used, a notification is never answered whatever the
agent does with it, and a line that is not JSON is answered with `-32700` and a `null` id. Stdout
carries protocol frames and nothing else — what a run prints goes to stderr. When the client closes
the stream, whatever the agent still waits for is rejected.

## What the agent answers

| Method | Answer |
| --- | --- |
| `initialize` | `protocolVersion: 1`, `agentCapabilities`, `agentInfo`, `authMethods: []` |
| `session/new` | `{ sessionId, modes, configOptions }` |
| `session/load` | the replayed session, then `{ modes, configOptions }` |
| `session/list` | `{ sessions }`, newest first, filtered by `cwd` when one is given |
| `session/prompt` | `{ stopReason }` |
| `session/set_mode` | `{}` |
| `session/set_config_option` | the full `{ configOptions }` |
| `session/cancel` (notification) | nothing; the turn in flight ends with `cancelled` |

The agent advertises `loadSession`, `promptCapabilities` (`image` and `audio` off, `embeddedContext`
on), `mcpCapabilities` (`http` and `sse` off) and `sessionCapabilities.list`. It asks the client for
`session/request_permission` and sends `session/update`; a client that offers its own files and
terminal gets `fs/read_text_file`, `fs/write_text_file` and `terminal/*` requests as well.

Anything else is `-32601`: `session/resume`, `session/close`, `session/delete`, `session/set_title`,
`session/options`, `logout` and `auth/status` are not implemented, and `authenticate` is `-32602`
because no authentication method is advertised.

## Sessions

`session/new` needs an absolute `cwd`, creates the session file right away and returns its id; every
`session/prompt` then resumes that session, so one ACP session is one Anvil session. Sessions live in
`<cwd>/.anvil/sessions` unless `--session-dir` says otherwise. `systemPrompt` and
`additionalDirectories` are refused rather than dropped.

`session/load` reads a stored session and replays it as `user_message_chunk`, `agent_message_chunk`,
`agent_thought_chunk`, `tool_call` and `tool_call_update` notifications — all of them before the
response. `session/list` reports the sessions of a workspace and does not paginate: a `cursor` is
`-32602`.

The stdio MCP servers a client passes in `mcpServers` join the servers of the project's
`.anvil/mcp.json`, and a client server replaces a project server of the same name. An `http` or `sse`
entry is ignored, with a line on stderr.

## Files and terminal

A client that advertises `fs.readTextFile`, `fs.writeTextFile` or `terminal` in `initialize` owns
those calls, and the agent asks it instead of touching this machine's disk and shell. A client that
advertises none of them keeps the run entirely local.

| The tool | Reaches the client as | Why it matters |
| --- | --- | --- |
| `read`, and the read half of `edit` | `fs/read_text_file` with the absolute path | the agent sees the editor's unsaved buffer |
| `write`, and the write half of `edit` | `fs/write_text_file` with the whole new text | the change lands in the editor's own history |
| `bash` | `terminal/create`, `terminal/wait_for_exit`, `terminal/output`, `terminal/release` | the command runs in the editor's terminal |

`terminal/kill` goes out when the tool's timeout or a cancelled turn ends the command before the
client reports an exit. `glob` and `grep` keep walking the local tree, because a client cannot list
one, and a delegated run records no checkpoints: the client keeps its own history of what it wrote,
so a local copy could only restore text the client never had. A sub-agent in a worktree works on
this machine whatever the client offers. Since `terminal/create` takes a program and its arguments,
a shell command line runs through the shell of the machine the agent runs on — `cmd.exe /d /s /c` or
`/bin/sh -c`.

## Updates

Every notification of a turn is written before the `session/prompt` response:

| Update | Carries |
| --- | --- |
| `agent_message_chunk`, `agent_thought_chunk` | a `messageId` and a text block |
| `tool_call` | `toolCallId`, `title`, `name`, `kind`, `status: "pending"`, the `locations` it touches, `rawInput` |
| `tool_call_update` | `in_progress`, then `completed` or `failed`, with the result's text as `content` and its details as `rawOutput` |
| `usage_update` | tokens used, the context window and the cost of the turn |
| `notice` | a budget stop, only when the client advertises `session.notices` |

## Permission

A session starts in `approval-required` unless `--permission` says otherwise. The client switches
the mode through the `mode` config option or the older `session/set_mode`; a mode above
`--permission-ceiling` is `-32602`. Before a tool call the mode does not allow on its own, the agent
asks with `session/request_permission` and four options: allow once, always allow in this session,
reject, and never allow in this session. The always choices are remembered for the session. An
outcome the agent did not offer is a denial, and a cancelled request cancels the turn.

## Prompts

A prompt is a list of content blocks. Text, `resource_link` and embedded `resource` blocks become
the prompt text; an image or an audio block is `-32602`, because the agent does not advertise those
prompt capabilities.

## Stop reasons

`end_turn` when the run finished, `max_tokens` when it stopped at the context limit, and `cancelled`
when the client cancelled the turn, cancelled a permission request, or the run was aborted. A
cancelled turn is never answered with a JSON-RPC error.

## Errors

| Code | When |
| --- | --- |
| `-32700` | a line that is not JSON |
| `-32600` | not a JSON-RPC request, or any method before `initialize` |
| `-32601` | a method this agent does not implement |
| `-32602` | a relative `cwd`, an unknown mode or option, a mode above the ceiling, an unsupported content block, `systemPrompt`, `additionalDirectories`, a `cursor` |
| `-32603` | the run itself failed |
| `-32002` | an unknown session, with `data.sessionId` |
| `-31000` | a second prompt for a session that is still working |

## Anvil as an ACP client

The same transport runs the other way. A run's `delegate` tool can hand a worktree to an agent that
speaks ACP on stdio, and Anvil is then the client: it starts the program, sends `initialize`,
`session/new` with the worktree as `cwd` and no MCP servers, then `session/prompt` with the task as
one text block, and collects the answer. The agents come from the `agents` section of
`.anvil/config.json`; `anvil agents` lists them.

```json
{
  "agents": {
    "codex": { "command": "codex", "args": ["acp"], "description": "another vendor's agent" }
  }
}
```

As a client Anvil advertises `fs.readTextFile`, `fs.writeTextFile` and `terminal` — the last two unless
the run is `read-only` — so an outside agent's writes and commands go through Anvil.

| The agent asks | Anvil answers |
| --- | --- |
| `fs/read_text_file` | the file from the worktree; `line` and `limit` are honoured and a relative path resolves against the worktree |
| `fs/write_text_file` | writes into the worktree; in `approval-required` the delegating run's approver is asked first, even when the agent already asked for permission itself |
| `terminal/create` | starts the program and its arguments in the worktree (a relative `cwd` resolves against it) and returns a terminal id; the mode decides whether it may start |
| `terminal/wait_for_exit` | `{ exitStatus }` once the command has ended |
| `terminal/output` | the newest output up to `outputByteLimit` (100 KB by default), `truncated`, and the exit status once there is one |
| `terminal/kill`, `terminal/release` | kills the command, and kills it if it still runs and forgets it |
| `session/request_permission` | the tool call's kind decides the effect, and the run's policy decides the answer |
| `session/update` | `agent_message_chunk` text is collected and streamed to the parent run; `tool_call` and `tool_call_update` are recorded |

A command is an execute, whatever the agent calls it: `full-access` starts it, `read-only` is offered
no terminal at all (`-32601`), and `auto-edit` and `approval-required` ask the run's approver, who
sees `{ tool: "bash", effect: "execute", params: { command, args, cwd } }`. Without an approver a
command is refused with `the run that delegated refused this command`. Everything a delegation
started is killed when it ends, and at once when the run is cancelled.

A permission request is classified by the tool call's kind: `read`, `search`, `fetch` and `think`
are reads, `edit`, `delete` and `move` are writes, anything else is an execute. Reads are allowed,
`full-access` allows everything, `read-only` refuses every change, `auto-edit` allows a write, and
whatever the mode leaves undecided is put to the run's approver; without an approver it is refused.
An allow answers with `allow_once`, a refusal with `reject_once`, and an agent that offers no way to
refuse gets `cancelled` rather than a yes it did not ask for.

A refused write fails the delegation with `the run that delegated refused this write`; in
`read-only` the agent is not offered writing at all and the request is `-32601`. Cancelling the run
sends `session/cancel` and stops the process two seconds later if it has not ended. An agent that
answers with another protocol version, cannot be started or dies mid-turn fails the delegation, with
the last lines it printed on stderr.

The delegation's report names the agent, the tool calls it reported, every permission that was
refused and the session that recorded the delegation, and the worktree it worked in stays on disk
for `worktree_merge` or `worktree_discard`. An outside agent cannot delegate further.

### The session a delegation leaves

Every delegation to an outside agent writes a session of its own into the session directory of the
run that delegated, next to the sessions of Anvil's own runs. Its model is `acp/<name>` and its
title is `outside: <name> - <task>`, so `anvil sessions` shows what it was; the transcript holds
the task it was given and the answer it came back with, and the event log holds `run.started`, a
`tool.started` for every tool call the agent reported, a `tool.finished` once it reported one that
ended, a `policy.denied` for every permission the run refused, and `run.finished` with the agent's
stop reason and, when it failed, the reason. A tool call the agent never reported an end for stays
open in the log. `anvil events`, `anvil search`, `anvil export` and `anvil import` then read a
delegation like any other run, and the record is what the delegate tool names in its report.

### Presets and the handshake check

An entry does not have to be written by hand. `OUTSIDE_AGENT_PRESETS` in `@anvil-agent/acp-client` records,
for each agent whose ACP command was checked against its documentation, the command and arguments,
how to install it, how to sign in to it and where its docs are: `claude` (`claude-agent-acp`),
`codex` (`codex-acp`), `copilot` (`copilot --acp`), `gemini` (`gemini --acp`), `goose` (`goose acp`)
and `opencode` (`opencode acp`). `anvil agents add <preset> [--as <name>]` writes one into the
project's `.anvil/config.json` — keeping every other setting in the file — and prints the install
line, the sign-in line and the command that checks it.

`anvil agents install <preset>` runs the install command a preset carries — the very line `add`
prints — as a child process, so the installer's own output reaches the terminal, and then prints the
sign-in step and the commands that add and check the agent. An agent that does not install with a
single command has no such command: its install line is printed for the reader to follow by hand. An
install that cannot start, or that ends with a non-zero exit code, exits non-zero.

`anvil agents check [name]` proves that an agent is there and speaks the protocol. For each
configured agent it starts the program, sends `initialize` and `session/new` with the working
directory, and stops it again; no prompt is sent, so nothing is spent and nothing is written. A
report says `ok` with the protocol version, the agent's own name and version when it sends them, and
the sign-in methods it offers — or the failure, with the install and sign-in lines of the preset that
matches the entry. An agent that never answers is given up on after twenty seconds by default, and a
check that fails exits non-zero. `--json` prints the reports as an array of
`{ agent, ok, protocolVersion?, name?, version?, authMethods?, error?, install?, signIn? }`.

Every child process — the agent itself, the commands it starts through `terminal/create` and the
stdio MCP servers — goes through one starter. On Windows it resolves the command on `PATH` with
`PATHEXT`, and a `.cmd` or `.bat` it finds is run through `cmd.exe` with its arguments quoted; an
argument that holds a character `cmd.exe` would reinterpret (`%`, `^`, `&`, `|`, `<`, `>`, a newline)
is refused with an error instead of being passed on.

## Not implemented

- **Plans, sub-agents, slash commands and session titles** as protocol features.
- **Version 2**, which is still a preview; a client that asks for it gets version 1.

## Sources

- [Initialization](https://agentclientprotocol.com/protocol/v1/initialization.md),
  [session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md),
  [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md),
  [tool calls and permissions](https://agentclientprotocol.com/protocol/v1/tool-calls.md),
  [session modes](https://agentclientprotocol.com/protocol/v1/session-modes.md),
  [session config options](https://agentclientprotocol.com/protocol/v1/session-config-options.md),
  [session list](https://agentclientprotocol.com/protocol/v1/session-list.md),
  [cancellation](https://agentclientprotocol.com/protocol/v1/cancellation.md),
  [errors](https://agentclientprotocol.com/protocol/v1/error.md) and
  [transports](https://agentclientprotocol.com/protocol/v1/transports.md)
- [Zed's external agents](https://zed.dev/docs/ai/external-agents.md)
