# 主流 agent 工具对比

[English](COMPARISON.md) | 简体中文

这一页把 Anvil 和它立项时参考的那些 agent 工具放在一起比较：每个工具强在哪里、根本没有什么，以及
Anvil 目前还落后在哪些地方。写这一页的目的，是让读者能拿 [README.zh-CN.md](../README.zh-CN.md) 里的
说法去对照整个领域的现状，而不是只能听我们自己讲。

**这些结论是怎么核实的。** 下面每一条都来自 2026-12-24 当天读到的一手资料：仓库文件、原始
`README`/`LICENSE`、官方文档，以及 npm、PyPI 或 Go registry。调研期间 `api.github.com` 大多返回 `403`，
因此 star、fork 与 issue 数取自 GitHub 的 HTML 页面、atom feed 与 shields.io 徽章，只能当作近似值，
看趋势而不是看精确数字。某个工具自己的文档写了、但没能独立证实的内容标为“声称”；认真找过而没找到的能力标为“未找到”，
这和“不存在”不是一回事。

## 一眼看完

| 工具 | 是什么 | 许可证 | 自带模型 | 形态 |
| --- | --- | --- | --- | --- |
| [Claude Code](https://github.com/anthropics/claude-code) | Anthropic 的编码 agent | 专有（Anthropic 商业条款） | 否，只用 Anthropic 模型 | CLI、桌面、VS Code、JetBrains、Web、iOS、Android、Chrome、GitHub Actions、GitLab CI、Slack |
| [Codex CLI](https://github.com/openai/codex) | OpenAI 的终端 agent，Rust 实现 | Apache-2.0 | 否，只用 OpenAI 模型 | TUI、`codex exec`、IDE 插件、桌面应用、移动端、Codex Web、SDK |
| [OpenCode](https://github.com/anomalyco/opencode) | 自带多协议线层的终端 agent | MIT | 否 | TUI、桌面（beta）、Web UI、SDK、VS Code（早期） |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google 的终端 agent | Apache-2.0 | 否，只用 Gemini 模型 | TUI、VS Code 伴侣、ACP、无头模式 |
| [Aider](https://github.com/Aider-AI/aider) | 以 git 为中心的终端结对编程 | Apache-2.0 | 否 | 终端 |
| [Goose](https://github.com/aaif-goose/goose) | Agentic AI Foundation（Linux 基金会）的 agent | Apache-2.0 | 否 | 桌面、CLI、Rust 库、ACP 服务器 |
| [Crush](https://github.com/charmbracelet/crush) | Charmbracelet 的终端 agent | FSL-1.1-MIT（源码可见，不是 OSI 开源） | 否 | TUI、客户端/服务器模式、ACP |
| [Amp](https://ampcode.com) | 编码 agent 加上托管的开发环境 | 商业（许可证原文未能核实） | 否 | CLI、桌面与移动应用、Web 线程、云沙箱、SDK |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Nous Research 的通用个人 agent 运行时 | MIT | 否 | CLI/TUI、桌面、iOS 与 Android 应用、消息网关 |
| [T3 Code](https://github.com/pingdotgg/t3code) | 托管其他编码 agent 的控制面 | MIT，另有商标政策 | 否 | 桌面（Electron）、服务器、Web、移动端 |
| [pi](https://github.com/earendil-works/pi) | 极简、可扩展的 agent harness 与 CLI，外加一批库；Anvil 的内核就是从它搬来的 | MIT | 否，`pi-ai` 是多 provider 客户端 | CLI/TUI、print 与 JSON 模式、RPC、TypeScript SDK |
| [Orca](https://github.com/stablyai/orca) | 桌面“agent 开发环境”，把各家 CLI agent 并排跑起来 | MIT | 否，它跑的是你已经在用的 agent | 桌面（Electron）、iOS 与 Android、CLI、终端面板、内置浏览器与编辑器 |
| [Magpie](https://github.com/yetone/magpie) | 本地模型网关兼 agent 配置宿主，池化密钥与订阅 | MIT | 否，可下载一个本地模型做 PII 脱敏 | 菜单栏应用、窗口、TUI、Web UI、CLI、Docker |
| Anvil | agent 内核，前面挡一个协议转换的模型网关 | MIT | 否 | CLI、`anvil chat`、本地 Web UI、MCP 服务器、ACP agent 与客户端 |

## 会话与历史

| 工具 | 续跑 | 分叉 | 压缩 | 检查点或撤销 | 导出 |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `--continue`、`--resume` | `--fork-session`、`/branch`、`/fork` | `/compact` 与自动压缩 | `/rewind`（`/undo`），100 个检查点，约 30 天后清理 | `/export` |
| Codex CLI | `codex resume --last`、`--all` | `codex fork`、`/fork` | `/compact` 与自动压缩 | 未找到，文档建议用 git | 未找到 |
| OpenCode | `--continue`、`--session` | `POST /api/session/:id/fork` | 自动与手动，默认保留 15,000 token，可单独指定压缩模型 | `/undo`、`/redo`、回退到某条消息；每步快照存在内部 git 对象库里 | `session export [--sanitize]`、`session import` |
| Gemini CLI | `--resume`、`/resume` | 未确认 | `/compress`，带 `PreCompress` 钩子 | `/restore`（默认关闭，影子 git 仓库）、`/rewind` | 未找到 |
| Aider | 聊天历史文件 | 未确认 | 未确认 | git：自动提交与 `/undo` | 未找到 |
| Goose | `session --resume`、`--session-id` | `--fork`（ACP provider 不支持） | 绑定层声称支持 | 未找到 | 未找到 |
| Crush | `-C/--continue`、`-s/--session` | 未确认 | 阈值触发，“把长会话压成一个检查点” | 未找到 | 未找到 |
| Amp | `amp threads continue T-…` | 未确认 | 未确认 | CLI 没有；IDE 自带撤销 | 分享线程 |
| Hermes Agent | 未确认 | 未找到 | 未确认 | 默认关闭，需手动开启 | 未找到 |
| T3 Code | 线程侧栏 | 未确认 | 未确认 | 有 “Snap-shot” 文档，细节未确认 | 便携交接（声称） |
| pi | `--continue`、`--resume` | `--fork`、`/tree`、`/fork`、`/clone` | 默认开启（预留 16,384，保留最近 20,000） | 会话标签与编辑器文本撤销；git 检查点只是一个扩展示例（声称） | 未确认 |
| Orca | Agent Session History 索引约 20 种 CLI，并调用各 agent 自己的续跑命令 | “Resume in New Terminal”，并不是会话分叉（声称） | 交给 agent 自己 | “Worktree checkpoints” 是状态备注与卡片状态，不是快照也不是撤销 | 未确认 |
| Magpie | 列出别的 agent 的对话（带成本与标题）并能在终端里重新打开；自己没有会话（未确认） | 未找到 | 为 Codex 与 Claude Code 设置 “Compact at” 并记录压缩事件 | 未找到 | 不适用 |
| Anvil | `--resume`、`anvil sessions` | `--fork`、`--fork-entry` | 自动压缩，切点永远落在用户消息上，原条目全部保留 | 每次写入前打检查点，`anvil undo`、`anvil diff` | `anvil export`（Markdown 或 JSON）、`anvil search`、通过 MCP 暴露的会话工具 |

## 控制

| 工具 | 权限模式 | 默认姿态 | 系统级沙箱 | 钩子 |
| --- | --- | --- | --- | --- |
| Claude Code | `default`、`acceptEdits`、`plan`、`auto`、`dontAsk`、`bypassPermissions`，另有 allow、deny、ask 规则 | 改动前询问 | Bash 沙箱，默认关闭，仅 macOS、Linux 与 WSL2；文档明说它“不是安全边界” | `PreToolUse`、`PostToolUse`、`SessionStart`、`SessionEnd`、`Stop` |
| Codex CLI | `read-only`、`workspace-write`、`danger-full-access`，审批 `on-request`，execpolicy 规则 | 预设 “Auto” 与 “Read Only” | 由系统强制：macOS Seatbelt、Linux 与 WSL2 bubblewrap、Windows 原生沙箱；默认断网 | 十个事件，含 `PreCompact` 与 `SubagentStop` |
| OpenCode | 按 action、resource、effect 排序的规则，另有托管策略 | 全部放行，只在读 `*.env` 时询问 | 未确认；shell 以宿主权限运行 | 钩子以插件回调的形式存在 |
| Gemini CLI | `/permissions`、`/policies`、受信任目录 | 询问 | Docker、Podman、`sandbox-exec`、`runsc` 或 `lxc` | 十二个事件，含 `BeforeModel` 与 `PreCompress` |
| Aider | 未找到 | 由 git 决定什么落地 | 未找到 | 未找到 |
| Goose | Completely Autonomous、Manual Approval、Smart Approval | **Completely Autonomous** | 未找到 | 扩展 |
| Crush | `normal`、`yolo`、`sysadmin`、`plan`；`allow`、`deny`、`safe`、`block`、`unblock` | `normal` | Bash 只读保护；插件是未签名、未沙箱的 Bash 脚本 | 钩子；Claude Channels 事件 |
| Amp | 没有权限模式，靠插件或隔离环境控制 | **运行工具前从不询问** | 云沙箱（“orbs”） | 插件回调 |
| Hermes Agent | 未确认 | 网关钩子仅凭放置位置即可执行 | 没有：钩子按位置被信任，安全模式也不会跳过加载器 | 网关钩子 |
| T3 Code | 权限模式（声称） | 未确认 | 未确认 | 未确认 |
| pi | 没有：不存在工具审批系统，只有对项目内 `.pi` 与 `.agents/skills` 的项目信任（`-a/--approve`、`-na/--no-approve`） | 不会在每次工具调用前询问 | 没有内置；文档建议用 Gondolin、Docker 或 OpenShell | 扩展事件：`session_start`、`project_trust`、`before_agent_start`、`context`、`turn_end`、`bash` 的 `spawnHook` |
| Orca | 每个 agent 可选 Yolo 或 Manual | **Yolo**：它会替你填好各 CLI 的跳过审批参数 | 对 agent 没有——“worktree 是隔离的检出，不是安全沙箱” | worktree 初始化钩子与 Orca 托管的状态钩子 |
| Magpie | 不适用：没有工具审批；网关密钥带日、周、月 token 与成本上限 | 不适用 | 未确认 | 插件中间件（`onRequest`、`onEvent`、`onResponse`）与插件鉴权钩子 |
| Anvil | `read-only`、`plan`、`approval-required`、`auto-edit`、`full-access`，并有子代理无法突破的上限，另有一份按顺序匹配的 `allow`/`deny`/`ask` 规则（针对工具、路径与命令），且规则无法放宽模式 | 不指定时为 `full-access` | 可选（`--sandbox auto`）：macOS 用 Seatbelt、Linux 用 bubblewrap，信任前先探测，除非模式是 `full-access` 否则断网；Windows 上没有，且只覆盖本地 shell | `beforeTool`、`afterTool`、`runFinished`，只观察不拦截，只有自己声明为闸门的 `beforeTool` 钩子可以拒绝调用 |

## 触达

| 工具 | MCP 客户端 | MCP 服务器 | ACP | 协议转换 | 任意 OpenAI 或 Anthropic 端点 |
| --- | --- | --- | --- | --- | --- |
| Claude Code | stdio、Streamable HTTP、WebSocket、SDK | 未确认 | 未确认 | 没有：网关必须转发 Anthropic 格式请求，连 `anthropic-beta` 一起 | 通过 Bedrock、Google Cloud Agent Platform、Foundry、Claude Platform on AWS |
| Codex CLI | `codex mcp`、`/mcp` | 已移除（`codex mcp-server`） | 实验性 app-server，文档明说不是 MCP 服务器 | `model_providers` 支持 `base_url` 与 `env_key`；`wire_api` 可选 responses 或 chat | 支持，另有 `--oss` 接 Ollama 与 LM Studio |
| OpenCode | stdio、带 OAuth 的 Streamable HTTP | HTTP API（`opencode serve`），不是 MCP | `opencode acp` | 有：自有线层支持七种协议，约 38 家服务商 | 支持 |
| Gemini CLI | stdio、SSE、Streamable HTTP | 未确认 | 通过 ACP Agent Registry | 模型路由，失败时回退到备用模型 | 通过它的 provider 层接 Vertex 等 |
| Aider | **不支持 MCP**（issue #3314 仍开着） | 没有 | 没有 | 通过 litellm | 支持，litellm 能连的都行 |
| Goose | stdio、Streamable HTTP | 没有 | `goose acp`、`goose serve`；可把 Claude Code、Codex、Amp、Cursor 当 ACP provider 驱动 | 通过各 provider 的 SDK | 支持，provider 表很长 |
| Crush | stdio、SSE、HTTP | 带 SSE 的 HTTP API（`crush server`） | `crush acp` | 自定义 provider 可声明 responses、completions 或 messages | 支持，另有 Bedrock、Vertex 与本地模型 |
| Amp | `amp mcp add`、`amp mcp remote`、企业 registry 白名单 | 没有 | 未确认 | 有序连接；订阅额度用尽时跳过该连接，绝不换成 API key | 支持 |
| Hermes Agent | 支持，文档示例把 Codex CLI 挂成服务器 | 现在是插件，不再内置 | 未确认 | 未找到 | 通过它托管的 provider |
| T3 Code | 未确认 | 未确认 | 有：provider 注册表与 `outside-agents` 文档 | 把 Claude Code、Codex、Cursor、Kiro、Muse、OpenCode 与 pi 作为 provider 托管 | 通过这些 provider |
| pi | stdio 与 Streamable HTTP，不支持旧版 SSE | 未确认 | 未确认 | 入站没有；出站可用 OpenAI 或 Anthropic 兼容的 base URL，扩展还能注册虚拟模型 | 支持 |
| Orca | 设置里按主机配置，带目录与一次登录（`orca mcp list --json`） | 未确认 | 未确认 | 没有；它只配置各 agent 自己的 base URL | 通过它托管的 agent |
| Magpie | 声称：Claude 那条路径会把你的 agent 工具桥接到 MCP | 有：`/mcp/magpie/hub` 与 `/hub/{agent}`，Streamable HTTP，需开开关 | 不是它自己的；它给 ACP agent 供模型 | 有：OpenAI Chat、SSE 与 WebSocket 上的 OpenAI Responses、带 `count_tokens` 的 Anthropic Messages、Gemini `generateContent`、音频，以及 Ollama 形状的端点 | 支持，而且密钥与订阅一起池化 |
| Anvil | stdio 与 Streamable HTTP，工具延迟到 `tool_search` 之后才暴露 | 有：`anvil mcp` 暴露工作区工具、三个只读会话工具、把会话当作资源、把项目命令当作提示词 | 双向：`anvil acp` 向编辑器提供 v1，`delegate` 用它驱动 `agents` 里配置的 agent，配六个核对过的预设与握手检查 | 有：四种客户端协议进、七种上游协议出，共用一套适配层注册表 | 支持：`.anvil/gateway.json`，密钥取自环境变量、由 `tokenCommand` 现签，或由 `anvil login <account>` 走服务商自己的设备码登录签发，按 `--route` 配权重、并发上限、冷却与额度窗口来分摊，花光套餐额度的账户排到最后去试，客户端可以改用的名字映射到各账户真正提供的模型 |

## 规模

| 工具 | 子代理 | git worktree | 重试 | 故障转移 | 成本报告 |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Agent 工具、agent 团队、workflow、后台 agent | `--worktree`；子代理可 `isolation: worktree` | 最多十次，指数退避，`--fallback-model` | 回退到备用模型 | `/usage`、`/cost`、`--max-budget-usd`、OpenTelemetry |
| Codex CLI | 默认开启、可并行、可自定义 | `--worktree`、`/worktree`、`codex fork --worktree` | `request_max_retries`、`stream_max_retries` | 未确认 | `/status`、`/usage`；单会话金额未确认 |
| OpenCode | `build`、`plan`、`general`、`explore`，一律后台运行 | `worktree_create`、`list`、`remove`；`--worktree` | 指数退避；超时重试三次 | 未确认 | 每条消息的 token 与金额，`opencode stats` |
| Gemini CLI | `codebase_investigator`、`@name`、`/agents` | 实验性 | 未确认 | 模型路由回退到备用模型 | `/stats` 与按会话保存的 token；金额未确认 |
| Aider | 没有 | 没有 | 未确认 | 未确认 | `/tokens` |
| Goose | 有，但在非自主模式下被禁用 | 未确认 | 只有各 provider 自己的环境变量 | 没有内置的跨 provider 故障转移 | 上下文刻度条；未找到金额成本 |
| Crush | 有，带步数上限 | 未找到 | 未确认 | 未确认 | 目录价或自定义价，`crush stats` |
| Amp | Task 子代理、“oracle”、“librarian”；插件可自定义 | 未确认 | 未确认 | 路由顺序会跳过额度用尽的连接 | 线程里显示已花费；按线程扣额度 |
| Hermes Agent | 有；后台子代理的审批会冒到父对话里 | 未确认 | 未确认 | 未确认 | 未确认 |
| T3 Code | 子代理与 workflow（声称） | 未确认 | 未确认 | 未确认 | 用量文档（声称） |
| pi | 刻意不做：README 明说跳过子代理与 plan mode | 未确认 | 有：三次、2 秒退避；provider 重试默认 0 | 未确认 | 底栏用量与成本，`/session` 按模型拆分 |
| Orca | 编排运行、任务、受监督的 worker、闸门、`--retry-of` | 核心能力：各 agent 在 worktree 里并排跑 | worker 可重试 | 账户热切换；模型故障转移未确认 | 速率限制、重置倒计时与余额；成本来自本地价格表，“不是实时账单” |
| Magpie | 未找到 | 未找到 | 按账户与按密钥的故障转移 | 路由组（smart、order、rotate、usage、pace），可嵌套 | token、缓存、推理、按目录价或自定义价、配额窗口、按会话成本、OTLP 导出 |
| Anvil | `delegate` 进 worktree，且子代理不能再委派；`agent` 把 worktree 交给通过 ACP 驱动的外部 agent | 创建、合并、丢弃，分支为 `anvil/*` | 有界，遵守 `retry-after` | 在服务同一模型的账户之间转移，再由客户端重试 | 按运行、按每条助手消息，以及重启后仍保留的网关账本 |

## 维护状况

数字都是近似值（见页首说明）。Claude Code 与 Codex 的 issue 数看起来被 GitHub 封顶在 5,001。

| 工具 | Stars | Forks | 未关闭 issue | 最新发布 |
| --- | --- | --- | --- | --- |
| OpenCode | 235,727 | 32,549 | 3,255 | 2.6.7，2026-12-22 |
| Orca | 约 209,000（徽章；官网页头显示 208,500） | 约 14,000 | 约 8,100 | v1.4.321，2026-12-23 |
| Hermes Agent | 约 276,000（徽章） | 约 63,000 | 约 22,000 | v1.1.0，2026-12-23 |
| Claude Code | 160,265 | 24,850 | 5,001 | 2.1.358，2026-12-24 |
| Codex CLI | 139,806 | 22,147 | 5,001 | 0.180.0，2026-12-23 |
| pi | 约 129,000 | 约 17,000 | 282 | 1.11.0，2026-12-21 |
| T3 Code | 110,034（API） | 未记录 | 未记录 | 未记录 |
| Gemini CLI | 110,215 | 15,203 | 558 | 0.74.1，2026-12-17 |
| Goose | 58,148 | 6,835 | 467 | v1.64.0，2026-12-17 |
| Magpie | 约 52,000 | 约 4,900 | 约 7,600 | v0.1.7363，2026-12-24 |
| Aider | 50,584 | 5,203 | 1,456 | 0.86.2，2026-02-12 |
| Crush | 29,831 | 2,445 | 287 | v1.1.0，2026-12-20 |
| Amp | 没有公开仓库 | — | — | 2026-05-12 以来发了 1,672 个 npm 版本 |

## 逐个说明

**Claude Code。** 这个领域里形态最完整的一个：终端、IDE、桌面、Web、移动端、CI 与 Slack 共用同一种会话
格式。`/rewind` 是最成熟的检查点方案，权限模式也最细致。坑在于：Bash 沙箱默认关闭，不覆盖文件工具、
钩子与本地 MCP 服务器，Windows 原生上根本没有，而且文档自己说它不是安全边界；挡在它前面的网关必须
转发 Anthropic 格式请求；仓库里没有产品源码，所以“开源”这个词用不上。

**Codex CLI。** 终端 agent 里沙箱做得最认真：边界由系统强制、默认断网、可写目录里的 `.git` 保持只读。
它的 `model_providers` 配置让“任意端点、任意密钥环境变量”变成了理所当然的预期。坑在于：MCP 服务器模式
已被移除；app-server 是实验性的且明确不是 MCP 服务器；`untrusted` 审批策略已下线；安装文档仍写着
WSL2，尽管已有 Windows 安装器与原生沙箱；没有内置撤销。

**OpenCode。** 唯一一个自己拥有协议转换线层的终端 agent（Anthropic Messages、OpenAI Chat、OpenAI
Responses、Gemini、Bedrock Converse、Cohere 与 Mistral），而不是丢给各 provider 的 SDK；会话能力在
Claude Code 之后最完整：分叉、导出、导入、`/undo` 与 `/redo` 快照，以及一个统一持有会话与权限的后台
服务器。坑在默认值：权限全部放行，只在读 `.env` 时才询问。

**Gemini CLI。** 十二个钩子事件、一套策略引擎、扩展市场，以及模型失败时自动回退的模型路由。坑写在
README 的横幅里：它面向 Gemini Code Assist Standard 与 Enterprise 许可证，没有免费额度，没有针对
Gemini 4 及以后做优化，检查点默认关闭。

**Aider。** 用 git 当安全机制：每次改动都是一次提交，`/undo` 就是回滚，diff 就是评审。它不支持 MCP、
没有子代理、没有 worktree，“works best with” 那份模型清单已经过时，最近一次发布是 2026-02-12。

**Goose。** 桌面应用加上 CLI、库与 ACP 服务器，也是这里唯一一个把别的 agent 当 ACP provider 驱动的
工具。坑在于：默认就是自主模式；非自主模式下子代理被禁用；没有全局重试设置，也没有跨 provider 故障
转移；不报告金额成本。

**Crush。** 不错的终端 agent，有客户端/服务器模式与 ACP，成本模型也老实承认自己不知道的事（“Crush
没法问 provider 它收多少钱”）。坑在于许可证（FSL，源码可见）、README 里还提着一个文档中并不存在的
“Ask” 模式，以及插件是未签名、未沙箱的 Bash 脚本。

**Amp。** 托管在服务器上的线程，在 CLI、桌面、移动端与 Web 之间无缝接续，还有一套覆盖自有密钥、订阅与
网关的路由顺序。坑在于：公开源码与许可证原文都无法核实，以及它默认在运行工具前不询问。

**Hermes Agent。** 通用运行时而不是编码 agent：一个内核，加上 CLI、桌面应用、连接自己网关的移动应用、
浏览器自动化与定时任务。它不自带模型，也不托管别的 agent 的运行时。坑在于：检查点默认关闭；网关钩子
仅凭放置位置就会执行且没有沙箱；MCP 服务器模式现在是插件；旧的第三方文档仍说 Windows 需要 WSL2。

**T3 Code。** 控制面而不是 agent：它通过 provider 包托管 Claude Code、Codex、Cursor、Kiro、Muse、
OpenCode 与 pi，配桌面、Web 与移动客户端、源码托管集成、基于 SSH 与 Tailscale 的远程访问，以及密钥
provider。坑在于商标政策（公开 fork 必须改名并声明非官方）、基于 Effect 的技术栈，以及它有多大一部分
是 Electron 与托管服务。

**pi。** Anvil 的内核就是从它搬来的：一个小巧的 agent 循环、一个多 provider 客户端、一个 TUI，以及一批
可以用 npm 或 git 包扩展的库。它的会话树正是 Anvil 保留下来的那一套——续跑、分叉、`/tree`、分支摘要、
默认落盘——压缩也默认开启。坑恰好是 Anvil 的设计要回答的那些：没有工具审批系统，也没有沙箱，pi 以启动
它的用户权限运行；子代理与 plan mode 是刻意不做的；检查点只有标签与编辑器文本撤销，git 检查点留给一个
扩展示例；Google AI Ultra 的 OAuth 客户端只属于 pi，fork 得自己注册；旧的 `@mariozechner/*` scope 在
0.73.1 之后已废弃；新贡献者提的 issue 与 PR 默认会被关闭。

**Orca。** 是给 agent 用的 IDE，而不是 agent：它把你已经在用的那些 CLI 并排跑起来，每个占一个 worktree，
上面再叠 Slack、Linear 与 GitHub 机器人、一个编排 CLI 与一个移动端伴侣。坑在于默认权限姿态是 Yolo——
它会替你填好各 CLI 的跳过审批参数；“worktree checkpoints” 是状态备注而不是快照或撤销；worktree 不是
沙箱；裸的 `orca` cask 与 npm 包名属于 Plotly；PostHog 遥测默认开启，除非设置 `DO_NOT_TRACK=1` 或
`ORCA_TELEMETRY_DISABLED=1`。

**Magpie。** 和 Anvil 的网关最接近的一个：在 `127.0.0.1:3425` 上跑一个本地网关，改写每个已安装 agent
自己的配置让它指向这个网关，并把 API 密钥与订阅放进带故障转移的路由组里池化，另外还有一个 Library，
把指令、Skills、MCP 服务器与子代理按各 agent 自己的格式写进它们的文件。它仍然转换了一些 Anvil 没有的
形态——其中包括音频与 Ollama 形状的端点——成本报告带配额窗口与 OTLP 导出。坑在于
PII 脱敏默认关闭；订阅发现（读取 Claude 与 Codex 的登录态、Keychain 与凭据管理器）默认开启，除非设置
`MAGPIE_NO_ACCOUNTS=1` 或 `MAGPIE_NO_KEYCHAIN=1`；每天一次“在用”上报，除非设置 `DO_NOT_TRACK=1`；
仓库不接受 PR；只有一个账户且没有路由组时就没有故障转移；名字还和 Blinue 的 Windows 屏幕放大镜撞车
（GPL-3.0，约 17,000 star，v0.13.0）——下载到“Magpie v0.13.0”拿到的是放大镜，不是网关。

## Anvil 借鉴了什么

| Anvil 的能力 | 想法来自 | Anvil 的不同之处 |
| --- | --- | --- |
| agent 循环、线层、工作区工具、会话树 | 从 pi-mono 搬来的代码（MIT） | 保持成一小批包，不引入框架运行时 |
| 协议转换网关、故障转移、用量账本 | OpenCode 的线层、Codex 的 `model_providers`、Amp 的路由顺序、Magpie 的路由组 | 四种客户端协议与七种上游协议共用一套适配层注册表，账本按账户落盘，密钥留在环境变量里，跨 provider 切换要过闸门 |
| 会话导出与导入 | OpenCode 的 `session export` 与 `session import` | dump 保留条目 id，压缩摘要来回一趟仍然有效，事件日志一并带过来并改名为新会话 |
| 带上限的权限模式 | Claude Code 的模式、Codex 的沙箱预设 | 每个工具声明自己的效果，子代理继承来的模式会被收窄到上限而不是被信任 |
| 可选的 shell 系统级沙箱 | Claude Code 的 Bash 沙箱、Codex 的 Seatbelt 与 bubblewrap、build-wrap 的最小 Seatbelt profile | 不指定就不开；策略由权限模式推出（只读下只有临时目录可写，只有 `full-access` 才开网络）；真正信任前先探测沙箱能否启动；机器上没有沙箱时如实说明原因，而不是假装有 |
| 检查点、`anvil undo`、`anvil diff` | Claude Code 的 `/rewind`、OpenCode 的快照、Aider 的 git | 不需要 git：每次写入前留一份副本，并按会话给出统一 diff |
| worktree 委派 | Claude Code 的 `--worktree`、Codex 与 OpenCode 的 worktree 工具 | 委派、合并、丢弃都是模型可调用的工具，同时要来的委派会各自在独立 worktree 里并排执行，`anvil delegations` 把一个会话里的所有委派列成一张表，且子代理不能再次委派 |
| 通过 ACP 驱动外部 agent | T3 Code 与 Orca 的 agent 托管、Goose 的 ACP provider | 外部 agent 在自己的 worktree 里干活，权限不超过发起委派的运行：读、写、执行命令都经由 Anvil，它的权限询问由本次运行的策略裁决；另有一份预设注册表记着每个 agent 怎么启动、怎么安装、怎么登录，并运行它自带的安装与登录命令，`anvil agents check` 不发 prompt 就能证明握手成功，并且每次委派都会留下一个自己的会话，`anvil sessions`、`anvil events`、`anvil search` 与 `anvil export` 都能读 |
| 绝不改写历史的压缩 | 这里每一个工具 | 切点永远落在用户消息上，原条目全部留在文件里 |
| 延迟暴露的工具目录 | 大型 MCP 目录的代价 | `tool_search` 与 `tool_call` 把 schema 挡在请求之外，直到被问到 |
| prompt 缓存断点、运行预算 | Claude Code 的成本控制、Codex 的 `/status` | 两种线格式上每次请求三个断点，预算在两轮之间让运行停下 |
| 双向 MCP，加上会话工具 | Claude Code 与 Codex 作为客户端，Goose 与 Crush 作为服务器 | `anvil mcp` 还会暴露 `session_list`、`session_read` 与 `session_search`，别的 agent 能读到某个会话做过什么，还能拿到作为资源的会话与作为提示词的项目命令；一次运行还能用工具拿到服务器的资源、模板与提示词 |
| 记忆文件、Skills、钩子、扩展 | Claude Code、Codex、Gemini CLI、OpenCode | 同样四种形态，写在一个配置文件里，钩子只观察——只有声明为闸门的 `beforeTool` 钩子可以拒绝调用，回答不了的闸门同样算拒绝 |
| 叠在模式之上的权限规则 | Claude Code 的 allow/deny/ask 规则、OpenCode 的有序规则、Crush 的 allow/deny、Codex 的 execpolicy | 一份按顺序匹配的 glob 列表，针对工具、路径与命令：`deny` 规则即使在 `full-access` 下也拒绝，`ask` 规则即使在那里也要问人，`allow` 规则只跳过模式本会问的那一问，拒绝时指名是哪条规则，委派出去的子运行继承它们，外部 agent 请求的权限、写入与终端命令同样由它们回答 |
| 项目自定义斜杠命令 | Claude Code 的 `.claude/commands` | `.anvil/commands` 下每个命令一个 Markdown 文件：正文就是 prompt，`$ARGUMENTS` 与 `$1` 到 `$9` 取命令名后面敲的内容，front matter 可以指定模型，正文没点名的参数会追加在末尾，与内置命令重名的会被忽略并说明，`anvil commands` 列出项目定义了哪些命令 |
| 项目自定义子代理档案 | Claude Code 的 `.claude/agents`、Codex 的自定义 agent | `.anvil/subagents` 下每份档案一个 Markdown 文件：正文会追加到子代理的 system prompt，front matter 可以指定模型与 `tools` 白名单，`delegate` 用 `subagent` 点名并在报告里写明用的是哪一份，`anvil subagents` 列出项目定义了哪些档案 |
| 终端关掉之后继续干活的运行 | Hermes 的后台与定时任务、T3 Code 的长驻线程 | `anvil run --background` 把同一轮对话脱离终端启动，`.anvil/jobs` 下给它一份记录与一个日志；作业自己把结局写进记录，记录写着 `running` 而进程已经不在的读作 `lost`，`anvil jobs logs <id> --follow` 跟随日志，`anvil jobs wait <id>` 阻塞到结束、除非结局是 `done` 否则退出码非 0，`anvil jobs cancel <id>` 停掉作业以及它启动的每个进程 |
| 读网页与搜索网络 | Claude Code 的 `WebFetch` 与 `WebSearch`、Hermes 的浏览器自动化、Goose 的抓取工具 | 两个工具都是读，所以只读运行也可以查资料；抓取会对重定向的每一跳重新检查（只允许 http 与 https、默认只允许公网主机、字节上限、超时、只接受文本），而搜索需要项目自己指名的后端——带 `BRAVE_API_KEY` 的 Brave，或者自己的端点——而不是某家厂商的账号 |
| 一次运行能看图片 | Claude Code 与 Codex CLI 的图片输入 | `read` 把图片作为模型能直接看的图片块返回，而不是带行号的文字（上限 5 MB）；`--image <file>` 可重复，把图片随 prompt 一起发出；每一种 wire 协议都能带上它，接管工作区的宿主通过 `readBytes` 提供图片 |
| 运行自己维护的待办清单 | Claude Code 与 Codex 的 todo 工具、T3 Code 的任务列表 | `todo_write` 一次调用替换整张清单，同时最多一项在进行中，写清单算“读”所以只读运行也可以列计划；续跑时会话里最后一次写的清单会从它的消息里读回来并再次放进 system prompt，模型每改一次运行就打一行，`result.todos` 带着最终清单，`anvil todos` 则把一个会话的清单读回来 |
| 定时的运行 | Hermes 的定时任务、T3 Code 的工作流 | `.anvil/schedule.json` 是项目可以手写、也可以用 `anvil schedule add` 改的文件；`anvil schedule run` 是系统级调度器能调用的一遍，`--loop` 则留在前台；到期的条目就是一个普通的后台作业，有记录也有日志；上一个作业还没结束的条目会被放过，`--now <iso>` 让一遍运行可复现 |
| 运行向人提问 | Claude Code 与 Codex 的审批提示、Hermes 的后台子代理审批浮到父会话 | `ask_user` 是模型主动调用的工具，所以问一句只花一次工具调用而不是结束这一轮：可以带两到五个选项，人输入编号或自己的话即可回答；提问算“读”所以只读运行也可以问；审批提示与提问排在同一条队列里；没有宿主可问的运行根本不会拿到这个工具；没人回答时会如实说明，运行带着自己的假设继续 |
| 让已安装的 agent 指向网关 | Magpie 改写每个已安装 agent 的配置 | `anvil route <claude\|codex\|gemini\|opencode>` 只写指明网关与模型的那几项设置，文件其余部分原样保留，被替换掉的旧文件留作 `<file>.anvil-backup` 供 `anvil route <name> --restore` 放回（路由新建的文件会被删掉），网关没有应答 `/health` 与 `/v1/models` 时什么都不写；Gemini CLI 的入口地址读的是环境变量，所以路由还会写 `~/.gemini/.env` 并打印仍然可能碍事的地方——而且 Magpie 改写的是它支持的每一个 agent，这里只覆盖四个 |
| 项目自己的语言服务器给出的诊断 | Language Server Protocol 本身，编辑器已经用了多年 | `.anvil/config.json` 的 `lsp` 写明项目已有的服务器以及怎么启动它们；`lsp_diagnostics` 把一个文件在 `extensions` 覆盖到它的那些服务器里打开并汇报它们发布的诊断，算“读”，所以只读运行也可以检查自己刚做的修改；`write` 与 `edit` 的结果后面会附上同一份诊断，模型在造成类型错误的那一轮就读到它，而文件干净、没有服务器管、或者服务器问不了时什么都不加；服务器只在有文件需要它时才启动、运行结束就停掉，起不来或一直不发布的服务器会作为一条模型能读懂的失败写进结果，`anvil lsp` 则证明哪些服务器能应答握手 |

## Anvil 还落后在哪里

- **沙箱是可选的、只覆盖一部分，而且在 Windows 上没有。** `--sandbox auto` 会把本地 shell 包进 Seatbelt 或
  bubblewrap，但默认关闭；ACP 客户端在自己终端里跑的命令、MCP 工具的进程与外部 agent 的进程都不在沙箱里；
  Windows 上 Node 进程没有任何可用的强制手段，所以计划恒为 `none`。Codex CLI 仍然领先：它的边界在预设里
  默认开启，而且覆盖 Windows。
- **还没有可安装的桌面或移动应用，也没有自己的 IDE 插件。** `anvil ui` 在 `/app/` 下提供它的对话式浏览器
  客户端，`clients/desktop` 用一个 Tauri 2 窗口装起它（目前仍要从源码构建），编辑器也可以通过 ACP 驱动
  Anvil，但还没有以安装包形式发布的应用。
- **agent 托管还很薄。** `delegate` 可以把一个 worktree 交给另一个厂商的、通过 ACP 说话的 agent，这个
  agent 在发起委派的那次运行的策略之下通过 Anvil 读文件、写文件、执行命令。`anvil agents add` 能把六个
  逐一核对过的预设之一写进项目，`anvil agents install` 会运行预设自带的安装命令，`anvil agents login`
  会运行它自带的登录命令，`anvil agents check` 能不花任何代价地证明它应答握手，同时要来的委派也会各自
  在独立 worktree 里并排执行；但外部 agent 不能继续委派，而且不像 T3 Code 与 Orca 那样有把多个 agent
  并排展示的视图——`anvil watch` 只能在每个委派开始与结束时各打一行，`anvil delegations` 只能把一个
  已结束的会话读回成一张表。
- **有池化，但没有订阅。** 网关会把请求分摊到服务同一模型的各个账户（`--route
  round-robin|least-used|weighted`、每个账户的 `weight` 与 `maxConcurrent`、限流后的冷却），上游拒掉旧密钥时
  会为写了 `tokenCommand` 的账户重新签发一把，也能走服务商自己的设备码流程给账户登录
  （`anvil login <account>`，令牌存进 `.anvil/gateway-tokens.json` 并用刷新令牌续期），也会跟踪套餐在一个
  时间窗口里允许花多少（每个账户一个 `quota`，从用量账本统计，花光的账户排到最后去试），`anvil pool`
  能看到整个池，但它不持有厂商订阅的会话；`anvil route <claude|codex|gemini|opencode>` 也能改写一个已安装
  agent 自己的配置让它指向网关，`anvil route <name> --restore` 再把它放回去，但只覆盖 Claude Code、
  Codex、Gemini CLI 与 OpenCode；Magpie 把 Claude、ChatGPT、Copilot、Gemini 与 Grok 的订阅池化，并改写
  它支持的每个 agent 的配置。
- **没有插件市场、没有签名插件、没有遥测。** 扩展就是本地模块。
- **发版仍然要人来做。** 这些包已经以 `@anvil-agent/*` 发布到 npm，但目前是用 granular token 从本地工作站发的：
  还没接 GitHub Actions 的 trusted publishing，所以发新版本仍然是本地跑一次 `pnpm -r publish`，见
  [ROADMAP.zh-CN.md](../ROADMAP.zh-CN.md)。
- **只有标价，不是账单。** 一次运行按 `.anvil/config.json` 里的 `prices` 映射、`--cost-input` 与
  `--cost-output`，或 `.anvil/prices.json`（`anvil prices --sync` 从公开价格源读来的表，默认
  `https://models.dev/api.json`）给所用模型定价，`anvil usage` 也用同一张表给网关账本定价；没人定价的模型不汇报
  成本，而运行汇报的始终是标价，不是账户实际被扣的费用。

## 资料来源

- Claude Code：`github.com/anthropics/claude-code`（`README.md`、`LICENSE.md`）、`code.claude.com/docs/en/*`、
  `registry.npmjs.org/@anthropic-ai/claude-code`
- Codex CLI：`github.com/openai/codex`（`README.md`、`docs/install.md`、`docs/license.md`）、
  `learn.chatgpt.com/docs/codex/*`、`registry.npmjs.org/@openai/codex`
- OpenCode：`opencode.ai/llms.txt`、`opencode.ai/docs/*.md`、`github.com/anomalyco/opencode`、
  `registry.npmjs.org/@opencode/cli`
- Gemini CLI：`github.com/google-gemini/gemini-cli`（`README.md`、`LICENSE`、`docs/**`）、
  `registry.npmjs.org/@google/gemini-cli`
- Aider：`github.com/Aider-AI/aider`（`README.md`、`LICENSE.txt`）、`pypi.org/pypi/aider-chat/json`
- Goose：`github.com/aaif-goose/goose`（`README.md`、`LICENSE`、`Cargo.toml`、`docs/providers.md`）
- Crush：`github.com/charmbracelet/crush`（`LICENSE.md`、`README.md`、`docs/**`）、
  `crush.charm.land/llms-full.txt`、`registry.npmjs.org/@charmland/crush`
- Amp：`ampcode.com/llms.txt`、`ampcode.com/docs/markdown/*`、`registry.npmjs.org/@ampcode/{cli,sdk}`
- Hermes Agent：`github.com/NousResearch/hermes-agent`（`LICENSE`、`README.md`）、`hermesagent.com`、
  `hermes-agent.nousresearch.com`
- T3 Code：`github.com/pingdotgg/t3code`（`README.md`、`TRADEMARK.md`、`docs/**`、`package.json`）、
  `api.github.com/repos/pingdotgg/t3code`、`t3.codes`
- pi：`github.com/earendil-works/pi`（`LICENSE`、`packages/coding-agent/docs/{sessions,security}.md`）、
  `registry.npmjs.org/@earendil-works/pi-coding-agent`、`github.com/earendil-works/pi/releases.atom`
- Orca：`github.com/stablyai/orca`（`LICENSE`、`README.md`）、`orca.dev/docs`、
  `orca.dev/docs/agents/supported`、`orca.dev/docs/cli/worktree-checkpoints`、
  `github.com/stablyai/orca/releases.atom`
- Magpie：`github.com/yetone/magpie`（`LICENSE`、`README.md`、`docs/reference.md`）、
  `proxy.golang.org/github.com/yetone/magpie/@latest`、
  `github.com/yetone/magpie-releases/releases.atom`、`usemagpie.ai`
