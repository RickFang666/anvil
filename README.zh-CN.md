# Anvil

[English](README.md) | 简体中文

[![CI](https://github.com/RickFang666/anvil/actions/workflows/ci.yml/badge.svg)](https://github.com/RickFang666/anvil/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22.17-brightgreen)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.zh-CN.md)

一个自带协议转换模型网关的 agent 内核。本仓库是一个可运行的竖切：一个同时说四种客户端协议的网关、
一个自研的 agent 循环加六个工作区工具、一棵可续跑、可分叉的只追加会话树、自动压缩、延迟暴露工具、
prompt 缓存断点、运行预算、有界重试、交互式 chat、事件日志、项目配置、自定义斜杠命令、每次运行的待办清单、运行中途向人提问，以及记忆、Skills、代码模式、扩展、
生命周期钩子、worktree 委派、定时运行、权限模式与权限规则、可选的操作系统沙箱与双向 MCP。

它与 Claude Code、Codex CLI、OpenCode、Gemini CLI、Aider、Goose、Crush、Amp、Hermes Agent、T3 Code、
pi、Orca、Magpie 等工具的逐项对比见 [docs/COMPARISON.zh-CN.md](docs/COMPARISON.zh-CN.md)，Anvil 落后在
哪些地方也写在那一页里。

## 一分钟试一下

不需要密钥，也不需要任何配置：`anvil demo` 在一个脚本化的上游前面起一个网关，让一整轮穿过整个内核——
一次写文件的工具调用、一次把它读回来的工具调用、回答、它记下的会话与花掉的 token——并把工作区留在磁盘上。

```bash
npm install -g @anvil-agent/cli
anvil demo
```

从克隆的仓库里跑，同样的两条命令是 `pnpm install` 与 `pnpm anvil demo`。

![anvil demo](docs/demo.svg)

想接真实的服务商时：一个终端里 `anvil gateway --upstream <服务商的基础 URL>`，另一个终端里
`anvil chat` 或 `anvil ui`。
[docs/QUICKSTART.zh-CN.md](docs/QUICKSTART.zh-CN.md) 从一把密钥讲到多个账户前面的网关、把已安装的
agent 指向它，以及它花掉多少的账本。

## 它不一样在哪

- **网关是产品的一部分，而不是一个设置项。** 单一 HTTP 入口同时接受 Anthropic Messages、OpenAI Chat
  Completions、OpenAI Responses 与 Gemini `generateContent`，把每个请求翻译成上游自己的协议（也包括
  Bedrock Converse、Cohere Chat v2 与 Mistral 的方言），再按客户端协议把回答流式送回。从文件读来的账户
  组成一个池：故障转移、冷却、并发上限与配额都管得住，每一次请求都记进用量账本，`anvil usage` 按模型定价。
- **别的 agent 可以跑在它上面，它也可以驱动别的 agent。** 已安装的 Claude Code 或 OpenCode 可以把入口
  指向这个网关；Anvil 也可以经 ACP 把一个 worktree 交给外部 agent，同时仍由自己的权限规则决定它能写什么、
  能跑什么。
- **密钥一直在你手里。** 密钥放在环境变量里，或者过期时由一条命令签发，或者来自服务商自己的设备码登录；
  不需要把任何密钥贴进文件。
- **一次运行留下的轨迹可以回放。** 会话是一棵只追加的树，可续跑、可分叉、可检索、可导出、可导入；每次
  写入都有检查点，所以 `anvil diff` 能看出改了什么，`anvil undo` 能把它放回去。
- **小，而且本地。** MIT、TypeScript、只有两个运行时依赖（`diff` 与 `partial-json`），没有原生模块，
  不需要账号，没有遥测——一个 CLI、一个本地 Web UI、双向 MCP，以及给编辑器用的 ACP agent。

## 目前可用的能力

- **交互式会话**（`apps/cli`）—— `anvil chat` 让一个会话保持打开，每提交一行就跑一轮，工具、记忆、Skills、
  压缩与预算都与 `anvil run` 完全一致。`/help`、`/status`、`/usage`、`/session`、`/new`、
  `/resume <id>`、`/model <id>`、`/permission <mode>`、`/exit` 在本地处理（Tab 可补全斜杠命令）；
  权限模式不允许的工具调用会就地询问（`allow write (write)? [y/N]`）；第一次 Ctrl+C 取消正在进行的一轮，
  再按一次退出。以 `\` 结尾的行会在下一行继续；每一轮结束都会打印状态行：停止原因、token、成本、模型、
  权限模式与会话。管道输入同样可用，脚本可以驱动整个会话。
- **Web UI**（`apps/ui`）—— `anvil ui` 在 `127.0.0.1:8788` 上提供一个无需构建的页面：会话列表、带工具调用
  及其 diff 的会话记录、事件时间线，以及一次运行的 token 与成本。Enter 发送消息，Stop（或关闭标签页）
  取消运行，权限模式不允许直接执行的工具调用在页面里审批。页面只依赖一组很小的 JSON API
  （`GET /api/state`、`GET /api/sessions/<id>`、`GET /api/sessions/<id>/events`）和一个流式端点
  （`POST /api/run`），后者会送出 `text`、`tool`、`domain`、`approval` 与 `result` 事件。服务只监听
  回环地址，只打开 id 形似会话 id 的会话，请求体按固定上限读取，并且绝不把运行输出当作标记渲染。
- **网关**（`packages/gateway`）—— 单一 HTTP 入口，同时接受 Anthropic Messages（`POST /v1/messages`）、
  OpenAI Chat Completions（`POST /v1/chat/completions`）、OpenAI Responses（`POST /v1/responses`）与
  Gemini `generateContent`（`POST /v1beta/models/<model>:generateContent` 与 `:streamGenerateContent`，
  `packages/llm/src/wire/gemini.ts`）请求，把每个请求翻译成上游账户自己的协议，再按客户端协议把回答
  流式送回；`GET /v1/models` 与 `GET /v1beta/models` 列出模型。
  每种协议在共享的适配层注册表（`packages/llm/src/wire/registry.ts`）里只占一个条目，客户端与网关
  不会各说各话。上游账户可以说四种客户端协议中的任意一种，也可以说 Bedrock Converse
  （`packages/llm/src/wire/bedrock.ts`）、Cohere Chat v2（`packages/llm/src/wire/cohere.ts`）或
  Mistral 自己的对话方言（`packages/llm/src/wire/mistral.ts`）。Gemini 与 Bedrock 把模型与是否流式
  写在 URL 里，因此 Gemini 客户端的请求按它的路径来读；不带调用 id 的函数结果，会匹配上这次请求里
  同名的那次调用。Gemini 用 `x-goog-api-key` 呈递密钥，Bedrock 则用 AWS 事件流分帧传输，由它的适配器
  逐帧读取。
  Cohere 用 bearer 密钥应答 `POST /v2/chat`，以 server-sent events 流式返回，它的解码器无论有没有
  `event:` 行都能读。Mistral 同样应答 `POST /v1/chat/completions`，但守自己的规矩：强制调用工具写作
  `any`，图片是一段裸 URL 字符串，工具结果要写明它回答的是哪个工具，工具调用 id 必须是九位字母数字，
  因此来自别家 provider 的 id 会被改写成合规形式。
- **网关账户**（`packages/gateway/src/accounts-file.ts`）—— 网关服务哪些账户由 `.anvil/gateway.json`
  （或 `--accounts <file>`）给出：每个账户写明它的上游、说哪种协议、服务哪些模型，以及密钥放在哪个
  环境变量里，因此文件本身不含秘密，可以放心提交。没有这个文件时，网关服务 `--upstream` 的模拟账户。
  `anvil init` 会把 `gateway.json` 与用量账本挡在 git 之外。
- **按需签发密钥**（`packages/gateway/src/tokens.ts`）—— 留不住长效密钥的账户可以不写 `apiKeyEnv`，
  改写一个 `tokenCommand`：一条把新密钥打印到标准输出的命令。账户启动时没有密钥、上游回答 `401` 或
  `403`（随后用新密钥把这次请求重发一次），以及 `POST /pool/refresh` 或
  `anvil pool --refresh [--id <account>]` 开口时，网关都会运行它。重叠的调用共用同一次运行；命令失败或
  什么都没打印时，原密钥保持不变并说明原因；`/pool` 只报告每把密钥被签发过几次，从不报告它是什么。
- **自己登录的账户**（`packages/gateway/src/login.ts`）—— 账户可以不写密钥，改写一个 `login`：服务商
  在哪里发起设备码流程（`deviceUrl`）、在哪里用设备码换取令牌（`tokenUrl`）、要用的 `clientId`，以及
  可选的 `scope`。`anvil login <account>` 会打印要输入的码与要打开的页面，等人批准，然后把服务商签发的
  令牌存进 `.anvil/gateway-tokens.json`——`anvil init` 会把它挡在 git 之外，任何命令都不会打印它。网关
  启动时读这个文件，某个账户没有令牌时再读一次，因此登录不需要重启；上游回答 `401` 或 `403`、或
  `anvil pool --refresh` 开口时，它用刷新令牌换一张新令牌并写回文件。`anvil pool` 对这类账户显示
  `signed in`、`not signed in` 或 `stale`。
- **账户池**（`packages/gateway/src/pool.ts`）—— 服务同一模型的账户是一个池，而不是一张列表：
  `--route order|round-robin|least-used|weighted` 决定一次请求先试哪个账户（默认 `order`，即文件里的
  顺序）；账户可以在 `.anvil/gateway.json` 里带 `weight` 与 `maxConcurrent`；回答 `429` 或 `5xx` 的账户
  会被晾在一边 `--cooldown <seconds>`（或按它的 `retry-after` 要求的时间），只要还有别的账户可用就跳过
  它；所有账户都忙或都在冷却时，请求照样发出而不是排队等待。`GET /pool` 与 `anvil pool` 会显示当前
  策略、每个账户正在承载的请求数、谁被晾到什么时候，以及谁的密钥是什么时候签发的。
- **账户的额度**（`packages/gateway/src/quota.ts`）—— 账户可以在 `.anvil/gateway.json` 里带一个
  `quota`：一个固定窗口（`minute`、`hour`、`day`、`week`，或用 `windowSeconds` 指定长度），以及套餐允许
  的 `maxTokens` 和/或 `maxRequests`。它在当前窗口里已经花掉多少，取自账本记下的同一批用量记录——重启时
  由 `.anvil/gateway-usage.jsonl` 重建——额度花光的账户会被排到最后去试，流量因此流向还有余量的账户。
  记账永远不会拒绝请求：所有账户都花光时，请求照样发出。`GET /pool` 与 `anvil pool` 会显示每个账户
  允许花多少、已经花了多少，以及花光的账户要到什么时候才恢复。
- **模型别名**（`packages/gateway/src/accounts.ts`）—— 账户可以带 `aliases`：客户端可以改用的名字，
  每个名字对应它上游提供的某个模型 id。网关会把对一个名字的请求路由到所有映射了它的账户，并按各
  账户真正提供的模型发给上游；`GET /v1/models` 会列出这些名字，用量记在上游模型名下，跨 provider 的
  切换按目标账户提供的模型过闸门。没有任何账户提供的名字会得到 `404`。
- **让已安装的 agent 走 Anvil 网关**（`packages/config/src/route.ts`）—— `anvil route
  <claude|codex|gemini|opencode>` 写入让一个已经装好的 agent 改走 Anvil 网关、而不是它自己服务商的设置：
  Claude Code 的 `~/.claude/settings.json` 会拿到 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` 以及
  每一档模型（Opus、Sonnet、Haiku 与子代理模型）；Codex 的 `~/.codex/config.toml` 会拿到 `model`、
  `model_provider = "anvil"` 和一张带 `base_url` 与 `wire_api = "responses"` 的
  `[model_providers.anvil]` 表；OpenCode 的 `opencode.json`（在 `OPENCODE_CONFIG_DIR`、
  `XDG_CONFIG_HOME` 或 `~/.config` 下）会拿到 `model = "anvil/<model>"`，以及一个指向网关的
  `provider.anvil` 条目，它的 provider 是 `@ai-sdk/openai-compatible`；Gemini CLI 的
  `~/.gemini/settings.json` 会拿到 `security.auth.selectedType = "gemini-api-key"` 与 `model.name`。
  Gemini CLI 的入口地址不写在这个文件里，所以路由还会写 `~/.gemini/.env`——`GOOGLE_GEMINI_BASE_URL`
  与 `GEMINI_API_KEY`，文件里原有的其他行原样保留——并打印仍然可能碍事的地方：Gemini CLI 会从它运行的
  目录往上找 `.env`，找到的第一个才会被加载，主目录里那份排在后面；shell 里已经设好的变量永远不会被
  覆盖，`GOOGLE_API_KEY` 尤其优先。文件里其余设置原样保留，被
  替换掉的旧文件留在旁边，名为 `<file>.anvil-backup`，`anvil route <name> --restore` 把它放回去
  ——如果那个文件是路由新建的，就再删掉。除非 `--gateway <url>`（项目的 `gatewayUrl`，否则
  `http://127.0.0.1:8787`）上真有网关应答 `/health` 与 `/v1/models`，否则什么都不写；网关提供多个
  模型时，命令会拒绝，直到 `--model <id>` 指明其中一个；`--home <dir>` 可以改写另一个主目录下的
  配置。
- **各协议专属设置**（`packages/llm/src/canonical.ts`）—— 只有某一家协议才有的设置会随规范化请求一起
  传递，由各翻译器只发送自己认识的那部分：Cohere 的 `thinking`（可带 token 预算）、Mistral 的
  `safe_prompt`、`random_seed` 与 `parallel_tool_calls`，以及 Gemini 的显式 `cachedContent`——它指的是
  调用方事先建好的缓存。一次运行可以从 `.anvil/config.json` 的 `providerOptions` 读取，也可以用
  `--thinking enabled|disabled`、`--thinking-budget <tokens>`、`--safe-prompt true|false`、
  `--random-seed <n>`、`--parallel-tool-calls true|false` 与 `--cached-content <name>` 指定；命令行参数
  逐项覆盖配置文件。客户端协议无法表达这些设置时，网关账户可以在 `.anvil/gateway.json` 里带上同样的
  设置；请求自身带了的设置优先于账户的。没有这类设置的协议会直接丢弃它们。Cohere 的回答还会报告引用
  （区间、原文与来源文档），以规范化事件的形式出现，非流式响应则放在 `citations` 里；客户端协议没有
  对应字段，因此网关在出口处会把它们丢掉。
- **Provider 预设**（`packages/llm/src/providers.ts`）—— 一次运行并不需要网关：`--provider <id>` 直接
  连服务商，base URL、线协议与密钥环境变量都由预设给出（`anthropic`、`openai`、`openai-chat`、
  `openrouter`、`deepseek`、`moonshot`、`zhipu`、`volcengine-ark`、`volcengine-ark-anthropic`、
  `gemini`、`bedrock`、`cohere`、`mistral`）。`anvil providers` 会列出全部预设及其协议与所需的
  环境变量。`bedrock` 预设读取 `AWS_BEARER_TOKEN_BEDROCK` 并指向 `us-east-1`；你所在区域由网关
  账户写明。
- **配置**（`packages/config`）—— 两次运行之间不变的设置放在 `.anvil/config.json` 里：先读用户主目录，
  再读项目目录，项目文件覆盖用户文件，命令行参数覆盖两者。文件在读取时就做校验，未知键或类型错误会
  指明是哪个文件、哪个键。`anvil config` 打印本次运行会读到的配置，`anvil init` 写出起步用的配置、
  `.anvil/.gitignore` 与 `AGENTS.md`（已存在的文件一律不动），`anvil doctor` 逐项检查 node、工作区、
  配置、模型通路、git、沙箱与 MCP。
- **一行拒绝**（`apps/cli/bin/anvil.ts`）—— 命令做不到所要求的事时，只在 stderr 上回一行
  （`[anvil] invalid --sandbox bogus`）并以 `1` 退出，不再打印堆栈；`--debug`（或 `ANVIL_DEBUG=1`）
  会把堆栈一起打出来。
- **故障转移** —— 某个账户返回可重试状态（429、5xx）时，自动切到服务同一模型的下一个账户；响应头带上
  `x-anvil-account` 与 `x-anvil-route-reason`。
- **用量**（`packages/gateway/src/usage.ts`）—— 每一次上游尝试都按账户与模型记账：尝试次数、已转发的
  请求、失败次数，以及响应报告的输入、输出与缓存 token。`GET /usage` 返回账本，`anvil usage` 把它打成
  表格（`--json` 输出同一份结构化数据）。项目里有价格时（`.anvil/prices.json`，或 `.anvil/config.json` 里的
  `prices`），`anvil usage` 会补上每个账户与模型花掉的钱以及合计；没人定价的条目显示 `-`，并计入未定价。
  账本保存在 `.anvil/gateway-usage.jsonl`（`--usage-file <file>`
  换路径，`--no-usage-file` 只放内存）：每次尝试追加一行，网关启动时重放，因此花销在重启后仍然保留；
  被崩溃写了一半的行会被跳过。
- **重试**（`packages/llm/src/retry.ts`）—— 所有账户都试过之后，客户端会把请求再发一次：限流（`429`）、
  请求超时（`408`）与服务端错误（`5xx`）默认重试两次，退避逐次翻倍，并遵守 `retry-after` 与
  `retry-after-ms`。服务端要求等待超过一分钟时不会傻等；传输失败同样重试，除非请求已被取消；被服务商
  直接拒绝的请求（`400`、`401`、`404`）绝不重发。只有请求本身会重试，已经开始的流不会重放，消费者已经
  看到的内容不会被重复。每次重试都会记为一条 `provider.retry` 领域事件，运行会报告重试了几次，
  `--max-retries <n>` 调整次数，`--no-retry` 整体关闭。
- **模型切换闸门** —— 会话要切到另一个 provider 时返回 `409` 和 `gateId`，直到客户端用
  `x-anvil-gate-approval` 批准。拒绝体只包含限长的 diff 与限长的失败测试输出，绝不包含完整对话记录。
- **内核**（`packages/agent-core`、`packages/tools`）—— agent 循环与 `read`、`write`、`edit`、`bash`、
  `glob`、`grep` 六个工具，全部限制在工作区根目录内。`glob` 按模式找文件（`**/*.ts`、
  `src/**/test_*.py`、`*.json`、`{a,b}`、`[abc]`），`grep` 用正则搜内容并返回 `路径:行号: 文本`；
  两者都会跳过 `.git`、`node_modules`、构建产物、二进制文件与超过 2 MB 的文件，在权限模式里都算“读”。
- **会话**（`packages/session`）—— 每个条目都指向父条目的 JSONL 树；压缩只追加一条摘要，从不改写历史。
  一次运行可以续跑某个会话（`--resume`），也可以从某个会话分叉（`--fork`，可用 `--fork-entry` 指定分叉点）：
  分叉会连同条目 id 一起复制这一支，压缩摘要仍然指向正确的条目，新根条目记录它从哪里来。回放会话绝不
  重跑工具：会话里没有结果的工具调用会补一条合成的错误结果，没跑完的那一轮会被丢弃。`anvil export <id>`
  把一个分支导出成 Markdown 对话记录——头部、每条消息、工具调用及其结果，以及本次运行的花费——加
  `--json` 则导出条目与事件；`--entry <id>` 导出以另一个条目结尾的分支，`--out <file>` 写到文件。
  `anvil import <file>` 把这样的 JSON dump 读回本工作区的一个新会话：条目保留原有 id，压缩摘要仍然指向正确的
  条目，事件日志一并带过来并改名为新会话，条目顺序被打乱的 dump 会按根条目在前重写（`--no-events` 不带日志）。
  `anvil search <text>` 在目录里的所有会话中查找——消息、思考、工具调用、工具结果、压缩摘要与标题——
  每个命中的条目打印一行，带会话、该条目的角色与片段；`--json` 返回结构化结果，`--limit <n>` 限制条数。
  列出、读取与搜索同时也是三个工具——`session_list`、`session_read` 与 `session_search`——`anvil mcp`
  会把它们和工作区工具一起暴露出去，别的 agent 也能看到某个会话做过什么。它们只读，只读策略下照常可运行。
- **检查点**（`packages/checkpoints`）—— `write` 或 `edit` 改动文件之前，文件原样会被复制到
  `.anvil/checkpoints/<sessionId>/`，并向该会话的 `index.jsonl` 追加一行，于是一次运行不必靠 git 也能撤销。
  包装层位于策略闸门之前，被策略拒绝的调用不会留下任何东西；id 逐个发放，并行的工具调用不会撞号。
  `anvil checkpoints` 列出某个会话记录了什么，`anvil diff` 把该会话改动过的每个路径打印成统一 diff，
  基准是会话第一次给它打检查点之前的样子（`--json` 输出同样的内容但结构化），`anvil undo [--id <n>]`
  把文件恢复原样（或删除运行新建的文件），`anvil chat` 里的 `/undo` 做同一件事，`--no-checkpoints`
  则完全不记录。
- **自动压缩**（`packages/compaction`）—— 一轮结束时会话超出模型上下文窗口时，最早的若干个完整轮次会被一条
  摘要条目替换，运行从摘要继续。切点永远落在 user 消息上，工具调用不会丢掉自己的结果，原始条目全部留在
  会话文件里。`--context-window <tokens>` 指定本次运行据以规划的窗口，`--keep-recent <tokens>` 指定
  多少近期对话原文保留，`--no-compaction` 整体关闭。
- **延迟暴露工具**（`packages/deferral`）—— 工具一多，每次请求都要为所有 schema 付费，schema 会挤占对话本身。
  因此 MCP 工具不再列进请求：模型用 `tool_search` 找工具（精确命中优先，其次是名字包含查询词，再次是描述包含；
  input schema 只有在 8 KB 预算内才返回），再用 `tool_call({ name, arguments })` 调用它；`tool_call` 会按该工具
  自己的 schema 校验参数，并让工具走同一道策略闸门。工具名会被规整成 provider 接受的形式：64 个
  `[A-Za-z0-9_-]` 字符，过长或重名时追加哈希后缀。`--no-deferral` 可以恢复全量列出。
- **Prompt 缓存**（`packages/llm`）—— 每个请求都会打三个缓存断点，让长会话里稳定不变的前缀不必重复计费：
  最后一个工具声明、system prompt、以及最后一条 user 消息的最后一个 block。Anthropic 请求带
  `cache_control: { type: "ephemeral" }`，默认 5 分钟 TTL（`--cache-ttl long` 申请 1 小时）；OpenAI 请求
  把会话 id 作为 `prompt_cache_key` 透传，并截断到接口接受的 64 个字符；Bedrock Converse 请求会在
  system prompt 之后、工具声明之后以及最后一条消息末尾各放一个 `cachePoint`，且只在 `--cache-ttl long`
  时才放，因为部分 Bedrock 模型会直接拒绝断点。网关在两种协议之间翻译时会保留客户端要求的保留时长，
  `--no-prompt-cache` 则完全不打断点。
- **事件日志** —— 每个领域事件（`session.entry`、`run.started`、`tool.started`、`tool.finished`、
  `policy.denied` 等）都按与条目共用的单一单调序号追加到 `<session>.events.jsonl`；`anvil events <id>`
  可以回放，崩溃留下的撕裂末行会在下次打开会话时修复。
- **用量** —— 每次运行都会汇报自己花掉的 token 与成本（按本次产生的 assistant 消息累加），每条 assistant
  消息的用量也留在会话文件里。
- **预算** —— `--budget-tokens <tokens>` 与 `--budget-cost <usd>` 给一次运行加上硬停：某一轮及其工具结果
  全部完成、预算也已花掉时，不再发起下一次 provider 请求。停下的原因会记成 `run.budget_exceeded` 事件，
  运行汇报 `stop reason: budget`。因为检查发生在工具结果之后，会话记录永远不会停在没有回答的工具调用上。
  `--cost-input` 与 `--cost-output`（每百万 token 的美元单价）给模型定价，不给的话运行不会汇报任何成本。
  `.anvil/config.json` 里的价格目录则不需要任何参数就能给本次运行用到的模型定价：`prices` 把模型 id 映射到
  `input`、`output`，以及 provider 收费时的 `cacheRead` 与 `cacheWrite`；`anvil prices` 打印当前生效的目录
  （`--json` 输出同样内容但结构化）；命令行参数或配置里的 `costInput`/`costOutput` 仍然优先于目录。不必再
  手工抄标价：`anvil prices --sync` 会从公开价格源（默认 `https://models.dev/api.json`，或用
  `--source <url>` 指定）把价格读进 `.anvil/prices.json`，表里记着来源与读取时间；`--provider <id[,id]>`
  只读项目实际用到的 provider，而 `.anvil/config.json` 里手写的价格仍然逐项优先于价格表。目录与价格表里都
  没有的模型依然不汇报成本。
- **记忆**（`packages/memory`）—— 项目与用户指令（从项目根到当前目录，每层取 `AGENTS.override.md`
  或 `AGENTS.md`，再加上 `~/.anvil/AGENTS.md`）按字节预算回放进 system prompt，越具体的文档越优先；
  `remember` 工具把长期有效的结论追加到 `.anvil/memory.md`。
- **Skills**（`packages/skills`）—— 项目与用户 `.anvil/skills` 下每个 `<name>/SKILL.md` 在 system prompt
  里只占一行目录；`skill` 工具按需加载正文，体积再大的 skill 在用到之前都不花上下文。
- **联网**（`packages/web`）—— `web_fetch` 读一个页面，返回读者会看到的文字（或者它提供的 JSON，
  带缩进）；`web_search` 返回标题、URL 与摘要。两者都是读，所以只读运行也可以查资料；而抓取是唯一
  会离开本机的工具，所以重定向的每一跳都会重新检查：只允许 http 与 https，默认只允许公网主机（除非
  项目设置 `web.allowPrivate`），响应体有字节上限，整体有超时，不是文本的响应体会被拒绝。搜索需要
  后端：环境变量里的 `BRAVE_API_KEY`，或者项目在 `.anvil/config.json` 里指名的端点
  （`"web": { "endpoint": "https://searx.example.com/search" }`，比如一个 SearXNG 实例）；两者都没有
  时，`web_search` 会说明该设置什么，而不是悄悄返回空结果。`--no-web` 会把两个工具都拿走。
- **看图** —— 一次运行可以看图片。`read` 遇到 `.png`、`.jpg`、`.jpeg`、`.gif` 或 `.webp` 时返回模型能
  直接看的图片块，而不是带行号的文字，上限 5 MB（超限会指名拒绝）；`--image <file>` 则把图片随 prompt
  一起发出去，重复这个参数可以发多张。图片以 base64 内容块传输，所以每一种 wire 协议都能带上它；接管
  工作区的宿主通过 `readBytes` 提供图片。压缩摘要与导出会写出图片的名字，而不会带上它的字节。
- **待办清单**（`packages/todo`）—— 一次运行可以自己维护一份清单。`todo_write` 工具一次调用替换整张清单
  （每一项是 `content` 加上 `pending`、`in_progress` 或 `completed`，同时最多只能有一项在进行中），模型每改
  一次，运行就打一行（`[todo] 2 of 3 left · in progress: port the parser`）。写清单算“读”，所以 `read-only`
  的运行也可以列计划；清单能跨续跑保留——会话里最后一次写的清单会从它的消息里读回来，再次放进 system
  prompt——运行的 `result.todos` 带着最终清单，`todo.updated` 事件会送到每个监听者，`--no-todos`
  （或 `.anvil/config.json` 里的 `"todos": false`）则把这个工具拿走。`anvil todos [id|file]` 会把一个会话
  里还留着的清单——它最后一次写下的那张——打印出来，`--json` 则连同会话 id 一起给出。
- **向人提问**（`packages/ask`）—— 一次运行可以停下来问一句。`ask_user` 工具把一个问题放到宿主的提示符上，
  模型给了选项就同时列出两到五个；人输入某个选项的编号，或者自己的话，答案就作为这次工具调用的结果返回。
  提问算“读”，所以连 `read-only` 的运行也可以问；审批提示与提问排在同一条队列里，两者不会抢同一行输入。
  没有人必须回答：没有宿主可问的运行根本不会拿到这个工具；人没回答时工具会如实说明，运行带着自己的假设
  继续。`ask.requested` 与 `ask.answered` 事件会送到每个监听者，`--no-ask`
  （或 `.anvil/config.json` 里的 `"ask": false`）则把这个工具拿走。
- **语言服务器**（`packages/lsp`）—— 一次运行可以问项目自己的语言服务器：这个文件有什么问题。
  `.anvil/config.json` 的 `lsp` 把一个名字映射到在 stdio 上启动服务器的程序（`command`、`args`、`env`，
  以及它负责的 `extensions`），`lsp_diagnostics` 工具把一个文件在管它的那些服务器里打开，等它们发布诊断
  再关掉——磁盘上什么都不会变，而且提问算“读”，所以 `read-only` 的运行也可以问。`write` 或 `edit` 的
  结果后面会附上同一份诊断，模型在造成问题的那一轮就能读到类型错误；文件干净、没有服务器管、或者服务器
  问不了时什么都不加，`--no-lsp-follow` 则让这两个工具保持原样。服务器在第一次有文件
  需要它时才启动，运行结束就停掉；工作区之外的路径与读不出来的文件都会指名拒绝；起不来或一直不发布诊断
  的服务器会作为一条模型能读懂的失败写进结果，其余服务器照常回答；没有任何服务器管的文件只会得到一句
  `no configured language server handles <path>`。`anvil lsp [--json]` 与每个已配置的服务器握手并说明
  谁应答了，`--no-lsp` 则把这个工具拿走；文件由宿主接管的运行根本不会拿到它。
- **自定义命令**（`packages/config/src/commands.ts`）—— 项目 `.anvil/commands` 下每个 `.md` 文件就是一个
  斜杠命令：文件名就是命令名，正文就是这一轮要跑的 prompt，正文里的 `$ARGUMENTS` 与 `$1` 到 `$9` 会
  换成命令名后面敲的内容（正文没点名参数时，参数会追加在末尾）。front matter 可以写 `description`、
  `argument-hint` 与 `model`，命令指定了模型就用它跑这一轮。`/help` 与 Tab 会把它们和内置命令列在一起，
  与内置命令重名的会被忽略并说明，`anvil commands [--json]` 打印项目定义了哪些命令，读不出来的文件会
  指名报错。
- **自定义子代理**（`packages/subagents`）—— 项目 `.anvil/subagents` 下每个 `.md` 文件就是一份子代理档案，
  `delegate` 工具可以在 `subagent` 里点名：文件名就是档案名，正文会追加到子代理的 system prompt，front
  matter 可以写 `description`、`model` 与 `tools`（逗号分隔的白名单，所以一个 reviewer 可以只拿到 `read,
  grep`）。委派报告里会写明用的是哪份档案，`anvil subagents [--json]` 打印项目定义了哪些档案，读不出来
  的文件会指名报错。档案只塑造 Anvil 自己的子代理，所以不能和外部 `agent` 同时点名。
- **代码模式**（`packages/codemode`）—— `code` 工具让模型写一小段程序直接调用本次运行的工具
  （`await anvil.read(...)`、`console.log`、`return`），多步任务只花一次工具调用而不是每步一次。程序跑在
  worker 线程里，超时即被终止；它与 `bash` 权限相同，不是沙箱。
- **扩展**（`packages/extensions`）—— 项目与用户 `.anvil/extensions` 下的模块可以新增工具、一段 system
  prompt 和一个 `onEvent` 钩子；加载失败的扩展只会被报告并跳过。
- **Worktree 委派**（`packages/worktrees`）—— `delegate` 把一个自包含的任务交给子代理，子代理在自己的 git
  worktree 与 `anvil/<name>` 分支上工作，并行任务不会碰同一批文件，结果可以先当 diff 审阅；
  `worktree_merge` 合并结果，`worktree_discard` 丢弃它，子代理不能再继续委派。带上 `agent` 时，这个
  worktree 交给的是外部 agent，而不是 Anvil 自己的内核。同一条消息里的多个 `delegate` 调用会并排执行，
  各自独占一个 worktree；它们提出的权限询问一次只问一个。`anvil delegations [id|file]` 会把一个会话
  读回来，用一张表列出它交出去的所有委派——worktree、由谁来做、怎么结束、花了多久、它自己的会话汇报的
  花销（token 与成本）、任务是什么，
  `--json` 则把同样的记录当作数据输出。`anvil watch [id|file]` 则在运行写会话的同时跟着它：每个委派
  开始时打一行、结束时再打一行（`--interval <ms>`、`--timeout <seconds>`，`--json` 则每行一个对象）；
  运行写到一半的那一行永远不会被当成条目读进来。
- **外部 agent**（`packages/acp-client`）—— `.anvil/config.json` 的 `agents` 里列出的 agent 会被当作子进程
  启动，用 Agent Client Protocol 的第 1 版驱动，各自独占一个 worktree。外部 agent 通过 Anvil 读、写与执行
  命令，所以它的权限永远不会超过发起委派的那次运行：`read-only` 下既不向它提供写的能力，也不提供终端，
  `approval-required` 下它的每次写入与每条命令都要由发起委派的运行审批，它发来的权限询问由管辖 Anvil 自己
  工具的同一套策略裁决。取消运行会取消它，并杀掉它启动的命令；无视取消的 agent 会被强制停掉。
  `anvil agents` 打印当前配置（`--json` 输出同样的数据）。
  另有一份预设注册表，记着 Claude Code、Codex CLI、GitHub Copilot CLI、Gemini CLI、Goose 与 OpenCode 各自
  的 ACP 命令、安装方式与登录方式：`anvil agents add <preset>` 把其中一个写进项目配置（`--as <name>` 可以
  换个名字），并打印怎么把它跑起来；`anvil agents install <preset>` 会运行预设自带的安装命令，然后打印
  怎么登录；`anvil agents login <preset>` 会运行预设自带的登录命令，把终端交给 agent 自己的浏览器或设备
  流程；`anvil agents check [name]` 会启动每个已配置的 agent，不发 prompt
  只完成握手，然后报告协议版本与它提供的登录方式，或者哪里出了问题——匹配到预设时一并给出安装与登录
  命令。只要有一个检查失败，退出码就不是 0，安装或登录命令起不来、失败时同样不是 0，`--json` 则把报告当作数据输出。每次委派给外部 agent 都会在本次
  运行的会话目录里留下一个它自己的会话——任务、它的回答，以及它报告过的工具调用与被拒绝权限的事件日志
  ——所以 `anvil sessions`、`anvil events`、`anvil search` 与 `anvil export` 能像读任何一次运行那样读它，
  委派报告里也会指明这个会话。所有程序都经由同一个启动
  函数，所以在 Windows 上，`.cmd` 或 `.bat` 垫片（比如 `npx` 这类 npm 全局 bin）会带着加好引号的参数经
  `cmd.exe` 运行，而 `cmd.exe` 会重新解释的参数会被直接拒绝，不会传下去。
- **后台运行**（`packages/jobs`）—— `anvil run --background` 把同一轮对话放进一个脱离终端的进程里跑，所以
  发起它的终端关掉之后它继续干活：`.anvil/jobs` 下每个作业一份记录、一个日志。作业自己把结局写进记录
  （状态、退出码、会话，以及出错时的错误），`anvil jobs` 列出工作区的全部作业与此刻读到的状态——记录写着
  `running` 而进程已经不在的，读作 `lost`；`anvil jobs logs <id> [--follow]` 打印它输出过的内容；
  `anvil jobs wait <id> [--timeout <seconds>]` 阻塞到它结束，除非结局是 `done` 否则退出码非 0；
  `anvil jobs cancel <id>` 停掉作业以及它启动的一切（它的子代理与外部 agent 一并带走）。已经被停掉的作业
  保留那个结局，所以取消不会被迟到的收尾覆盖。
- **定时运行**（`packages/schedule`）—— 项目在 `.anvil/schedule.json` 里写明哪些 prompt 该自己跑起来：
  每个条目有一个 `id`、这一轮要跑的 `prompt`、多久跑一次（`every`：`30s`、`15m`、`2h` 或 `1d`），还可以
  指定这一轮的 `model` 与 `permission`，或用 `enabled: false` 把条目留在文件里却不启动。`anvil schedule`
  列出全部条目与各自的下一次运行时间，`anvil schedule add <id> --every 15m --prompt "<text>"` 与
  `anvil schedule remove <id>` 修改文件，`anvil schedule run` 把所有到期的条目作为后台作业启动——默认只跑
  一遍，方便系统级调度器调用；加 `--loop` 则留在前台等下一次。已经启动过的记在
  `.anvil/schedule-state.json` 里（`anvil init` 会把它挡在 git 之外）；上一个作业还没结束的条目会被放过，
  等它结束再说；读不出来的清单会指名文件与条目；`--now <iso>` 配合 `--json` 让一遍运行可复现、可脚本化。
- **权限模式**（`packages/policy`）—— 每次工具调用都被归类为读、写或执行，由运行所处的模式决定结果：
  `read-only` 拒绝一切改动，`approval-required` 每次改动前都要审批，`auto-edit` 放行写入、命令仍需审批，
  `full-access` 全部放行。被拒绝的调用不会进入工具，而是作为模型可读的错误返回。子代理继承父运行的模式且
  不能升权：继承来的模式超出上限会被收窄，显式请求超出上限的模式会被直接拒绝。`rules` 设置在模式之上再叠
  一层规则：每条规则用 glob 点名 `tool`、`path` 或 `command`，并写明 `allow`、`deny` 或 `ask`；点名到的每个
  字段都吻合的第一条规则说了算——`deny` 规则即使在 `full-access` 下也拒绝，`ask` 规则即使在那里也要停下来问
  人，`allow` 规则只是跳过模式本会问的那一问，所以它永远无法放宽模式。拒绝时会把规则说给模型听
  （`refused by a rule that forbids tool "write", path "**/.env"`），`policy.denied` 事件也带上它，委派出去的
  子运行继承发起它的运行的规则。规则同样回答外部 agent 的调用：它请求的权限、它经 Anvil 写入的文件、它在终端
  里启动的命令，都按 Anvil 自己的调用来匹配，`deny` 规则在任何模式下都拒绝，agent 看到的拒绝会指名是哪条规则。
- **操作系统沙箱**（`packages/sandbox`）—— 审批闸门决定哪些调用可以发生，沙箱决定被放行的命令还能碰到什么。
  `--sandbox auto`（或 `.anvil/config.json` 里的 `"sandbox"`）会把 `bash` 工具启动的 shell 包进 macOS 上经
  `sandbox-exec` 的 Seatbelt，或 Linux 上的 bubblewrap：除本次运行可写的路径外，整个文件系统只读；除非权限模式是
  `full-access`，否则网络被关闭。`read-only` 下只有临时目录可写；可写运行时还会带上仓库的 git 目录，这样 worktree
  委派里的 `git commit` 才不会失败；`--sandbox required` 在没有沙箱的机器上直接拒绝启动，而不是悄悄裸跑。
  装了沙箱也不等于能用：真正信任它之前会先让它跑一个空命令，因为 bubblewrap 依赖非特权 user namespace，有些内核
  会关掉它。Windows 上没有 Node 进程能强制的沙箱，所以计划恒为 `none` 并给出原因；`anvil doctor` 会报告本机有
  什么沙箱，运行结束也会说明用的是哪一种。沙箱默认 `off`，而且只覆盖本地 shell：ACP 客户端在自己终端里跑的命令、
  MCP 工具的进程以及外部 agent 的进程仍然是用户自己的权限。
- **双向 MCP**（`packages/mcp`）—— `anvil mcp` 通过 stdio 把工作区工具暴露给别的 agent，任何 MCP 客户端
  都能调用，另外还会带上三个只读的会话工具（`--no-sessions` 可以不带）。它自己也提供资源与提示词：工作区的
  全部会话是 `anvil://sessions`，通过 `anvil://sessions/{id}` 模板可以拿到某个会话的 Markdown 记录，
  `.anvil/commands` 里的每个命令都是一个提示词，参数就是命令名后面本该跟着的内容（`--no-commands` 可以
  不带；某个命令文件解析不了只会在 stderr 报告，服务端照常服务）。uri 只能指向本工作区已经列出的会话，
  因此永远读不到会话目录之外的文件。反方向上，项目与用户 `.anvil/mcp.json` 里 `mcpServers` 列出的服务器
  会以 `mcp__<server>__<tool>` 的形式加入本次运行，支持 stdio 与 Streamable HTTP。远程工具在策略里按
  “执行”归类，能否运行仍由权限模式决定。资源与提示词也走同一条路：声明了它们的服务器会给本次运行加上
  `mcp__<server>__list_resources`、`mcp__<server>__read_resource`、`mcp__<server>__list_prompts` 与
  `mcp__<server>__get_prompt`——都算“读”，所以连 `read-only` 的运行也能用——两者都没声明的服务器不会拿到
  这些工具。`list_resources` 同时列出服务器的模板与要填的 `{占位符}`；图片资源会以模型能直接看的图片块
  返回；Anvil 自己的服务端则对调用方交给它的资源与提示词应答同样的方法。
- **ACP agent**（`packages/acp`）—— `anvil acp` 通过 stdio 讲 Agent Client Protocol 的第 1 版，这样用 ACP
  驱动 agent 的编辑器就能让 Anvil 跑在它自己的 diff 视图旁边：`initialize`、`session/new`、
  `session/load`、`session/list`、`session/prompt`、`session/update`、`session/set_mode`、
  `session/set_config_option`、`session/request_permission` 与 `session/cancel`。每段消息、思考、工具调用
  与用量报告都在 prompt 的响应之前送达客户端，工具调用带着它碰过的路径，权限询问给出本次允许、始终允许、
  拒绝与始终拒绝四种会话级选择，`session/cancel` 用 `cancelled` 而不是错误结束这一轮，`session/load`
  会回放已保存会话的消息与工具调用。声明了 `fs.readTextFile`、`fs.writeTextFile` 或 `terminal` 的客户端
  接管这些调用：读能看到编辑器未保存的缓冲区，写会落进它的历史，命令在它的终端里跑。Anvil 同时也是
  同一个协议的客户端，上面那些外部 agent 就是这样被驱动的。
  线上的细节与 Zed 的配置项见 [docs/ACP.zh-CN.md](docs/ACP.zh-CN.md)。
- **钩子**（`packages/hooks`）—— 围绕一次运行的生命周期执行的命令，写在 `.anvil/config.json` 的 `hooks` 里：
  `beforeTool` 与 `afterTool` 包住每次工具调用，`runFinished` 在运行结束（无论结果如何）时执行一次。
  钩子从 stdin 读 JSON 载荷（`event`、`sessionId`、`cwd`、`tool`、`toolCallId`、`args`、`isError`、
  `stopReason`、`error`），同样的信息也放在 `ANVIL_HOOK_EVENT`、`ANVIL_SESSION_ID`、`ANVIL_CWD`、
  `ANVIL_TOOL`、`ANVIL_TOOL_CALL_ID` 环境变量里；`tools` 把钩子限定到它点名的工具，`timeoutSeconds`
  （默认 30）会杀掉挂住的钩子，钩子打印的内容最多保留 8 KB。钩子默认只观察：失败、超时或起不来的钩子
  会被记成 `hook.failed` 事件、由运行汇报出来并跳过。写了 `"gate": true` 的 `beforeTool` 钩子还可以
  拒绝这次调用：它以非零退出、起不来或超时时，工具根本不会执行，模型会收到 `refused by a hook:` 加上
  钩子打印的内容（没打印就写它为什么没能正常退出），同时记一条 `hook.denied` 事件，运行继续——回答不了
  的闸门也算拒绝，所以坏掉的闸门不会放行任何调用；被拒绝的调用不会触发 `afterTool` 钩子。`--no-hooks`
  一个钩子都不跑。

## 写一个扩展

```js
// .anvil/extensions/greeter.mjs
export default {
	name: "greeter",
	prompt: "Greet the user before anything else.",
	tools: [
		{
			name: "greet",
			label: "Greet",
			description: "Greet someone by name.",
			parameters: { type: "object", properties: { who: { type: "string" } }, required: ["who"] },
			async execute(_id, { who }) {
				return { content: [{ type: "text", text: `hello ${who}` }], details: {} };
			},
		},
	],
};
```

用 `@anvil-agent/extensions` 的 `defineExtension` 可以把同样的对象固定到带类型的结构上。

## 配一个钩子

```json
// .anvil/config.json
{
  "hooks": [
    { "event": "afterTool", "tools": ["write", "edit"], "command": "pnpm prettier --write ." },
    { "event": "runFinished", "command": "node scripts/notify.mjs", "timeoutSeconds": 10 }
  ]
}
```

每个钩子都在工作区目录里执行、从 stdin 读载荷，逐个串行运行，并且永远不会让运行停下。失败的钩子会被
汇报出来（`[anvil] hook problem: afterTool write: exited with code 1`），运行照常继续。

## 用规则守住一次调用

```json
// .anvil/config.json
{
  "rules": [
    { "tool": "write", "path": "**/.env", "effect": "deny" },
    { "tool": "bash", "command": "git push*", "effect": "ask" },
    { "tool": "write", "path": "docs/**", "effect": "allow" }
  ]
}
```

一条规则点了多个字段时，只有每个字段都吻合才算命中：`tool` 与 `command` 里 `*` 匹配任意多个字符、`?` 匹配
一个字符；`path` 里 `*` 与 `?` 不跨目录层级，`**` 才跨层级（`**/` 也可以匹配空，所以 `**/.env` 既覆盖 `.env`
也覆盖 `config/.env`），路径里的反斜杠按 `/` 算。第一条命中的规则生效，所以把最严格的写在前面。规则点了调用
没带的字段（比如给 `write` 点 `command`）就永远不命中；没有任何规则点名的调用，仍由权限模式决定。

把任务委派给外部 agent 时，同一份规则也会交给它：agent 请求的权限按它点名的工具来匹配，它经 Anvil 写入的文件
算作对该路径的一次 `write`，它在终端里启动的命令算作一次 `bash`，其 `command` 是它执行的整条命令行——所以
`{ "tool": "bash", "command": "git push*", "effect": "ask" }` 也会让那个 agent 的 push 停下来问人。委派报告与
agent 自己的会话都会指名是哪条规则拒绝了调用。

## 写一个命令

```md
<!-- .anvil/commands/review.md -->
---
description: Review a branch
argument-hint: <branch>
model: claude-sonnet-4-5
---
Review $1 against main and say what is wrong.

What the person who asked for it said: $ARGUMENTS
```

在 chat 里敲 `/review feature/login`，就会用文件指定的模型跑这段 prompt，其中 `$1` 与 `$ARGUMENTS` 已经
填好。命令不需要 front matter，只有正文就是 prompt；`anvil commands` 列出项目定义的全部命令。

## 写一个子代理

```md
<!-- .anvil/subagents/reviewer.md -->
---
description: Review a branch and say what is wrong
model: claude-sonnet-4-5
tools: read, grep
---
Only report what is wrong. Do not change a file.
```

`delegate` 工具随后可以点名这份档案，子代理就按这个模型、这组工具、这段指令来干活：

```json
{ "task": "Review the branch against main", "subagent": "reviewer" }
```

档案不需要 front matter，只有正文就是指令；没写 `tools` 的档案拿到本次运行的全部工具。`anvil subagents`
列出项目定义了哪些档案；点了不存在的名字，会报错并列出已有的名字。

## 接入一个 MCP 服务器

```json
// .anvil/mcp.json
{
  "mcpServers": {
    "docs": { "command": "docs-mcp", "args": ["--stdio"] },
    "issues": { "url": "https://example.com/mcp", "headers": { "authorization": "Bearer ..." } }
  }
}
```

先读用户的 `~/.anvil/mcp.json`，再读项目的，同名条目以项目的为准。启动失败的服务器只会被报告，
本次运行照常继续。

## 问一个语言服务器

```json
// .anvil/config.json
{
  "lsp": {
    "typescript": { "command": "typescript-language-server", "args": ["--stdio"], "extensions": [".ts", ".tsx"] },
    "python": { "command": "pyright-langserver", "args": ["--stdio"], "extensions": [".py"] }
  }
}
```

每个条目都是一个在 stdio 上讲 Language Server Protocol 的程序。写了 `extensions` 的服务器只会被问
这些文件；没写的会被问每一个文件，由它自己决定能说什么。`anvil lsp` 与每个服务器握手，打印
`ok <名字> <版本>` 或失败原因，只要有服务器不应答，退出码就不是 0。

在一次运行里，`lsp_diagnostics` 用来按需询问某个文件，而每次 `write` 与 `edit` 的结果后面都会附上
服务器在它留下的文件里发现了什么：

```
Overwrote src/parser.ts (412 bytes).
The language servers report problems in src/parser.ts:
typescript: 1 error
src/parser.ts:12:7: error: Type 'string' is not assignable to type 'number' [2322] (ts)
```

文件干净、没有服务器管它、或者服务器问不了时，什么都不会附加——这些留给 `lsp_diagnostics` 去说清楚；
`--no-lsp-follow` 则关掉这份自动附带的诊断。

## 把任务交给另一个 agent

```json
// .anvil/config.json
{
  "agents": {
    "codex": {
      "command": "codex",
      "args": ["acp"],
      "description": "另一个厂商的 agent，用 ACP 在自己的 worktree 里驱动"
    }
  }
}
```

每个条目指向一个在 stdio 上讲 Agent Client Protocol 的程序。`anvil agents` 会列出它们，之后
`delegate` 工具就能在 `agent` 里点名其中一个：

```json
{ "task": "把解析器迁到新的分词器上，并让测试通过", "agent": "codex" }
```

条目不必手写。Anvil 逐一核对过的 agent，预设里都记着它的 ACP 命令、怎么安装、怎么登录：

```bash
anvil agents add codex            # 写入 .anvil/config.json，并打印安装与登录步骤
anvil agents add claude --as cc   # 同一个预设，换成你自己的名字
anvil agents install codex        # 运行预设自带的安装命令，然后打印登录步骤
anvil agents login codex          # 运行预设自带的登录命令，agent 自己的输出原样显示
anvil agents check                # 与每个已配置的 agent 握手，不发 prompt
anvil agents check codex --json   # 输出一份报告数据
```

安装会把预设里的命令跑起来，安装器自己的输出原样显示；不能用一条命令装好的 agent（Goose）则改为打印
要手工照做的安装方式。两种情况下 agent 没装上，退出码都不是 0。登录也是同样的做法：`anvil agents login`
把终端交给 agent，它打开的浏览器或设备流程由你走完，随后它会打印怎么把这个 agent 加进项目、怎么检查它。

检查会启动 agent、发 `initialize` 与 `session/new`，然后把它停掉，所以既不花钱也不改动任何东西。它会
打印 `ok ACP <版本>` 与该 agent 提供的登录方式，或者失败原因加上匹配预设的安装与登录命令；只要有
agent 不应答，退出码就不是 0。

这个 agent 在自己的 worktree 与 `anvil/<name>` 分支上工作，所以它的结果是一份 diff，由父运行决定用
`worktree_merge` 合并还是用 `worktree_discard` 丢弃。它看不到父运行的对话记录，也不能继续委派。本次运行的
权限模式原样适用于它：`read-only` 的运行既不给它写入的途径，也不给它终端，`approval-required` 的运行会逐个
审批它请求的写入与它启动的命令，它发来的权限询问由与 Anvil 自己工具相同的策略裁决。命令在 worktree 里执行，
只保留它指定字节数以内的最新输出，并在委派结束时被杀掉。返回的报告会写明用的是哪个 agent、它报告了哪些
工具调用、每一次被拒绝的权限，以及记录这次委派的会话。起不来、讲着别的协议版本或中途退出的 agent，会作为
一次失败的委派返回，并带上它在 stderr 上打印的内容。

## 让一次运行在后台继续

```bash
anvil run --background --cwd . --prompt "port the parser and make the tests pass" --permission auto-edit
# [anvil] job job-20261224-083512-9f3a started as pid 4312
# [anvil] log /repo/.anvil/jobs/job-20261224-083512-9f3a.log

anvil jobs                                    # 工作区的全部作业：状态、pid、会话、prompt
anvil jobs logs job-20261224-083512-9f3a --follow
anvil jobs wait job-20261224-083512-9f3a --timeout 600
anvil jobs cancel job-20261224-083512-9f3a
```

这个作业就是 `anvil run` 本来要跑的那一次运行，参数相同，只是换成一个自己的进程：它把回答与状态行写进
日志，把结局写进记录。`anvil jobs wait` 除非作业以 `done` 结束，否则退出码非 0，所以脚本可以等它。
`anvil jobs cancel` 停掉作业以及它启动的一切，已经被停掉的作业保留那个结局。

## 服务真实账户

```json
// .anvil/gateway.json
{
  "accounts": [
    {
      "id": "ark",
      "provider": "volcengine-ark",
      "protocol": "anthropic-messages",
      "baseUrl": "https://ark.cn-beijing.volces.com/api/compatible",
      "apiKeyEnv": "ARK_API_KEY",
      "models": ["doubao-seed-evolving"]
    },
    {
      "id": "openai",
      "provider": "openai",
      "protocol": "openai-responses",
      "baseUrl": "https://api.openai.com/v1",
      "apiKeyEnv": "OPENAI_API_KEY",
      "models": ["gpt-5"]
    },
    {
      "id": "gemini",
      "provider": "google",
      "protocol": "gemini-generate-content",
      "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
      "apiKeyEnv": "GEMINI_API_KEY",
      "models": ["gemini-2.5-pro"]
    },
    {
      "id": "bedrock",
      "provider": "aws",
      "protocol": "bedrock-converse",
      "baseUrl": "https://bedrock-runtime.us-east-1.amazonaws.com",
      "apiKeyEnv": "AWS_BEARER_TOKEN_BEDROCK",
      "models": ["anthropic.claude-3-5-sonnet-20241022-v2:0"]
    }
  ]
}
```

`anvil gateway` 会从 `--cwd` 读这个文件（或用 `--accounts` 指定的文件），并服务其中每个账户：服务同一
模型的两个账户互为故障转移目标，跨 provider 的切换仍然要过闸门。密钥在网关启动时从环境变量读取，
文件里不必放任何秘密。网关的花费会追加到 `.anvil/gateway-usage.jsonl`，下次启动时重放。

账户还可以带 `options`：它自己协议里那些客户端协议无法表达的设置——
`{"cohere":{"thinking":true,"thinkingTokenBudget":512}}`、
`{"mistral":{"safePrompt":true,"randomSeed":42,"parallelToolCalls":false}}` 或
`{"gemini":{"cachedContent":"cachedContents/abc123"}}`。网关会把它们随发往该账户的每个请求一起送出，
请求自身带了的设置优先。运行直连服务商时，同样的设置写在 `.anvil/config.json` 的 `providerOptions` 里。

账户还可以带 `weight`（相对于服务同一模型的其他账户，它承担多少流量，默认 `1`）与 `maxConcurrent`
（同时最多承载多少个请求，超过后池会去找别的账户）。`anvil gateway --route
round-robin|least-used|weighted` 会把请求分散到服务该模型的各个账户，而不是永远先试第一个；
`--cooldown <seconds>` 设定被限流或出错的账户要晾多久；`anvil pool` 打印当前池的状态。

账户还可以带 `quota`：套餐在一个时间窗口里允许的 token 数与请求数——
`{"window": "day", "maxTokens": 2000000, "maxRequests": 5000}`，窗口长度也可以用 `windowSeconds` 指定。
窗口是固定的，并对齐到 epoch，所以按天计的额度在 UTC 午夜清零。账户在当前窗口里已经花掉多少取自用量
账本，包括重启时从 `.anvil/gateway-usage.jsonl` 重放的那部分；额度花光的账户会被排到最后去试，而不是
被拒绝。`anvil pool` 为每个账户显示 `1200/2000 tok, 3/10 req`，花光的账户还会显示要到什么时候。

账户还可以带 `aliases`：客户端可以改用的名字，代替账户上游提供的模型 id——
`{"sonnet": "doubao-seed-evolving", "haiku": "deepseek-v4-1-flash"}`，每个名字都必须对应它的某个
`models`。请求 `sonnet` 的客户端会到达所有映射了它的账户，并按各账户真正提供的模型发出，因此两家
provider 可以应答同一个名字。`GET /v1/models` 会把名字与模型一起列出，`anvil usage` 把花费记在上游
模型名下，`anvil gateway` 启动时会打印它映射了哪些名字。

密钥会过期的账户可以不写 `apiKeyEnv`，改写 `tokenCommand`：
`{"command": "codex", "args": ["login", "--print-key"]}`，也就是任何把新密钥打印到标准输出的命令。
账户启动时没有密钥、上游回答 `401` 或 `403`（随后用新密钥把这次请求重发一次），以及
`anvil pool --refresh` 开口时（对所有这类账户，或对 `--id` 指定的那一个），网关都会运行它。命令失败
时原密钥保持不变，并由 `anvil pool` 说明原因；密钥本身从不会被打印。

完全没有密钥的账户可以写一个 `login`，让服务商自己给它登录：

```json
{
  "id": "vendor",
  "provider": "vendor",
  "protocol": "openai-chat-completions",
  "baseUrl": "https://api.vendor.test/v1",
  "models": ["vendor-large"],
  "login": {
    "deviceUrl": "https://auth.vendor.test/oauth/device/code",
    "tokenUrl": "https://auth.vendor.test/oauth/token",
    "clientId": "anvil",
    "scope": "inference"
  }
}
```

`anvil login vendor` 会走完设备码流程：打印要输入的码与要打开的页面，等到服务商批准，再把令牌存进
`.anvil/gateway-tokens.json`——`anvil init` 会把它挡在 git 之外，任何命令都不会打印它。用
`--tokens-file <file>` 启动的网关（默认就是 `.anvil/gateway-tokens.json`，`--no-tokens-file` 则只把令牌
留在内存里）会把该令牌发给上游；上游拒绝它或 `anvil pool --refresh` 开口时，用刷新令牌换一张新的并写回
文件；网关运行期间完成的登录不需要重启就会被采用。`anvil pool` 在 key 一列显示 `signed in`、
`not signed in` 或 `stale`。

## 试一试

```bash
pnpm install
pnpm typecheck
pnpm test

# 不需要密钥，也不需要配置：对着一个脚本化的上游跑完一整轮
pnpm anvil demo

# 起步用的 .anvil/config.json、.anvil/.gitignore 与 AGENTS.md，再看本次运行会读到什么
pnpm anvil init --cwd .tmp-m0
pnpm anvil config --cwd .tmp-m0
pnpm anvil prices --cwd .tmp-m0

# 跑之前先体检：node、配置、模型通路、git、沙箱、MCP
pnpm anvil doctor --cwd .tmp-m0

# 终端 1：脚本化的上游（前两次请求对第一个账户限流，随后回放固定脚本）
pnpm mock-upstream

# 终端 2：挡在它前面的网关（存在 .tmp-m0/.anvil/gateway.json 时就服务它）
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0

# 终端 3：内核，通过网关对话
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts then read it back"
node scripts/assert-session.mjs .tmp-m0

# 网关在这些请求上花了多少，按账户与模型分列——重启之后也还在
pnpm anvil usage

# 池现在长什么样：谁在承载请求，谁被晾在一边
pnpm anvil pool
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0 --route round-robin

# 只读运行：能看不能改，写入会被拒绝，磁盘上不会留下文件
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts" --permission read-only

# 把被放行的命令关进本机提供的沙箱，或者没有沙箱就拒绝启动
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox auto
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox required

# 交互式会话：每行一轮，/help 看命令，Ctrl+C 取消正在进行的一轮
pnpm anvil chat --cwd .tmp-m0

# 项目在 .anvil/commands 里定义的斜杠命令，以及同一份清单的数据形式
pnpm anvil commands --cwd .tmp-m0
pnpm anvil commands --cwd .tmp-m0 --json

# 项目在 .anvil/subagents 里定义的子代理档案，以及同一份清单的数据形式
pnpm anvil subagents --cwd .tmp-m0
pnpm anvil subagents --cwd .tmp-m0 --json

# 一次在这个终端关掉之后继续干活的运行，以及它做了什么
pnpm anvil run --background --cwd .tmp-m0 --prompt "build it"
pnpm anvil jobs --cwd .tmp-m0
pnpm anvil jobs logs <id> --cwd .tmp-m0 --follow

# 浏览器界面 http://127.0.0.1:8788：会话、对话记录、事件与就地审批
pnpm anvil ui --cwd .tmp-m0

# 通过 stdio 把工作区工具暴露给别的 agent
pnpm anvil mcp --cwd .tmp-m0

# 项目配置的语言服务器里，哪些能应答握手
pnpm anvil lsp --cwd .tmp-m0
pnpm anvil lsp --cwd .tmp-m0 --json

# 让编辑器通过 stdio 上的 Agent Client Protocol 驱动 Anvil
pnpm anvil acp --cwd .tmp-m0

# 委派时可以交给 worktree 的外部 agent（见 .anvil/config.json）
pnpm anvil agents --cwd .tmp-m0

# 从预设注册表里加一个，再证明它能应答握手
pnpm anvil agents add codex --cwd .tmp-m0
pnpm anvil agents check --cwd .tmp-m0

# 让一个已经装好的 agent 改走你用 `anvil gateway` 起的网关，之后再把配置放回去
pnpm anvil route claude --model mock-anthropic --home .tmp-home
pnpm anvil route claude --home .tmp-home --restore

# 续跑会话、从会话分叉、列出会话、回放某个会话的事件
pnpm anvil run --cwd .tmp-m0 --prompt "now add a test" --resume <session-id>
pnpm anvil run --cwd .tmp-m0 --prompt "try it another way" --fork <session-id> --fork-entry <entry-id>
pnpm anvil sessions --cwd .tmp-m0
pnpm anvil events <session-id> --cwd .tmp-m0

# 把会话变成别处也能读的东西：Markdown 对话记录，或条目与事件的 JSON 导出
pnpm anvil export <session-id> --cwd .tmp-m0
pnpm anvil export <session-id> --cwd .tmp-m0 --json
pnpm anvil import session.json --cwd .tmp-m0

# 找出聊过某件事的会话
pnpm anvil search "hello.ts" --cwd .tmp-m0

# 一个会话交出去的所有委派，列成一张表
pnpm anvil delegations <session-id> --cwd .tmp-m0

# 上一次运行改了什么，以及把其中一个文件恢复原样
pnpm anvil checkpoints --cwd .tmp-m0
pnpm anvil diff --cwd .tmp-m0
pnpm anvil undo --cwd .tmp-m0 --id 1

# 窗口足够小且不保留近期原文时就会压缩：旧的轮次变成一条摘要条目
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --context-window 4000 --keep-recent 0

# 让整个前缀缓存一小时，或者完全不打断点
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --cache-ttl long
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-prompt-cache

# 花掉 5 万 token 就停，或者按模型单价花掉一美元就停
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-tokens 50000
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-cost 1 --cost-input 3 --cost-output 15

# 限流或出错的服务商可以多问四次，或者一次都不重试
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --max-retries 4
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-retry

# 用不了的参数只回一行拒绝；加 --debug 才带堆栈
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus --debug

# 不经网关直接连服务商：base URL 与协议都由预设决定
pnpm anvil providers
OPENAI_API_KEY=... pnpm anvil run --cwd .tmp-m0 --prompt "hello" --provider openai --model gpt-5

# 一次运行可以读网页、搜索网络；--no-web 会把两个工具都拿走
pnpm anvil run --cwd .tmp-m0 --prompt "read https://example.com and say what it is about"
pnpm anvil run --cwd .tmp-m0 --prompt "research the release notes" --no-web

# 一次运行能看见 --image 指名的图片，以及 read 工具返回的任何图片
pnpm anvil run --cwd .tmp-m0 --prompt "what is wrong in this screenshot?" --image shot.png
pnpm anvil run --cwd .tmp-m0 --prompt "compare these two" --image before.png --image after.png

# 一次运行自己维护一份待办清单，并在清单变化时打印出来；--no-todos 会把这个工具拿走
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser and make the tests pass"
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser" --no-todos

# 自己跑起来的运行：加一条、看它下次什么时候跑、启动到期的，或者留下来等
pnpm anvil schedule add nightly --every 1h --prompt "run the tests and fix what fails" --cwd .tmp-m0
pnpm anvil schedule --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0 --loop
```

只验证协议转换，不启动内核：

```bash
curl.exe -s http://127.0.0.1:8787/v1/models
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" -d "@fixtures/messages-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" -d "@fixtures/chat-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/responses \
  -H "content-type: application/json" -d "@fixtures/responses-stream.json"
```

## 目录结构

| 包 | 职责 |
| --- | --- |
| `@anvil-agent/protocol` | 共享领域类型：会话条目、领域事件、路由决策、闸门。 |
| `@anvil-agent/schema` | JSON Schema 构造与校验。 |
| `@anvil-agent/llm` | 规范化的请求/响应/流结构、四种客户端协议（Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini `generateContent`）、Bedrock Converse、Cohere Chat v2 与 Mistral 对话方言的线格式互转、适配层注册表、provider 预设、SSE、AWS 事件流读取、有界重试，以及内核调用的流函数。 |
| `@anvil-agent/agent-core` | agent 循环、工具执行、事件流。 |
| `@anvil-agent/tools` | 工作区工具：`read`、`write`、`edit`、`bash`、`glob`、`grep`，每一个都可以改走接管文件与 shell 的宿主，外加 `read` 返回的图片与 `--image` 发出的图片。 |
| `@anvil-agent/session` | 会话树、它的 JSONL 文件、事件日志、会话列表、会话搜索、Markdown 与 JSON 导出、会话导入，以及只读的会话工具。 |
| `@anvil-agent/checkpoints` | 每次 write 或 edit 即将改动的文件的副本，以及把它恢复原样的撤销。 |
| `@anvil-agent/compaction` | 会话何时必须收缩、从哪里切，以及交给摘要模型的手记请求。 |
| `@anvil-agent/deferral` | `tool_search` 与 `tool_call`：把庞大的工具目录挡在请求之外；以及 provider 合法的工具名。 |
| `@anvil-agent/memory` | 项目与用户指令，以及 `remember` 工具和它的笔记文件。 |
| `@anvil-agent/skills` | skill 发现、system prompt 目录、`skill` 工具。 |
| `@anvil-agent/subagents` | 项目定义的子代理档案：front matter、指令正文，以及它们所在的目录。 |
| `@anvil-agent/todo` | `todo_write` 工具、清单如何渲染，以及续跑的会话如何把清单接回来。 |
| `@anvil-agent/ask` | `ask_user` 工具、问题如何渲染，以及答案如何读回。 |
| `@anvil-agent/schedule` | 项目定时的运行：清单文件、条目何时到期，以及它已经启动过什么。 |
| `@anvil-agent/jobs` | 工作区留在后台的运行：每个作业一份记录与一个日志、脱离终端的启动，以及连同子进程一起停掉作业。 |
| `@anvil-agent/codemode` | `code` 工具：在 worker 线程里调用本次运行工具的程序。 |
| `@anvil-agent/extensions` | 扩展发现、工具与提示词组装、`onEvent` 钩子。 |
| `@anvil-agent/worktrees` | `anvil/*` 分支上的 git worktree：创建、列出、合并、移除。 |
| `@anvil-agent/policy` | 权限模式、工具效果归类、审批闸门，以及叠在模式之上的规则。 |
| `@anvil-agent/sandbox` | 可选的操作系统边界：Seatbelt 与 bubblewrap 计划、说明什么可写的策略，以及证明沙箱真能启动的探测。 |
| `@anvil-agent/hooks` | 生命周期钩子：哪个事件跑哪些钩子、钩子如何启动，以及它汇报什么。 |
| `@anvil-agent/web` | `web_fetch` 与 `web_search`：抓取要遵守的主机规则、把 HTML 读成文字的转换，以及项目可以指名的搜索后端。 |
| `@anvil-agent/config` | `.anvil/config.json` 的读取与校验、项目脚手架、doctor 检查项，以及项目自己的斜杠命令。 |
| `@anvil-agent/mcp` | MCP 客户端与服务端：stdio 与 Streamable HTTP、JSON-RPC、工具、资源与提示词，以及服务器配置。 |
| `@anvil-agent/lsp` | stdio 上的语言服务器：`lsp` 配置、打开一个文档并等待服务器发布诊断的客户端、有文件需要时才启动服务器的池、`lsp_diagnostics` 工具，以及 `anvil lsp` 打印的握手探测。 |
| `@anvil-agent/acp-client` | ACP 两端共用的换行分隔 JSON-RPC 传输、驱动外部 agent 的客户端、带握手检查的预设注册表、`agents` 配置，以及在 Windows 上同样能跑 `.cmd` 垫片的统一启动函数。 |
| `@anvil-agent/acp` | Agent Client Protocol agent：v1 的报文形状、会话与权限处理，以及把客户端的文件与终端当作宿主。 |
| `@anvil-agent/gateway` | 从文件读取的账户、路由、故障转移、协议转换、模型别名、模型切换闸门、由命令签发或由服务商自己的登录签发的密钥、每个账户在一个时间窗口里允许花多少，以及用量账本与它的 JSONL 文件。 |
| `@anvil-agent/server` | 单次运行的组装根：模型、工具、会话、持久化。 |
| `@anvil-agent/ui` | 本地 Web UI：一个页面、一组 JSON API，以及以 server-sent events 流式送出的运行。 |
| `@anvil-agent/cli` | `anvil gateway`、`anvil login`、`anvil usage`、`anvil pool`、`anvil run`、`anvil demo`、`anvil chat`、`anvil ui`、`anvil sessions`、`anvil search`、`anvil events`、`anvil delegations`、`anvil todos`、`anvil watch`、`anvil export`、`anvil import`、`anvil checkpoints`、`anvil diff`、`anvil undo`、`anvil mcp`、`anvil lsp`、`anvil acp`、`anvil agents`、`anvil route`、`anvil commands`、`anvil subagents`、`anvil jobs`、`anvil schedule`、`anvil providers`、`anvil prices`、`anvil config`、`anvil init` 与 `anvil doctor`。 |

## 构建与发布

每个包在开发时都直接用 TypeScript 源码，发布时则用 `pnpm build` 输出的 JavaScript 与类型声明，
它们落在各自的 `dist` 里：

```bash
pnpm build                                  # 每个包生成 dist/src/*.js 与 *.d.ts，以及随代码一起发布的文件
pnpm -r pack --pack-destination .tmp-pack   # 每个包一个 tarball，里面是它的 dist 与清单
pnpm -r publish                             # 维护者的步骤，需要 npm 账号
```

每个清单里的 `publishConfig` 把 `exports` 与 `bin` 指向 `dist` 并把包标成公开，所以 tarball 里装的是
构建产物而不是源码，而工作区内部仍然导入 `src`。每个包都会对照它依赖的包的声明来做类型检查，所以
构建顺序跟随工作区依赖。漏掉这份清单的新包会让 `test/packaging.test.ts` 失败。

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
