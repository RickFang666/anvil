# Anvil 作为 ACP agent

[English](ACP.md) | 简体中文

`anvil acp` 通过 stdio 讲 [Agent Client Protocol](https://agentclientprotocol.com) 的第 1 版，这样用 ACP
驱动 agent 的编辑器就能让 Anvil 跑在它自己的 diff 视图与权限提示旁边。传输方式、方法与报文形状都来自
[v1 schema](https://raw.githubusercontent.com/agentclientprotocol/agent-client-protocol/main/schema/v1/schema.json)；
这一页说明 Anvil 会回答什么、不做什么，以及一个 ACP 会话怎样对应到一个 Anvil 会话。最后一节把方向调过来：
Anvil 作为客户端去驱动另一个厂商的 agent。

## 启动

```bash
anvil acp --cwd <dir> [--gateway http://127.0.0.1:8787] [--provider <id>] [--model <id>]
          [--protocol anthropic-messages|openai-chat-completions|openai-responses]
          [--session-dir <dir>] [--permission <mode>] [--permission-ceiling <mode>]
```

`anvil run` 用于模型、工作区与预算的每个 flag 在这里同样有效；工作目录由客户端打开的会话给出。在 Zed 里，
到 External Agents 里加上这个 agent：

```json
{
  "agent_servers": {
    "anvil": {
      "command": "anvil",
      "args": ["acp"],
      "type": "custom"
    }
  }
}
```

## 传输

stdio 上换行分隔的 JSON-RPC 2.0：一行一条消息，没有 `Content-Length` 分帧。请求 id 按客户端用的类型原样
回显；通知永远不会被应答，不管 agent 怎么处理它；不是 JSON 的行以 `-32700` 与 `null` id 应答。stdout
只承载协议帧——一次运行打印的内容都走 stderr。客户端关闭流时，agent 还在等待的请求全部被拒绝。

## agent 会回答的方法

| 方法 | 应答 |
| --- | --- |
| `initialize` | `protocolVersion: 1`、`agentCapabilities`、`agentInfo`、`authMethods: []` |
| `session/new` | `{ sessionId, modes, configOptions }` |
| `session/load` | 回放的会话，然后是 `{ modes, configOptions }` |
| `session/list` | `{ sessions }`，新的在前；给了 `cwd` 就按它过滤 |
| `session/prompt` | `{ stopReason }` |
| `session/set_mode` | `{}` |
| `session/set_config_option` | 完整的 `{ configOptions }` |
| `session/cancel`（通知） | 无应答；进行中的这一轮以 `cancelled` 结束 |

agent 声明 `loadSession`、`promptCapabilities`（`image` 与 `audio` 为关，`embeddedContext` 为开）、
`mcpCapabilities`（`http` 与 `sse` 为关）与 `sessionCapabilities.list`。它向客户端发起
`session/request_permission`，并发送 `session/update`；客户端若把自己的文件与终端交出来，还会收到
`fs/read_text_file`、`fs/write_text_file` 与 `terminal/*` 请求。

其余一律 `-32601`：`session/resume`、`session/close`、`session/delete`、`session/set_title`、
`session/options`、`logout` 与 `auth/status` 都未实现；`authenticate` 是 `-32602`，因为没有声明任何
认证方式。

## 会话

`session/new` 需要绝对的 `cwd`，会立刻建好会话文件并返回它的 id；之后每次 `session/prompt` 都续跑这个
会话，所以一个 ACP 会话就是一个 Anvil 会话。除非 `--session-dir` 另有指定，会话放在
`<cwd>/.anvil/sessions`。`systemPrompt` 与 `additionalDirectories` 会被拒绝，而不是悄悄丢掉。

`session/load` 读取已保存的会话，并把它回放成 `user_message_chunk`、`agent_message_chunk`、
`agent_thought_chunk`、`tool_call` 与 `tool_call_update` 通知——全部在响应之前发完。`session/list`
报告某个工作区的会话且不分页：带 `cursor` 就是 `-32602`。

客户端在 `mcpServers` 里传来的 stdio MCP 服务器会与项目 `.anvil/mcp.json` 里的服务器合并，同名时以
客户端的为准。`http` 或 `sse` 条目会被忽略，并在 stderr 上记一行。

## 文件与终端

在 `initialize` 里声明了 `fs.readTextFile`、`fs.writeTextFile` 或 `terminal` 的客户端接管这些调用，
agent 会向它请求，而不是碰本机的磁盘与 shell。一个都没声明的客户端，整次运行仍然完全在本地。

| 工具 | 发给客户端的请求 | 为什么要这么做 |
| --- | --- | --- |
| `read`，以及 `edit` 的读那一半 | 带绝对路径的 `fs/read_text_file` | agent 能看到编辑器未保存的缓冲区 |
| `write`，以及 `edit` 的写那一半 | 带完整新文本的 `fs/write_text_file` | 改动落进编辑器自己的历史 |
| `bash` | `terminal/create`、`terminal/wait_for_exit`、`terminal/output`、`terminal/release` | 命令在编辑器的终端里跑 |

工具超时或这一轮被取消、而客户端还没报出退出状态时，会发出 `terminal/kill`。`glob` 与 `grep` 仍然遍历
本地目录树，因为客户端无法列举目录；被委派的运行不记录检查点：客户端自己保存了它写下的历史，本地副本
只会还原出客户端从未有过的文本。worktree 里的子 agent 不管客户端提供什么都用本机。由于
`terminal/create` 收的是程序与参数，shell 命令行会交给 agent 所在机器的 shell——`cmd.exe /d /s /c` 或
`/bin/sh -c`。

## 更新

一轮里的每条通知都在 `session/prompt` 的响应之前写出：

| 更新 | 携带 |
| --- | --- |
| `agent_message_chunk`、`agent_thought_chunk` | 一个 `messageId` 与一个文本块 |
| `tool_call` | `toolCallId`、`title`、`name`、`kind`、`status: "pending"`、它碰过的 `locations`、`rawInput` |
| `tool_call_update` | `in_progress`，然后是 `completed` 或 `failed`，结果的文本放在 `content`，细节放在 `rawOutput` |
| `usage_update` | 已用 token、上下文窗口与这一轮的成本 |
| `notice` | 预算到点，仅当客户端声明了 `session.notices` |

## 权限

除非 `--permission` 另有指定，会话从 `approval-required` 开始。客户端通过 `mode` 配置项或较旧的
`session/set_mode` 切换模式；高于 `--permission-ceiling` 的模式是 `-32602`。遇到当前模式不允许自动执行的
工具调用，agent 用 `session/request_permission` 询问，给出四个选项：本次允许、本会话始终允许、拒绝、本会话
始终拒绝。两个“始终”选项会在会话内记住。agent 没有提供过的结果一律按拒绝处理，被取消的询问会取消这一轮。

## Prompt

prompt 是内容块列表。文本、`resource_link` 与内嵌的 `resource` 块会变成 prompt 文本；图片或音频块是
`-32602`，因为 agent 没有声明这些 prompt 能力。

## 结束原因

运行正常结束是 `end_turn`，到达上下文上限是 `max_tokens`，客户端取消了这一轮、取消了权限询问或运行被
中止则是 `cancelled`。被取消的一轮永远不会以 JSON-RPC 错误应答。

## 错误

| 码 | 何时 |
| --- | --- |
| `-32700` | 某一行不是 JSON |
| `-32600` | 不是 JSON-RPC 请求，或 `initialize` 之前的任何方法 |
| `-32601` | agent 未实现的方法 |
| `-32602` | 相对的 `cwd`、未知的模式或配置项、高于上限的模式、不支持的内容块、`systemPrompt`、`additionalDirectories`、`cursor` |
| `-32603` | 运行本身失败 |
| `-32002` | 未知会话，带 `data.sessionId` |
| `-31000` | 会话还在干活时又来一次 prompt |

## Anvil 作为 ACP 客户端

同一套传输也可以反过来用：一次运行的 `delegate` 工具可以把一个 worktree 交给在 stdio 上讲 ACP 的
agent，这时 Anvil 是客户端——它启动那个程序，发 `initialize`，再发 `session/new`（`cwd` 是这个
worktree，不带 MCP 服务器），然后用 `session/prompt` 把任务作为一个文本块发过去，并收集它的回答。这些
agent 来自 `.anvil/config.json` 的 `agents` 段，`anvil agents` 会列出它们。

```json
{
  "agents": {
    "codex": { "command": "codex", "args": ["acp"], "description": "另一个厂商的 agent" }
  }
}
```

作为客户端，Anvil 声明 `fs.readTextFile`、`fs.writeTextFile` 与 `terminal`（后两者在本次运行是 `read-only`
时不声明），所以外部 agent 的写入与命令都要经过 Anvil。

| agent 请求 | Anvil 的回答 |
| --- | --- |
| `fs/read_text_file` | 从 worktree 里读出文件；支持 `line` 与 `limit`，相对路径按 worktree 解析 |
| `fs/write_text_file` | 写进 worktree；`approval-required` 下会先问发起委派的运行的审批方，即使 agent 自己已经问过权限 |
| `terminal/create` | 在 worktree 里启动这个程序及其参数（相对 `cwd` 按 worktree 解析），返回终端 id；能否启动由模式决定 |
| `terminal/wait_for_exit` | 命令结束后返回 `{ exitStatus }` |
| `terminal/output` | `outputByteLimit`（默认 100 KB）以内的最新输出、`truncated`，以及有退出状态后的退出状态 |
| `terminal/kill`、`terminal/release` | 杀掉命令；后者在命令还在跑时先杀掉再忘掉它 |
| `session/request_permission` | 由工具调用的 kind 决定效果，再由本次运行的策略决定答案 |
| `session/update` | `agent_message_chunk` 的文本会被收集并流式送回父运行；`tool_call` 与 `tool_call_update` 会被记录下来 |

命令一律按“执行”归类，不管 agent 自己怎么叫它：`full-access` 直接启动，`read-only` 根本不提供终端
（`-32601`），`auto-edit` 与 `approval-required` 会问本次运行的审批方，审批方看到的是
`{ tool: "bash", effect: "execute", params: { command, args, cwd } }`。没有审批方时命令会被拒绝，报
`the run that delegated refused this command`。委派启动的一切都会在委派结束时被杀掉，运行被取消时则立刻
杀掉。

权限询问按工具调用的 kind 归类：`read`、`search`、`fetch` 与 `think` 是读，`edit`、`delete` 与 `move`
是写，其余都是执行。读一律放行，`full-access` 全部放行，`read-only` 拒绝一切改动，`auto-edit` 放行写入，
模式没有直接决定的就交给本次运行的审批方；没有审批方时一律拒绝。放行回答 `allow_once`，拒绝回答
`reject_once`，而不给任何拒绝选项的 agent 拿到的是 `cancelled`，而不是它没要求的“同意”。

被拒绝的写入会让这次委派失败，报 `the run that delegated refused this write`；`read-only` 下根本不向
agent 提供写入，请求会得到 `-32601`。取消运行会发 `session/cancel`，两秒后进程还没结束就停掉它。
回答了别的协议版本、起不来或中途退出的 agent 会让委派失败，并带上它在 stderr 上打印的最后几行。

委派的报告会写明用的是哪个 agent、它报告了哪些工具调用、每一次被拒绝的权限，以及记录这次委派的会话；
它干活的 worktree 留在磁盘上，等 `worktree_merge` 或 `worktree_discard` 处置。外部 agent 不能继续委派。

### 一次委派留下的会话

每次委派给外部 agent，都会在发起委派的那次运行的会话目录里写下一个它自己的会话，与 Anvil 自己运行的会话
放在一起。它的模型是 `acp/<名字>`，标题是 `outside: <名字> - <任务>`，所以 `anvil sessions` 一眼能看出它
是什么；对话记录里是交给它的任务与它带回来的回答，事件日志里是 `run.started`、它报告过的每个工具调用对应的
`tool.started`、它报告结束后对应的 `tool.finished`、本次运行拒绝的每个权限对应的 `policy.denied`，以及带着
agent 停止原因（失败时还带着原因）的 `run.finished`。agent 从未报告过结束的工具调用，在日志里就一直停在
已开始的状态。这样 `anvil events`、`anvil search`、`anvil export` 与 `anvil import` 就能像读任何一次运行
那样读一次委派，而 delegate 工具的报告里指的就是这份记录。

### 预设与握手检查

条目不必手写。`@anvil-agent/acp-client` 里的 `OUTSIDE_AGENT_PRESETS` 为每个已对照官方文档核对过 ACP 命令的
agent 记下了命令与参数、安装方式、登录方式以及文档地址：`claude`（`claude-agent-acp`）、`codex`
（`codex-acp`）、`copilot`（`copilot --acp`）、`gemini`（`gemini --acp`）、`goose`（`goose acp`）与
`opencode`（`opencode acp`）。`anvil agents add <preset> [--as <name>]` 会把其中一个写进项目的
`.anvil/config.json`（文件里的其它设置一律保留），并打印安装命令、登录命令以及检查它的命令。

`anvil agents install <preset>` 会把预设自带的安装命令——也就是 `add` 打印的那一行——作为子进程跑起来，
安装器自己的输出原样显示在终端上，然后打印登录步骤以及添加、检查这个 agent 的命令。不能用一条命令装好的
agent 没有这条命令，改为把安装方式打印出来供人照做。安装命令起不来，或者以非零退出码结束时，退出码不是 0。

`anvil agents check [name]` 用来证明 agent 在场并且讲这个协议。对每个已配置的 agent，它会启动程序、
带上工作目录发 `initialize` 与 `session/new`，然后把它停掉；全程不发 prompt，所以不花钱也不写任何
文件。报告会给出 `ok`、协议版本、agent 自己报上来的名字与版本（如果它报的话），以及它提供的登录方式
——或者失败原因，加上与该条目匹配的预设的安装与登录命令。一直不应答的 agent 默认二十秒后放弃，只要
有检查失败，退出码就不是 0。`--json` 输出一个数组，元素形如
`{ agent, ok, protocolVersion?, name?, version?, authMethods?, error?, install?, signIn? }`。

所有子进程——agent 本身、它通过 `terminal/create` 启动的命令，以及 stdio 的 MCP 服务器——都走同一个
启动函数。在 Windows 上它会按 `PATH` 与 `PATHEXT` 解析命令，解析到 `.cmd` 或 `.bat` 时经 `cmd.exe`
运行并给参数加好引号；参数里若含有 `cmd.exe` 会重新解释的字符（`%`、`^`、`&`、`|`、`<`、`>`、换行），
则直接报错拒绝，而不是传下去。

## 未实现

- **计划、子 agent、斜杠命令与会话标题**这些协议特性。
- **第 2 版**仍是预览版；客户端要 v2 时拿到的是 v1。

## 来源

- [初始化](https://agentclientprotocol.com/protocol/v1/initialization.md)、
  [会话建立](https://agentclientprotocol.com/protocol/v1/session-setup.md)、
  [prompt 轮次](https://agentclientprotocol.com/protocol/v1/prompt-turn.md)、
  [工具调用与权限](https://agentclientprotocol.com/protocol/v1/tool-calls.md)、
  [会话模式](https://agentclientprotocol.com/protocol/v1/session-modes.md)、
  [会话配置项](https://agentclientprotocol.com/protocol/v1/session-config-options.md)、
  [会话列表](https://agentclientprotocol.com/protocol/v1/session-list.md)、
  [取消](https://agentclientprotocol.com/protocol/v1/cancellation.md)、
  [错误](https://agentclientprotocol.com/protocol/v1/error.md) 与
  [传输](https://agentclientprotocol.com/protocol/v1/transports.md)
- [Zed 的外部 agent](https://zed.dev/docs/ai/external-agents.md)
