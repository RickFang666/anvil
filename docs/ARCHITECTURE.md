# Architecture

English | [简体中文](ARCHITECTURE.zh-CN.md)

What each part of Anvil does and where it lives: first the tour by area, then the table of packages.

## What works today

- **Chat** (`apps/cli`) — `anvil chat` keeps one session open and runs one turn per submitted line,
  with the same tools, memory, skills, compaction and budget as `anvil run`. `/help`, `/status`,
  `/usage`, `/session`, `/new`, `/resume <id>`, `/model <id>`, `/permission <mode>` and `/exit` are
  handled locally (Tab completes a slash command), a tool call the permission mode does not allow is
  asked about inline (`allow write (write)? [y/N]`), and the first Ctrl+C cancels the turn in flight
  while the next one leaves. A line that ends in `\` continues on the next line, and every turn ends
  with a status line: stop reason, tokens, cost, model, permission mode and session. Piped input
  works too, so a script can drive a whole session.
- **Web UI** (`apps/ui`) — `anvil ui` serves one page on `127.0.0.1:8788` with no build step, the
  fallback for a server that ships no client: the
  session list, the transcript with tool calls and their diffs, the event timeline, and the tokens
  and cost of a run. Enter sends a message, Stop (or closing the tab) cancels the run, and a tool
  call the permission mode does not allow on its own is approved in the page. The page talks to a
  small JSON API (`GET /api/state`, `GET /api/sessions/<id>`, `GET /api/sessions/<id>/events`) and
  one streaming endpoint (`POST /api/run`), which sends `text`, `tool`, `domain`, `approval` and
  `result` events. The server binds to the loopback interface, only opens a session whose id looks
  like one, reads a body up to a fixed limit, and never renders a run's output as markup.
- **Client** (`clients/web`, `packages/client-api`) — the same server serves a React client under
  `/app/`, built by Vite into `apps/ui/client`, and sends `/` there: one conversation per session, with
  the tool calls, approvals and questions of the run in it, the sessions of the workspace on the left and
  what the run changed on the right, and `?session=` and `?run=` as links of their own. The API it talks
  to is the control API: `POST /api/runs` starts a
  run, `GET /api/runs/<id>/stream?since=<n>` follows it as numbered server-sent frames, and the
  routes under `/api/sessions`, `/api/checkpoints`, `/api/files`, `/api/jobs`, `/api/schedule` and
  `/api/gateway` read the rest — a host that is not loopback needs a token, which every route under
  `/api` then wants. `@anvil-agent/client-api` is that API as a typed client: one method per route, a
  run's frames as events, a parser that keeps a frame a chunk cut in half, the conversation model a
  client shows (`conversation.ts`), and a `Transport` a
  desktop shell or a phone replaces. `clients/desktop` is that shell: a Tauri 2 window that asks
  which server to talk to, remembers the answer in its own configuration directory, and then shows
  the client that server serves. [docs/CLIENT.md](CLIENT.md) describes both.
- **Gateway** (`packages/gateway`) — one HTTP surface that accepts Anthropic Messages
  (`POST /v1/messages`), OpenAI Chat Completions (`POST /v1/chat/completions`), OpenAI Responses
  (`POST /v1/responses`) and Gemini `generateContent`
  (`POST /v1beta/models/<model>:generateContent` and `:streamGenerateContent`,
  `packages/llm/src/wire/gemini.ts`) requests, translates
  each to the upstream account's own protocol, streams the answer back in the client's protocol, and
  lists models on `GET /v1/models` and `GET /v1beta/models`. Every protocol is one entry in a shared
  adapter registry (`packages/llm/src/wire/registry.ts`), so the clients and the gateway cannot drift
  apart. An upstream account speaks any of the four client protocols, Bedrock Converse
  (`packages/llm/src/wire/bedrock.ts`), Cohere Chat v2 (`packages/llm/src/wire/cohere.ts`) or
  Mistral's own chat dialect (`packages/llm/src/wire/mistral.ts`).
  Gemini and Bedrock name the model and the streaming mode in the URL, so a Gemini client's request
  is read with what its path named; a function response that carries no call id is matched to the
  call of that name the request made earlier. Gemini presents its key as
  `x-goog-api-key`, and Bedrock streams in the AWS event stream framing, which its adapter reads
  frame by frame. Cohere answers on `POST /v2/chat` with a bearer key and streams as server-sent
  events, which its decoder reads with or without an `event:` line. Mistral answers on
  `POST /v1/chat/completions` under its own rules: a forced tool call is `any`, an image is a bare
  URL string, a tool result names the tool it answers, and a tool call id must be nine letters and
  digits, so an id from another provider is rewritten to fit.
- **Gateway accounts** (`packages/gateway/src/accounts-file.ts`) — the accounts a gateway serves come
  from `.anvil/gateway.json` (or `--accounts <file>`): each one names its upstream, the protocol it
  speaks, the models it serves and the environment variable that holds its key, so the file can be
  committed without a secret in it. Without such a file the gateway serves the mock accounts of
  `--upstream`. `anvil init` keeps `gateway.json` and the usage ledger out of git.
- **Keys minted on demand** (`packages/gateway/src/tokens.ts`) — an account that cannot keep a
  long-lived key names a `tokenCommand` instead of `apiKeyEnv`, a command that prints a fresh key on
  its standard output. The gateway runs it when the account starts without a key, when an upstream
  answers `401` or `403` (the request then goes out once more with the new key), and when
  `POST /pool/refresh` or `anvil pool --refresh [--id <account>]` asks. Calls that overlap share one
  run of the command, a command that fails or prints nothing leaves the key in place and says why,
  and `/pool` reports how often each key was minted — never what it is.
- **Accounts that sign in** (`packages/gateway/src/login.ts`) — an account may name a `login` instead
  of a key: where its provider starts a device flow (`deviceUrl`), where it trades the code for a
  token (`tokenUrl`), the `clientId` to use and an optional `scope`. `anvil login <account>` prints
  the code a person types and the page to type it on, waits for the approval, and keeps the token the
  provider issued in `.anvil/gateway-tokens.json` — a file `anvil init` keeps out of git and no
  command prints. The gateway reads it at start and again for an account that has none, so a sign-in
  needs no restart; it renews the token with its refresh token when an upstream answers `401` or
  `403` or when `anvil pool --refresh` asks, and writes the new token back. `anvil pool` says
  `signed in`, `not signed in` or `stale` for such an account.
- **Account pool** (`packages/gateway/src/pool.ts`) — the accounts that serve one model are a pool, not
  a list: `--route order|round-robin|least-used|weighted` picks the account a request tries first
  (`order`, the order of the file, is the default), an account may carry a `weight` and a
  `maxConcurrent` in `.anvil/gateway.json`, an account that answers `429` or `5xx` is benched for
  `--cooldown <seconds>` — or for as long as its `retry-after` asks — and skipped while another
  account is ready, and a request that finds every account busy or benched still goes out rather than
  waiting. `GET /pool` and `anvil pool` show the strategy, what each account is carrying, who is
  benched until when and whose key was minted when.
- **What an account may spend** (`packages/gateway/src/quota.ts`) — an account may carry a `quota` in
  `.anvil/gateway.json`: a fixed window (`minute`, `hour`, `day`, `week` or `windowSeconds`) and the
  `maxTokens` and/or `maxRequests` its plan allows. What it has spent in the window it is in comes
  from the same usage records the ledger keeps — a restart rebuilds it from
  `.anvil/gateway-usage.jsonl` — and an account that has spent its quota is tried last, so the
  traffic moves to the accounts that still have room. A request is never refused for bookkeeping: a
  pool whose every account is spent still answers. `GET /pool` and `anvil pool` show what each
  account may spend and what it has spent, and until when a spent one stays spent.
- **Model aliases** (`packages/gateway/src/accounts.ts`) — an account may carry `aliases`: the names a
  client may ask for instead of the model ids it serves upstream, each mapped to one of those ids.
  The gateway routes a request for a name to every account that maps it and sends each account the
  model it serves, lists the names in `GET /v1/models`, counts the usage under the upstream model,
  and gates a cross-provider switch under the model the target serves. A name no account serves is a
  `404`.
- **An installed agent on Anvil's gateway** (`packages/config/src/route.ts`) — `anvil route
  <claude|codex|gemini|opencode>` writes the settings that make an agent which is already installed talk
  to Anvil's gateway instead of its own provider: Claude Code's `~/.claude/settings.json` gets
  `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and the model for every tier (Opus, Sonnet, Haiku and
  the subagent model), Codex's `~/.codex/config.toml` gets `model`, `model_provider = "anvil"` and
  a `[model_providers.anvil]` table with `base_url` and `wire_api = "responses"`, OpenCode's
  `opencode.json` — in `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME` or `~/.config` — gets
  `model = "anvil/<model>"` beside a `provider.anvil` entry whose `@ai-sdk/openai-compatible`
  provider points at the gateway, and Gemini CLI's `~/.gemini/settings.json` gets
  `security.auth.selectedType = "gemini-api-key"` and `model.name`. Gemini CLI names its endpoint
  nowhere in that file, so the route writes `~/.gemini/.env` as well — `GOOGLE_GEMINI_BASE_URL` and
  `GEMINI_API_KEY`, beside whatever else the file holds — and prints what can still get in the way:
  Gemini CLI loads the first `.env` it finds from the folder it runs in upwards before the one in the
  home directory, and a variable already set in the shell, `GOOGLE_API_KEY` above all, is never
  overridden. Every other setting in the file is left as it was, the file it
  replaced stays next to it as `<file>.anvil-backup`, and `anvil route <name> --restore` puts it
  back, or deletes the file again when the route had created it. Nothing is written unless a
  gateway answers `/health` and `/v1/models` at `--gateway <url>` (the project's `gatewayUrl`, else
  `http://127.0.0.1:8787`), a gateway that serves several models makes the command refuse until
  `--model <id>` names one, and `--home <dir>` routes a home directory other than your own.
- **Per-protocol settings** (`packages/llm/src/canonical.ts`) — settings only one protocol has ride
  along the canonical request, and each translator sends the ones it understands: Cohere's `thinking`
  with an optional token budget, Mistral's `safe_prompt`, `random_seed` and `parallel_tool_calls`, and
  Gemini's explicit `cachedContent`, which names a cache the caller created beforehand. A run takes
  them from `providerOptions` in `.anvil/config.json` or from `--thinking enabled|disabled`,
  `--thinking-budget <tokens>`, `--safe-prompt true|false`, `--random-seed <n>`,
  `--parallel-tool-calls true|false` and `--cached-content <name>`; a flag wins over the file, setting
  by setting. A gateway account carries the same settings in `.anvil/gateway.json`, for a client
  protocol that cannot express them, and a setting the request itself carries wins over the account's.
  A protocol without such a setting drops it. Cohere's answers also report citations — the span, its
  text and the documents it came from — as canonical events and as `citations` on a non-streaming
  response; no client protocol has a field for them, so a gateway drops them on the way out.
- **Providers** (`packages/llm/src/providers.ts`) — a run does not need the gateway: `--provider
  <id>` talks to a service directly, with the base URL, wire protocol and key variable the preset
  names (`anthropic`, `openai`, `openai-chat`, `openrouter`, `deepseek`, `moonshot`, `zhipu`,
  `volcengine-ark`, `volcengine-ark-anthropic`, `gemini`, `bedrock`, `cohere`, `mistral`). `anvil
  providers` prints the list with the protocol and the environment variable each one reads. The
  `bedrock` preset reads
  `AWS_BEARER_TOKEN_BEDROCK` and points at `us-east-1`; a gateway account names the region you use.
- **Configuration** (`packages/config`) — the settings that do not change between runs live in
  `.anvil/config.json`, read from the user's home directory and then from the project, so a project
  file overrides a user file and a flag overrides both. Every setting is validated when the file is
  read, and an unknown key or a wrong type names the file and the key. `anvil config` prints what a
  run would read, `anvil init` writes a starter config, a `.anvil/.gitignore` and an `AGENTS.md`
  without touching what already exists, and `anvil doctor` checks node, the workspace, the config,
  model access, git, the sandbox and MCP one item at a time.
- **One-line refusals** (`apps/cli/bin/anvil.ts`) — a command that cannot do what was asked says so in
  one line on stderr (`[anvil] invalid --sandbox bogus`) and exits `1`, with no stack; `--debug` (or
  `ANVIL_DEBUG=1`) prints the stack as well.
- **Failover** — a request that gets a retryable status (429, 5xx) from one account moves to the next
  account serving the same model; the response carries `x-anvil-account` and `x-anvil-route-reason`.
- **Usage** (`packages/gateway/src/usage.ts`) — every upstream attempt is counted per account and
  model: attempts, forwarded requests, failures, and the input, output and cache tokens the response
  reported. `GET /usage` returns the ledger, and `anvil usage` prints it as a table (`--json` for the
  same snapshot as data). When the project has prices (`.anvil/prices.json`, or `prices` in
  `.anvil/config.json`), `anvil usage` adds what each account and model cost and what all of it cost
  together; an entry nobody priced reads `-` and is counted as unpriced. The ledger is kept in
  `.anvil/gateway-usage.jsonl` (`--usage-file <file>`,
  `--no-usage-file` for memory only): one line per attempt, appended as it happens and replayed when
  the gateway starts, so what it spent survives a restart; a line a crash left half-written is
  skipped.
- **Retries** (`packages/llm/src/retry.ts`) — once every account has been tried, the client sends the
  request again: a rate limit (`429`), a request timeout (`408`) or a server error (`5xx`) is retried
  twice by default, with a backoff that doubles and honours `retry-after` and `retry-after-ms`. A
  server that asks for more than a minute is not waited for, a transport failure is retried the same
  way unless the request was aborted, and a request the provider refused outright (`400`, `401`, `404`)
  is never sent again. Only the request is retried, never a stream that already started, so nothing a
  consumer has seen is replayed. Each retry is recorded as a `provider.retry` domain event, a run
  reports how many it needed, `--max-retries <n>` changes the allowance and `--no-retry` turns it off.
- **Model-switch gate** — a session that switches to another provider is refused with `409` and a
  `gateId` until the client approves it with `x-anvil-gate-approval`. The refusal carries only a
  bounded diff and bounded failing-test output, never the transcript.
- **Kernel** (`packages/agent-core`, `packages/tools`) — an agent loop with `read`, `write`, `edit`,
  `bash`, `glob` and `grep`, all confined to the workspace root. `glob` finds files by pattern
  (`**/*.ts`, `src/**/test_*.py`, `*.json`, `{a,b}`, `[abc]`) and `grep` searches their contents with
  a regular expression, answering `path:line: text`; both skip `.git`, `node_modules`, build output,
  binary files and anything over 2 MB, and both count as reads for the permission mode.
- **Session** (`packages/session`) — a JSONL tree where every entry names its parent. Compaction
  appends a summary entry and never rewrites history. A run can continue a session (`--resume`) or
  branch from one (`--fork`, optionally at `--fork-entry`): the fork copies the branch with its entry
  ids intact, so a compaction summary keeps pointing at the right entries, and its root records where
  it came from. Replaying a session never re-runs a tool: a tool call the session never answered
  comes back as a synthetic error result, and a turn that never finished is dropped. `anvil export
  <id>` turns one branch into a Markdown transcript — the header, every message, the tool calls with
  their results, and what the run spent — or, with `--json`, into its entries and events; `--entry
  <id>` exports the branch that ends at another entry and `--out <file>` writes to a file. `anvil
  import <file>` reads such a JSON dump back as a new session in this workspace: the entries keep
  their ids, so compaction summaries still point at the right ones, the event log comes along
  renamed for the new session, and a dump whose entries are out of order is written root first
  (`--no-events` leaves the log out). `anvil
  search <text>` looks through every session in the directory — messages, thinking, tool calls, tool
  results, compaction summaries and titles — and prints one line per entry that matches, with the
  session, the entry's role and a snippet; `--json` returns the matches as data and `--limit <n>`
  caps how many come back. Listing, reading and searching are also three tools — `session_list`,
  `session_read` and `session_search` — that `anvil mcp` serves next to the workspace tools, so
  another agent can see what a session did. They only read, so a read-only policy lets them run.
- **Checkpoints** (`packages/checkpoints`) — before a `write` or an `edit` changes a file, the file
  as it was is copied into `.anvil/checkpoints/<sessionId>/` and one line is appended to the
  session's `index.jsonl`, so a run can be undone without git. The wrapper sits before the policy
  gate, so a call the policy refuses leaves nothing behind, and ids are handed out one at a time, so
  parallel tool calls cannot collide. `anvil checkpoints` lists what a session recorded, `anvil diff`
  prints every path the session changed as a unified diff against the file as it was before the
  session's first checkpoint of it (`--json` for the same thing as data), `anvil undo [--id <n>]`
  puts a file back (or removes one the run created), `/undo` does the same inside `anvil chat`, and
  `--no-checkpoints` records nothing.
- **Automatic compaction** (`packages/compaction`) — when a turn ends and the transcript no longer
  fits the model's context window, the oldest whole turns are replaced by one summary entry and the
  run continues from it. The cut always lands on a user message, so no tool call loses its result,
  and every original entry stays in the session file. `--context-window <tokens>` sets the window
  the run plans against, `--keep-recent <tokens>` how much recent conversation survives verbatim,
  and `--no-compaction` turns the whole thing off.
- **Deferred tools** (`packages/deferral`) — a run with many tools pays for every schema in every
  request, and the schemas crowd out the conversation. MCP tools are therefore not listed: the model
  finds one with `tool_search` (an exact name wins, then a name that contains the query, then a
  description that does; input schemas come back only while they fit an 8 KB budget) and calls it
  with `tool_call({ name, arguments })`, which validates the arguments against the tool's own
  schema and runs the tool through the same policy gate. Tool names are sanitized to what providers
  accept: 64 characters of `[A-Za-z0-9_-]`, with a hash suffix when a name is too long or taken.
  `--no-deferral` lists every tool again.
- **Prompt caching** (`packages/llm`) — every request marks three cache breakpoints so the stable
  prefix of a long session is not re-read: the last tool declaration, the system prompt and the last
  block of the last user message. Anthropic requests carry `cache_control: { type: "ephemeral" }`
  with the 5 minute TTL (`--cache-ttl long` asks for the one hour TTL); OpenAI requests carry the
  session id as `prompt_cache_key`, clamped to the 64 characters the API accepts; Bedrock Converse
  requests carry a `cachePoint` after the system prompt, after the tool declarations and at the end
  of the last message, and only under `--cache-ttl long`, because some Bedrock models refuse a
  breakpoint outright. The gateway keeps a client's retention when it translates between protocols,
  and `--no-prompt-cache` sends no breakpoints at all.
- **Event log** — every domain event (`session.entry`, `run.started`, `tool.started`,
  `tool.finished`, `policy.denied`, …) is appended to `<session>.events.jsonl` on one monotonic
  sequence shared with the entries. `anvil events <id>` replays it, and a torn last line left by a
  crash is repaired when the session is opened again.
- **Usage** — a run reports the tokens and the cost it spent, summed over the assistant messages it
  produced, and every assistant message keeps its own usage in the session file.
- **Budget** — `--budget-tokens <tokens>` and `--budget-cost <usd>` give a run a hard stop: once a
  turn and its tool results are complete and the budget is spent, no further provider request is
  made. The stop is recorded as `run.budget_exceeded` and the run reports `stop reason: budget`.
  Because the check happens after the tool results, the transcript never ends on an unanswered tool
  call. `--cost-input` and `--cost-output` (USD per million tokens) price the model, without which
  a run reports no cost at all. A price catalog in `.anvil/config.json` prices the model a run uses
  without any flag: `prices` maps a model id to `input`, `output` and, when the provider charges for
  them, `cacheRead` and `cacheWrite`; `anvil prices` prints what is in effect (`--json` for the same
  as data); and a flag or the config's own `costInput`/`costOutput` still wins over the catalog.
  Nobody has to copy list prices by hand: `anvil prices --sync` reads them from a published source
  (`https://models.dev/api.json`, or `--source <url>`) into `.anvil/prices.json`, a table that records
  which document it came from and when; `--provider <id[,id]>` reads only the providers a project
  uses, and the prices written in `.anvil/config.json` still win over the table, rate by rate. A
  model nobody priced still reports no cost.
- **Memory** (`packages/memory`) — project and user instructions (`AGENTS.override.md` or
  `AGENTS.md`, one per directory from the project root down to the working directory, plus
  `~/.anvil/AGENTS.md`) are replayed into the system prompt under a byte budget that the most
  specific document wins. The `remember` tool appends durable notes to `.anvil/memory.md`.
- **Skills** (`packages/skills`) — every `<name>/SKILL.md` under the project's and the user's
  `.anvil/skills` becomes one catalog line in the system prompt; the `skill` tool loads the body on
  demand, so a large skill costs nothing until it is used.
- **Web** (`packages/web`) — `web_fetch` reads one page and returns the text a reader would see (or
  the JSON it serves, indented), and `web_search` returns titles, URLs and snippets. Both are reads,
  so a read-only run may research; a fetch is the one tool that leaves the machine, so every hop of
  a redirect is checked again: http and https only, public hosts only unless the project sets
  `web.allowPrivate`, a byte cap on the body, a timeout on the whole thing, and a body that is not
  text is refused. A search needs a backend: `BRAVE_API_KEY` in the environment, or an endpoint the
  project names in `.anvil/config.json` (`"web": { "endpoint": "https://searx.example.com/search" }`,
  a SearXNG instance for one); with neither, `web_search` says what to set instead of answering
  nothing. `--no-web` takes both tools away.
- **Vision** — a run can see pictures. `read` returns a `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`
  file as an image block the model can look at instead of numbered lines, up to 5 MB (a bigger file
  is refused by name), and `--image <file>` sends pictures with the prompt; repeat the flag for
  more. Images travel as base64 content blocks, so every wire protocol carries them, and a host
  that owns the workspace serves one through `readBytes`. A compaction summary and an export name
  an image rather than carrying its bytes.
- **Todo list** (`packages/todo`) — a run can keep a checklist of its own. The `todo_write` tool
  replaces the whole list in one call (each item is `content` plus `pending`, `in_progress` or
  `completed`, and at most one item may be in progress), and the run prints a line as the model
  changes it (`[todo] 2 of 3 left · in progress: port the parser`). Writing a list counts as a read,
  so a `read-only` run may plan; the list survives a resume — the last one a session wrote is read
  back out of its messages and put into the system prompt again — the run's `result.todos` carries
  the final list, a `todo.updated` event reaches every listener, and `--no-todos` (or `"todos":
  false` in `.anvil/config.json`) takes the tool away. `anvil todos [id|file]` prints the list a
  session still holds — the last one it wrote — and `--json` gives the session id beside it.
- **Asking the person** (`packages/ask`) — a run can stop and ask. The `ask_user` tool puts one question
  on the host's prompt, with two to five choices if the model offers any; a person answers by typing a
  choice's number or their own words, and the answer comes back as the tool's result. Asking counts as
  a read, so even a `read-only` run may ask, and approval prompts and questions wait in one queue so
  two never fight over the same line. Nobody has to answer: a run with no host to ask is never given
  the tool at all, and when the person says nothing the tool reports that plainly and the run goes on
  with what it assumed. `ask.requested` and `ask.answered` events reach every listener, and `--no-ask`
  (or `"ask": false` in `.anvil/config.json`) takes the tool away.
- **Language servers** (`packages/lsp`) — a run can ask what the project's own language servers say
  about a file. `lsp` in `.anvil/config.json` maps a name to the program that starts a server on
  stdio (`command`, `args`, `env` and the `extensions` it answers for), and the `lsp_diagnostics`
  tool opens one file in the servers that handle it, waits for what they publish and closes it
  again — so nothing on disk changes and asking counts as a read, which a `read-only` run may do.
  A `write` or an `edit` comes back with the same verdict appended to its answer, so the model
  reads a type error in the turn that caused it; a clean file, a file no server handles and a server
  that cannot be asked add nothing at all, and `--no-lsp-follow` leaves the tools as they were. A
  server starts the first time a file needs it and is stopped when the run ends, a path outside the
  workspace or a file that cannot be read is refused by name, a server that cannot start or never
  publishes is reported as a failure the model can read while the others still answer, and a file no
  server handles gets a plain `no configured language server handles <path>`. `anvil lsp [--json]`
  handshakes with every configured server and says which answered, and `--no-lsp` takes the tool
  away; a run whose host owns the files is never given it.
- **Commands** (`packages/config/src/commands.ts`) — every `.md` file under a project's
  `.anvil/commands` is a slash command of its own: the file name is the name, the body is the prompt
  the turn runs, and `$ARGUMENTS` and `$1` to `$9` in it are replaced with what was typed after the
  name (arguments the body never names are appended). Front matter may add `description`,
  `argument-hint` and `model`, and a command that names a model runs its turn with it. `/help` and
  Tab list them beside the built-in ones, a name that collides with a built-in is ignored and said
  so, `anvil commands [--json]` prints what a project defines, and a file that cannot be read is
  refused by name.
- **Subagents** (`packages/subagents`) — every `.md` file under a project's `.anvil/subagents` is a
  profile the `delegate` tool may name in `subagent`: the file name is the name, the body is added to
  the sub-agent's system prompt, and front matter may set `description`, `model` and `tools` (a
  comma-separated allowlist, so a reviewer can be given `read, grep` and nothing else). The
  delegation's report names the profile it ran, `anvil subagents [--json]` prints what a project
  defines, and a file that cannot be read is refused by name. A profile shapes Anvil's own sub-agent
  only, so it cannot be named next to an outside `agent`.
- **Code mode** (`packages/codemode`) — the `code` tool runs a short program against the run's own
  tools (`await anvil.read(...)`, `console.log`, `return`), so a multi-step job costs one tool call
  instead of one per step. The program runs in a worker thread that is terminated when it runs out
  of time; it has the same authority as `bash` and is not a sandbox.
- **Extensions** (`packages/extensions`) — modules under the project's and the user's
  `.anvil/extensions` add tools, a system-prompt section and an `onEvent` hook. An extension that
  fails to load is reported and skipped.
- **Worktree delegation** (`packages/worktrees`) — `delegate` hands a self-contained task to a
  sub-agent that works in its own git worktree on an `anvil/<name>` branch, so parallel work never
  touches the same files and a result can be reviewed as a diff. `worktree_merge` merges it,
  `worktree_discard` throws it away, and a sub-agent cannot delegate further. With `agent` the
  worktree goes to an outside agent instead of Anvil's own kernel. Several `delegate` calls in one
  message run side by side, each in a worktree of its own, and a permission question they raise is
  asked one at a time. `anvil delegations [id|file]` reads a session back and lists every
  delegation it handed out in one table — worktree, who worked in it, how it ended, how long it
  took, what its own session reported it spent (tokens and cost) and the task — and `--json` prints
  the same records as data. `anvil watch [id|file]` follows
  a session while the run writes it and prints one line as each delegation starts and one as it
  ends (`--interval <ms>`, `--timeout <seconds>`, `--json` for one object per line); a line the run
  is still writing is never read as an entry.
- **Outside agents** (`packages/acp-client`) — the agents listed under `agents` in
  `.anvil/config.json` are started as child processes and driven over version 1 of the Agent Client
  Protocol, each in a worktree of its own. An outside agent reads, writes and runs commands through
  Anvil, so it never gets more authority than the run that delegated: in `read-only` it is offered
  neither writing nor a terminal, in `approval-required` every write and every command is asked about
  by the delegating run, and a permission request it sends is answered by the same policy that
  governs Anvil's own tools. Cancelling the run cancels the agent and kills whatever command it
  started, and one that ignores the cancellation is stopped. `anvil agents` prints what is
  configured (`--json` for the same thing as data).
  A registry of presets knows the ACP command, the install line and the sign-in step of Claude Code,
  Codex CLI, GitHub Copilot CLI, Gemini CLI, Goose and OpenCode: `anvil agents add <preset>` writes
  one into the project's configuration (`--as <name>` to name it something else) and prints how to
  get the agent running, `anvil agents install <preset>` runs the install command the preset carries
  and then prints how to sign in, `anvil agents login <preset>` runs the sign-in command the preset
  carries and leaves the terminal to the agent's own browser or device flow, and
  `anvil agents check [name]` starts every configured agent, completes
  the handshake without sending a prompt, and reports the protocol version and the sign-in methods
  the agent offers or what went wrong — with the install and sign-in lines when a preset matches. A
  check that fails exits non-zero, as does an install or a sign-in that cannot start or that fails, and `--json`
  prints the reports as data. Every delegation to an
  outside agent leaves a session of its own in the run's session directory — the task, the answer,
  and an event log of the tool calls the agent reported and the permissions it was refused — so
  `anvil sessions`, `anvil events`, `anvil search` and `anvil export` read it like any other run,
  and the delegate report names it. Every program is started
  through one helper, so on Windows a `.cmd` or `.bat` shim (an npm bin such as `npx`) runs through
  `cmd.exe` with its arguments quoted, and an argument `cmd.exe` would reinterpret is refused
  instead of passed on.
- **Background runs** (`packages/jobs`) — `anvil run --background` starts the same turn in a detached
  process, so it keeps working after the terminal that asked for it is gone: one record and one log
  per job under `.anvil/jobs`. The job writes how it ended into its own record (status, exit code,
  session, and the error when there was one), `anvil jobs` lists every job of the workspace with the
  status it reads right now — a record that says `running` while its process is gone reads as `lost`
  — `anvil jobs logs <id> [--follow]` prints what it printed, `anvil jobs wait <id> [--timeout
  <seconds>]` blocks until it ends and exits non-zero unless it ended `done`, and `anvil jobs cancel
  <id>` stops the job and everything it started (its sub-agents and outside agents go with it). A job
  that was already stopped keeps that end, so a cancel is never overwritten by a late finish.
- **Scheduled runs** (`packages/schedule`) — a project says which prompts should happen on their own in
  `.anvil/schedule.json`: one entry per run with an `id`, the `prompt` its turn is asked, how often it
  runs (`every`: `30s`, `15m`, `2h` or `1d`), and optionally the `model` and `permission` of that turn
  and `enabled: false` to leave an entry in the file without starting it. `anvil schedule` lists the
  entries with the next time each one runs, `anvil schedule add <id> --every 15m --prompt "<text>"` and
  `anvil schedule remove <id>` edit the file, and `anvil schedule run` starts every entry that is due
  as a background job — one pass, so a system scheduler can call it, or `--loop` to stay in the
  foreground and wait for the next one. What already started is remembered in
  `.anvil/schedule-state.json` (a file `anvil init` keeps out of git), an entry whose last job is still
  running is left alone until it ends, a schedule file that cannot be read names the file and the
  entry, and `--now <iso>` with `--json` makes a pass reproducible and scriptable.
- **Permission modes** (`packages/policy`) — every tool call is classified as a read, a write or an
  execute, and the run's mode decides what happens: `read-only` refuses changes, `plan` refuses
  changes too and tells the model to propose the change in a plan instead (its authority ranks with
  read-only and no rule widens it), `approval-required`
  asks before every change, `auto-edit` lets writes through and asks before commands, `full-access`
  allows everything. A refused call never reaches the tool and comes back as an error the model can
  read. A sub-agent inherits its parent's mode and cannot widen it: an inherited mode above the
  ceiling is narrowed, a mode asked for above the ceiling is refused. The `rules` setting puts
  rules on top of the mode: each one names a `tool`, a `path` or a `command` as a glob and says
  `allow`, `deny` or `ask`. The first rule whose every named field fits the call decides — a `deny`
  rule refuses even in `full-access`, an `ask` rule stops for a human even there, and an `allow`
  rule only skips the question the mode would ask, so it can never widen what the mode permits.
  A refusal names the rule (`refused by a rule that forbids tool "write", path "**/.env"`), a
  `policy.denied` event carries it, and a delegation inherits the rules of the run that started it.
  The rules answer an outside agent's calls too: the permissions it asks for, the files it writes
  through Anvil and the commands it starts in a terminal are each matched like a call of Anvil's
  own, a `deny` rule refuses them in any mode, and the refusal the agent sees names the rule.
- **OS sandbox** (`packages/sandbox`) — the permission gate decides which calls may happen; this
  decides what a command that was allowed can still reach. `--sandbox auto` (or `"sandbox"` in
  `.anvil/config.json`) wraps the shell the `bash` tool spawns in Seatbelt through `sandbox-exec` on
  macOS or bubblewrap on Linux: the filesystem is read-only except the paths the run may write, and
  the network is closed unless the permission mode is `full-access`. `read-only` leaves only the
  temporary directories writable, a writable run also gets the repository's git directory so a
  worktree delegation can commit, and `--sandbox required` refuses to start a run on a machine
  without a sandbox instead of quietly running unsandboxed. An installed sandbox is still asked to
  run nothing before a run trusts it, because bubblewrap needs unprivileged user namespaces that
  some kernels turn off. Windows has no sandbox a Node process can enforce, so a plan there is
  `none` with the reason, `anvil doctor` reports what the machine offers, and a run says which
  sandbox it used. Sandboxing is `off` by default, and it only covers the local shell: a command an
  ACP client runs in its own terminal, an MCP tool's process and an outside agent's process keep the
  user's own permissions.
- **MCP, both ways** (`packages/mcp`) — `anvil mcp` serves the workspace tools to another agent over
  stdio, so any MCP client can call them, along with the three read-only session tools
  (`--no-sessions` leaves those out). It serves resources and prompts of its own as well: the
  workspace's sessions as `anvil://sessions` and, through the `anvil://sessions/{id}` template, one
  session's transcript as Markdown, plus every command in `.anvil/commands` as a prompt that takes
  what would follow the command's name (`--no-commands` leaves those out, and a command file that
  does not parse is reported on stderr while the server keeps serving). A uri may only name a
  session this workspace lists, so it can never reach a file outside the session directory. In the
  other direction, the servers listed under `mcpServers` in the project's or the user's
  `.anvil/mcp.json` join a run as `mcp__<server>__<tool>` tools, over stdio or Streamable HTTP. A
  remote tool counts as an execute for the policy, so the permission mode still decides whether it
  may run. Resources and prompts travel the same way: a server that declares them adds
  `mcp__<server>__list_resources`, `mcp__<server>__read_resource`, `mcp__<server>__list_prompts` and
  `mcp__<server>__get_prompt` to the run — reads, so even a `read-only` run may use them — while a
  server that declares neither gets no such tools. `list_resources` also lists the server's templates
  with the `{placeholders}` to fill in, an image resource comes back as an image block the model can
  look at, and Anvil's own server answers the same methods for the resources and prompts a caller
  hands it.
- **ACP agent** (`packages/acp`) — `anvil acp` speaks version 1 of the Agent Client Protocol over
  stdio, so an editor that drives agents over ACP can run Anvil next to its own diff view:
  `initialize`, `session/new`, `session/load`, `session/list`, `session/prompt`, `session/update`,
  `session/set_mode`, `session/set_config_option`, `session/request_permission` and
  `session/cancel`. Every message chunk, thought, tool call and usage report reaches the client
  before the prompt's response, a tool call carries the paths it touches, a permission request
  offers allow once, always allow, reject and never allow for the session, `session/cancel` ends the
  turn with `cancelled` instead of an error, and `session/load` replays a stored session's messages
  and tool calls. A client that advertises `fs.readTextFile`, `fs.writeTextFile` or `terminal` owns
  those calls: reads see the editor's unsaved buffers, writes land in its history and commands run in
  its terminal. Anvil is a client of the same protocol too, which is how it drives the outside agents
  above. [docs/ACP.md](ACP.md) covers the wire details and the Zed settings entry.
- **Hooks** (`packages/hooks`) — commands that run around a run's lifecycle, listed under `hooks` in
  `.anvil/config.json`: `beforeTool` and `afterTool` around every tool call, `runFinished` once the
  run is over, whatever its outcome. A hook reads its payload as JSON on stdin (`event`, `sessionId`,
  `cwd`, `tool`, `toolCallId`, `args`, `isError`, `stopReason`, `error`) and finds the same facts in
  `ANVIL_HOOK_EVENT`, `ANVIL_SESSION_ID`, `ANVIL_CWD`, `ANVIL_TOOL` and `ANVIL_TOOL_CALL_ID`; `tools`
  narrows a hook to the tools it names, `timeoutSeconds` (30 by default) kills one that hangs, and
  what a hook printed is kept up to 8 KB. A hook observes: one that fails, times out or cannot start
  is recorded as a `hook.failed` event, reported by the run and skipped. A `beforeTool` hook that
  asks for it with `"gate": true` may refuse the call as well: when it exits non-zero, cannot start
  or times out, the tool never runs, the model is told `refused by a hook:` with what the hook
  printed (or why it did not exit cleanly), a `hook.denied` event records it and the run goes on —
  a gate that cannot answer refuses, so a broken gate never lets a call through, and a refused call
  runs no `afterTool` hook. `--no-hooks` runs none of them.

## Layout

| Package | Role |
| --- | --- |
| `@anvil-agent/protocol` | Shared domain types: session entries, domain events, routing decisions, the gate. |
| `@anvil-agent/schema` | JSON Schema builders and validation. |
| `@anvil-agent/llm` | Canonical request/response/stream shapes, wire translators for the four client protocols (Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, Gemini `generateContent`), Bedrock Converse, Cohere Chat v2 and Mistral's chat dialect, the adapter registry, provider presets, the price catalog, SSE, the AWS event stream reader, bounded retries, and the stream functions the kernel calls. |
| `@anvil-agent/agent-core` | The agent loop, tool execution, and event stream. |
| `@anvil-agent/tools` | Workspace tools: `read`, `write`, `edit`, `bash`, `glob`, `grep`, each of them able to go through a host that owns the files and the shell, plus the pictures `read` returns and `--image` sends. |
| `@anvil-agent/session` | The session tree, its JSONL file, the event log, session listing, session search, the Markdown and JSON exports, session import, and the read-only session tools. |
| `@anvil-agent/checkpoints` | A copy of every file a write or an edit is about to change, and the undo that puts it back. |
| `@anvil-agent/compaction` | When a transcript has to shrink, where to cut it, and the handoff note the summarizer is asked for. |
| `@anvil-agent/deferral` | `tool_search` and `tool_call`, which keep a large tool catalog out of the request, plus provider-legal tool names. |
| `@anvil-agent/memory` | Project and user instructions, plus the `remember` tool and its notes file. |
| `@anvil-agent/skills` | Skill discovery, the system-prompt catalog, and the `skill` tool. |
| `@anvil-agent/subagents` | The subagent profiles a project defines: their front matter, their instructions, and the directory they live in. |
| `@anvil-agent/todo` | The `todo_write` tool, how a checklist is rendered, and the list a resumed session picks back up. |
| `@anvil-agent/ask` | The `ask_user` tool, how a question is rendered, and how an answer is read back. |
| `@anvil-agent/schedule` | The runs a project schedules: the schedule file, when an entry is due, and what it already started. |
| `@anvil-agent/jobs` | The runs a workspace left to work on their own: one record and one log per job, the detached start, and the stop that takes a job's children with it. |
| `@anvil-agent/codemode` | The `code` tool: a program that calls the run's tools from a worker thread. |
| `@anvil-agent/extensions` | Extension discovery, tool and prompt assembly, and the `onEvent` hook. |
| `@anvil-agent/worktrees` | Git worktrees on `anvil/*` branches: create, list, merge, remove. |
| `@anvil-agent/policy` | Permission modes, tool-effect classification, the approval gate, and the rules that sit on top of a mode. |
| `@anvil-agent/sandbox` | The opt-in OS boundary for a shell command: Seatbelt and bubblewrap plans, the policy that says what may be written, and the probe that proves a sandbox starts. |
| `@anvil-agent/hooks` | Lifecycle hooks: which of them run for an event, how one is spawned, and what it reports. |
| `@anvil-agent/web` | `web_fetch` and `web_search`: the host rules a fetch obeys, the reader that turns HTML into text, and the search backends a project may name. |
| `@anvil-agent/config` | `.anvil/config.json` loading and validation, project scaffolding, the doctor checks, and the workspace's own slash commands. |
| `@anvil-agent/mcp` | MCP client and server: stdio and Streamable HTTP, JSON-RPC, tools, resources and prompts, and server configuration. |
| `@anvil-agent/lsp` | Language servers on stdio: the `lsp` configuration, the client that opens one document and waits for what the server publishes, the pool that starts a server when a file needs it, the `lsp_diagnostics` tool, and the handshake probe `anvil lsp` prints. |
| `@anvil-agent/acp-client` | The newline-delimited JSON-RPC transport both sides of ACP share, the client that drives an outside agent, the registry of presets with the handshake check, the `agents` configuration, and the one program starter that also runs `.cmd` shims on Windows. |
| `@anvil-agent/acp` | The Agent Client Protocol agent: the v1 shapes, the session and permission handlers, and the client's files and terminal as a host. |
| `@anvil-agent/gateway` | Accounts from a file, routing, failover, protocol translation, model aliases, the model-switch gate, keys minted by a command or issued by a provider's own sign-in, what each account may spend in a window of time, and the usage ledger with its JSONL file. |
| `@anvil-agent/server` | Composition root for one run: model, tools, session, persistence. |
| `@anvil-agent/ui` | The local web UI: the control API under `/api`, a run streamed as server-sent events, the client's files under `/app/`, and a built-in page for a build that carries no client. |
| `@anvil-agent/client-api` | The control API as a typed client: one method per route, a run's frames as events, the stream parser, the conversation model a client shows, and the transport a desktop shell or a phone replaces. |
| `@anvil-agent/cli` | `anvil gateway`, `anvil login`, `anvil usage`, `anvil pool`, `anvil run`, `anvil demo`, `anvil chat`, `anvil ui`, `anvil sessions`, `anvil search`, `anvil events`, `anvil delegations`, `anvil todos`, `anvil watch`, `anvil export`, `anvil import`, `anvil checkpoints`, `anvil diff`, `anvil undo`, `anvil mcp`, `anvil lsp`, `anvil acp`, `anvil agents`, `anvil route`, `anvil commands`, `anvil subagents`, `anvil jobs`, `anvil schedule`, `anvil providers`, `anvil prices`, `anvil config`, `anvil init` and `anvil doctor`. |
