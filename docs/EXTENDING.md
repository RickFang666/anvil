# Extending Anvil

English | [简体中文](EXTENDING.zh-CN.md)

How a project adds to Anvil: an extension, a hook, a permission rule, a slash command, a subagent, an
MCP server, a language server, a task handed to another agent, a run left working in the background,
and a gateway in front of real accounts.

## Write an extension

```js
// .anvil/extensions/greeter.mjs
export default {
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
};
```

`defineExtension` from `@anvil-agent/extensions` pins the same object to the typed shape.

## Run a hook

```json
// .anvil/config.json
{
  "hooks": [
    { "event": "afterTool", "tools": ["write", "edit"], "command": "pnpm prettier --write ." },
    { "event": "runFinished", "command": "node scripts/notify.mjs", "timeoutSeconds": 10 }
  ]
}
```

Each hook runs in the workspace directory with the payload on stdin, one after another, and never
stops the run. A hook that fails is reported (`[anvil] hook problem: afterTool write: exited with
code 1`) and the run carries on.

## Guard a call with a rule

```json
// .anvil/config.json
{
  "rules": [
    { "tool": "write", "path": "**/.env", "effect": "deny" },
    { "tool": "bash", "command": "git push*", "effect": "ask" },
    { "tool": "write", "path": "docs/**", "effect": "allow" }
  ]
}
```

A rule that names several fields matches only when all of them fit: `tool` and `command` take `*`
for any run of characters and `?` for one, `path` keeps `*` and `?` inside one segment while `**`
crosses segments (`**/` also matches nothing, so `**/.env` covers `.env` as well as
`config/.env`), and backslashes in a path count as `/`. The first matching rule wins, so order the
strict ones first. A rule that names a field the call does not carry — a `command` on a `write` —
never matches, and a call no rule names is left to the permission mode.

A run that delegates to an outside agent hands it the same rules. A permission the agent asks for
is matched under the tool it names, a file it writes through Anvil is a `write` of that path, and a
command it starts in a terminal is a `bash` whose `command` is the whole line it runs, so
`{ "tool": "bash", "command": "git push*", "effect": "ask" }` stops that agent's push for a human
too. The delegation report and the agent's own session both name the rule that refused a call.

## Write a command

```md
<!-- .anvil/commands/review.md -->
---
description: Review a branch
argument-hint: <branch>
model: claude-sonnet-4-5
---
Review $1 against main and say what is wrong.

What the person who asked for it said: $ARGUMENTS
```

`/review feature/login` in a chat runs that prompt with `$1` and `$ARGUMENTS` filled in, on the
model the file names. A command needs no front matter — the body alone is the prompt — and
`anvil commands` lists every command a project defines.

## Write a subagent

```md
<!-- .anvil/subagents/reviewer.md -->
---
description: Review a branch and say what is wrong
model: claude-sonnet-4-5
tools: read, grep
---
Only report what is wrong. Do not change a file.
```

The `delegate` tool can then name the profile, and the sub-agent runs with that model, those tools
and those instructions:

```json
{ "task": "Review the branch against main", "subagent": "reviewer" }
```

A profile needs no front matter — the body alone is the instructions — and a profile without `tools`
gets the run's whole tool set. `anvil subagents` lists what a project defines, and a name nobody
defined is refused with the names that exist.

## Connect an MCP server

```json
// .anvil/mcp.json
{
  "mcpServers": {
    "docs": { "command": "docs-mcp", "args": ["--stdio"] },
    "issues": { "url": "https://example.com/mcp", "headers": { "authorization": "Bearer ..." } }
  }
}
```

The user's `~/.anvil/mcp.json` is read first, then the project's, and a project entry wins by name.
A server that fails to start is reported and the run continues without it.

## Ask a language server

```json
// .anvil/config.json
{
  "lsp": {
    "typescript": { "command": "typescript-language-server", "args": ["--stdio"], "extensions": [".ts", ".tsx"] },
    "python": { "command": "pyright-langserver", "args": ["--stdio"], "extensions": [".py"] }
  }
}
```

Each entry is a program that speaks the Language Server Protocol on stdio. A server that names
`extensions` is asked only about those files; one that names none is asked about every file and
decides for itself what it can say. `anvil lsp` handshakes with each one and prints `ok <name>
<version>` or why it failed, and exits non-zero when a server does not answer.

In a run, `lsp_diagnostics` asks about a file on demand, and every `write` and `edit` comes back
with what the servers found in the file it left behind:

```
Overwrote src/parser.ts (412 bytes).
The language servers report problems in src/parser.ts:
typescript: 1 error
src/parser.ts:12:7: error: Type 'string' is not assignable to type 'number' [2322] (ts)
```

Nothing is added when the file is clean, when no server handles it or when a server could not be
asked — those are left for `lsp_diagnostics` to spell out — and `--no-lsp-follow` turns the
automatic note off.

## Hand a task to another agent

```json
// .anvil/config.json
{
  "agents": {
    "codex": {
      "command": "codex",
      "args": ["acp"],
      "description": "another vendor's agent, driven over ACP in its own worktree"
    }
  }
}
```

Each entry names a program that speaks the Agent Client Protocol on stdio. `anvil agents` lists
them, and the `delegate` tool can then name one in `agent`:

```json
{ "task": "Port the parser to the new tokenizer and make the tests pass", "agent": "codex" }
```

An entry does not have to be written by hand. A preset knows the ACP command of each agent Anvil
has checked, how to install it and how to sign in to it:

```bash
anvil agents add codex            # writes .anvil/config.json and prints the install and sign-in steps
anvil agents add claude --as cc   # the same preset under a name of your own
anvil agents install codex        # runs the preset's install command, then prints the sign-in step
anvil agents login codex          # runs the preset's sign-in command, with the agent's own output
anvil agents check                # handshakes with every configured agent, sends no prompt
anvil agents check codex --json   # one report as data
```

An install runs the preset's command with the installer's own output, and an agent that does not
install with a single command (Goose) prints the line to follow by hand instead; both exit non-zero
when the agent is not there. A sign-in works the same way: `anvil agents login` hands the terminal
to the agent, so the browser or device flow it opens is yours to finish, and it then prints how to
add the agent to the project and how to check it.

A check starts the agent, sends `initialize` and `session/new`, and stops it again, so it costs
nothing and changes nothing. It prints `ok ACP <version>` with the sign-in methods the agent offers,
or the failure with the install and sign-in lines of the matching preset, and it exits non-zero when
an agent does not answer.

The agent works in its own worktree on an `anvil/<name>` branch, so its result is a diff the parent
run merges with `worktree_merge` or throws away with `worktree_discard`. It never sees the parent's
transcript and cannot delegate further. The run's permission mode applies to it unchanged: a
`read-only` or `plan` run is offered neither a way to write nor a terminal, an `approval-required` run asks
before each write the agent asks for and before each command it starts, and a permission request the
agent sends is decided by the same policy as Anvil's own tools. A command runs in the worktree, its
newest output is kept up to a byte limit the agent names, and it is killed when the delegation ends.
The report that comes back names the agent, the tool calls it reported and every permission that was
refused, and the session that recorded the delegation. An agent that cannot be started, speaks
another protocol version or dies mid-turn comes
back as a failed delegation with what it printed on stderr.

## Leave a run working in the background

```bash
anvil run --background --cwd . --prompt "port the parser and make the tests pass" --permission auto-edit
# [anvil] job job-20261224-083512-9f3a started as pid 4312
# [anvil] log /repo/.anvil/jobs/job-20261224-083512-9f3a.log

anvil jobs                                    # every job of the workspace: status, pid, session, prompt
anvil jobs logs job-20261224-083512-9f3a --follow
anvil jobs wait job-20261224-083512-9f3a --timeout 600
anvil jobs cancel job-20261224-083512-9f3a
```

The job is the same run `anvil run` would have done, with the same flags, in a process of its own:
it writes its answer and its status lines into the log, and how it ended into its record. `anvil jobs
wait` exits non-zero unless the job ended `done`, so a script can wait on it. `anvil jobs cancel`
stops the job and everything it started, and a job that was already stopped keeps that end.

## Serve real accounts

```json
// .anvil/gateway.json
{
  "accounts": [
    {
      "id": "ark",
      "provider": "volcengine-ark",
      "protocol": "anthropic-messages",
      "baseUrl": "https://ark.cn-beijing.volces.com/api/compatible",
      "apiKeyEnv": "ARK_API_KEY",
      "models": ["doubao-seed-evolving"]
    },
    {
      "id": "openai",
      "provider": "openai",
      "protocol": "openai-responses",
      "baseUrl": "https://api.openai.com/v1",
      "apiKeyEnv": "OPENAI_API_KEY",
      "models": ["gpt-5"]
    },
    {
      "id": "gemini",
      "provider": "google",
      "protocol": "gemini-generate-content",
      "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
      "apiKeyEnv": "GEMINI_API_KEY",
      "models": ["gemini-2.5-pro"]
    },
    {
      "id": "bedrock",
      "provider": "aws",
      "protocol": "bedrock-converse",
      "baseUrl": "https://bedrock-runtime.us-east-1.amazonaws.com",
      "apiKeyEnv": "AWS_BEARER_TOKEN_BEDROCK",
      "models": ["anthropic.claude-3-5-sonnet-20241022-v2:0"]
    }
  ]
}
```

`anvil gateway` reads this file from `--cwd` (or the one `--accounts` names) and serves every
account in it: two accounts that serve the same model are failover targets for each other, and a
switch between providers still goes through the gate. The key is read from the environment when the
gateway starts, so nothing secret has to live in the file. What the gateway spends is appended to
`.anvil/gateway-usage.jsonl` and replayed on the next start.

An account may also carry `options`: the settings of its own protocol that no client protocol can
express — `{"cohere":{"thinking":true,"thinkingTokenBudget":512}}`,
`{"mistral":{"safePrompt":true,"randomSeed":42,"parallelToolCalls":false}}` or
`{"gemini":{"cachedContent":"cachedContents/abc123"}}`. The gateway sends them upstream with every
request to that account, and a setting the request itself carries wins. When a run talks to a
provider directly, the same settings belong in `providerOptions` in `.anvil/config.json`.

An account may also carry `weight` — how much of the traffic it takes against the other accounts
serving the same model, `1` by default — and `maxConcurrent`, how many requests it may carry at once
before the pool looks elsewhere. `anvil gateway --route round-robin|least-used|weighted` spreads
requests over the accounts that serve a model instead of always trying the first one, `--cooldown
<seconds>` sets how long a rate limited or failing account stays out of the way, and `anvil pool`
prints the pool as it stands.

An account may also carry a `quota`: what its plan allows in one window of time —
`{"window": "day", "maxTokens": 2000000, "maxRequests": 5000}`, with `windowSeconds` for a window of
another length. Windows are fixed and aligned to the epoch, so a day starts over at midnight UTC.
What an account has spent in the window it is in comes from the usage ledger, including what a
restart replays from `.anvil/gateway-usage.jsonl`, and an account that has spent its quota is tried
last rather than refused. `anvil pool` shows `1200/2000 tok, 3/10 req` for each account and, for one
that is spent, until when.

An account may also carry `aliases`: the names a client may ask for instead of the model ids the
account serves upstream — `{"sonnet": "doubao-seed-evolving", "haiku": "deepseek-v4-1-flash"}`, each
of which has to name one of its `models`. A client that asks for `sonnet` reaches every account that
maps it, each under the model it serves, so two providers can answer the same name. `GET /v1/models`
lists the names beside the models, `anvil usage` counts what was spent under the upstream model, and
`anvil gateway` prints the names it maps when it starts.

An account whose key expires names a `tokenCommand` instead of `apiKeyEnv`:
`{"command": "codex", "args": ["login", "--print-key"]}`, or any command that prints a fresh key on
its standard output. The gateway runs it when the account starts without a key, when an upstream
answers `401` or `403` — the request then goes out once more with the new key — and when
`anvil pool --refresh` asks, for every such account or for the one `--id` names. A command that fails
leaves the key in place and is reported by `anvil pool`; the key itself is never printed.

An account that has no key at all may name a `login` and let its provider sign it in:

```json
{
  "id": "vendor",
  "provider": "vendor",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.vendor.test/v1",
  "models": ["vendor-large"],
  "login": {
    "deviceUrl": "https://auth.vendor.test/oauth/device/code",
    "tokenUrl": "https://auth.vendor.test/oauth/token",
    "clientId": "anvil",
    "scope": "inference"
  }
}
```

`anvil login vendor` walks the device flow: it prints the code to type and the page to type it on,
waits until the provider approves, and keeps the token in `.anvil/gateway-tokens.json` — a file
`anvil init` keeps out of git, and one no command prints. A gateway started with `--tokens-file
<file>` (the default is `.anvil/gateway-tokens.json`, `--no-tokens-file` keeps the tokens in memory
only) sends that token upstream, renews it with its refresh token when an upstream refuses it or
when `anvil pool --refresh` asks, and writes the new token back; an account signed in while the
gateway runs is picked up without a restart. `anvil pool` shows `signed in`, `not signed in` or
`stale` in the key column.
