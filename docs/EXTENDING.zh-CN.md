# 扩展 Anvil

[English](EXTENDING.md) | 简体中文

一个项目怎样给 Anvil 加东西：扩展、钩子、权限规则、斜杠命令、子代理、MCP 服务器、语言服务器、
把任务交给另一个 agent、让一次运行在后台继续，以及挡在真实账户前面的网关。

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
权限模式原样适用于它：`read-only` 或 `plan` 的运行既不给它写入的途径，也不给它终端，`approval-required` 的运行会逐个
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
