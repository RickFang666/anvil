# Anvil

[English](README.md) | 简体中文

一个自带协议转换模型网关的 agent 内核。本仓库是一个可运行的竖切：一个同时说两种客户端协议的网关、
一个自研的 agent 循环加四个工作区工具、一棵只追加的会话树，以及记忆、Skills、代码模式与扩展。

## 目前可用的能力

- **网关**（`packages/gateway`）—— 单一 HTTP 入口，同时接受 Anthropic Messages（`POST /v1/messages`）与
  OpenAI Chat Completions（`POST /v1/chat/completions`）请求，把每个请求翻译成上游账户自己的协议，再按
  客户端协议把回答流式送回；`GET /v1/models` 列出模型。
- **故障转移** —— 某个账户返回可重试状态（429、5xx）时，自动切到服务同一模型的下一个账户；响应头带上
  `x-anvil-account` 与 `x-anvil-route-reason`。
- **模型切换闸门** —— 会话要切到另一个 provider 时返回 `409` 和 `gateId`，直到客户端用
  `x-anvil-gate-approval` 批准。拒绝体只包含限长的 diff 与限长的失败测试输出，绝不包含完整对话记录。
- **内核**（`packages/agent-core`、`packages/tools`）—— agent 循环与 `read`、`write`、`edit`、`bash`
  四个工具，全部限制在工作区根目录内。
- **会话**（`packages/session`）—— 每个条目都指向父条目的 JSONL 树；压缩只追加一条摘要，从不改写历史。
- **记忆**（`packages/memory`）—— 项目与用户指令（从项目根到当前目录，每层取 `AGENTS.override.md`
  或 `AGENTS.md`，再加上 `~/.anvil/AGENTS.md`）按字节预算回放进 system prompt，越具体的文档越优先；
  `remember` 工具把长期有效的结论追加到 `.anvil/memory.md`。
- **Skills**（`packages/skills`）—— 项目与用户 `.anvil/skills` 下每个 `<name>/SKILL.md` 在 system prompt
  里只占一行目录；`skill` 工具按需加载正文，体积再大的 skill 在用到之前都不花上下文。
- **代码模式**（`packages/codemode`）—— `code` 工具让模型写一小段程序直接调用本次运行的工具
  （`await anvil.read(...)`、`console.log`、`return`），多步任务只花一次工具调用而不是每步一次。程序跑在
  worker 线程里，超时即被终止；它与 `bash` 权限相同，不是沙箱。
- **扩展**（`packages/extensions`）—— 项目与用户 `.anvil/extensions` 下的模块可以新增工具、一段 system
  prompt 和一个 `onEvent` 钩子；加载失败的扩展只会被报告并跳过。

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

用 `@anvil/extensions` 的 `defineExtension` 可以把同样的对象固定到带类型的结构上。

## 试一试

```bash
pnpm install
pnpm typecheck
pnpm test

# 终端 1：脚本化的上游（前两次请求对第一个账户限流，随后回放固定脚本）
pnpm mock-upstream

# 终端 2：挡在它前面的网关
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799

# 终端 3：内核，通过网关对话
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts then read it back"
node scripts/assert-session.mjs .tmp-m0
```

只验证协议转换，不启动内核：

```bash
curl.exe -s http://127.0.0.1:8787/v1/models
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" -d "@fixtures/messages-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" -d "@fixtures/chat-stream.json"
```

## 目录结构

| 包 | 职责 |
| --- | --- |
| `@anvil/protocol` | 共享领域类型：会话条目、领域事件、路由决策、闸门。 |
| `@anvil/schema` | JSON Schema 构造与校验。 |
| `@anvil/llm` | 规范化的请求/响应/流结构、两种协议的线格式互转、SSE，以及内核调用的流函数。 |
| `@anvil/agent-core` | agent 循环、工具执行、事件流。 |
| `@anvil/tools` | 工作区工具：`read`、`write`、`edit`、`bash`。 |
| `@anvil/session` | 会话树及其 JSONL 文件。 |
| `@anvil/memory` | 项目与用户指令，以及 `remember` 工具和它的笔记文件。 |
| `@anvil/skills` | skill 发现、system prompt 目录、`skill` 工具。 |
| `@anvil/codemode` | `code` 工具：在 worker 线程里调用本次运行工具的程序。 |
| `@anvil/extensions` | 扩展发现、工具与提示词组装、`onEvent` 钩子。 |
| `@anvil/gateway` | 账户、路由、故障转移、协议转换、模型切换闸门。 |
| `@anvil/server` | 单次运行的组装根：模型、工具、会话、持久化。 |
| `@anvil/cli` | `anvil gateway` 与 `anvil run`。 |

## 署名

Anvil 复用了 [pi](https://github.com/earendil-works/pi) 的部分代码（MIT，© Earendil Inc.），确切文件清单见
`NOTICE` 与 `vendor/pi-LICENSE`。T3 Code、Orca、Magpie、OpenCode、Hermes Agent 的代码均未使用——它们
只影响了架构设计。

## 许可证

MIT，见 `LICENSE`。
