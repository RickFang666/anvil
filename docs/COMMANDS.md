# Command tour

English | [简体中文](COMMANDS.zh-CN.md)

Every command with a one-line comment, in the order a first session usually needs them. `anvil --help`
lists the flags of each one.

## Try it

```bash
pnpm install
pnpm typecheck
pnpm test

# no key and no configuration: one whole turn through the kernel, against a scripted upstream
pnpm anvil demo

# the same turn in the browser: the client at http://127.0.0.1:8788/app/ until Ctrl+C
pnpm anvil demo --ui

# a starter .anvil/config.json, .anvil/.gitignore and AGENTS.md, then what a run would read
pnpm anvil init --cwd .tmp-m0
pnpm anvil config --cwd .tmp-m0
pnpm anvil prices --cwd .tmp-m0

# check the workspace before a run: node, config, model access, git, the sandbox, MCP
pnpm anvil doctor --cwd .tmp-m0

# terminal 1: scripted upstream (rate-limits the first account twice, then replays a fixed script)
pnpm mock-upstream

# terminal 2: gateway in front of it (serves .tmp-m0/.anvil/gateway.json when there is one)
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0

# terminal 3: the kernel, talking to the gateway
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts then read it back"
node scripts/assert-session.mjs .tmp-m0

# what the gateway spent on those requests, per account and model — across restarts, too
pnpm anvil usage

# what the pool looks like right now: who is carrying what, and who is benched
pnpm anvil pool
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0 --route round-robin

# a run that may look but not touch: the write is refused and nothing lands on disk
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts" --permission read-only

# plan mode: reads and proposes a plan; writes and commands are refused
pnpm anvil run --cwd .tmp-m0 --prompt "plan the refactor" --permission plan

# a routing group in .anvil/gateway.json fails over along its targets, across providers if it must:
# "groups": { "fast": [{ "account": "a", "model": "m1" }, { "account": "b", "model": "m2" }] } -> model "group/fast"

# keep an allowed command inside the sandbox the machine offers, or refuse to run without one
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox auto
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox required

# an interactive session: one turn per line, /help for commands, Ctrl+C cancels the turn in flight
pnpm anvil chat --cwd .tmp-m0

# the slash commands the project defines in .anvil/commands, and the same list as data
pnpm anvil commands --cwd .tmp-m0
pnpm anvil commands --cwd .tmp-m0 --json

# the subagent profiles the project defines in .anvil/subagents, and the same list as data
pnpm anvil subagents --cwd .tmp-m0
pnpm anvil subagents --cwd .tmp-m0 --json

# a run that keeps working after this terminal is gone, and what it did
pnpm anvil run --background --cwd .tmp-m0 --prompt "build it"
pnpm anvil jobs --cwd .tmp-m0
pnpm anvil jobs logs <id> --cwd .tmp-m0 --follow

# a browser UI on http://127.0.0.1:8788: sessions, transcript, events and inline approvals
pnpm anvil ui --cwd .tmp-m0

# let a phone pair with a one-time code instead of a static token
pnpm anvil ui --cwd .tmp-m0 --host 0.0.0.0 --pair

# serve the workspace tools to another agent over MCP on stdio
pnpm anvil mcp --cwd .tmp-m0

# which of the project's language servers answer a handshake
pnpm anvil lsp --cwd .tmp-m0
pnpm anvil lsp --cwd .tmp-m0 --json

# let an editor drive Anvil over the Agent Client Protocol on stdio
pnpm anvil acp --cwd .tmp-m0

# the outside agents a delegation may hand a worktree to (see .anvil/config.json)
pnpm anvil agents --cwd .tmp-m0

# add one from the registry of presets, then prove that it answers a handshake
pnpm anvil agents add codex --cwd .tmp-m0
pnpm anvil agents check --cwd .tmp-m0

# hand one prompt straight to a configured outside agent over ACP, under the project's mode and rules,
# and record it as a session like any other run
pnpm anvil agents run codex --prompt "add a test for the parser" --cwd .tmp-m0 --permission approval-required

# point an agent that is already installed at a gateway you started with `anvil gateway`, and put it back
pnpm anvil route claude --model mock-anthropic --home .tmp-home
pnpm anvil route claude --home .tmp-home --restore

# continue a session, branch from one, list them and replay a session's events
pnpm anvil run --cwd .tmp-m0 --prompt "now add a test" --resume <session-id>
pnpm anvil run --cwd .tmp-m0 --prompt "try it another way" --fork <session-id> --fork-entry <entry-id>
pnpm anvil sessions --cwd .tmp-m0
pnpm anvil events <session-id> --cwd .tmp-m0

# a session as something to read elsewhere: a Markdown transcript, or its entries and events as JSON
pnpm anvil export <session-id> --cwd .tmp-m0
pnpm anvil export <session-id> --cwd .tmp-m0 --json
pnpm anvil import session.json --cwd .tmp-m0

# the sessions that talked about something
pnpm anvil search "hello.ts" --cwd .tmp-m0

# every delegation a session handed out, in one table
pnpm anvil delegations <session-id> --cwd .tmp-m0

# what the last run changed, and putting one file back the way it was
pnpm anvil checkpoints --cwd .tmp-m0
pnpm anvil diff --cwd .tmp-m0
pnpm anvil undo --cwd .tmp-m0 --id 1

# a tiny window with no recent tail kept forces a compaction: the old turns become one summary entry
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --context-window 4000 --keep-recent 0

# keep the whole prefix cached for an hour, or send no breakpoints at all
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --cache-ttl long
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-prompt-cache

# stop the run once it has spent 50k tokens, or a dollar at the model's price
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-tokens 50000
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-cost 1 --cost-input 3 --cost-output 15

# let a rate limited or failing provider be asked four more times, or not at all
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --max-retries 4
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-retry

# a flag it cannot use is refused in one line; --debug adds the stack
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus --debug

# skip the gateway and talk to a provider directly; the preset picks the base URL and the protocol
pnpm anvil providers
OPENAI_API_KEY=... pnpm anvil run --cwd .tmp-m0 --prompt "hello" --provider openai --model gpt-5

# the run may read a page and search the web; --no-web takes both tools away
pnpm anvil run --cwd .tmp-m0 --prompt "read https://example.com and say what it is about"
pnpm anvil run --cwd .tmp-m0 --prompt "research the release notes" --no-web

# the run sees the pictures --image names, and any picture the read tool returns
pnpm anvil run --cwd .tmp-m0 --prompt "what is wrong in this screenshot?" --image shot.png
pnpm anvil run --cwd .tmp-m0 --prompt "compare these two" --image before.png --image after.png

# the run keeps a checklist of its own and prints it as it changes; --no-todos takes the tool away
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser and make the tests pass"
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser" --no-todos

# a run that happens on its own: add it, see when it runs next, start what is due, or stay and wait
pnpm anvil schedule add nightly --every 1h --prompt "run the tests and fix what fails" --cwd .tmp-m0
pnpm anvil schedule --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0 --loop
```

Protocol translation, without the kernel:

```bash
curl.exe -s http://127.0.0.1:8787/v1/models
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" -d "@fixtures/messages-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" -d "@fixtures/chat-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/responses \
  -H "content-type: application/json" -d "@fixtures/responses-stream.json"
```
