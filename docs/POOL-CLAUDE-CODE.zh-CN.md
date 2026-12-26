# 5 分钟：池化你的 Claude Code 密钥

[English](POOL-CLAUDE-CODE.md) | 简体中文

Claude Code 还是 Claude Code。Anvil 在它前面放一个本地网关：两把 API key 组成一个池，遇到 `429`
自动把请求交给下一个账户，每一次尝试都记进账本，`anvil usage` 按账户与模型给它定价。Claude Code
只问一个模型名；这个名字后面的账户可以是 Anthropic、DeepSeek、Kimi、GLM 或 OpenRouter——网关会把
Anthropic Messages 翻译成每个账户自己的协议。

**你需要：** 装好的 Claude Code（`claude`）、Node 22.17 或更新、两把 API key。下面命令按装好的 CLI
写（`npm install -g @anvil-agent/cli`）；从克隆的仓库里跑，`pnpm anvil` 是同一回事。**本文里的模型
id 都是示例**——网关只服务你在账户文件里列出的 id，请换成你的账户真能调用的。

## 1. 把两把密钥放进环境变量

```bash
export ANTHROPIC_API_KEY=sk-ant-...       # 账户 anthropic-a
export ANTHROPIC_API_KEY_2=sk-ant-...     # 账户 anthropic-b：第二把 key、第二个组织或工作区
```

网关启动时从环境变量读密钥，账户文件里不放任何秘密。第二个服务商的密钥同理（`DEEPSEEK_API_KEY`、
`MOONSHOT_API_KEY`、`ZHIPU_API_KEY`、`OPENROUTER_API_KEY` 等）。

## 2. 写 `.anvil/gateway.json`

在你要跑 Claude Code 的项目里创建 `.anvil/gateway.json`：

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

| 字段 | 作用 |
| --- | --- |
| `route` | 池子先挑哪个账户：`order`（按列出顺序）、`round-robin`、`least-used`（按已花 token）、`weighted`。`anvil gateway` 上的同名参数优先于文件。 |
| `cooldownSeconds` | 上游没给 `retry-after` 时，被限流或出错的账户冷却多久。默认 30。 |
| `id`、`provider` | 账户在 `anvil usage`、`anvil pool` 与日志里的名字，以及它遵循的 provider 预设。 |
| `protocol`、`baseUrl` | 上游协议与基础 URL。`anvil providers` 列出全部预设：`anthropic-messages`、`openai-chat-completions`、`openai-responses`、`gemini-generate-content`、`bedrock-converse`、`cohere-chat`、`mistral-chat`。 |
| `apiKeyEnv` | 存放密钥的环境变量。`apiKey` 可以直接内联一把（本地用），`tokenCommand` 现场签发新 key，`login` 走服务商自己的设备码登录。 |
| `models` | 这个账户在上游服务的模型 id。客户端只能要某个账户服务得了的名字。 |
| `aliases` | 客户端可以拿来代替上游 id 的名字。每个别名必须映射到本账户 `models` 里的一个。映射同一个别名的两个账户就组成这个别名的池，各自调用自己的上游模型。 |
| `weight`、`maxConcurrent` | 相对其他服务同一名字的账户，它吃多少流量（默认 1），以及它同时最多扛几个请求。 |
| `quota` | 套餐在一个窗口内允许的用量：`window` 取 `minute`、`hour`、`day` 或 `week`（也可用 `windowSeconds`），配 `maxTokens` 和/或 `maxRequests`。按用量账本统计；花完的账户最后才试。 |

服务 `claude-sonnet-4-5` 的两个账户——直接服务或经 `fast` 别名——互为故障转移目标。下面我们会让
Claude Code 请求 `fast`。

## 3. 启动网关

```bash
anvil gateway --cwd <你的项目>
```

它监听 `http://127.0.0.1:8787`，并打印加载了什么：

```text
[gateway] listening on http://127.0.0.1:8787, upstream http://127.0.0.1:8799
[gateway] accounts: anthropic-a (anthropic-messages), anthropic-b (anthropic-messages)
[gateway] pool: order, cooldown 30s
[gateway] reload: POST /admin/reload re-reads the accounts file
[gateway] aliases: fast -> claude-sonnet-4-5 (anthropic-a), fast -> claude-sonnet-4-5 (anthropic-b)
[gateway] usage ledger: <你的项目>/.anvil/gateway-usage.jsonl
[gateway] token file: <你的项目>/.anvil/gateway-tokens.json
[gateway] quotas: anthropic-a 2000000 tokens and 500 requests per day
```

第一行里的 `upstream` 是 `--upstream` 参数的默认值，存在 `.anvil/gateway.json` 时不会用到。常用参数：
`--port`、`--host`、`--accounts <文件>`、`--route`、`--cooldown <秒>`、`--usage-file <文件>`、
`--no-usage-file`、`--tokens-file <文件>`。

看看它服务什么：

```bash
curl -s http://127.0.0.1:8787/v1/models
# {"object":"list","data":[{"id":"claude-sonnet-4-5",...},{"id":"fast",...}]}
```

让网关留在这个终端里跑着。

## 4. 把 Claude Code 指向它

在第二个终端、同一个项目里：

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

`anvil route claude` 只往 `~/.claude/settings.json` 写指向网关和模型的那几项（`ANTHROPIC_BASE_URL`、
`ANTHROPIC_AUTH_TOKEN`，以及每个档位的模型），文件里其余内容原样不动，被替换的旧内容存为
`settings.json.anvil-backup`。除非网关能回答 `/health` 与 `/v1/models`，否则它什么都不写；网关服务
多个模型时，它会要求你用 `--model` 点名一个。

现在照常运行 `claude`，每个请求都会经过网关。`anvil route codex`、`gemini`、`opencode` 对那几个
agent 做同样的事；`anvil route claude --restore` 把设置放回去（路由新建的文件也会删掉）。

## 5. 遇到 429——自动故障转移

当第一个账户回了 `429`（或 `408`、`425`、`5xx`，或连不上），网关会：

1. 把这次失败的尝试记进账本，并让该账户冷却上游 `retry-after` 或 `cooldownSeconds` 指定的时间；
2. 把同一个请求交给下一个服务该模型或别名的账户；
3. 把那个账户的回答返回给 Claude Code，并带上 `x-anvil-account` 与 `x-anvil-route-reason` 响应头。

在哪里能看到：

- **网关日志**会打印每一次决策：

  ```text
  [gateway] route anthropic-a via anthropic-messages (primary)
  [gateway] failover from anthropic-a: HTTP 429
  [gateway] route anthropic-b via anthropic-messages (failover:429)
  ```

- **响应头**——对一次非流式调用：

  ```bash
  curl -s -D - -o /dev/null http://127.0.0.1:8787/v1/messages \
    -H "content-type: application/json" \
    -d '{"model":"fast","max_tokens":16,"messages":[{"role":"user","content":"hi"}]}'
  # x-anvil-account: anthropic-b
  # x-anvil-route-reason: failover:429
  ```

  `x-anvil-route-reason` 的取值是 `primary`、`sticky` 或 `failover:<状态码>`（策略不是 `order` 时
  后面再拼 `:<策略>`）。

- **池子的状态**能看出谁在冷却、冷却到什么时候（同样来自离线运行，换成本文的账户名）：

  ```bash
  anvil pool --cwd <你的项目>
  # pool: order, cooldown 30s
  # account      provider         weight in flight   max last status  cooling until            key            quota
  # anthropic-a  anthropic             1         0     4         429  2026-12-26T08:19:28.478Z -              0/2000000 tok, 0/500 req
  # anthropic-b  anthropic             1         0     -         200  -                        -              -
  ```

  `anvil pool --refresh` 会为带 `tokenCommand` 的账户要一把新 key。

不用刻意去制造 429：`anvil demo` 不需要密钥就做同样的事——两个池化账户，第一个先回一次 429，网关
故障转移到第二个。

## 6. 看它花了多少

```bash
anvil prices --sync          # 从 models.dev 读标价写进 .anvil/prices.json
anvil usage --cwd <你的项目>
```

输出长这样——下面的数字来自 [EVIDENCE.md](EVIDENCE.md) 里的离线 mock 运行，只是换成本文的账户名与模型名
展示；你自己的账本打印的是你的账户、你的模型与你的价格：

```text
account    provider         model            requests failures        in       out   cache r   cache w     total         cost
anthropic-a anthropic        claude-sonnet-4-5        0        1         0         0         0         0         0            0
anthropic-b anthropic        claude-sonnet-4-5        3        0        30        60         0         0        90     0.000990

3 request(s), 1 failure(s), 90 tokens (in 30, out 60, cache read 0, cache write 0) since 2026-12-26T08:18:52.971Z, cost $0.000990
```

账本在 `.anvil/gateway-usage.jsonl`，下次启动会重放，所以合计能跨重启保留。价格来自
`.anvil/prices.json`（`anvil prices --sync`，可加 `--provider anthropic,deepseek`）与
`.anvil/config.json` 里的 `prices`（后者优先）；没人定价的模型不显示 `cost` 列，并计为未定价。
`anvil usage --json` 把同一份账本输出成数据。这里的费用是标价，不等于服务商实际向你收的钱。

## `anvil ui` 里的网关控制台

```bash
anvil ui --cwd <你的项目>     # 打开 http://127.0.0.1:8788/app/
```

客户端顶栏的网关按钮切到网关控制台：

- **Agents**——把 Claude Code、Codex CLI、Gemini CLI 或 OpenCode 指向网关，或把配置放回去。
- **Accounts**——增删改 `.anvil/gateway.json` 里的账户；密钥放在环境变量里（显示 `apiKeyEnv` 是否
  已设置）或按你的选择内联。
- **Routing**——策略、冷却、实时池与密钥刷新。
- **Usage**——网关按账户与模型花掉了多少。

保存的修改会写进 `.anvil/gateway.json`；如果网关是用这个文件启动的，它会立刻生效：控制台会调用
`POST /admin/reload`（你也可以自己跑 `curl -X POST http://127.0.0.1:8787/admin/reload`）。没有用
账户文件启动的网关不能热重载，需要重启才生效。`anvil demo --ui` 不需要密钥和配置就能打开同一个
控制台。

## 同一个名字后面的其他服务商

`anvil providers` 列出每个预设的协议、基础 URL 与密钥变量。最常放在 Claude Code 后面的几个：

| Provider id | 协议 | 基础 URL | 密钥变量 |
| --- | --- | --- | --- |
| `anthropic` | `anthropic-messages` | `https://api.anthropic.com` | `ANTHROPIC_API_KEY` |
| `deepseek` | `openai-chat-completions` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` |
| `moonshot`（Kimi） | `openai-chat-completions` | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` |
| `zhipu`（GLM） | `openai-chat-completions` | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPU_API_KEY` |
| `openrouter` | `openai-chat-completions` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |

每个服务商一个账户——把模型 id 换成你的 key 真能调用的，并让每个账户映射同一个别名，它们就能池化
在一起：

```json
{
  "id": "deepseek",
  "provider": "deepseek",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.deepseek.com/v1",
  "apiKeyEnv": "DEEPSEEK_API_KEY",
  "models": ["<DeepSeek 服务的某个模型>"],
  "aliases": { "fast": "<同一个模型>" }
}
```

```json
{
  "id": "kimi",
  "provider": "moonshot",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.moonshot.cn/v1",
  "apiKeyEnv": "MOONSHOT_API_KEY",
  "models": ["<Moonshot 服务的某个模型>"],
  "aliases": { "fast": "<同一个模型>" }
}
```

```json
{
  "id": "glm",
  "provider": "zhipu",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
  "apiKeyEnv": "ZHIPU_API_KEY",
  "models": ["<智谱服务的某个模型>"],
  "aliases": { "fast": "<同一个模型>" }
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

OpenRouter 的模型名是 `<vendor>/<model>` 的形式。网关只服务你列出的 id，所以请从服务商当前的模型
列表里抄。这些账户都映射 `fast` 时，`anvil route claude --model fast` 就能让 Claude Code 的请求
落到池子挑中的任意一个账户，各自用自己账户的协议；某个服务商的账户回 `429`，就故障转移到下一个
映射 `fast` 的账户。账户还可以用 `baseUrl` 指向区域或代理端点；其余预设（`openai`、`openai-chat`、
`volcengine-ark`、`volcengine-ark-anthropic`、`gemini`、`bedrock`、`cohere`、`mistral`）用
`anvil providers` 查看。

## 不工作时

- `anvil doctor --cwd <你的项目>` 会检查网关（`/health`、`/v1/models`）以及有没有 agent 已被路由。
- `account "x" names the environment variable Y, which is not set`——在运行 `anvil gateway` 的终端里
  导出这个变量，然后重启网关。
- `the gateway does not serve "<model>"; it serves: ...`——`anvil route` 的 `--model` 必须是
  `GET /v1/models` 列出的 id 或别名之一。
- `no Anvil gateway at http://127.0.0.1:8787`——先启动 `anvil gateway --cwd <你的项目>`，或者给
  `anvil route` 与 `anvil usage` 传 `--gateway <url>`。
- Claude Code 还是直接连 Anthropic：先 `anvil route claude --restore` 再重新路由，并检查
  `~/.claude/settings.json` 里有没有 `ANTHROPIC_BASE_URL`。
- Anvil 自己的运行（`anvil run`、`anvil chat`、`anvil ui`）会带会话 id；会话中途切到只有别的服务商
  才提供的模型时，网关会用 `409` 拦住，等你批准。Claude Code 不带会话 id，所以它的请求不会被拦。
- 想全部还原：`anvil route claude --restore`。

相关：[QUICKSTART.zh-CN.md](QUICKSTART.zh-CN.md)、[COMMANDS.zh-CN.md](COMMANDS.zh-CN.md)、
[CLIENT.zh-CN.md](CLIENT.zh-CN.md)、[EVIDENCE.md](EVIDENCE.md)、[EXTENDING.zh-CN.md](EXTENDING.zh-CN.md)
（每个账户字段的完整说明）。
