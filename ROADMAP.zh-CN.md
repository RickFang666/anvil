# 路线图

[English](ROADMAP.md) | 简体中文

Anvil 接下来的走向，按计划顺序排列。“已交付”里的内容都在仓库里并有测试覆盖；其余是设计意图，
不附带任何日期承诺。

## 已交付

网关（四种客户端协议、从文件读取且密钥放在环境变量里的账户、故障转移、模型切换闸门、由
`anvil usage` 打印且重启后仍然保留的按账户用量账本）、内核与六个
工作区工具、可续跑可分叉可检索并带事件日志的
会话树、工作区检查点与撤销、自动压缩、延迟暴露工具、prompt 缓存断点（Anthropic、OpenAI，以及
`--cache-ttl long` 下的 Bedrock）、运行预算、客户端有界重试、
记忆、Skills、代码模式、扩展、生命周期钩子、worktree 委派、权限模式与权限规则、双向 MCP（工作区工具与三个只读
会话工具一起暴露给别的 agent）、带 `anvil init`、`anvil doctor` 与按模型的价格目录（`anvil prices`，
可用 `anvil prices --sync` 从公开价格源读进 `.anvil/prices.json`，`anvil usage` 也用它给网关账本定价）的
项目配置、provider 预设、交互式 `anvil chat`、本地 Web UI（`anvil ui`）、
`anvil export`（Markdown 对话记录，或条目与事件的 JSON 导出）与把这种 dump 读回来的 `anvil import`，以及
`anvil diff`（会话改动过的每个
路径，统一 diff 形式）。ACP agent（`anvil acp`，协议版本 1）让编辑器可以开会话、流式拿到每条消息与
工具调用、发起权限询问并回放已保存的会话；声明了 `fs.readTextFile`、`fs.writeTextFile` 或 `terminal`
的客户端还会用自己的缓冲区、自己的文件历史与自己的终端来支撑这次运行。上游账户现在也可以说 Gemini
`generateContent`、Bedrock Converse、Cohere Chat v2 或 Mistral 自己的对话方言，走网关或
`--provider gemini`、`--provider bedrock`、`--provider cohere`、`--provider mistral` 都能直连。
同一个协议也能反过来用：写在
`.anvil/config.json` 的 `agents` 里的 agent 会被当作子进程启动，由 `delegate` 通过 ACP 驱动，各自独占一个
worktree，读、写、执行命令都经由 Anvil，能做什么由本次运行的权限模式决定（`anvil agents` 会列出它们）；
同一条消息里要来的委派会并排执行，它们提出的权限询问一次只问一个，`anvil delegations [id|file]`
则把一个会话交出去的所有委派列成一张表，连同每个委派自己的会话汇报的 token 与成本，`anvil watch [id|file]` 则在运行写会话的同时跟着它：每个委派
开始时打一行、结束时再打一行。
另有一份预设注册表，记着 Claude Code、Codex CLI、GitHub Copilot CLI、Gemini CLI、Goose 与 OpenCode 的
ACP 命令、安装方式与登录方式，所以 `anvil agents add <preset>` 能把其中一个写进项目，
`anvil agents install <preset>` 会运行预设自带的安装命令，`anvil agents login <preset>` 会运行预设自带的登录命令、
把终端交给 agent 自己的流程，`anvil agents check [name]` 则不发 prompt、只握手，
证明它确实应答；每次委派给外部 agent 还会留下一个它
自己的会话，`anvil sessions`、`anvil events`、`anvil search` 与 `anvil export` 能像读任何一次运行那样读它。
可选的操作系统沙箱（`--sandbox off|auto|required`，或 `.anvil/config.json` 里的 `"sandbox"`）会把 `bash`
工具启动的 shell 包进 macOS 上的 Seatbelt 或 Linux 上的 bubblewrap：除本次运行可写的路径外文件系统只读，
除非权限模式是 `full-access` 否则关闭网络，真正信任它之前先探测一遍，并在机器没有沙箱时说明原因。
只有某一家协议才有的设置现在会随规范化请求一起传递：Cohere 的 `thinking`（可带 token 预算）与它回答里的
引用、Mistral 的 `safe_prompt`、`random_seed` 与 `parallel_tool_calls`，以及 Gemini 的显式
`cachedContent`。一次运行从 `.anvil/config.json` 的 `providerOptions` 或 `--thinking`、`--thinking-budget`、
`--safe-prompt`、`--random-seed`、`--parallel-tool-calls`、`--cached-content` 读取它们；客户端协议无法表达时
由网关账户带上同样的设置；没有这类设置的协议会直接丢弃。
服务同一模型的账户现在是一个池：`--route order|round-robin|least-used|weighted` 决定一次请求先试
哪个账户；账户可以在 `.anvil/gateway.json` 里带 `weight` 与 `maxConcurrent`；回答 `429` 或 `5xx` 的
账户会被晾 `--cooldown <seconds>`，或按它的 `retry-after` 要求的时间；`GET /pool` 与 `anvil pool`
显示谁在承载请求、谁被晾在一边。密钥会过期的账户不写密钥，改写一个 `tokenCommand`：账户启动时没有
密钥、上游回答 `401` 或 `403`（随后用新密钥把这次请求重发一次），以及
`anvil pool --refresh [--id <account>]` 开口时，网关都会运行它。
命令做不到所要求的事时，现在只在 stderr 上回一行拒绝（`[anvil] invalid --sandbox bogus`）并以 `1`
退出，不再打印堆栈；`--debug` 或 `ANVIL_DEBUG=1` 会把堆栈一起打出来。
完全没有密钥的账户可以改写一个 `login`：服务商在哪里发起设备码流程、在哪里用设备码换令牌、用哪个
客户端。`anvil login <account>` 打印要输入的码、等批准，再把令牌存进 `.anvil/gateway-tokens.json`；
网关启动时读这个文件，某个账户没有令牌时再读一次，上游拒绝或 `anvil pool --refresh` 开口时用刷新令牌
换一张新的并写回文件。
账户现在还可以声明套餐在一个时间窗口里允许花多少：一个 `quota`，带 `window`（`minute`、`hour`、`day` 或
`week`，也可以写 `windowSeconds`）以及 `maxTokens` 和/或 `maxRequests`。它在当前窗口里已经花掉多少取自
账本记下的用量记录，重启时由 `.anvil/gateway-usage.jsonl` 重建；额度花光的账户会被排到最后去试，流量
因此流向还有余量的账户，而所有账户都花光时请求照样发出。`GET /pool` 与 `anvil pool` 会显示每个账户
允许花多少、已经花了多少，以及花光的账户要到什么时候才恢复。
账户现在还可以带 `aliases`：客户端可以改用的名字，代替它上游提供的模型 id，每个名字对应其中一个
id。对一个名字的请求会到达所有映射了它的账户，并按该账户真正提供的模型发给上游，因此两家 provider
可以应答同一个名字；`GET /v1/models` 把名字与模型一起列出，用量账本把花费记在上游模型名下，跨
provider 的切换按目标账户提供的模型过闸门。
项目现在可以定义自己的斜杠命令：`.anvil/commands` 下每个 `.md` 文件就是一个，文件名是命令名，正文是
这一轮要跑的 prompt，正文里的 `$ARGUMENTS` 与 `$1` 到 `$9` 会换成命令名后面敲的内容。front matter 可以
写 `description`、`argument-hint` 与 `model`；`/help` 与 Tab 把它们和内置命令列在一起，与内置命令重名的
会被忽略并说明，`anvil commands [--json]` 打印项目定义了哪些命令。
项目现在可以定义自己的子代理：`.anvil/subagents` 下每个 `.md` 文件就是一份档案，`delegate` 工具可以在
`subagent` 里点名，文件名是档案名，正文会追加到子代理的 system prompt。front matter 可以写
`description`、`model` 与 `tools` 白名单，所以一个 reviewer 可以只拿到 `read, grep`；委派报告会写明用的是
哪份档案，`anvil subagents [--json]` 打印项目定义了哪些档案，点了不存在的名字会报错并列出已有的名字。
一次运行现在可以留在后台自己干活：`anvil run --background` 把同一轮对话放进一个脱离终端的进程，
`.anvil/jobs` 下给它一份记录与一个日志，作业自己把结局写进记录；`anvil jobs` 列出全部作业与此刻读到的
状态（记录写着 `running` 而进程已经不在的，读作 `lost`），`anvil jobs logs <id> [--follow]` 打印它输出过
的内容，`anvil jobs wait <id> [--timeout <seconds>]` 阻塞到它结束、除非结局是 `done` 否则退出码非 0，
`anvil jobs cancel <id>` 停掉作业以及它启动的一切。
一次运行现在可以读网页：`web_fetch` 把一个页面读成读者会看到的文字（或者它提供的 JSON），并且对
重定向的每一跳都重新检查（只允许 http 与 https、默认只允许公网主机、响应体有字节上限、整体有超时、
拒绝非文本的响应体）；`web_search` 返回标题、URL 与摘要，后端可以是 Brave（环境变量里设置
`BRAVE_API_KEY`），也可以是项目在 `.anvil/config.json` 里指名的端点。两者都是读，所以只读运行也可以
查资料，`--no-web` 则把两个工具都拿走。
一次运行现在可以看图片：`read` 遇到 `.png`、`.jpg`、`.jpeg`、`.gif` 或 `.webp` 时返回图片块而不是带行号的
文字，上限 5 MB；`--image <file>`（可重复）把图片随 prompt 一起发出去。图片以 base64 内容块传输，所以
每一种 wire 协议都能带上它，接管工作区的宿主则通过 `readBytes` 提供图片。
一次运行现在可以自己维护一份待办清单：`todo_write` 工具一次调用替换整张清单（每一项是 `content` 加上
`pending`、`in_progress` 或 `completed`，同时最多只能有一项在进行中），模型每改一次，运行就打一行。写清单
算“读”，所以只读运行也可以列计划；续跑时会话里最后一次写的清单会从它的消息里读回来，再次放进 system
prompt；运行的 `result.todos` 带着最终清单，`todo.updated` 事件会送到每个监听者，`--no-todos`
（或 `.anvil/config.json` 里的 `"todos": false`）则把这个工具拿走；`anvil todos [id|file]` 则把一个会话
里还留着的清单从它的消息里读回来，打印成清单，或用 `--json` 输出。
项目现在可以定时跑自己的运行：`.anvil/schedule.json` 里每个条目写明 `id`、这一轮要跑的 `prompt`、多久跑
一次（`every`：`30s`、`15m`、`2h` 或 `1d`），还可以指定这一轮的 `model` 与 `permission`，或用
`enabled: false` 把条目留在文件里却不启动。`anvil schedule` 列出全部条目与各自的下一次运行时间，
`anvil schedule add <id> --every 15m --prompt "<text>"` 与 `anvil schedule remove <id>` 修改文件，
`anvil schedule run` 把所有到期的条目作为后台作业启动——默认只跑一遍，方便系统级调度器调用；加 `--loop`
则留在前台等下一次。已经启动过的记在 `.anvil/schedule-state.json` 里，上一个作业还没结束的条目会被放过，
`--now <iso>` 配合 `--json` 让一遍运行可复现。
一次运行现在可以在干活中途向人提问：`ask_user` 工具把一个问题放到宿主的提示符上，模型给了选项就同时列出
两到五个，人输入某个选项的编号或者自己的话即可回答。提问算“读”，所以连只读运行也可以问；审批提示与
提问排在同一条队列里。没有宿主可问的运行根本不会拿到这个工具；没人回答时工具会如实说明，运行带着自己的
假设继续。`ask.requested` 与 `ask.answered` 事件会送到每个监听者，`--no-ask`
（或 `.anvil/config.json` 里的 `"ask": false`）则把这个工具拿走。
一次运行现在也能拿到 MCP 服务器的资源与提示词，而不只是它的工具：声明了它们的服务器会给本次运行加上
`mcp__<server>__list_resources`、`mcp__<server>__read_resource`、`mcp__<server>__list_prompts` 与
`mcp__<server>__get_prompt`，它们都算“读”所以连只读运行也能用，图片资源会以图片块返回。两者都没声明的
服务器不会拿到这些工具；Anvil 自己的 MCP 服务端则对调用方交给它的资源与提示词应答同样的四个方法。
`anvil mcp` 现在交给另一个 agent 的不只是工具，还有工作区自己的历史与习惯：全部会话是
`anvil://sessions` 这个资源，通过 `anvil://sessions/{id}` 模板可以拿到某个会话的 Markdown 记录，
`.anvil/commands` 里的每个命令都是一个提示词，参数就是命令名后面本该跟着的内容。uri 只能指向工作区已经列出
的会话；某个命令文件解析不了只会在 stderr 报告，服务端照常服务；`--no-sessions` 或 `--no-commands`
可以不带那一侧——没有东西可提供的服务端不会声明对应的能力。客户端一侧会把服务器的模板和资源一起列出，
这样一次运行可以自己把 `{占位符}` 填上。
已经装好的 agent 现在可以走 Anvil 的网关：`anvil route <claude|codex|gemini|opencode>` 会写入让 Claude Code 的
`~/.claude/settings.json`、Codex 的 `~/.codex/config.toml`、OpenCode 的 `opencode.json` 或 Gemini CLI 的
`~/.gemini/settings.json` 指向网关的
设置，文件里其余设置原样保留，被替换掉的旧文件留作 `<file>.anvil-backup`，`anvil route <name>
--restore` 再把它放回去——如果那个文件是路由新建的，就删掉它。网关没有应答 `/health` 与
`/v1/models` 时什么都不写；网关提供多个模型时命令会拒绝，直到 `--model` 指明其中一个；
`--home <dir>` 可以改写另一个主目录。
OpenCode 也加入了路由已经能指向网关的那两个 agent 之列：它的 `opencode.json` 会拿到
`model = "anvil/<model>"`，以及一个带网关地址的 `provider.anvil` 条目，provider 是
`@ai-sdk/openai-compatible`；文件在 `OPENCODE_CONFIG_DIR`、`XDG_CONFIG_HOME` 或 `~/.config` 指向的
目录里。路由先读后写，所以不是 JSON 的配置原样不动；如果要写的文件旁边还有一个 `opencode.jsonc`，
路由会直接拒绝——OpenCode 会把两者合并，而 Anvil 只改写其中一个。路由不得不新建的文件会记在
`<file>.anvil-absent` 里，`--restore` 因此能再把它删掉；第二次路由会保留第一次做的备份，而不是用
Anvil 自己写的内容覆盖它。
Gemini CLI 也加入其中：它的 `~/.gemini/settings.json` 会拿到 `security.auth.selectedType =
"gemini-api-key"`——没有这一项，Gemini CLI 会走 Google 登录，或者报 `Invalid auth method selected`——
以及 `model.name`；`~/.gemini/.env` 则会在原有各行旁边拿到 `GOOGLE_GEMINI_BASE_URL` 与
`GEMINI_API_KEY`，因为 Gemini CLI 的入口地址读的是环境变量，而不是它的设置文件。命令还会打印路由没法
替它写下的部分：Gemini CLI 会从它运行的目录往上找 `.env`，加载找到的第一个，主目录里那份排在后面；
shell 里已经设好的变量永远不会被覆盖，而 `GOOGLE_API_KEY` 优先于 `GEMINI_API_KEY`。两个文件都和其他
文件一样备份、还原。
钩子现在可以拒绝一次工具调用：`.anvil/config.json` 里带 `"gate": true` 的 `beforeTool` 钩子，只要以非零
退出、起不来或超时，就否决这次调用。工具根本不会执行，模型会收到 `refused by a hook:` 加上钩子打印的
内容（没打印就写它为什么没能正常退出），同时记一条 `hook.denied` 事件，运行继续；回答不了的闸门也算
拒绝，所以坏掉的闸门不会放行任何调用，被拒绝的调用也不会触发 `afterTool` 钩子。其余钩子仍然只观察，
`afterTool` 或 `runFinished` 钩子上写 `gate` 会在读配置时被拒绝。
权限规则现在叠在模式之上：`.anvil/config.json` 的 `rules` 是一个有序列表，每条用 glob 点名 `tool`、`path`
或 `command`，并写明 `allow`、`deny` 或 `ask`；点名到的每个字段都吻合的第一条规则说了算——`deny` 规则即使在
`full-access` 下也拒绝，`ask` 规则即使在那里也要停下来问人，`allow` 规则只是跳过模式本会问的那一问，所以任何
规则都无法放宽模式。拒绝时会指名是哪条规则，`policy.denied` 事件也带上它；委派出去的子运行继承发起它的运行
的规则；没有任何规则点名的调用仍由模式决定。规则同样回答外部 agent 的调用：它请求的权限、它经 Anvil 写入的
文件、它在终端里启动的命令，都按 Anvil 自己的调用来匹配（终端命令按它执行的整条命令行匹配），所以 `deny` 规则
在任何模式下都拒绝，委派报告与 agent 自己的会话都会指名是哪条规则拒绝了调用。
一次运行现在可以问语言服务器一个文件有什么问题：`.anvil/config.json` 的 `lsp` 写明项目有哪些服务器、
怎么启动它们，`lsp_diagnostics` 工具把一个文件在 `extensions` 覆盖到它的那些服务器里打开，并汇报它们发布的
诊断；提问算“读”，所以 `read-only` 的运行也可以检查自己刚做的修改；服务器只在有文件需要它时才启动，运行
结束就停掉；`anvil lsp` 则证明哪些服务器能应答握手。`write` 与 `edit` 的结果后面会附上同一份诊断，模型在
造成问题的那一轮就能读到类型错误；文件干净、没有服务器管、或者服务器问不了时什么都不加，
`--no-lsp-follow` 则让这两个工具保持原样。
每个包还会构建出自己的 `dist`，
并打包成能独立安装运行的 tarball（`pnpm build`、`pnpm -r pack`），这样这些库与 CLI 可以脱离本仓库使用。
第一眼不需要密钥：`anvil demo` 在一个脚本化的上游前面起一个网关，让一整轮穿过整个内核——一次写文件的
工具调用、一次把它读回来的工具调用、回答、它记下的会话与花掉的 token——并把工作区留在磁盘上。
Gemini 客户端现在也可以直接对话网关：`POST /v1beta/models/<model>:generateContent` 与
`:streamGenerateContent` 从路径读出模型与是否流式，像其他客户端协议一样翻译请求，并用 Gemini 自己的形状
回答——`candidates`、`usageMetadata`、`alt=sse` 帧与 Gemini 的错误体；`GET /v1beta/models` 则按 Gemini
的形状列出账户池。不带调用 id 的函数结果会匹配上这次请求里同名的那次调用，畸形请求也用 Gemini 的错误体
拒绝。
这些包已经发布到 npm：其中 32 个都会构建到 `dist`，并以 `@anvil-agent/*` 发布，所以
`npm install -g @anvil-agent/cli` 就能把 `anvil` 命令装到 PATH 上，各个库也可以脱离本仓库被依赖。
scope 用 `anvil-agent`，是因为 npm 上不带 scope 的 `anvil` 已经是别人的。
每一项的说明见
[docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md)。
`anvil ui` 现在同时是客户端驱动的控制 API，而且它自己就提供一个客户端：`/app/` 下每个会话一段 React
对话——随流到达的回答、展开就能看到参数、补丁与结果的工具调用、就地回答的审批与提问，左边是工作区的
会话，右边是这次运行改了什么——走的是被 `@anvil-agent/client-api` 包成一个个带类型方法的路由，一次运行
的帧以事件到达，另有一道桌面外壳或手机可以替换的 `Transport`。构建产物落在 `apps/ui/client`，所以装好的
`anvil ui` 不加参数就提供这个客户端，并把 `/` 送到那里；走同一套 API 的原生 Rust 客户端留在
`experiments/nsh-client`。客户端与这套 API 都写在 [docs/CLIENT.zh-CN.md](docs/CLIENT.zh-CN.md) 里。
客户端现在有了桌面外壳：`clients/desktop` 是一个 Tauri 2 窗口，问你要连哪个 `anvil ui`，把地址与令牌记在
它自己的配置目录里，然后显示那个服务在 `/app/` 下提供的客户端。它自己不跑 agent，也不带客户端的副本，
所以外壳与服务不必是同一个版本。

## 下一步

### 1. 手机

把同一个客户端装到手机上：一个可安装的应用，加载 `clients/web`，经控制 API 与 `anvil ui` 对话，并带上
服务启动时的令牌。不做第二个客户端，也不做第二套 API。

## 更远

- 给工作区工具加 Windows 沙箱：今天 Node 进程在那里没有任何可用的强制手段，所以计划恒为 `none` 并如实说明。
- 一个把进行中的委派并排展示的视图，而不是 `anvil watch` 的逐事件单行与 `anvil delegations` 在结束之后才打印的那张表。
- 桌面外壳与手机之间的端到端加密同步，让在一边发起的运行能在另一边被跟随。
- 跟着账户实际被扣的费用走的成本，而不是 `anvil prices --sync` 读来的标价。

## 下一次发布之前

- 接上 GitHub Actions 的 trusted publishing，让打 tag 就能发布、不需要 token；npm 会在 2027 年 1 月取消
  bypass-2FA token 的直接发布权限。
- 一次带上客户端的发布：`@anvil-agent/client-api` 还没发布过，而 `@anvil-agent/ui` 的 tarball 要等
  `pnpm build` 把客户端放进包里，才会在 `/app/` 下提供它。

## 接着做

```bash
pnpm install                  # 新增包之后再跑一次，用来重新链接工作区
npx tsc --noEmit -p tsconfig.json
npx vitest run
```
