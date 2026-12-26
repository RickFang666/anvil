# Roadmap

English | [简体中文](ROADMAP.zh-CN.md)

Where Anvil goes next, in the order the work is planned. Everything under "Shipped" is in the
repository and covered by tests; the rest is design intent, and no item carries a date.

## Shipped

The gateway (four client protocols, accounts read from a file with their keys in the environment,
failover, the model-switch gate, a per-account usage ledger that `anvil usage` prints and that
survives a restart), the kernel and its six
workspace tools, the session tree with resume, fork, search and an event log, workspace checkpoints and
undo, automatic compaction, deferred tool exposure, prompt cache breakpoints (Anthropic, OpenAI, and
Bedrock under `--cache-ttl long`), a run budget, bounded
client retries, memory, skills, code mode, extensions, lifecycle hooks, worktree delegation, permission
modes and rules, MCP in both directions (the workspace tools and the three read-only session tools served to
another agent), project configuration with `anvil init`, `anvil doctor` and a per-model price catalog
(`anvil prices`) that `anvil prices --sync` reads from a published source into `.anvil/prices.json`
and that `anvil usage` prices the gateway's ledger from, provider presets, the interactive `anvil chat`, the local web UI (`anvil ui`), `anvil export`
(Markdown transcript, or entries and events as JSON) with `anvil import` to read such a dump back,
and `anvil diff` (every path a session
changed, as a unified diff). The ACP agent (`anvil acp`, protocol version 1) lets an editor open
sessions, stream every message and tool call, ask for permission and replay a stored session, and a
client that advertises `fs.readTextFile`, `fs.writeTextFile` or `terminal` backs the run with its own
buffers, its own file history and its own terminal. An
upstream account can also speak Gemini `generateContent`, Bedrock Converse, Cohere Chat v2 or
Mistral's own chat dialect, through the gateway or through `--provider gemini`, `--provider
bedrock`, `--provider cohere` and `--provider mistral`. The same
protocol runs the other way: the
agents listed under `agents` in `.anvil/config.json` are started as child processes and driven over
ACP by `delegate`, each in a worktree of its own, with reads, writes and commands going through Anvil
and the run's permission mode deciding what they may do (`anvil agents` lists them); delegations
asked for in one message run side by side, the permission questions they raise are asked one at
a time, `anvil delegations [id|file]` lists every delegation a session handed out in one table, with
the tokens and the cost each one's own session reported, and `anvil watch [id|file]` follows a session while the run writes it, one line as each delegation
starts and one as it ends. A registry of
presets knows the ACP command, the install line and the sign-in step of Claude Code, Codex CLI,
GitHub Copilot CLI, Gemini CLI, Goose and OpenCode, so `anvil agents add <preset>` writes one into a
project, `anvil agents install <preset>` runs the install command the preset carries,
`anvil agents login <preset>` runs its sign-in command and leaves the terminal to the agent's own
flow, and
`anvil agents check [name]` proves that it answers a handshake without sending a prompt,
and every delegation to an outside agent leaves a session of its own that `anvil sessions`,
`anvil events`, `anvil search` and `anvil export` read like any other run.
An opt-in OS sandbox (`--sandbox off|auto|required`, or `"sandbox"` in `.anvil/config.json`) wraps
the shell the `bash` tool spawns in Seatbelt on macOS or bubblewrap on Linux, keeps the filesystem
read-only outside the paths the run may write, closes the network unless the permission mode is
`full-access`, probes the sandbox before a run trusts it, and says why a machine has none.
Settings only one protocol has now ride along the canonical request: Cohere's `thinking` with a token
budget and the citations its answers report, Mistral's `safe_prompt`, `random_seed` and
`parallel_tool_calls`, and Gemini's explicit `cachedContent`. A run reads them from `providerOptions`
in `.anvil/config.json` or from `--thinking`, `--thinking-budget`, `--safe-prompt`, `--random-seed`,
`--parallel-tool-calls` and `--cached-content`, a gateway account carries the same settings for a
client protocol that cannot express them, and a protocol without such a setting drops it.
The accounts that serve one model are now a pool: `--route order|round-robin|least-used|weighted`
picks the account a request tries first, an account may carry a `weight` and a `maxConcurrent` in
`.anvil/gateway.json`, an account that answers `429` or `5xx` is benched for `--cooldown <seconds>`
or for as long as its `retry-after` asks, and `GET /pool` with `anvil pool` shows who is carrying
what and who is benched. An account whose key expires names a `tokenCommand` instead of a key: the
gateway runs it when the account starts without one, when an upstream answers `401` or `403` (the
request then goes out once more with the new key), and when `anvil pool --refresh [--id <account>]`
asks.
A command that cannot do what was asked now refuses in one line on stderr (`[anvil] invalid
--sandbox bogus`) and exits `1` instead of printing a stack, and `--debug` or `ANVIL_DEBUG=1` prints
the stack as well.
An account with no key at all may name a `login` instead — where its provider starts a device flow,
where it trades the code for a token, and which client to use. `anvil login <account>` prints the
code a person types, waits for the approval and keeps the token in `.anvil/gateway-tokens.json`; the
gateway reads that file at start and again for an account that has none, renews the token with its
refresh token when an upstream refuses it or when `anvil pool --refresh` asks, and writes the new
token back.
An account may now say what its plan allows in one window of time — a `quota` with a `window` of
`minute`, `hour`, `day` or `week` (or a `windowSeconds`) and a `maxTokens` and/or a `maxRequests`.
What it has spent in the window it is in is counted from the usage records the ledger keeps and
rebuilt from `.anvil/gateway-usage.jsonl` on a restart; an account that has spent its quota is tried
last, so the traffic moves to the accounts that still have room, and a pool whose every account is
spent still answers. `GET /pool` and `anvil pool` show what each account may spend, what it has
spent, and until when a spent one stays spent.
An account may now carry `aliases` as well: the names a client may ask for instead of the model ids
it serves upstream, each mapped to one of those ids. A request for a name reaches every account that
maps it and goes upstream under the model that account serves, so two providers can answer the same
name; `GET /v1/models` lists the names beside the models, the usage ledger counts the spend under
the upstream model, and a cross-provider switch is gated under the model the target serves.
A project may now define slash commands of its own: every `.md` file under `.anvil/commands` is one,
the file name is the name and the body is the prompt the turn runs, with `$ARGUMENTS` and `$1` to
`$9` replaced by what was typed after the name. Front matter may carry a `description`, an
`argument-hint` and a `model`; `/help` and Tab list them beside the built-in commands, a name that
collides with a built-in is ignored and said so, and `anvil commands [--json]` prints what a project
defines.
A project may now define subagents of its own: every `.md` file under `.anvil/subagents` is a
profile the `delegate` tool may name in `subagent`, the file name is the name and the body is added
to the sub-agent's system prompt. Front matter may carry a `description`, a `model` and a `tools`
allowlist, so a reviewer can be given `read, grep` and nothing else; the report names the profile it
ran, `anvil subagents [--json]` prints what a project defines, and a name nobody defined is refused
with the names that exist.
A run can now be left to work on its own: `anvil run --background` starts the same turn in a detached
process with a record and a log under `.anvil/jobs`, the job writes how it ended into its own record,
`anvil jobs` lists every job with the status it reads right now (a record that says `running` while
its process is gone reads as `lost`), `anvil jobs logs <id> [--follow]` prints what it printed,
`anvil jobs wait <id> [--timeout <seconds>]` blocks until it ends and exits non-zero unless it ended
`done`, and `anvil jobs cancel <id>` stops the job and everything it started.
A run can now read the web: `web_fetch` returns one page as the text a reader would see — or the
JSON it serves — and checks every hop of a redirect again (http and https only, public hosts only
unless the project sets `web.allowPrivate`, a byte cap, a timeout, and no body that is not text),
while `web_search` returns titles, URLs and snippets from Brave (with `BRAVE_API_KEY` in the
environment) or from an endpoint the project names in `.anvil/config.json`. Both are reads, so a
read-only run may research, and `--no-web` takes them away.
A run can now see pictures: `read` returns a `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp` file as an
image block instead of numbered lines, up to 5 MB, and `--image <file>` (repeatable) sends pictures
with the prompt. Images travel as base64 content blocks through every wire protocol, and a host
that owns the workspace serves one through `readBytes`.
A run can now keep a checklist of its own: the `todo_write` tool replaces the whole list in one call
(each item is `content` plus `pending`, `in_progress` or `completed`, and at most one item may be in
progress), and the run prints a line as the model changes it. Writing a list counts as a read, so a
read-only run may plan; the last list a session wrote is read back out of its messages on a resume and
put into the system prompt again, the run's `result.todos` carries the final list, a `todo.updated`
event reaches every listener, and `--no-todos` (or `"todos": false` in `.anvil/config.json`) takes the
tool away; `anvil todos [id|file]` reads the list a session still holds back out of its messages, as a
checklist or as JSON with `--json`.
A project can now schedule its own runs: `.anvil/schedule.json` holds one entry per run — an `id`, the
`prompt` its turn is asked, how often it runs (`every`: `30s`, `15m`, `2h` or `1d`), and optionally the
`model` and `permission` of that turn and `enabled: false` to leave it in the file without starting it.
`anvil schedule` lists the entries with the next time each one runs, `anvil schedule add <id> --every
15m --prompt "<text>"` and `anvil schedule remove <id>` edit the file, and `anvil schedule run` starts
every entry that is due as a background job — one pass, so a system scheduler can call it, or `--loop`
to stay in the foreground and wait for the next one. What already started is remembered in
`.anvil/schedule-state.json`, an entry whose last job is still running is left alone until it ends, and
`--now <iso>` with `--json` makes a pass reproducible.
A run can now ask the person a question in the middle of its work: the `ask_user` tool puts one
question on the host's prompt, with two to five choices if the model offers any, and a person answers
by typing a choice's number or their own words. Asking counts as a read, so even a read-only run may
ask, and approval prompts and questions wait in one queue. A run with no host to ask is never given
the tool, and when nobody answers the tool says so and the run goes on with what it assumed;
`ask.requested` and `ask.answered` events reach every listener, and `--no-ask` (or `"ask": false` in
`.anvil/config.json`) takes the tool away.
A run can now reach an MCP server's resources and prompts, not only its tools: a server that declares
them adds `mcp__<server>__list_resources`, `mcp__<server>__read_resource`,
`mcp__<server>__list_prompts` and `mcp__<server>__get_prompt` to the run, all of them reads so even a
read-only run may use them, and an image resource comes back as an image block. A server that
declares neither gets no such tools, and Anvil's own MCP server answers the same four methods for the
resources and prompts a caller hands it.
`anvil mcp` now hands another agent the workspace's own history and habits, not only its tools: the
sessions are a resource at `anvil://sessions`, one session's transcript is Markdown through the
`anvil://sessions/{id}` template, and every command in `.anvil/commands` is a prompt whose argument
is what would follow the command's name. A uri may only name a session the workspace lists, a
command file that does not parse is reported on stderr while the server keeps serving, and
`--no-sessions` or `--no-commands` leaves that side out — a server with nothing to offer declares
no capability for it. The client side lists a server's templates beside its resources, so a run can
fill in a `{placeholder}` itself.
An agent that is already installed can now run on Anvil's gateway: `anvil route
<claude|codex|gemini|opencode>` writes the settings that point Claude Code's `~/.claude/settings.json`,
Codex's `~/.codex/config.toml`, OpenCode's `opencode.json` or Gemini CLI's `~/.gemini/settings.json` at
the gateway, leaves every other
setting in the file alone, keeps the file it replaced as `<file>.anvil-backup`, and
`anvil route <name> --restore` puts it back — or deletes the file when the route had created it.
Nothing is written unless a gateway answers `/health` and `/v1/models`, a gateway that serves
several models makes the command refuse until `--model` names one, and `--home <dir>` routes another
home directory.
OpenCode joins the two agents a route could already point at the gateway: its `opencode.json` gets
`model = "anvil/<model>"` beside a `provider.anvil` entry whose `@ai-sdk/openai-compatible` provider
carries the gateway's url, in the folder `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME` or `~/.config`
names. A route reads before it writes, so a configuration that is not JSON is left exactly as it
was, and it refuses outright when an `opencode.jsonc` sits beside the file it would write, since
OpenCode merges the two and Anvil rewrites only one of them. A file a route had to create is noted
in `<file>.anvil-absent`, so `--restore` takes it away again, and a second route keeps the backup
the first one made instead of overwriting it with Anvil's own writing.
Gemini CLI joins them: its `~/.gemini/settings.json` gets `security.auth.selectedType =
"gemini-api-key"` — without it Gemini CLI signs in with Google or refuses with `Invalid auth method
selected` — and `model.name`, while `~/.gemini/.env` gets `GOOGLE_GEMINI_BASE_URL` and
`GEMINI_API_KEY` beside the lines that were already there, since Gemini CLI reads its endpoint from
the environment and not from its settings. The command prints what a route cannot write for it:
Gemini CLI loads the first `.env` it finds from the folder it runs in upwards before the one in the
home directory, a variable already set in the shell is never overridden, and `GOOGLE_API_KEY` wins
over `GEMINI_API_KEY`. Both files are backed up and put back like the others.
A hook can now refuse a tool call: a `beforeTool` hook that carries `"gate": true` in
`.anvil/config.json` turns the call down when it exits non-zero, cannot start or times out. The tool
never runs, the model is told `refused by a hook:` with what the hook printed (or why it did not
exit cleanly), a `hook.denied` event records it and the run goes on; a gate that cannot answer
refuses, so a broken gate never lets a call through, and a refused call runs no `afterTool` hook.
Every other hook still only observes, and `gate` on an `afterTool` or `runFinished` hook is refused
when the configuration is read.
Permission rules now sit on top of a mode: `rules` in `.anvil/config.json` is an ordered list whose
entries name a `tool`, a `path` or a `command` as a glob and say `allow`, `deny` or `ask`. The first
rule whose every named field fits the call decides — a `deny` rule refuses even in `full-access`, an
`ask` rule stops for a human even there, and an `allow` rule only skips the question the mode would
ask, so no rule can widen a mode. A refusal names the rule it came from, `policy.denied` carries it,
a delegation inherits the rules of the run that started it, and a call no rule names is left to the
mode. The rules answer an outside agent's calls as well: a permission it asks for, a file it writes
through Anvil and a command it starts in a terminal are each matched like a call of Anvil's own — a
terminal command is matched against the whole line it runs — so a `deny` rule refuses them in any
mode, and the delegation report and the agent's own session name the rule that refused the call.
A run can now ask a language server what is wrong with a file: `lsp` in `.anvil/config.json` names
the servers a project has and how to start them, the `lsp_diagnostics` tool opens one file in the
servers whose `extensions` cover it and reports what they publish, asking counts as a read so a
`read-only` run may check its own edits, a server is started only when a file needs it and stopped
when the run ends, and `anvil lsp` proves which of them answer a handshake. A `write` or an `edit`
comes back with the same verdict appended, so the model reads a type error in the turn that caused
it; a clean file, a file no server handles and a server that cannot be asked add nothing, and
`--no-lsp-follow` leaves the tools as they were.
Every package
also builds to its own `dist` and
packs into a tarball that installs and runs on its own (`pnpm build`, `pnpm -r pack`), so the
libraries and the CLI can be used outside this repository.
A first look needs no key: `anvil demo` puts a gateway in front of a scripted upstream, runs one turn
through the whole kernel — a tool call that writes a file, a tool call that reads it back, the
answer, the session it recorded and the tokens it spent — and leaves the workspace on disk.
A Gemini client can now talk to the gateway as well: `POST /v1beta/models/<model>:generateContent`
and `:streamGenerateContent` read the model and the mode from the path, translate the request like
any other client protocol and answer in Gemini's own shape — candidates, `usageMetadata`, `alt=sse`
frames and Gemini's error body — while `GET /v1beta/models` lists the pool in Gemini's shape. A
function response that carries no call id is matched to the call of that name the request made
earlier, and a malformed request is refused in Gemini's error shape.
The packages are on npm: 32 of them build to `dist` and ship under `@anvil-agent/*`, so
`npm install -g @anvil-agent/cli` puts the `anvil` command on the path and the libraries can be
depended on outside this repository. The scope is `anvil-agent` because the plain `anvil` name on
npm belongs to someone else.
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes each of them.
`anvil ui` is now the control API a client drives as well, and it serves a client of its own: a
conversation per session in React under `/app/` — the answer as it streams, the tool calls you open to
read their arguments, patch and result, the approvals and questions of the run answered in place, the
sessions of the workspace on the left and what the run changed on the right — over routes that
`@anvil-agent/client-api` wraps as one typed method each, with a run's frames arriving as events and
a `Transport` a desktop shell or a phone replaces. The build lands in `apps/ui/client`, so an
installed `anvil ui` serves the client without a flag and sends `/` to it, and a native Rust client
over the same API stays in `experiments/nsh-client`. [docs/CLIENT.md](docs/CLIENT.md) describes the
client and the API.
The client now has a desktop shell: `clients/desktop` is a Tauri 2 window that asks which `anvil ui`
to talk to, remembers the address and the token in its own configuration directory, and then shows
the client that server serves under `/app/`. It runs no agent of its own and carries no copy of the
client, so the shell and the server need not be the same version.

## Next

### 1. A phone

The same client on a phone: an installed application that loads `clients/web` and talks to `anvil ui`
over the control API, with the token the server was started with. No second client and no second API.

## Later

- A Windows sandbox for the workspace tools, where a Node process has nothing to enforce with
  today: a plan there stays `none` and says so.
- A side-by-side view of the delegations at work, instead of the one line per event `anvil watch`
  prints and the table `anvil delegations` prints once they are over.
- End-to-end encrypted sync between the desktop shell and the phone, so a run started on one can be
  followed on the other.
- Prices that follow what an account was actually charged, instead of the list prices
  `anvil prices --sync` reads.

## Before the next release

- Trusted publishing from GitHub Actions, so a tag publishes the packages without a token; npm takes
  direct publishing through a bypass-2FA token away in January 2027.
- A release that carries the client: `@anvil-agent/client-api` has never been published, and the
  `@anvil-agent/ui` tarball only serves `/app/` once `pnpm build` has put the client in it.

## Picking the work up

```bash
pnpm install                  # again after a new package is added, to relink the workspace
npx tsc --noEmit -p tsconfig.json
npx vitest run
```
