# Pool your Claude Code keys in 5 minutes

English | [简体中文](POOL-CLAUDE-CODE.zh-CN.md)

Claude Code stays Claude Code. Anvil puts a local gateway in front of it: two API keys become a pool,
a `429` moves the request to the next account, and every attempt lands in a ledger that `anvil usage`
prices per account and model. Claude Code asks for one model name; the accounts behind that name can
be Anthropic, DeepSeek, Kimi, GLM or OpenRouter, because the gateway translates Anthropic Messages
into each account's own protocol.

**What you need:** Claude Code installed (`claude`), Node 22.17 or newer, and two API keys. The
commands below are written for the installed CLI (`npm install -g @anvil-agent/cli`); from a clone,
`pnpm anvil` runs the same thing. **Model ids in this guide are examples** — the gateway serves
exactly the ids you list in its accounts file, so replace them with ones your accounts can call.

## 1. Put two keys in the environment

```bash
export ANTHROPIC_API_KEY=sk-ant-...       # account anthropic-a
export ANTHROPIC_API_KEY_2=sk-ant-...     # account anthropic-b: a second key, org or workspace
```

The gateway reads the key from the environment when it starts; the accounts file never holds a
secret. A second provider's key works the same way (`DEEPSEEK_API_KEY`, `MOONSHOT_API_KEY`,
`ZHIPU_API_KEY`, `OPENROUTER_API_KEY`, ...).

## 2. Write `.anvil/gateway.json`

Create `.anvil/gateway.json` in the project you will run Claude Code in:

```json
{
  "route": "order",
  "cooldownSeconds": 30,
  "accounts": [
    {
      "id": "anthropic-a",
      "provider": "anthropic",
      "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com",
      "apiKeyEnv": "ANTHROPIC_API_KEY",
      "models": ["claude-sonnet-4-5"],
      "aliases": { "fast": "claude-sonnet-4-5" },
      "weight": 1,
      "maxConcurrent": 4,
      "quota": { "window": "day", "maxTokens": 2000000, "maxRequests": 500 }
    },
    {
      "id": "anthropic-b",
      "provider": "anthropic",
      "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com",
      "apiKeyEnv": "ANTHROPIC_API_KEY_2",
      "models": ["claude-sonnet-4-5"],
      "aliases": { "fast": "claude-sonnet-4-5" }
    }
  ]
}
```

| Field | What it does |
| --- | --- |
| `route` | How the pool picks the first account: `order` (as listed), `round-robin`, `least-used` (by tokens spent) or `weighted`. A flag on `anvil gateway` wins over the file. |
| `cooldownSeconds` | How long a rate-limited or failing account is benched when the upstream names no `retry-after`. Default 30. |
| `id`, `provider` | The account's name in `anvil usage`, `anvil pool` and the logs, and the provider preset it follows. |
| `protocol`, `baseUrl` | The upstream wire protocol and base URL. `anvil providers` lists the presets: `anthropic-messages`, `openai-chat-completions`, `openai-responses`, `gemini-generate-content`, `bedrock-converse`, `cohere-chat`, `mistral-chat`. |
| `apiKeyEnv` | The environment variable that holds the key. `apiKey` takes one inline for a local setup, `tokenCommand` mints a fresh one, `login` walks the provider's own device sign-in. |
| `models` | The model ids this account serves upstream. A client can only ask for a name some account serves. |
| `aliases` | Names a client may ask for instead of the upstream ids. Every alias must map to one of this account's `models`. Two accounts that map the same alias are a pool for it, each calling its own upstream model. |
| `weight`, `maxConcurrent` | How much traffic the account takes against the others serving the same name (default 1), and how many requests it may carry at once. |
| `quota` | What the plan allows in one window: `window` is `minute`, `hour`, `day` or `week` (or `windowSeconds`), with `maxTokens` and/or `maxRequests`. Counted from the usage ledger; an account that has spent it is tried last. |

Two accounts serving `claude-sonnet-4-5` — directly or through the `fast` alias — are failover
targets for each other. Later in this guide you will point Claude Code at `fast`.

## 3. Start the gateway

```bash
anvil gateway --cwd <your project>
```

It listens on `http://127.0.0.1:8787` and prints what it loaded:

```text
[gateway] listening on http://127.0.0.1:8787, upstream http://127.0.0.1:8799
[gateway] accounts: anthropic-a (anthropic-messages), anthropic-b (anthropic-messages)
[gateway] pool: order, cooldown 30s
[gateway] reload: POST /admin/reload re-reads the accounts file
[gateway] aliases: fast -> claude-sonnet-4-5 (anthropic-a), fast -> claude-sonnet-4-5 (anthropic-b)
[gateway] usage ledger: <your project>/.anvil/gateway-usage.jsonl
[gateway] token file: <your project>/.anvil/gateway-tokens.json
[gateway] quotas: anthropic-a 2000000 tokens and 500 requests per day
```

The `upstream` in the first line is the `--upstream` flag's default and is not used when
`.anvil/gateway.json` exists. Useful flags: `--port`, `--host`, `--accounts <file>`, `--route`,
`--cooldown <seconds>`, `--usage-file <file>`, `--no-usage-file`, `--tokens-file <file>`.

Check what it serves:

```bash
curl -s http://127.0.0.1:8787/v1/models
# {"object":"list","data":[{"id":"claude-sonnet-4-5",...},{"id":"fast",...}]}
```

Leave the gateway running in this terminal.

## 4. Point Claude Code at it

In a second terminal, in the same project:

```bash
anvil route claude --model fast
```

```text
routed Claude Code through http://127.0.0.1:8787
wrote /home/you/.claude/settings.json (was backed up to /home/you/.claude/settings.json.anvil-backup)
  env.ANTHROPIC_BASE_URL = http://127.0.0.1:8787
  env.ANTHROPIC_AUTH_TOKEN = anvil
  env.ANTHROPIC_MODEL = fast (and the Opus, Sonnet, Haiku and subagent tiers)
put it back with: anvil route claude --restore
```

`anvil route claude` writes only the settings that name the gateway and the model into
`~/.claude/settings.json` (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, and the model for every
tier), leaves the rest of the file alone, and keeps what it replaced as
`settings.json.anvil-backup`. It refuses to write anything unless the gateway answers `/health` and
`/v1/models`, and a gateway that serves more than one model makes it ask for `--model`.

Now run `claude` as usual. Every request goes to the gateway. `anvil route codex`, `gemini` and
`opencode` do the same for those agents, and `anvil route claude --restore` puts your settings back
(and deletes a file the route created).

## 5. Hit a 429 — failover is automatic

When the first account answers `429` (or `408`, `425`, `5xx`, or is unreachable), the gateway:

1. counts the failed attempt in the ledger and benches the account for the upstream's `retry-after`
   or `cooldownSeconds`,
2. sends the same request to the next account that serves the model or alias,
3. returns that account's answer to Claude Code, with the headers `x-anvil-account` and
   `x-anvil-route-reason`.

Where you see it:

- **The gateway log** prints each decision:

  ```text
  [gateway] route anthropic-a via anthropic-messages (primary)
  [gateway] failover from anthropic-a: HTTP 429
  [gateway] route anthropic-b via anthropic-messages (failover:429)
  ```

- **Response headers** — for a non-streaming call:

  ```bash
  curl -s -D - -o /dev/null http://127.0.0.1:8787/v1/messages \
    -H "content-type: application/json" \
    -d '{"model":"fast","max_tokens":16,"messages":[{"role":"user","content":"hi"}]}'
  # x-anvil-account: anthropic-b
  # x-anvil-route-reason: failover:429
  ```

  `x-anvil-route-reason` is `primary`, `sticky` or `failover:<status>` (with `:<strategy>` appended
  when the strategy is not `order`).

- **The pool** shows who is benched and until when (again from the offline run, under this guide's
  account names):

  ```bash
  anvil pool --cwd <your project>
  # pool: order, cooldown 30s
  # account      provider         weight in flight   max last status  cooling until            key            quota
  # anthropic-a  anthropic             1         0     4         429  2026-12-26T08:19:28.478Z -              0/2000000 tok, 0/500 req
  # anthropic-b  anthropic             1         0     -         200  -                        -              -
  ```

  `anvil pool --refresh` asks for a fresh key for accounts that have a `tokenCommand`.

You do not have to force a 429 to see this: `anvil demo` does the same thing with no key — two
pooled accounts, the first answers 429 once, the gateway fails over to the second.

## 6. See what it spent

```bash
anvil prices --sync          # read list prices from models.dev into .anvil/prices.json
anvil usage --cwd <your project>
```

The output has this shape — the numbers below are the offline mock run from
[EVIDENCE.md](EVIDENCE.md), printed under the account and model names of this guide; your own ledger
shows your accounts, your models and your prices:

```text
account    provider         model            requests failures        in       out   cache r   cache w     total         cost
anthropic-a anthropic        claude-sonnet-4-5        0        1         0         0         0         0         0            0
anthropic-b anthropic        claude-sonnet-4-5        3        0        30        60         0         0        90     0.000990

3 request(s), 1 failure(s), 90 tokens (in 30, out 60, cache read 0, cache write 0) since 2026-12-26T08:18:52.971Z, cost $0.000990
```

The ledger is `.anvil/gateway-usage.jsonl` and is replayed on the next start, so the totals survive
a restart. Prices come from `.anvil/prices.json` (`anvil prices --sync`, optionally
`--provider anthropic,deepseek`) and the `prices` map in `.anvil/config.json`, which wins; a model
nobody priced shows no `cost` column and is counted as unpriced. `anvil usage --json` prints the
same ledger as data. The cost is list price, not what your provider actually charged.

## The gateway console in `anvil ui`

```bash
anvil ui --cwd <your project>     # open http://127.0.0.1:8788/app/
```

The gateway button in the client's header switches to the gateway console:

- **Agents** — route Claude Code, Codex CLI, Gemini CLI or OpenCode at the gateway, or restore them.
- **Accounts** — add, edit and delete the accounts of `.anvil/gateway.json`; keys stay in environment
  variables (`apiKeyEnv` is named and shown as set or missing) or inline if you choose.
- **Routing** — strategy, cooldown, the live pool and key refresh.
- **Usage** — what the gateway spent per account and model.

A saved edit is written to `.anvil/gateway.json` and applied to a running gateway at once when the
gateway was started from that file: the console calls `POST /admin/reload` (or run
`curl -X POST http://127.0.0.1:8787/admin/reload` yourself). A gateway started without a file cannot
reload; restart it to apply the change. `anvil demo --ui` opens the same console with no key and no
configuration.

## Other providers behind the same name

`anvil providers` lists every preset with its protocol, base URL and key variable. The ones most
often put behind Claude Code:

| Provider id | Protocol | Base URL | Key variable |
| --- | --- | --- | --- |
| `anthropic` | `anthropic-messages` | `https://api.anthropic.com` | `ANTHROPIC_API_KEY` |
| `deepseek` | `openai-chat-completions` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` |
| `moonshot` (Kimi) | `openai-chat-completions` | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` |
| `zhipu` (GLM) | `openai-chat-completions` | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPU_API_KEY` |
| `openrouter` | `openai-chat-completions` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |

An account for each — swap in a model id your key can call, and the same alias name on each so they
pool together:

```json
{
  "id": "deepseek",
  "provider": "deepseek",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.deepseek.com/v1",
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "models": ["<a model DeepSeek serves>"],
  "aliases": { "fast": "<the same model>" }
}
```

```json
{
  "id": "kimi",
  "provider": "moonshot",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.moonshot.cn/v1",
  "apiKeyEnv": "MOONSHOT_API_KEY",
  "models": ["<a model Moonshot serves>"],
  "aliases": { "fast": "<the same model>" }
}
```

```json
{
  "id": "glm",
  "provider": "zhipu",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
  "apiKeyEnv": "ZHIPU_API_KEY",
  "models": ["<a model Zhipu serves>"],
  "aliases": { "fast": "<the same model>" }
}
```

```json
{
  "id": "openrouter",
  "provider": "openrouter",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://openrouter.ai/api/v1",
  "apiKeyEnv": "OPENROUTER_API_KEY",
  "models": ["<vendor>/<model>"],
  "aliases": { "fast": "<vendor>/<model>" }
}
```

OpenRouter names models as `<vendor>/<model>`. The gateway serves exactly the ids you list, so
copy them from the provider's current model list. With all of these mapping `fast`,
`anvil route claude --model fast` lets Claude Code's requests reach whichever account the pool
picks, each in that account's own protocol; a `429` on one provider's account fails over to the
next account that maps `fast`. Accounts can also override `baseUrl` for regional or proxy
endpoints, and `anvil providers` prints the rest of the presets (`openai`, `openai-chat`,
`volcengine-ark`, `volcengine-ark-anthropic`, `gemini`, `bedrock`, `cohere`, `mistral`).

## When something does not work

- `anvil doctor --cwd <your project>` checks the gateway (`/health`, `/v1/models`) and whether any
  agent is routed.
- `account "x" names the environment variable Y, which is not set` — export the variable in the
  terminal that runs `anvil gateway`, then restart it.
- `the gateway does not serve "<model>"; it serves: ...` — `--model` on `anvil route` must be one of
  the ids or aliases `GET /v1/models` lists.
- `no Anvil gateway at http://127.0.0.1:8787` — start `anvil gateway --cwd <your project>` first, or
  pass `--gateway <url>` to `anvil route` and `anvil usage`.
- Claude Code still talks to Anthropic directly: `anvil route claude --restore` then route again,
  and check `~/.claude/settings.json` carries `ANTHROPIC_BASE_URL`.
- Anvil's own runs (`anvil run`, `anvil chat`, `anvil ui`) send a session id; a mid-session switch
  to a model only another provider serves is gated with a `409` until approved. Claude Code does
  not send a session id, so its requests are never gated.
- To undo everything: `anvil route claude --restore`.

Related: [QUICKSTART.md](QUICKSTART.md), [COMMANDS.md](COMMANDS.md), [CLIENT.md](CLIENT.md),
[EVIDENCE.md](EVIDENCE.md), [EXTENDING.md](EXTENDING.md) (every account field in detail).
