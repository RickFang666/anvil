<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-horizontal.svg">
    <img src="docs/assets/brand/logo-horizontal.png" width="300" alt="Anvil">
  </picture>
</p>

# Anvil

[English](README.md) | 简体中文

[![CI](https://github.com/RickFang666/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/RickFang666/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.17-brightgreen)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.zh-CN.md)

**Anvil——开源 coding agent 控制平面。** 把 Claude Code、Codex、Gemini CLI、OpenCode 和 Anvil 自己的 MIT
agent 放进同一个工作区：统一会话、统一审批、统一权限规则、检查点可撤销，Web / 桌面 / 手机同一套客户端；
内置本地网关池化你的 key、429 自动切换、每笔请求计价。

Claude Code、Codex CLI、Gemini CLI、OpenCode 各自的长处保留；Anvil 把它们和 Anvil 自己的 agent 放在一起
跑——同一份会话历史、同一套权限策略、同一套控制 API，背后是 Web 客户端、桌面外壳与手机应用。网关只是它的
一块能力，不是全部。

```bash
npm install -g @anvil-agent/cli
anvil demo --ui        # 零密钥、零配置：http://127.0.0.1:8788/app/
# 或者不安装直接跑：  npx -y @anvil-agent/cli demo --ui
```

`anvil demo --ui` 在一个脚本化上游前面起一个带两个池化账户的网关：第一个账户先回一次 `429`，网关故障转移
到第二个，这一轮写入一个文件再读回来，客户端打开时停在会话上，旁边就是网关控制台（`--open` 打开浏览器，
`--port` 换端口，Ctrl+C 停止；不向任何地方发送数据，工作区是临时目录）。

![Anvil 客户端里的网关控制台：Claude Code、Codex CLI、Gemini CLI 与 OpenCode，一键指向网关](docs/screenshots/gateway-agents.png)

## 三件你可以自己验证的事

- **把你在用的 agent 和 Anvil 自己的 agent 放在一起托管。** `anvil agents add claude` 把一个预设写进
  `.anvil/config.json`（六个已验证的预设：Claude Code、Codex CLI、Gemini CLI、OpenCode、Goose、Copilot）。
  在 Web 客户端的输入框里把 "Anvil agent" 换成这个 agent：运行就在同一段对话里实时流式到达，审批与提问
  就地回答，这一轮像其他运行一样记成一个会话。脚本里 `POST /api/runs` 传 `{ prompt, agent }`；终端里
  `anvil agents run <name> --prompt "<text>"`。外部 agent 被 deny 规则拦截的复现见
  [docs/EVIDENCE.md](docs/EVIDENCE.md)。
- **规则、检查点与撤销，对自有 agent 和外部 agent 一视同仁。** 一张有序的 `allow` / `deny` / `ask` 规则表
  覆盖工具、路径与命令，决定 Anvil 自己的 agent 和外部 agent 能写什么、能跑什么：`deny` 规则在
  `full-access` 下也拒绝，事件日志会写明是哪条规则。每次写入都有检查点，所以 `anvil diff` 能看出改了什么，
  `anvil undo` 能把文件放回去（[docs/EVIDENCE.md](docs/EVIDENCE.md)）。
- **内置网关：池化你的 key、429 自动切换、花费看得见。** `.anvil/gateway.json` 里的账户写明它的密钥在哪个
  环境变量里、服务哪些模型，还可以带权重、并发上限、配额窗口和别名。服务同一个模型或别名的账户组成一个池：
  `429` 或 `5xx` 让账户冷却 cooldown 或它 `retry-after` 要求的时间，响应头带 `x-anvil-account`，
  `anvil usage` 按账户与模型给每一次尝试定价。不需要密钥就能用 `anvil demo` 复现，用自己的 key 走
  [docs/POOL-CLAUDE-CODE.zh-CN.md](docs/POOL-CLAUDE-CODE.zh-CN.md)。

## Anvil 里有什么

### 控制平面

- **经 ACP 托管别的 agent。** `anvil agents add <预设>`（claude、codex、copilot、gemini、goose、
  opencode），`anvil agents install` 与 `anvil agents login` 运行预设自带的命令；`anvil agents check` 只
  证明 ACP 握手，不发提示词、不花钱。
- **每个 agent 同一段对话、同一份会话历史。** 在 Web 客户端的输入框里把 "Anvil agent" 换成配置好的外部
  agent：它的工具调用、审批与提问和 Anvil 自己的运行走同一套流；脚本里 `POST /api/runs` 传
  `{ prompt, agent }` 启动同样的运行（终端里是 `anvil agents run <name> --prompt "<text>"`）。自有运行与
  外部运行都落在 `.anvil/sessions`，`anvil sessions`、`search`、`export`、`import`、`events` 读的是同一批
  会话；自有运行还能续跑与分叉。
- **worktree 委派，同一套策略。** `delegate` 把 `anvil/<name>` 分支上的一个 worktree 交给子代理或外部
  agent，后者不能再往下委派；父运行合并或丢弃它。外部 agent 的读、写、命令与权限请求由这次运行的模式与规则
  裁决；被拒绝的调用与它背后的规则写进事件日志和委派报告。`anvil delegations` 列出它们，`anvil watch`
  在每个开始与结束时打印一行。`anvil run --background` 把运行放到独立进程，带记录与日志（`anvil jobs`、
  `jobs wait`、`jobs cancel`）；`anvil schedule` 按计划跑提示词。

### 自有内核

- **agent 循环。** 工作区工具（`read`、`write`、`edit`、`bash`、`glob`、`grep`）、代码模式、子代理、运行
  自己维护的待办清单、`ask_user`、网页抓取与搜索、图片，以及每次写入与编辑之后的语言服务器诊断。
- **上下文。** 项目记忆、Skills、扩展、自定义斜杠命令（`.anvil/commands`）与子代理档案
  （`.anvil/subagents`）、延迟暴露工具（`tool_search`）、prompt 缓存断点、永不重写历史的自动压缩、token
  与费用预算、有界重试。
- **控制与会话。** 五种权限模式（`read-only`、`plan`、`approval-required`、`auto-edit`、`full-access`），带一个
  子代理无法突破的上限；一张覆盖工具、路径与命令的有序 `allow` / `deny` / `ask` 规则表；审批闸门；生命周期
  钩子，包括可以拒绝调用的 `beforeTool` 闸门；可选的 shell 操作系统沙箱（`--sandbox auto`：macOS 用
  Seatbelt，Linux 用 bubblewrap；Windows 上没有，它也会明说）。会话是一棵只追加的树——续跑、分叉、检索、
  导出、导入、事件日志——每次写入前留一份拷贝：`anvil diff`、`anvil undo`。
- **互操作与体量。** MCP 双向（`anvil mcp` 提供工作区工具、三个会话工具、作为资源的会话与作为提示的项目
  命令），ACP 双向（给编辑器用的 `anvil acp`；作为客户端的 `delegate` 与 `anvil agents`）。内核复用自
  [pi](https://github.com/earendil-works/pi)（MIT），TypeScript，两个运行时依赖，没有原生模块，没有遥测。

### 网关——一块能力，不是全部

同一个网关，既是 Anvil 自己的 agent 的模型层，也是被路由的 Claude Code、Codex、Gemini CLI 或 OpenCode 的
模型层，还是外部 agent 的模型层。

- **四种客户端协议进、七种上游协议出，来自同一份适配器注册表**——进的是 Anthropic Messages、OpenAI Chat
  Completions、OpenAI Responses 与 Gemini `generateContent`；出的再加上 Bedrock Converse、Cohere Chat v2
  与 Mistral Chat。Claude Code 可以直接跑在 DeepSeek、Kimi、GLM 或 OpenRouter 的 key 上。
- **账户池与计价账本。** `.anvil/gateway.json` 里的账户写明 `apiKeyEnv`（或 `tokenCommand`，或服务商
  自己的设备码 `login`）、`models`、`aliases`、`weight`、`maxConcurrent` 与 `quota` 窗口；`route` 取
  `order`、`round-robin`、`least-used` 或 `weighted`。`429` 或 `5xx` 让账户冷却 `cooldownSeconds` 或它
  `retry-after` 的时间，并把请求交给下一个账户；`x-anvil-account` 说明是谁服务的，`anvil pool` 显示谁在
  冷却。每一次尝试都记进 `.anvil/gateway-usage.jsonl`（重启后重放），`anvil usage` 按
  `.anvil/prices.json`（`anvil prices --sync`）或 `.anvil/config.json` 里的 `prices` 定价。
- **把已安装的 agent 指向它，或者用控制台。** `anvil route claude --model <id>` 只往
  `~/.claude/settings.json` 写指向网关的设置，旧文件存为 `settings.json.anvil-backup`，`--restore` 放回去（`codex`、
  `gemini`、`opencode` 同理）。`anvil ui` 里的网关按钮打开 **Agents**（路由或还原那四个 agent）、
  **Accounts**（编辑 `.anvil/gateway.json`；密钥仍放在环境变量里）、**Routing**（策略、冷却、实时池、密钥
  刷新）与 **Usage**；保存的修改经 `POST /admin/reload` 立刻生效。

```bash
anvil gateway --cwd <项目目录>                            # 终端 1：http://127.0.0.1:8787
anvil route claude --model <网关服务的某个模型>            # 把 Claude Code 指向它
anvil chat --cwd <项目目录> --model <同一个模型>           # 终端 2：一个会话；或者用 `anvil ui`
anvil usage                                                # 网关按账户与模型花掉了多少
```

| Accounts | Routing | Usage |
| --- | --- | --- |
| ![Accounts 标签页：增删改 .anvil/gateway.json 里的账户](docs/screenshots/gateway-accounts.png) | ![Routing 标签页：策略、冷却、实时池与密钥刷新](docs/screenshots/gateway-routing.png) | ![Usage 标签页：网关按账户与模型花掉的用量](docs/screenshots/gateway-usage.png) |
| 增删改 `.anvil/gateway.json` 里的账户。 | 策略、冷却、实时池与密钥刷新。 | 网关按账户与模型花掉了多少。 |

[POOL-CLAUDE-CODE.zh-CN.md](docs/POOL-CLAUDE-CODE.zh-CN.md) 是 5 分钟版指南（两把 key、`anvil route
claude`、一次 429、账本，以及 DeepSeek / Kimi / GLM / OpenRouter 示例）。

### 客户端

- **Web——`anvil ui --cwd <项目目录>`。** `/app/` 下每个会话一段对话：回答随流到达，工具调用折叠成一组，
  展开就能看到参数、补丁与结果；审批与提问就地回答；运行中发去的消息要么让它转向，要么排队；面板按文件给出
  diff 并一键撤销最新检查点，还有工作区文件以及会话花掉的 token 与费用。`Ctrl+B` 收起会话栏，`Ctrl+J`
  收起面板，`Ctrl+I` 聚焦输入框，`Esc` 停掉运行。
- **桌面与手机。** `clients/desktop` 是一个 Tauri 2 窗口，从服务端加载同一个客户端，自己不跑 agent。
  `clients/mobile` 是走同一套控制 API 的 React Native + Expo 应用：连接、会话、对话（实时、可就地审批）、
  设置、网关。电脑上运行 `anvil ui --cwd <项目目录> --host 0.0.0.0 --token <token>`；手机这边运行
  `pnpm -C clients/mobile start`，然后用同一网络下的 Expo Go 扫二维码。
- **一套控制 API。** `@anvil-agent/client-api` 把每条路由包成带类型的方法；运行以服务器发送事件流式到达，
  能从最后看到的序号接着收。Web、桌面、手机说的都是它；每条路由见 [docs/CLIENT.zh-CN.md](docs/CLIENT.zh-CN.md)。

![客户端里的一个会话：展开的工具调用，旁边是它改了什么](docs/screenshots/client.png)

| 新会话 | 工作区的文件 | 连接 | 会话 | 对话 |
| --- | --- | --- | --- | --- |
| ![空会话，以及可以起步的任务](docs/screenshots/client-empty.png) | ![文件面板，浏览工作区](docs/screenshots/client-files.png) | ![手机：连接页](docs/screenshots/mobile-connect.png) | ![手机：会话页](docs/screenshots/mobile-sessions.png) | ![手机：对话页](docs/screenshots/mobile-conversation.png) |

## 和别的工具比

Anvil 是对着 Claude Code、Codex CLI、OpenCode、Gemini CLI、Aider、Goose、Crush、Amp、Hermes Agent、
T3 Code、pi、Orca、Magpie 做出来的。简要版：

| 工具 | 托管别的 agent | 管外部 agent 的规则 | 检查点 / 撤销 | 池化 key + 429 故障转移 | 计价账本 | 许可证 |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 无——自有 agent 与子代理 | 不适用 | `/rewind` | 无——仅 Anthropic，可换 fallback 模型 | `/usage`、`/cost` | 闭源 |
| Codex CLI | 无——自有 agent | 不适用 | 无内置 | 无——仅 OpenAI | `/status`、`/usage` | Apache-2.0 |
| OpenCode | 无——自有 agent | 不适用 | `/undo`、`/redo`、快照 | 无 | 每条消息的费用、`stats` | MIT |
| pi | 无——自有 agent，且刻意不做子代理 | 不适用 | 编辑器文本撤销；git 靠扩展 | 无 | 页脚用量与费用 | MIT |
| Hermes Agent | 无——不托管其他 agent 的运行时 | 钩子按位置信任 | 默认关闭、需开启 | 未发现 | 未确认 | MIT |
| T3 Code | 有——Claude Code、Codex、Cursor、OpenCode、pi 等 | 未确认 | 声称有，细节未确认 | 无——驱动你现有的登录态 | 声称有，未确认 | MIT + 商标政策 |
| Orca | 有——把你已在用的 CLI 并排跑起来 | 默认 Yolo | worktree 状态评论 | 账户热切换；模型故障转移未确认 | 本地价格表，"不是实时账单" | MIT |
| Magpie | 无——配置宿主，没有 agent 与会话 | 不适用 | 无 | 有——key 与订阅，路由组 | token、费用、配额窗口 | MIT |
| **Anvil** | **有——经 ACP 托管 Claude Code、Codex、Gemini CLI、OpenCode、Goose、Copilot** | **有——同一套 allow/deny/ask 规则；`full-access` 下 deny 也生效** | **每次写入、`anvil diff`、`anvil undo`** | **有——你自己的 key、429 故障转移、权重、并发、冷却、配额、别名** | **`anvil usage`，按账户与模型** | **MIT** |

每条事实、它的出处与完整版都在 [docs/COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md)；做决定之前先读
[Anvil 还落后在哪里](docs/COMPARISON.zh-CN.md#anvil-还落后在哪里)。

## Anvil 不是什么

- **不是订阅池，也不是绕过服务商条款的办法。** Anvil 只池化你自己的 API key、签发新 key 的 `tokenCommand`，或服务商自己的设备码登录。它不读 Claude Code 或 Codex 的登录态，不模拟 OAuth 客户端，也不承诺"免费用 Claude"。
- **不是托管服务，也不是云中继。** 网关与 UI 默认只绑回环地址。`--host 0.0.0.0` 必须配 `--token`；出了局域网的部分由你自己用 Tailscale 或 SSH 带出去。没有遥测、没有账号、没有 Anvil 服务器。
- **还不是装好即用的应用。** 桌面外壳与手机应用都要从源码构建，还没有签名安装包或推送通知。浏览器客户端才是已经完成的界面。
- **还不是 Orca 或 T3 Code 的完整替代品。** 没有 Slack、Linear、GitHub bots，没有扫码配对或推送通知，也没有 TUI——[路线图](ROADMAP.zh-CN.md) 列了顺序（配对、每线程 worktree 与 PR、"需要你"收件箱）。
- **在 Windows 上不是沙箱。** `--sandbox auto` 是可选项，在 macOS / Linux 上用 Seatbelt 或 bubblewrap 包住本地 shell；在 Windows 上它会明说无法强制。
- **不是账单，也不跟别家 agent 比任务分数。** `anvil usage` 按你价格表里的标价计算，不等于服务商实际收了你多少钱；Anvil 不与其他 agent 比任务得分，只测自己的网关开销（[docs/EVIDENCE.md](docs/EVIDENCE.md)）。

## 安装与命令

```bash
npm install -g @anvil-agent/cli   # 需要 Node 22.17 或更新
anvil demo [--ui]                 # 不需要密钥：让一整轮穿过内核，在终端或浏览器里
anvil init                        # 起步用的 .anvil/config.json、.anvil/.gitignore 与 AGENTS.md
anvil doctor                      # node、配置、模型通路、网关与路由、git、沙箱、MCP
anvil gateway --cwd <目录>        # 网关：账户来自 .anvil/gateway.json，或 --upstream <url>
anvil route claude --model <id>   # 把 Claude Code 指向网关（还有 codex、gemini、opencode）
anvil usage                       # 网关按账户与模型花掉了多少；anvil pool 看实时池
anvil chat                        # 交互式会话；/help 列出斜杠命令
anvil ui                          # 本地客户端：http://127.0.0.1:8788/app/
anvil sessions                    # 运行记下了什么；anvil run --resume <id> 续跑，--fork 分叉
anvil diff                        # 上一次运行改了什么；anvil undo 把文件放回去
anvil agents add <预设>           # 经 ACP 添加 Claude Code、Codex CLI、Gemini CLI、OpenCode、Goose 或 Copilot
anvil agents run <name> --prompt "<text>"  # 把一个提示词交给配置好的外部 agent，受项目规则约束
anvil mcp                         # 通过 MCP 把工作区工具暴露给别的 agent
anvil acp                         # 让编辑器通过 Agent Client Protocol 驱动 Anvil
```

从克隆的仓库里跑，`pnpm install` 之后用 `pnpm anvil <命令>` 就是同一个 CLI。每条命令与参数：
[docs/COMMANDS.zh-CN.md](docs/COMMANDS.zh-CN.md)。

## 文档

| 页面 | 讲什么 |
| --- | --- |
| [POOL-CLAUDE-CODE.zh-CN.md](docs/POOL-CLAUDE-CODE.zh-CN.md) | 5 分钟：两把 key、一个网关、`anvil route claude`、一次 429、计价账本。 |
| [EVIDENCE.md](docs/EVIDENCE.md) | 四段可复现的证据：429 故障转移、外部 agent 被 deny 规则拦截、undo、网关开销。 |
| [QUICKSTART.zh-CN.md](docs/QUICKSTART.zh-CN.md) | 从一把密钥到多个账户前面的网关。 |
| [COMMANDS.zh-CN.md](docs/COMMANDS.zh-CN.md) | 每条命令配一行说明。 |
| [CLIENT.zh-CN.md](docs/CLIENT.zh-CN.md) | `/app/` 下的客户端、桌面外壳、手机应用，以及它们背后的控制 API。 |
| [ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md) | 每一部分做什么，以及包一览表。 |
| [EXTENDING.zh-CN.md](docs/EXTENDING.zh-CN.md) | 扩展、钩子、规则、命令、子代理、MCP、语言服务器、委派。 |
| [ACP.zh-CN.md](docs/ACP.zh-CN.md) | Anvil 作为给编辑器用的 ACP agent，以及作为 ACP 客户端。 |
| [COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md) | Anvil 与其他 agent 工具的对比，含出处与 Anvil 落后之处。 |
| [ROADMAP.zh-CN.md](ROADMAP.zh-CN.md) | 接下来要做什么；机器可读摘要见 [llms.txt](llms.txt)（英文）。 |

中文页面旁边都有英文版（没有 `.zh-CN` 后缀的那份）；[EVIDENCE.md](docs/EVIDENCE.md) 目前只有英文版。

## 参与贡献

[CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) 覆盖环境搭建、包结构、代码约定，以及每次 push 与 PR 上 CI 会跑什么（[CONTRIBUTING.md](CONTRIBUTING.md) 是英文版）。issue 与 PR 模板在 `.github` 下。[SECURITY.zh-CN.md](SECURITY.zh-CN.md) 说明怎样私下报告安全漏洞，[CODE_OF_CONDUCT.zh-CN.md](CODE_OF_CONDUCT.zh-CN.md) 是每位参与者都认同的几条简短规则，两份都有英文版。

## 署名

Anvil 复用了 [pi](https://github.com/earendil-works/pi) 的部分代码（MIT，© Earendil Inc.），确切文件清单见 `NOTICE` 与 `vendor/pi-LICENSE`。除此之外，Anvil 不包含任何第三方源码；本 README 与 [docs/COMPARISON.md](docs/COMPARISON.md) 中提到的其他工具仅用于功能对比，未使用其名称与标识。

## 许可证

MIT，见 `LICENSE`。
