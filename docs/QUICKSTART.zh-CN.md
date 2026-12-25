# 接真实服务商的快速上手

[English](QUICKSTART.md) | 简体中文

`anvil demo` 不需要密钥、也不需要任何配置就能跑完一整轮。这一页从一把密钥走到一个能在你自己代码上
干活的 agent，并说明它不应答时该查什么。

下面每条命令都写成 `pnpm anvil <命令>`，这是从克隆的仓库里跑的形式；用
`npm install -g @anvil-agent/cli` 装好之后，同样的命令就是 `anvil <命令>`。

## 1. 安装，并检查工作区

```bash
pnpm install
pnpm anvil doctor --cwd <你的项目>
```

`anvil doctor` 会逐项检查工作区、配置要求的模型访问、MCP 服务器、沙箱与 git，并直接指出要修的是
哪一项，而不是把堆栈留到后面。

## 2. 单个服务商，不经网关

最短路径：一个 provider 预设、放在环境变量里的密钥、以及该服务商提供的一个模型。

```bash
export ANTHROPIC_API_KEY=...        # 或 OPENAI_API_KEY、GEMINI_API_KEY、ARK_API_KEY 等
pnpm anvil providers                # 全部预设：它说哪种协议、基础 URL、密钥放在哪个变量
pnpm anvil run --cwd <你的项目> --provider anthropic --model <该服务商提供的某个模型> \
  --prompt "读一下 package.json，告诉我这个项目是做什么的"
```

这次运行会在 `.anvil/sessions` 下留下一个会话。`pnpm anvil sessions` 列出它们；
`pnpm anvil chat --cwd <你的项目> --provider anthropic --model <同一个模型>` 让一个会话保持打开，
工具、记忆、Skills、压缩与预算都与一次运行完全一致。

要让这套成为某个项目的默认配置，写进 `.anvil/config.json` 即可——`pnpm anvil init` 会写一份起始
文件，`pnpm anvil config` 打印这个项目最终生效的配置：

```json
{
  "provider": "anthropic",
  "model": "<该服务商提供的某个模型>",
  "permission": "auto-edit"
}
```

## 3. 在多个账户前面放一个网关

网关是单一 HTTP 入口，同时说 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 与
Gemini `generateContent`，并把每个请求发给某个账户、且用那个账户自己的协议。客户端始终只认一个 URL
和一个模型名，而它背后的账户可以随时更换。

`.anvil/gateway.json` 描述这些账户。文件里没有秘密：账户只写明它的密钥在哪个环境变量里。

```json
{
  "accounts": [
    {
      "id": "anthropic",
      "provider": "anthropic",
      "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com",
      "apiKeyEnv": "ANTHROPIC_API_KEY",
      "models": ["<这个账户提供的某个模型>"]
    },
    {
      "id": "openai",
      "provider": "openai",
      "protocol": "openai-responses",
      "baseUrl": "https://api.openai.com/v1",
      "apiKeyEnv": "OPENAI_API_KEY",
      "models": ["<这个账户提供的某个模型>"]
    }
  ]
}
```

```bash
pnpm anvil gateway --cwd <你的项目>                                  # 终端 1，http://127.0.0.1:8787
pnpm anvil chat --cwd <你的项目> --model <上面某个模型>               # 终端 2
```

网关会应答：`GET /health`、`GET /v1/models`、`GET /v1beta/models`、`POST /v1/messages`、
`POST /v1/chat/completions`、`POST /v1/responses`，以及
`POST /v1beta/models/<模型>:generateContent`（或 `:streamGenerateContent`）。每一次尝试都会记进
用量账本，重启后仍然保留。

服务同一个模型的账户组成一个池：`--route order|round-robin|least-used|weighted` 决定先试谁，应答
`429` 或 `5xx` 的账户会被搁置 `--cooldown <秒>`（或按它的 `retry-after` 要求的时间），
`pnpm anvil pool` 显示谁在扛流量。账户还可以带上：

| 字段 | 作用 |
| --- | --- |
| `aliases` | 客户端可以改用的名字，映射到它真正提供的模型 id。 |
| `weight`、`maxConcurrent` | 它分到多少流量，以及同时能扛几个请求。 |
| `quota` | 它的套餐在一个时间窗口里允许多少；花光的账户排到最后去试。 |
| `tokenCommand` | 一条打印新密钥的命令，账户启动时没有密钥、或上游拒绝现有密钥时运行。 |
| `login` | 服务商自己给账户签发令牌的位置；`pnpm anvil login <账户>` 走完这套流程。 |

会话要切换到另一个 provider 提供的模型时会过闸门：网关以 `409` 拒绝，直到客户端批准；拒绝时只带
有界的 diff 与失败测试输出，绝不带会话原文。

## 4. 让已安装的 agent 走这个网关

```bash
pnpm anvil route claude --model <上面某个模型>    # 或 codex、gemini、opencode
pnpm anvil route claude --restore                  # 把设置放回去
```

这条命令写入让 Claude Code 的 `~/.claude/settings.json`、Codex 的 `~/.codex/config.toml`、
OpenCode 的 `opencode.json` 或 Gemini CLI 的 `~/.gemini/settings.json` 指向网关的设置，文件里其他
设置一律不动，被替换的文件留成
`<文件>.anvil-backup`。只有网关真的应答 `/health` 与 `/v1/models` 时它才写；网关提供多个模型时，
它会拒绝，直到 `--model` 指明其中一个。

Gemini CLI 的入口地址读的是环境变量，所以 `route gemini` 还会写 `~/.gemini/.env`，并打印仍然可能
碍事的地方：Gemini CLI 会从它运行的目录往上找 `.env`，加载找到的第一个，主目录里那份排在后面；
shell 里已经设好的变量永远不会被覆盖——`GOOGLE_API_KEY` 优先于 `GEMINI_API_KEY`。如果 Gemini CLI
仍然连到了 Google，就在启动它的那个 shell 里 export `GOOGLE_GEMINI_BASE_URL=<网关地址>` 与
`GEMINI_API_KEY=anvil`。

## 5. 看看花了多少

```bash
pnpm anvil usage              # 网关账本：按账户与模型的 token 与请求数
pnpm anvil prices --sync      # 把公开的价格表读进 .anvil/prices.json
pnpm anvil usage --json       # 同一份账本，给脚本用
```

## 它不应答时

- 先跑 `pnpm anvil doctor --cwd <你的项目>`：它会指出缺的是什么。
- `curl http://127.0.0.1:8787/health` 与 `curl http://127.0.0.1:8787/v1/models`——不在列表里的
  名字会被拒绝：`model <名字> is not served by this gateway`。
- 密钥会过期：给账户配 `tokenCommand`，或配 `login` 并跑 `pnpm anvil login <账户>`，让网关自己续期；
  `pnpm anvil pool --refresh` 立刻要一把新密钥。
- 命令拒绝时会在 stderr 用一行说明原因；`--debug`（或 `ANVIL_DEBUG=1`）会附上堆栈。

[README.zh-CN.md](../README.zh-CN.md) 逐条说明每个命令与每个包；
[COMPARISON.zh-CN.md](COMPARISON.zh-CN.md) 把 Anvil 与其他 agent 工具逐项对比。
