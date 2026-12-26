# 客户端

[English](CLIENT.md) | 简体中文

`anvil ui` 在 `/app/` 下提供一个客户端：每个会话一段对话，走控制 API，用 React 写成、由 Vite 构建。这一页
讲怎么打开它、每一部分做什么、它走哪些路由，以及另一个程序——桌面外壳、手机、你自己的脚本——怎么驱动
同一套 API。

## 打开它

```bash
anvil ui --cwd <项目目录>      # 然后打开 http://127.0.0.1:8788/app/
```

`@anvil-agent/ui` 包里带着构建好的客户端，所以装好的 `anvil ui` 不加参数就提供它，并打印它的地址。
`--assets <目录>` 可以提供另一份构建，`--port <端口>` 换端口，而只要 `--host` 不是回环地址，就必须给
`--token <令牌>`：此后 `/api` 下的每条路由都要带上 `Authorization: Bearer <令牌>`。客户端自己的文件不需要
令牌，因为浏览器得先加载它们才可能带上令牌，而且它们不含任何工作区数据。服务带着客户端时，`/` 会把你送到
`/app/`；不带客户端时，`/` 上提供的是一个内置单页，所以旧版本的包也打得开。

`anvil ui --pair` 增加配对码：服务打印 `[ui] pair: ABCD-EFGH (valid 5 min) at …`，手机 App（或任何客户端）
用这个一次性配对码调用 `POST /api/pair/claim` 换一个设备令牌——令牌以哈希形式存在 `.anvil/devices.json`，
可以吊销。开了 `--pair` 后，非回环的 `--host` 不再需要静态 `--token`；`/api` 下每条路由接受静态令牌或任意已配对
的设备令牌。

从克隆的仓库里，先用 `pnpm build:client` 把 `clients/web` 构建到 `apps/ui/client`；`pnpm -C clients/web dev`
则由 Vite 提供客户端，并把 `/api` 转发给 8788 端口上的服务。

## 桌面外壳

`clients/desktop` 就是那个外壳：一个 Tauri 2 窗口，问你要连哪个 `anvil ui`，记住答案，然后显示那个服务
在 `/app/` 下提供的客户端。它自己不跑 agent——内核、网关与工作区都留在 CLI 启动的那个进程里——也不带
客户端的副本，所以外壳与服务版本不同也照样对得上。

```bash
pnpm anvil ui --cwd <项目目录>              # 终端 1：服务，以及它提供的客户端
cd clients/desktop/src-tauri && cargo run   # 终端 2：外壳
```

窗口会问服务的地址，服务带 `--token` 启动时还会问令牌；两者都记在应用自己配置目录下的
`connection.json` 里，所以下次启动已经填好，删掉那个文件就会重新问。它需要 Rust 工具链，在 Windows 上
还需要 Windows 11 自带的 WebView2 运行时。`tauri.conf.json` 里打包是关的，等发布时再定图标与签名。

## 客户端显示什么

| 部分 | 做什么 |
| --- | --- |
| 对话 | 会话的一行行内容：你发的话、随流到达的回答（它的推理折叠在后面）、接连而来并折叠成一组的工具调用（展开看参数、补丁与结果）、这次运行的审批与提问，以及它发出的提示。你不往回滚，它就跟着最新一行；滚走了，一个按钮把你带回去。 |
| 输入框 | 发起一次运行，或者给正在干活的运行发消息——`steer` 让它转向，`followUp` 等它当前这一轮结束。模型与权限模式在它旁边选，并会记住；运行维护的待办清单就在它上面。 |
| 会话 | 工作区的每个会话，按新旧排序、按天分组，标题可检索。 |
| 面板 | 这个会话改了什么（按文件给出 diff，最新一个检查点一键撤销）、工作区的文件（一次一个目录、一个文本文件），以及这个会话花掉的 token 与费用。 |
| 网关控制台 | 标题栏里的网关按钮把主区域切到网关控制台：**Agents** 把 Claude Code、Codex CLI、Gemini CLI 或 OpenCode 指向网关，或把配置放回去；**Accounts** 增删改 `.anvil/gateway.json` 里的账户，密钥放在环境变量或内联；**Routing** 设置账户池的策略与冷却，并显示实时池与密钥状态；**Usage** 按账户与模型显示网关花掉的 token 与请求。保存的修改在网关支持热重载时立即生效。 |

`Ctrl+B` 收起会话，`Ctrl+J` 收起面板，`Ctrl+I` 聚焦输入框，`Esc` 停掉运行。地址栏带着
`?session=<id>`，所以刷新或一个链接会回到同一个会话；`?run=<id>` 单独跟随一次运行。打开一个仍被别的
运行占着的会话时，客户端会接上那次运行而不是被拒绝；服务已经不保留的帧，它会说明丢了哪些，并给一个
重新加载。

## 控制 API

客户端做的每一件事都是下面这些路由之一，与客户端同源。

| 做什么 | 路由 |
| --- | --- |
| 服务的状态 | `GET /api/state`——工作区、一次运行默认的模型与权限模式，以及会话列表。 |
| 发起运行 | `POST /api/runs`，请求体 `{ prompt, model?, permissionMode?, resume?, fork?, forkEntry?, images?, agent? }`，应答 `201 { runId }`；要继续的会话正在干活时应答 `409 { error, runningRunId }`。`agent` 写 `.anvil/config.json` 的 `agents` 里某个外部 agent 的名字：这次运行经 ACP 驱动它而不是内核，帧、审批、取消与会话记录都和普通运行一样（会话的模型记为 `{ provider: "acp", model: <名字> }`）。 |
| 外部 agent | `GET /api/agents`——工作区配置的外部 agent（`{ agents: [{ name, description? }] }`），供输入框的 agent 选择器使用。 |
| 它保留的运行 | `GET /api/runs`、`GET /api/runs/<id>`——每次运行被问了什么、现在如何、还留着哪些帧。 |
| 跟随一次运行 | `GET /api/runs/<id>/stream?since=<n>`——server-sent events，从序号 `n` 起。 |
| 停止运行 | `POST /api/runs/<id>/cancel`。 |
| 排队一条消息 | `POST /api/runs/<id>/messages`，请求体 `{ text, mode?: "steer" \| "followUp" }`，应答 `202 { id, mode }`。`steer` 让运行转向，`followUp` 等它当前这一轮结束。 |
| 回答审批 | `POST /api/runs/<id>/approvals/<aid>`，请求体 `{ decision: "allow" \| "deny", scope?: "once" \| "session", comment? }`；`session` 让这个工具与效果在这个会话里不再询问。 |
| 回答提问 | `POST /api/runs/<id>/asks/<qid>`，请求体 `{ answer? }`；不回答，运行就按它自己假定的继续。 |
| 会话 | `GET /api/sessions`、`GET /api/sessions?q=<文本>`、`GET /api/sessions/<id>/tail?since=<n>`、`GET /api/sessions/<id>/transcript?entry=<id>`——从根到该条目的分支，每条都带自己的 id——以及 `GET /api/sessions/<id>/todos`、`/delegations` 与 `/usage`。 |
| 模型 | `GET /api/models`——网关提供哪些模型；没有网关时，就是服务启动时用的那一个。 |
| 检查点 | `GET /api/checkpoints?session=<id>`、`GET /api/checkpoints/diff?session=<id>`、`POST /api/checkpoints/undo`，请求体 `{ session, id? }`。 |
| 文件 | `GET /api/files?path=<路径>` 列一个目录，`GET /api/file?path=<路径>` 读一个文本文件。 |
| 任务 | `GET /api/jobs`、`GET /api/jobs/<id>`、`GET /api/jobs/<id>/log`、`POST /api/jobs/<id>/cancel`。 |
| 定时计划 | `GET /api/schedule`。 |
| 网关 | `GET /api/gateway/health`、`/api/gateway/models`、`/api/gateway/usage`、`/api/gateway/pool`，以及 `POST /api/gateway/pool/refresh`，请求体 `{ id? }`。 |
| 网关控制台 · 配置 | `GET /api/gateway/config`——`.anvil/gateway.json` 的账户（不含密钥：只给出 `apiKeyEnv` 的名字与 `hasKey` 是否已设置）、路由策略、冷却、路由组、服务商预设，以及网关是否在应答。`PUT /api/gateway/config`，请求体 `{ route?, cooldownSeconds?, groups?, accounts }`：校验、写文件，并让运行中的网关重载；应答 `{ config, applied }`。路由组就是 `group/<名字>` → 一串有序的 `{ account, model }` 目标，请求按顺序沿它们故障转移，必要时跨服务商。 |
| 配对 | `GET /api/pair/status`、`POST /api/pair/claim`（请求体 `{ code, name? }` → `{ token, device }`）；带令牌时：`GET /api/devices`、`DELETE /api/devices/<id>`、`POST /api/pair/code`（再生成一个配对码）。 |
| 网关控制台 · agent | `GET /api/gateway/agents`——四个可路由的 agent、各自的配置文件、是否已路由，以及网关提供的模型。`POST /api/gateway/agents/<name>/route`（请求体 `{ model }`）把它指过来；`POST /api/gateway/agents/<name>/restore` 把配置放回去。`POST /api/gateway/reload` 让网关重新读取账户。 |

被拒绝时，应答带上状态码，请求体是 `{"error": "..."}`。

## 一次运行的流

一次运行的帧有 `text`（`{ delta }`）、`tool`（`{ toolCallId, toolName, phase?, args?, result?, isError?, durationMs? }`）、
`domain`（`{ type, ... }`，这次运行对会话做了什么）、`approval`（`{ id, tool, effect?, mode?, params? }`）、
`approval-resolved`（`{ id, decision, scope, comment?, auto? }`，审批是怎么了结的——会话已经放行过、不需要人回答时带
`auto`）、`queue`（`{ id, text, mode }`，运行干活时客户端发来的消息）、`ask`（`{ id, question, choices? }`）、`result`、
`error`（`{ message }`）与 `end`（`{ status, sessionId?, error? }`）。每一帧都把服务给它的序号写进事件的 `id`，所以断了流的
客户端只要请求 `since=<它读到的最后一个序号>` 就能拿到之后的帧；一次运行摘要里的 `firstSeq` 与 `lastSeq` 说明它还留着
哪些帧，`droppedThrough` 是服务已经不再保留的最大序号。客户端要了服务已经丢掉的帧时，会先收到一帧 `gap`（`{ from, to }`），
而不是悄悄漏掉它们。

审批与提问会一直挂着这次运行，直到客户端回答，所以一个既不显示审批也不显示提问的客户端，会让运行干等。

## 用程序驱动它

`@anvil-agent/client-api` 就是控制 API 的带类型客户端：每条路由是一个方法，一次运行的帧以事件到达。

```ts
import { createClient, httpTransport } from "@anvil-agent/client-api";

const client = createClient(httpTransport({ base: "http://127.0.0.1:8788" }));
const { runId } = await client.startRun({ prompt: "what does this project do?" });

await client.followRun(
	runId,
	0,
	(event) => {
		if (event.kind === "text") process.stdout.write(event.delta);
		if (event.kind === "approval") console.log(`\n${event.approval.tool} wants to run`);
	},
	AbortSignal.timeout(120_000),
);
```

- `httpTransport({ base, token?, fetch? })` 在浏览器或 Node 里通过 HTTP 访问服务，服务带令牌启动时就把令牌
  带上；它用自己的解析器读流，所以被切断成两半的帧会留到后半段到达。被拒绝时抛出 `ApiError`，带上状态码
  与服务发来的消息。
- `Transport` 是外壳替换的那道缝：桌面或手机交进自己的 `json` 与 `stream`，它上面的客户端一行都不用改。
- `parseRunEvent(event, data)` 读一帧，不认识的帧保留为 `other`，所以更新的服务不等于坏掉的服务；一帧
  不该是那个样子时抛出 `FrameError`。
- `SseParser` 把流的文本变成完整的帧：留下半截的一帧，合并多行 `data`，跳过心跳那条注释，并取走服务给
  帧编的 `id`。

## 代码在哪

- `clients/web`——客户端：`src/client.ts` 用 `@anvil-agent/client-api` 把它建起来，`src/store.ts` 放它
  显示的东西，`src/components` 下每一部分一个文件，样式用 Tailwind。打包产物不含内联脚本与内联样式，
  这正是服务的内容安全策略所允许的。
- `packages/client-api`——带类型的客户端、它的 HTTP 传输与帧解析器，以及 `conversation.ts`：客户端显示
  的那些行，是对一次运行的帧与一份会话记录的纯 reducer。
- `apps/ui`——服务端：`/api` 下的控制 API、`/app/` 下客户端的文件，以及不带客户端的构建在 `/` 上提供的
  内置单页。
- `clients/desktop`——包住客户端的 Tauri 2 外壳：`shell/` 是连接界面，`src-tauri/` 是应用、它的窗口与
  两个命令。
- `experiments/nsh-client`——走同一套 API 的原生 Rust 客户端，作为实验保留。

## 接下来

手机客户端会加载这同一个客户端，而不是抄一份；[ROADMAP.zh-CN.md](../ROADMAP.zh-CN.md) 列出了计划的
先后顺序。
