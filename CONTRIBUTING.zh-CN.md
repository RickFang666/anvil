# 参与贡献 Anvil

[English](CONTRIBUTING.md) | 简体中文

感谢参与。Anvil 是一个 TypeScript 单体仓库：一个 agent 内核、一个做协议转换的模型网关，以及围绕
它们的若干包。本页覆盖如何跑起来、如何改动、如何让改动被合并。

## 环境要求

- Node.js 22.17 或更新版本
- pnpm（版本见 `packageManager`，`corepack enable` 会自动选用）
- git —— worktree 委派与两个测试套件都依赖它
- Rust 工具链，只在构建 `clients/desktop` 的桌面外壳时需要

## 开始

```bash
pnpm install
pnpm typecheck
pnpm test
```

不接真实 provider 也能驱动内核：起一个脚本化的上游，再在它前面起一个网关。

```bash
pnpm mock-upstream                                          # 终端 1
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799   # 终端 2
pnpm anvil run --cwd .tmp-dev --prompt "create hello.ts then read it back"   # 终端 3
```

`pnpm anvil doctor --cwd <dir>` 会告诉你一个工作区在跑之前还缺什么。

## 代码放在哪

| 路径 | 放什么 |
| --- | --- |
| `packages/protocol`、`packages/schema` | 共享领域类型；JSON Schema 构造与校验。 |
| `packages/llm` | 规范化的请求/响应/流结构、线格式互转、适配层注册表、provider 预设。 |
| `packages/agent-core`、`packages/tools` | agent 循环与工作区工具。 |
| `packages/session`、`packages/compaction` | 会话树、事件日志、自动压缩。 |
| `packages/gateway` | 账户、路由、故障转移、协议转换、模型切换闸门。 |
| `packages/server` | 单次运行的组装根。 |
| `packages/*`（其余） | 一个包一件事：policy、memory、skills、deferral、codemode、extensions、worktrees、mcp、config。 |
| `apps/cli` | `anvil` 命令：只做参数解析与终端输出。 |
| `packages/client-api` | `anvil ui` 控制 API 的带类型客户端：每条路由一个方法、流解析器、外壳可以替换的传输层。 |
| `clients/web` | `anvil ui` 在 `/app/` 下提供的 React 客户端。`pnpm build:client` 把它构建到 `apps/ui/client`；`pnpm -C clients/web dev` 由 Vite 提供客户端，并把 `/api` 转发给 8788 端口上的服务。 |
| `clients/desktop` | 包住这个客户端的 Tauri 2 外壳：`cargo run --manifest-path clients/desktop/src-tauri/Cargo.toml` 就能对着跑着的 `anvil ui` 启动它。它不属于 `pnpm typecheck` 与 `pnpm test`，CI 单独构建它。 |
| `experiments` | 保留但不发布的东西：这里的内容不构建、不测试、不发布。 |
| `test` | 每个特性一个 Vitest 文件；`fixtures` 与 `scripts` 放测试和演示共用的东西。 |
| `vendor` | 从 pi 复制来的代码（MIT）。不要在这里改，去上游改或在外面包一层。 |

新能力就是 `packages/` 下的一个新包，接进 `packages/server`，再由 `apps/cli` 暴露。CLI 要保持
薄：它只解析参数和打印，决定都在包里。

## 约定

- TypeScript 严格模式、ES 模块、相对导入写 `.ts` 后缀、开发时没有构建步骤：`pnpm build` 只产出发布用的 `dist`。
- 缩进用 Tab，双引号，分号，具名导出。
- 注释写“为什么”，不写“是什么”；重复代码的注释会在评审里被删掉。
- 没有先开 issue 就不要新增运行时依赖，内核要保持小。
- 测试必须离线且确定：用本地 HTTP 服务器与临时目录，绝不连真实 provider，绝不走网络。
- 任何行为变化都要同时更新 `README.md` 与 `README.zh-CN.md`，以及 `docs/` 下描述它的那一页。

## 提交与 PR

- 一个 commit 只做一件事；标题用祈使句（“Add grep and glob tools”）。
- 不要给 commit 加“由 AI 生成”或 co-author 之类的尾注。
- 推送前跑 `pnpm typecheck`、`pnpm build:client` 与 `pnpm test`；CI 会在 Linux 与 Windows 上各跑一遍，并单独构建桌面外壳。
- PR 说明改了什么、为什么改，并勾选模板里的检查项。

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

## 反馈问题

用 bug 模板开 issue，附上 `anvil doctor --cwd <dir>` 的输出和你运行的完整命令。不要粘贴任何
API key，附上对话记录前请先脱敏。

## 许可证

Anvil 采用 MIT 许可证。参与贡献即表示你同意你的贡献以同样的条款授权；见 `LICENSE`，`NOTICE`
里列出了来自 pi 的部分。
