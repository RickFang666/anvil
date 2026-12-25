# Quickstart with a real provider

English | [简体中文](QUICKSTART.zh-CN.md)

`anvil demo` runs a whole turn with no key and no configuration. This page goes from a key to an
agent that works on your own code, and says what to check when it does not answer.

Every command is written as `pnpm anvil <command>`, the form a clone uses. Installed from npm with
`npm install -g @anvil-agent/cli` the same commands are `anvil <command>`.

## 1. Install, and check the workspace

```bash
pnpm install
pnpm anvil doctor --cwd <your project>
```

`anvil doctor` checks the workspace, the model access the configuration asks for, the MCP servers,
the sandbox and git, one item at a time, and names the thing to fix instead of leaving a stack
trace for later.

## 2. One provider, no gateway

The shortest path: a provider preset, its key in the environment, and a model that provider serves.

```bash
export ANTHROPIC_API_KEY=...        # or OPENAI_API_KEY, GEMINI_API_KEY, ARK_API_KEY, ...
pnpm anvil providers                # every preset: its protocol, its base URL, the variable that holds the key
pnpm anvil run --cwd <your project> --provider anthropic --model <a model that provider serves> \
  --prompt "read package.json and tell me what this project is"
```

The run leaves a session under `.anvil/sessions`. `pnpm anvil sessions` lists them, and
`pnpm anvil chat --cwd <your project> --provider anthropic --model <the same model>` keeps one
open, with the same tools, memory, skills, compaction and budget as a run.

To make that the default of a project, put it in `.anvil/config.json` — `pnpm anvil init` writes a
starter file, and `pnpm anvil config` prints what a project ends up with:

```json
{
  "provider": "anthropic",
  "model": "<a model that provider serves>",
  "permission": "auto-edit"
}
```

## 3. A gateway in front of several accounts

The gateway is one HTTP surface that speaks Anthropic Messages, OpenAI Chat Completions, OpenAI
Responses and Gemini `generateContent`, and sends each request to an account in that account's own
protocol. A client keeps one URL and one model name while the accounts behind it change.

`.anvil/gateway.json` holds the accounts. It carries no secret: an account names the environment
variable its key is in.

```json
{
  "accounts": [
    {
      "id": "anthropic",
      "provider": "anthropic",
      "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com",
      "apiKeyEnv": "ANTHROPIC_API_KEY",
      "models": ["<a model this account serves>"]
    },
    {
      "id": "openai",
      "provider": "openai",
      "protocol": "openai-responses",
      "baseUrl": "https://api.openai.com/v1",
      "apiKeyEnv": "OPENAI_API_KEY",
      "models": ["<a model this account serves>"]
    }
  ]
}
```

```bash
pnpm anvil gateway --cwd <your project>                                    # terminal 1, http://127.0.0.1:8787
pnpm anvil chat --cwd <your project> --model <one of the models above>     # terminal 2
```

What the gateway answers: `GET /health`, `GET /v1/models`, `GET /v1beta/models`,
`POST /v1/messages`, `POST /v1/chat/completions`, `POST /v1/responses` and
`POST /v1beta/models/<model>:generateContent` (or `:streamGenerateContent`). Every attempt lands in
a usage ledger that survives a restart.

Accounts that serve the same model are a pool: `--route order|round-robin|least-used|weighted`
picks who is tried first, an account that answers `429` or `5xx` is benched for `--cooldown
<seconds>` or for as long as its `retry-after` asks, and `pnpm anvil pool` shows who is carrying
what. An account may also carry:

| Field | What it does |
| --- | --- |
| `aliases` | Names a client may ask for instead of the model ids it serves. |
| `weight`, `maxConcurrent` | How much of the traffic it takes, and how many requests it carries at once. |
| `quota` | What its plan allows in one window of time; an account that has spent it is tried last. |
| `tokenCommand` | A command that prints a fresh key, run when the account starts without one or an upstream refuses it. |
| `login` | Where the provider signs the account in by itself; `pnpm anvil login <account>` walks that flow. |

A session that switches to a model another provider serves is gated: the gateway refuses the switch
with `409` until the client approves it, and the refusal carries a bounded diff and failing-test
output, never the transcript.

## 4. Let an installed agent run on the gateway

```bash
pnpm anvil route claude --model <one of the models above>    # or codex, gemini, or opencode
pnpm anvil route claude --restore                             # put the settings back
```

The command writes the settings that point Claude Code's `~/.claude/settings.json`, Codex's
`~/.codex/config.toml`, OpenCode's `opencode.json` or Gemini CLI's `~/.gemini/settings.json` at the
gateway, leaves every other setting in
the file alone and keeps what it replaced as `<file>.anvil-backup`. Nothing is written unless a
gateway answers `/health` and `/v1/models`, and a gateway that serves several models makes it
refuse until `--model` names one.

Gemini CLI reads its endpoint from the environment, so `route gemini` writes `~/.gemini/.env` as
well and prints what can still get in the way: Gemini CLI loads the first `.env` it finds from the
folder it runs in upwards before the one in your home directory, and a variable already set in the
shell is never overridden — `GOOGLE_API_KEY` wins over `GEMINI_API_KEY`. If Gemini CLI still reaches
Google, export `GOOGLE_GEMINI_BASE_URL=<the gateway>` and `GEMINI_API_KEY=anvil` in the shell you
start it from.

## 5. See what it spent

```bash
pnpm anvil usage              # the gateway's ledger: tokens and requests per account and model
pnpm anvil prices --sync      # read a published price list into .anvil/prices.json
pnpm anvil usage --json       # the same ledger, for a script
```

## When it does not answer

- `pnpm anvil doctor --cwd <your project>` first: it names the missing thing.
- `curl http://127.0.0.1:8787/health` and `curl http://127.0.0.1:8787/v1/models` — a name that is
  not in the list is refused with `model <name> is not served by this gateway`.
- A key that expires: give the account a `tokenCommand`, or a `login` block and
  `pnpm anvil login <account>`, and let the gateway renew it; `pnpm anvil pool --refresh` asks for
  a new key now.
- A command that refuses says why in one line on stderr; `--debug` (or `ANVIL_DEBUG=1`) adds the
  stack.

[README.md](../README.md) describes every command and every package;
[COMPARISON.md](COMPARISON.md) compares Anvil with the other agent tools, feature by feature.
