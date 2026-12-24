# 路线图

[English](ROADMAP.md) | 简体中文

Anvil 接下来的走向，按计划顺序排列。“已交付”里的内容都在仓库里并有测试覆盖；其余是设计意图，
不附带任何日期承诺。

## 已交付

网关（三种客户端协议、从文件读取且密钥放在环境变量里的账户、故障转移、模型切换闸门、由
`anvil usage` 打印且重启后仍然保留的按账户用量账本）、内核与六个
工作区工具、可续跑可分叉可检索并带事件日志的
会话树、工作区检查点与撤销、自动压缩、延迟暴露工具、prompt 缓存断点、运行预算、客户端有界重试、
记忆、Skills、代码模式、扩展、生命周期钩子、worktree 委派、权限模式、双向 MCP（工作区工具与三个只读
会话工具一起暴露给别的 agent）、带 `anvil init`、`anvil doctor` 与按模型的价格目录（`anvil prices`）的
项目配置、provider 预设、交互式 `anvil chat`、本地 Web UI（`anvil ui`）、
`anvil export`（Markdown 对话记录，或条目与事件的 JSON 导出）与把这种 dump 读回来的 `anvil import`，以及
`anvil diff`（会话改动过的每个
路径，统一 diff 形式）。ACP agent（`anvil acp`，协议版本 1）让编辑器可以开会话、流式拿到每条消息与
工具调用、发起权限询问并回放已保存的会话。上游账户现在也可以说 Gemini `generateContent`，走网关或
`--provider gemini` 都能直连。每一项的说明见
[README.zh-CN.md](README.zh-CN.md)。

## 下一步

### 1. 更多线协议

上游侧的 Gemini `generateContent` 已经可用。适配层注册表接下来用同样的方式补上 Bedrock Converse，
让这些端点不需要中间的翻译代理就能直接用。

### 2. 发布到 npm

把工作区拆成可以单独安装的包：`@anvil/gateway`、`@anvil/server`、`@anvil/llm` 与 `@anvil/session`
作为库，CLI 架在它们之上，这样网关与内核可以脱离本仓库使用。

### 3. 完整 Web UI

用 React + Vite 取代现在 `anvil ui` 的单页：文件树、diff 视图、终端与成本图表，沿用同一套 JSON API
与同一条运行流。

### 4. ACP 的文件与终端委派

`anvil acp` 现在自己在工作区里读写与执行，并把每次工具调用连同位置和文本一起报给客户端。下一步
把这些交给声明了 `fs` 与 `terminal` 的客户端，让编辑器自己的缓冲区与终端来支撑这次运行。

## 更远

- 给工作区工具加 OS 级沙箱：macOS 上用 Seatbelt、Linux 上用 bubblewrap、Windows 上用 Windows 沙箱，
  由权限模式决定哪些命令可以离开沙箱。
- 跨账户的密钥与订阅池化，做法与路由型网关一致，架在已有的用量账本之上。
- 桌面与移动外壳（Electron、Expo），以及它们之间的端到端加密同步。
- 内置价格表，等有 provider 以可读、可核对的形式公布价格，而不是靠手工抄写。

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
