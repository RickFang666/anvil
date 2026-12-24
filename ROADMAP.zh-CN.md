# 路线图

[English](ROADMAP.md) | 简体中文

Anvil 接下来的走向，按计划顺序排列。“已交付”里的内容都在仓库里并有测试覆盖；其余是设计意图，
不附带任何日期承诺。

## 已交付

网关（三种客户端协议、故障转移、模型切换闸门）、内核与六个工作区工具、可续跑可分叉并带事件日志的
会话树、工作区检查点与撤销、自动压缩、延迟暴露工具、prompt 缓存断点、运行预算、记忆、Skills、
代码模式、扩展、worktree 委派、权限模式、双向 MCP、带 `anvil init` 与 `anvil doctor` 的项目配置、
provider 预设、交互式 `anvil chat`，以及本地 Web UI（`anvil ui`）。每一项的说明见
[README.zh-CN.md](README.zh-CN.md)。

## 下一步

### 1. 客户端重试

provider 返回 429 或 5xx 时，现在这一轮就直接结束。客户端应当做有上限的退避重试、遵守
`retry-after`，并在放弃时给出与目前一致的错误。

### 2. Hooks

围绕一次运行的生命周期执行的命令——工具调用之前、运行结束之后——在 `.anvil/config.json` 里配置，
遵循扩展已有的规则：失败的 hook 只会被报告并跳过。

### 3. `anvil export`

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
