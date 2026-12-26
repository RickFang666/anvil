# Welcome post for GitHub Discussions

Two ready-to-paste posts: **English** (post as an Announcement and pin it) and **简体中文** (post as
an Announcement too, or as the first reply under the English one — pinning both is fine). Neither
makes a claim that is not in the repository; if a release, link or screenshot name changes, update
the link before posting.

Where to post: **Discussions → Announcements → New discussion → Welcome to Anvil Discussions**.

---

## English post

**Title:** Welcome to Anvil Discussions — start here

**Category:** Announcements

**Body:**

```markdown
Anvil is an open-source control plane for coding agents with a built-in local gateway. It hosts
Claude Code, Codex CLI, Gemini CLI and OpenCode beside Anvil's own MIT agent: one workspace, one
session history, permission rules, checkpoints you can undo, web / desktop / mobile clients — and a
local gateway that pools your keys, fails over on 429 and meters every request.

This category is for announcements. Everything else has a home below.

## Try it in 60 seconds (no key, no config)

```bash
npx -y @anvil-agent/cli demo --ui
# or: npm install -g @anvil-agent/cli && anvil demo --ui
```

It serves the client at http://127.0.0.1:8788/app/ (pass `--open` to launch your browser) on a
temporary workspace. A scripted upstream stands in for a provider: two pooled accounts sit behind
the gateway, the first answers `429` once,
the gateway benches it and fails over to the second, and the turn writes a file and reads it back.
Open **Gateway → Routing** to see the first account cooling, and **Gateway → Usage** to see the
failed attempt next to the requests the second account served. Nothing leaves your machine.

With a real key, [POOL-CLAUDE-CODE.md](https://github.com/RickFang666/anvil/blob/main/docs/POOL-CLAUDE-CODE.md)
walks from two keys to `anvil route claude`, a 429, and the priced ledger in five minutes.

## What Anvil is — and is not

- **Control plane.** `anvil agents add <preset>` (Claude Code, Codex CLI, Gemini CLI, OpenCode,
  Goose, Copilot) configures an outside agent over ACP. Pick it in the web client's composer, or
  `POST /api/runs` with `{ prompt, agent }`, or `anvil agents run <name> --prompt "..."`: tool calls
  stream live, approvals and questions are answered in place, and the run is recorded as a session.
- **Own agent.** A kernel vendored from pi (MIT): workspace tools, permission modes and rules
  (`deny` wins even in `full-access`), checkpoints, `anvil diff`, `anvil undo`, sessions you can
  resume and fork, MCP and ACP in both directions, subagents and worktree delegation.
- **Built-in gateway.** Four client protocols in, seven upstream protocols out; accounts in
  `.anvil/gateway.json` with weights, concurrency, cooldown, quotas and aliases; `anvil usage` prices
  the ledger.
- **Not** a subscription pool and not a way around a provider's terms — only your own API keys, a
  `tokenCommand`, or a provider's own device sign-in. Not a hosted service or a cloud relay. Not an
  installed app yet (the desktop shell and phone app build from source). Not a sandbox on Windows.
  [What Anvil is not](https://github.com/RickFang666/anvil/blob/main/README.md#what-anvil-is-not)
  lists the rest, and
  [Where Anvil is behind](https://github.com/RickFang666/anvil/blob/main/docs/COMPARISON.md#where-anvil-is-behind)
  says where other tools are ahead.

## Where to post what

| You want to… | Post in |
| --- | --- |
| Ask how to do something, or report what did not work on your machine | **Q&A** (mark it as a question so an answer can be accepted) |
| Propose a feature or a change in direction | **Ideas** — say what you are trying to do before how |
| Show a setup, a guide, a script or a screenshot | **Show and tell** |
| Talk about anything else Anvil-related | **General** |
| Report a reproducible bug | [Issues](https://github.com/RickFang666/anvil/issues) with the bug template |
| Report a security problem | Privately, per [SECURITY.md](https://github.com/RickFang666/anvil/blob/main/SECURITY.md) — never in a public post |

## How to ask for help so someone can answer quickly

Please include:

1. **Version** — `anvil --version` (or `npx @anvil-agent/cli --version`), and your OS.
2. **The exact command** you ran, and the relevant part of `.anvil/config.json`,
   `.anvil/gateway.json` or `anvil route` output.
3. **`anvil doctor --cwd <your project>`** output — it checks node, config, model access, gateway and
   routes, git, the sandbox and MCP, and usually names the missing thing.
4. **What you expected and what happened** — the error line, and `--debug` output if there is one.
5. **Never paste API keys or tokens**, and strip anything private from transcripts before attaching
   them.

A good first reply is often "run `anvil doctor`" — saving us both a round trip.

## Roadmap and contributing

- [ROADMAP.md](https://github.com/RickFang666/anvil/blob/main/ROADMAP.md) — what is shipped and what
  comes next, in order.
- [CONTRIBUTING.md](https://github.com/RickFang666/anvil/blob/main/CONTRIBUTING.md) — setup,
  package layout, conventions, CI.
- Issues labelled `good first issue` are scoped so you can pick one up without reading the whole
  codebase. Comment on the issue to claim it.

Thanks for being here. If something in the docs is wrong or missing, that is a bug — tell us.
```

---

## 中文帖子

**标题：** 欢迎来到 Anvil Discussions —— 从这里开始

**分类：** Announcements

**正文：**

```markdown
Anvil 是一个开源的 coding agent 控制平面，内置本地网关。它把 Claude Code、Codex CLI、Gemini CLI、
OpenCode 和 Anvil 自己的 MIT agent 放进同一个工作区：统一会话历史、统一权限规则、可撤销的检查点、
Web / 桌面 / 手机同一套客户端；内置的本地网关负责池化你的 key、429 自动切换、每笔请求计价。

本分类只发公告。其他话题请按下面的表格选择分类。

## 60 秒试一下（不需要 key，不需要配置）

```bash
npx -y @anvil-agent/cli demo --ui
# 或者：npm install -g @anvil-agent/cli && anvil demo --ui
```

它会在一个临时工作区里把客户端挂在 http://127.0.0.1:8788/app/（加 `--open` 自动打开浏览器）。
脚本化的上游代替真实服务商：网关后面有两个池化账户，第一个账户先回一次 429，网关把它冷却并切换到第二个
账户，这一轮随后写文件、读回来。
打开 **Gateway → Routing** 能看到第一个账户正在冷却，打开 **Gateway → Usage** 能看到那次失败的尝试和
第二个账户实际服务的请求。所有东西都留在本机，不会发到任何地方。

想用真实的 key，[POOL-CLAUDE-CODE.zh-CN.md](https://github.com/RickFang666/anvil/blob/main/docs/POOL-CLAUDE-CODE.zh-CN.md)
用五分钟带你从两把 key 走到 `anvil route claude`、一次 429 和计价账本。

## Anvil 是什么，不是什么

- **控制平面。** `anvil agents add <preset>`（Claude Code、Codex CLI、Gemini CLI、OpenCode、Goose、
  Copilot）通过 ACP 配置一个外部 agent。在 Web 客户端的输入框里选中它，或调用 `POST /api/runs`
  传 `{ prompt, agent }`，或在终端运行 `anvil agents run <name> --prompt "..."`：工具调用实时流式显示，
  审批和提问就地回答，这次运行会像其他会话一样被记录下来。
- **自有 agent。** 内核 vendored 自 pi（MIT）：工作区工具、权限模式与有序规则（`deny` 在
  `full-access` 下也生效）、检查点、`anvil diff`、`anvil undo`、可恢复可分叉的会话树、MCP 与 ACP
  双向、子代理与 worktree 委派。
- **内置网关。** 4 种客户端协议进、7 种上游协议出；`.anvil/gateway.json` 里的账户支持权重、并发、
  冷却、配额窗口和别名；`anvil usage` 给账本按模型计价。
- **不是**订阅池，也不是绕过服务商条款的办法——只池化你自己的 API key、`tokenCommand` 或服务商自己的
  设备登录。不是托管服务，也没有云中继。还没有签名的桌面 / 手机安装包（两者目前从源码构建）。
  Windows 上还没有沙箱。其余见
  [What Anvil is not](https://github.com/RickFang666/anvil/blob/main/README.md#what-anvil-is-not)，
  哪里落后于其他工具见
  [Where Anvil is behind](https://github.com/RickFang666/anvil/blob/main/docs/COMPARISON.md#where-anvil-is-behind)。

## 什么内容发到哪里

| 你想…… | 发到 |
| --- | --- |
| 问怎么用，或者报告在你的机器上跑不通 | **Q&A**（请标记为问题，这样答案可以被采纳） |
| 提功能建议或方向性讨论 | **Ideas** —— 先说你想完成什么，再说怎么做 |
| 分享配置、教程、脚本或截图 | **Show and tell** |
| 其他和 Anvil 有关的话题 | **General** |
| 报告可复现的 bug | [Issues](https://github.com/RickFang666/anvil/issues)，用 bug 模板 |
| 报告安全问题 | 按 [SECURITY.md](https://github.com/RickFang666/anvil/blob/main/SECURITY.md) 私下报告，不要公开发帖 |

## 怎么提问才能最快得到回答

请附上：

1. **版本**：`anvil --version`（或 `npx @anvil-agent/cli --version`），以及操作系统。
2. **你运行的完整命令**，以及 `.anvil/config.json`、`.anvil/gateway.json` 或 `anvil route` 输出里相关的那部分。
3. **`anvil doctor --cwd <你的项目>` 的输出**——它会检查 node、配置、模型访问、网关与路由、git、沙箱和
   MCP，通常能直接指出缺了什么。
4. **你期望什么、实际发生了什么**——报错那一行，有 `--debug` 输出就一起贴上。
5. **不要粘贴任何 API key 或 token**；贴会话记录前先去掉隐私内容。

很多时候最快的回复就是一句"先跑一下 `anvil doctor`"——能省我们双方一个来回。

## 路线图与参与贡献

- [ROADMAP.zh-CN.md](https://github.com/RickFang666/anvil/blob/main/ROADMAP.zh-CN.md) —— 已经交付的
  和接下来按顺序要做的事。
- [CONTRIBUTING.zh-CN.md](https://github.com/RickFang666/anvil/blob/main/CONTRIBUTING.zh-CN.md) ——
  本地搭建、包结构、约定和 CI。
- 带 `good first issue` 标签的 issue 范围都划得很小，不需要读完整套代码就能上手；想认领就在 issue 下留言。

谢谢你来。文档里如果有写错或漏掉的地方，那也是 bug——请告诉我们。
```
