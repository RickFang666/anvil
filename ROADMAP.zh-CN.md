# 路线图

[English](ROADMAP.md) | 简体中文

Anvil 接下来的走向，按计划顺序排列。“已交付”里的内容都在仓库里并有测试覆盖；其余是设计意图，
不附带任何日期承诺。

## 已交付

网关（三种客户端协议、故障转移、模型切换闸门）、内核与六个工作区工具、可续跑可分叉并带事件日志的
会话树、自动压缩、延迟暴露工具、prompt 缓存断点、运行预算、记忆、Skills、代码模式、扩展、worktree
委派、权限模式、双向 MCP、带 `anvil init` 与 `anvil doctor` 的项目配置、provider 预设，以及交互式
`anvil chat`。每一项的说明见 [README.zh-CN.md](README.zh-CN.md)。

## 下一步

### 1. 本地 Web UI（`apps/ui`、`anvil ui`）

目前只能通过终端驱动一次运行。第一个界面刻意做小：一个本地 HTTP 服务加一个无需构建的单页前端，
`anvil ui` 就能在浏览器里打开页面，不需要额外安装任何东西。

- 服务默认监听 `127.0.0.1:8788`，只提供一个页面和一组很小的 JSON API：`GET /api/state`（工作目录、
  模型、权限模式、会话列表）、`GET /api/sessions/<id>`（为展示而归一化的会话记录）、
  `GET /api/sessions/<id>/events`（领域事件日志），以及 `POST /api/run`——它把一次运行以
  server-sent events 流式送出：`text`、`tool`、`domain`、`approval`、`result` 与 `error`。
- 权限模式不允许直接执行的工具调用在页面里审批：运行发出 `approval` 事件后等待，直到页面用
  `POST /api/approvals/<id>` 回答 `allow` 或 `deny`。连接断开即取消本次运行。
- 页面展示会话列表、带工具调用及其 diff 的会话记录、事件时间线，以及本次运行的 token 与成本；
  输入框按 Enter 发送，Shift+Enter 换行。
- 从 URL 取到的会话 id 会先匹配 `[A-Za-z0-9-]+` 再交给 `resolveSessionFile`；请求体按固定上限读取；
  除非显式要求，服务不会监听对外地址。
- 接线：`apps/cli` 里新增 `anvil ui [--cwd <dir>] [--port <port>] [--host <host>]`，`@anvil/ui` 加入
  `apps/cli/package.json` 与根 `package.json`，`test/ui.test.ts` 用其他运行测试同一套假网关驱动这个服务。

### 2. 工作区检查点与撤销（`packages/checkpoints`）

一次运行改过的文件应该能撤销，而不必去翻 git。

- 每个 `write` 与 `edit` 调用都在策略闸门**之前**被包装，因此被策略拒绝的调用不会留下检查点。包装层
  先把文件按原样复制一份（或者记录它原本不存在），再把 `{ id, tool, path, createdAt, existed }`
  追加到 `.anvil/checkpoints/<sessionId>/index.jsonl`；副本是同目录下的 `<id>.bak`。
- id 由一个 promise 队列发放，并行的工具调用不会抢到同一个 id。
- `undo(id?)` 恢复最新一条（或指定的那条）检查点，把索引重写为不含它，并在检查点记录“原本不存在”
  时删除目标文件。
- `RunOptions.checkpoints` 关闭这层包装，`RunResult.checkpoints` 统计它记录了多少条，`anvil
  checkpoints` 列出它们，`anvil undo [--id <n>]` 撤销一条，`anvil chat` 里的 `/undo` 做同一件事。
- 包骨架（`packages/checkpoints/package.json`、`src/index.ts`）已存在但尚未提交：第一个要写的文件是
  `src/checkpoints.ts`，它必须导出 `checkpointDir(cwd, sessionId)` 供 CLI 与 chat 使用。

### 3. 客户端重试

provider 返回 429 或 5xx 时，现在这一轮就直接结束。客户端应当做有上限的退避重试、遵守
`retry-after`，并在放弃时给出与目前一致的错误。

### 4. Hooks

围绕一次运行的生命周期执行的命令——工具调用之前、运行结束之后——在 `.anvil/config.json` 里配置，
遵循扩展已有的规则：失败的 hook 只会被报告并跳过。

### 5. `anvil export`

把会话变成 Anvil 之外也能读的东西：一份 Markdown 对话记录，以及条目与事件的 JSON 导出。

## 更远

- 完整 Web UI（React + Vite）：文件树、diff 视图、终端与成本图表。
- 桌面与移动外壳（Electron、Expo），以及它们之间的端到端加密同步。
- 发布到 npm，让网关与内核可以当作库使用。

## 首次公开推送之前

- 创建 GitHub 仓库（`anvil`，名字被占用则用 `anvil-agent`）并推送 `main`。
- 给两份 README 补上 CI badge。
- 检查没有任何提交带有署名 trailer。

## 接着做

```bash
pnpm install                  # 新增包之后再跑一次，用来重新链接工作区
npx tsc --noEmit -p tsconfig.json
npx vitest run
```
