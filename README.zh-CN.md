# Anvil

[English](README.md) | 简体中文

[![CI](https://github.com/RickFang666/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/RickFang666/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.17-brightgreen)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.zh-CN.md)

一个自带协议转换模型网关的 agent 内核。网关同时说各种客户端协议，把你的账户池化，并给它们花掉的
钱定价；内核在它上面跑 agent 循环，会话可续跑、可分叉，每次写入都有能撤销的检查点，工具始终受你的
权限规则约束。

## 安装

```bash
npm install -g @anvil-agent/cli
anvil demo
```

不需要密钥，也不需要任何配置：`anvil demo` 在一个脚本化的上游前面起一个网关，让一整轮穿过整个内核——
一次写文件的工具调用、一次把它读回来的工具调用、回答、它记下的会话与花掉的 token——并把工作区留在磁盘上。

![anvil demo](docs/demo.svg)

从克隆的仓库里跑，同样的两条命令是 `pnpm install` 与 `pnpm anvil demo`。想接真实的服务商时：一个终端里
`anvil gateway --upstream <服务商的基础 URL>`，另一个终端里 `anvil chat` 或 `anvil ui`。
[docs/QUICKSTART.zh-CN.md](docs/QUICKSTART.zh-CN.md) 从一把密钥讲到多个账户前面的网关、把已安装的
agent 指向它，以及它花掉多少的账本。

## 客户端

`anvil ui` 提供的是一段对话，而不是一块仪表盘。一个会话就是一条线程：回答随流到达，接连而来的工具调用
折叠成一组，展开就能看到参数、补丁与结果；审批与提问就地回答；运行干活时发去的消息，要么让它转向，要么
等这一轮结束。

![客户端里的一个会话：展开的工具调用，旁边是它改了什么](docs/screenshots/client.png)

| 新会话 | 工作区的文件 |
| --- | --- |
| ![空会话，以及可以起步的任务](docs/screenshots/client-empty.png) | ![文件面板，浏览工作区](docs/screenshots/client-files.png) |

- **左侧是会话**：按新旧排序、按天分组、可检索；`Ctrl+B` 收起这一栏。
- **中间是这次运行**：随流到达的文本、折叠起来的推理、带参数、补丁与结果的工具调用，以及运行维护的待办
  清单。你不往回滚，它就跟着最新一行；滚走了，一个按钮把你带回去。
- **审批与提问就地回答**：放行一次、对整个会话放行或拒绝，并可以给运行留一句话；提问可以选一个选项、自己
  写一个答案，或者不回答。
- **运行可以中途转向**：运行中发去的消息要么让它转向，要么排队等这一轮结束；`Esc` 停掉它。
- **右侧是面板**：这个会话改了什么（按文件给出 diff，最新一个检查点一键撤销）、工作区的文件，以及它花掉的
  token 与费用；`Ctrl+J` 收起它。
- **模型与权限模式**在输入框旁边选，并会记住；`Ctrl+I` 聚焦输入框，`Enter` 发送，`Shift+Enter` 换行。
- **它从你离开的地方接着来**：地址栏带着会话，刷新会重新打开它，仍在干活的运行会被接上，服务已经不保留的
  帧会明说，而不是悄悄丢行。

```bash
anvil ui --cwd <项目目录>      # 然后打开 http://127.0.0.1:8788/app/
```

`clients/desktop` 用一个 Tauri 2 窗口打开同一个客户端；它背后的控制 API——脚本或手机驱动的那一套——见
[docs/CLIENT.zh-CN.md](docs/CLIENT.zh-CN.md)。

## 它不一样在哪

- **网关是产品的一部分，而不是一个设置项。** 单一 HTTP 入口同时接受 Anthropic Messages、OpenAI Chat
  Completions、OpenAI Responses 与 Gemini `generateContent`，把每个请求翻译成上游自己的协议（也包括
  Bedrock Converse、Cohere Chat v2 与 Mistral 的方言），再按客户端协议把回答流式送回。从文件读来的账户
  组成一个池：故障转移、冷却、并发上限与配额都管得住，每一次请求都记进用量账本，`anvil usage` 按模型定价。
- **别的 agent 可以跑在它上面，它也可以驱动别的 agent。** 已安装的 Claude Code、Codex、Gemini CLI 或
  OpenCode 可以把入口指向这个网关（`anvil route <agent>`）；Anvil 也可以经 ACP 把一个 worktree 交给外部
  agent，同时仍由自己的权限规则决定它能写什么、能跑什么。
- **密钥一直在你手里。** 密钥放在环境变量里，或者过期时由一条命令签发，或者来自服务商自己的设备码登录；
  不需要把任何密钥贴进文件。
- **一次运行留下的轨迹可以回放。** 会话是一棵只追加的树，可续跑、可分叉、可检索、可导出、可导入；每次
  写入都有检查点，所以 `anvil diff` 能看出改了什么，`anvil undo` 能把它放回去。
- **客户端，而不只是一个页面。** `anvil ui` 在 `/app/` 下提供一个 React 客户端：每个会话一段对话，
  里面有这次运行的工具调用、审批与提问，左边是工作区的会话，右边是这次运行改了什么。它走的是控制
  API，`@anvil-agent/client-api` 把每条路由包成带类型的方法；`clients/desktop` 用一个 Tauri 2 窗口装起
  它，并从服务加载；手机或你自己的脚本驱动的是同一套路由。
- **小，而且本地。** MIT、TypeScript、只有两个运行时依赖（`diff` 与 `partial-json`），没有原生模块，
  不需要账号，没有遥测——一个 CLI、一个本地 Web UI、双向 MCP，以及给编辑器用的 ACP agent。

## 盒子里有什么

| 领域 | 你得到什么 |
| --- | --- |
| 网关 | 四种客户端协议进、七种上游方言出；账户池带故障转移、冷却、并发上限与配额；模型别名；模型切换闸门；`anvil usage` 会定价的用量账本。 |
| agent 循环 | 工作区工具（`read`、`write`、`edit`、`bash`、`glob`、`grep`）、代码模式、子代理、待办清单、运行中途向人提问、网页抓取与搜索、图片、语言服务器诊断。 |
| 上下文 | 项目记忆、Skills、扩展、自定义斜杠命令、延迟暴露工具、prompt 缓存断点、自动压缩、token 与费用预算、有界重试。 |
| 会话 | 一棵只追加的树：续跑、分叉、检索、导出、导入、事件日志，以及 `anvil diff` 与 `anvil undo` 背后的检查点。 |
| 控制 | 权限模式与权限规则、审批闸门、生命周期钩子、可选的操作系统沙箱。 |
| 互操作 | MCP 客户端与服务端、给编辑器用的 ACP agent，以及跑在网关上或以 worktree 委派出去的外部 agent。 |
| 界面 | `anvil chat`、`anvil run`、本地 Web UI（`anvil ui`）及其 `/app/` 下的对话式客户端、包住这个客户端的 Tauri 2 桌面外壳、定时运行与后台任务。 |

[docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md) 逐个文件讲清每一部分，并列出所有包。

## 一屏看完命令

```bash
anvil demo                        # 不需要密钥：让一整轮穿过内核
anvil init                        # 起步用的 .anvil/config.json、.anvil/.gitignore 与 AGENTS.md
anvil doctor                      # node、配置、模型通路、git、沙箱、MCP
anvil gateway --upstream <url>    # 网关，挡在一个服务商或一个账户池前面
anvil chat                        # 交互式会话；/help 列出斜杠命令
anvil ui                          # 本地界面：/app/ 下的客户端，/ 会把你送过去
anvil sessions                    # 运行记下了什么；anvil run --resume <id> 续跑，--fork 分叉
anvil diff                        # 上一次运行改了什么；anvil undo 把文件放回去
anvil route claude                # 把已安装的 agent 指向网关（还有 codex、gemini、opencode）
anvil mcp                         # 通过 MCP 把工作区工具暴露给别的 agent
anvil acp                         # 让编辑器通过 Agent Client Protocol 驱动 Anvil
```

每条命令与它的参数：[docs/COMMANDS.zh-CN.md](docs/COMMANDS.zh-CN.md)。

## 扩展它

扩展可以加工具与提示，钩子在生命周期事件上运行，权限规则决定放行、拒绝还是询问，项目可以自定义斜杠
命令与子代理；MCP 服务器与语言服务器可以接进来，一个 worktree 也可以交给外部 agent。
[docs/EXTENDING.zh-CN.md](docs/EXTENDING.zh-CN.md) 逐个演示。

## 和别的工具比

Anvil 是对着 Claude Code、Codex CLI、OpenCode、Gemini CLI、Aider、Goose、Crush、Amp、Hermes Agent、
T3 Code、pi、Orca、Magpie 做出来的。[docs/COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md) 逐项对比，
写明每条事实的出处，也列出 Anvil 还落后在哪些地方。

## 文档

| 页面 | 讲什么 |
| --- | --- |
| [QUICKSTART.zh-CN.md](docs/QUICKSTART.zh-CN.md) | 从一把密钥到多个账户前面的网关。 |
| [COMMANDS.zh-CN.md](docs/COMMANDS.zh-CN.md) | 每条命令配一行说明。 |
| [CLIENT.zh-CN.md](docs/CLIENT.zh-CN.md) | `anvil ui` 在 `/app/` 下提供的对话式客户端、包住它的桌面外壳，以及它背后的控制 API。 |
| [ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md) | 每一部分做什么，以及包一览表。 |
| [EXTENDING.zh-CN.md](docs/EXTENDING.zh-CN.md) | 扩展、钩子、规则、命令、子代理、MCP、语言服务器、委派。 |
| [ACP.zh-CN.md](docs/ACP.zh-CN.md) | Anvil 作为给编辑器用的 ACP agent，以及作为 ACP 客户端。 |
| [COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md) | Anvil 与其他 agent 工具的对比。 |
| [ROADMAP.zh-CN.md](ROADMAP.zh-CN.md) | 接下来要做什么。 |

每一页旁边都有英文版。

## 参与贡献

[CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md) 覆盖环境搭建、包结构、代码约定，以及每次 push 与 PR 上
CI 会跑什么；[CONTRIBUTING.md](CONTRIBUTING.md) 是同一页的英文版。[ROADMAP.zh-CN.md](ROADMAP.zh-CN.md)
列出接下来要做什么，[ROADMAP.md](ROADMAP.md) 是同一页的英文版。issue 与 PR 模板在 `.github` 下。
[SECURITY.zh-CN.md](SECURITY.zh-CN.md) 说明怎样私下报告安全漏洞，[CODE_OF_CONDUCT.zh-CN.md](CODE_OF_CONDUCT.zh-CN.md)
是每位参与者都认同的几条简短规则，两份都有英文版。

## 署名

Anvil 复用了 [pi](https://github.com/earendil-works/pi) 的部分代码（MIT，© Earendil Inc.），确切文件清单见
`NOTICE` 与 `vendor/pi-LICENSE`。T3 Code、Orca、Magpie、OpenCode、Hermes Agent 的代码均未使用——它们
只影响了架构设计。

## 许可证

MIT，见 `LICENSE`。
