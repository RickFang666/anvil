# 命令导览

[English](COMMANDS.md) | 简体中文

每条命令配一行说明，按第一次上手时大致会用到的顺序排列。`anvil --help` 列出每条命令的参数。

## 试一试

```bash
pnpm install
pnpm typecheck
pnpm test

# 不需要密钥，也不需要配置：对着一个脚本化的上游跑完一整轮
pnpm anvil demo

# 同样的一轮，在浏览器里：客户端在 http://127.0.0.1:8788/app/，直到 Ctrl+C
pnpm anvil demo --ui

# 起步用的 .anvil/config.json、.anvil/.gitignore 与 AGENTS.md，再看本次运行会读到什么
pnpm anvil init --cwd .tmp-m0
pnpm anvil config --cwd .tmp-m0
pnpm anvil prices --cwd .tmp-m0

# 跑之前先体检：node、配置、模型通路、git、沙箱、MCP
pnpm anvil doctor --cwd .tmp-m0

# 终端 1：脚本化的上游（前两次请求对第一个账户限流，随后回放固定脚本）
pnpm mock-upstream

# 终端 2：挡在它前面的网关（存在 .tmp-m0/.anvil/gateway.json 时就服务它）
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0

# 终端 3：内核，通过网关对话
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts then read it back"
node scripts/assert-session.mjs .tmp-m0

# 网关在这些请求上花了多少，按账户与模型分列——重启之后也还在
pnpm anvil usage

# 池现在长什么样：谁在承载请求，谁被晾在一边
pnpm anvil pool
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799 --cwd .tmp-m0 --route round-robin

# 只读运行：能看不能改，写入会被拒绝，磁盘上不会留下文件
pnpm anvil run --cwd .tmp-m0 --prompt "create hello.ts" --permission read-only

# plan 模式：只读调研并给出计划，写入与命令都被拒绝
pnpm anvil run --cwd .tmp-m0 --prompt "plan the refactor" --permission plan

# .anvil/gateway.json 里的路由组沿目标顺序故障转移，必要时跨服务商：
# "groups": { "fast": [{ "account": "a", "model": "m1" }, { "account": "b", "model": "m2" }] } -> 模型名 "group/fast"

# 把被放行的命令关进本机提供的沙箱，或者没有沙箱就拒绝启动
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox auto
pnpm anvil run --cwd .tmp-m0 --prompt "build it" --sandbox required

# 交互式会话：每行一轮，/help 看命令，Ctrl+C 取消正在进行的一轮
pnpm anvil chat --cwd .tmp-m0

# 项目在 .anvil/commands 里定义的斜杠命令，以及同一份清单的数据形式
pnpm anvil commands --cwd .tmp-m0
pnpm anvil commands --cwd .tmp-m0 --json

# 项目在 .anvil/subagents 里定义的子代理档案，以及同一份清单的数据形式
pnpm anvil subagents --cwd .tmp-m0
pnpm anvil subagents --cwd .tmp-m0 --json

# 一次在这个终端关掉之后继续干活的运行，以及它做了什么
pnpm anvil run --background --cwd .tmp-m0 --prompt "build it"
pnpm anvil jobs --cwd .tmp-m0
pnpm anvil jobs logs <id> --cwd .tmp-m0 --follow

# 浏览器界面 http://127.0.0.1:8788：会话、对话记录、事件与就地审批
pnpm anvil ui --cwd .tmp-m0

# 让手机用一次性配对码配对，而不是手写静态 token
pnpm anvil ui --cwd .tmp-m0 --host 0.0.0.0 --pair

# 通过 stdio 把工作区工具暴露给别的 agent
pnpm anvil mcp --cwd .tmp-m0

# 项目配置的语言服务器里，哪些能应答握手
pnpm anvil lsp --cwd .tmp-m0
pnpm anvil lsp --cwd .tmp-m0 --json

# 让编辑器通过 stdio 上的 Agent Client Protocol 驱动 Anvil
pnpm anvil acp --cwd .tmp-m0

# 委派时可以交给 worktree 的外部 agent（见 .anvil/config.json）
pnpm anvil agents --cwd .tmp-m0

# 从预设注册表里加一个，再证明它能应答握手
pnpm anvil agents add codex --cwd .tmp-m0
pnpm anvil agents check --cwd .tmp-m0

# 把一个提示词直接交给配置好的外部 agent（经 ACP），按项目的权限模式与规则运行，
# 并像其它运行一样记成一个会话
pnpm anvil agents run codex --prompt "add a test for the parser" --cwd .tmp-m0 --permission approval-required

# 让一个已经装好的 agent 改走你用 `anvil gateway` 起的网关，之后再把配置放回去
pnpm anvil route claude --model mock-anthropic --home .tmp-home
pnpm anvil route claude --home .tmp-home --restore

# 续跑会话、从会话分叉、列出会话、回放某个会话的事件
pnpm anvil run --cwd .tmp-m0 --prompt "now add a test" --resume <session-id>
pnpm anvil run --cwd .tmp-m0 --prompt "try it another way" --fork <session-id> --fork-entry <entry-id>
pnpm anvil sessions --cwd .tmp-m0
pnpm anvil events <session-id> --cwd .tmp-m0

# 把会话变成别处也能读的东西：Markdown 对话记录，或条目与事件的 JSON 导出
pnpm anvil export <session-id> --cwd .tmp-m0
pnpm anvil export <session-id> --cwd .tmp-m0 --json
pnpm anvil import session.json --cwd .tmp-m0

# 找出聊过某件事的会话
pnpm anvil search "hello.ts" --cwd .tmp-m0

# 一个会话交出去的所有委派，列成一张表
pnpm anvil delegations <session-id> --cwd .tmp-m0

# 上一次运行改了什么，以及把其中一个文件恢复原样
pnpm anvil checkpoints --cwd .tmp-m0
pnpm anvil diff --cwd .tmp-m0
pnpm anvil undo --cwd .tmp-m0 --id 1

# 窗口足够小且不保留近期原文时就会压缩：旧的轮次变成一条摘要条目
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --context-window 4000 --keep-recent 0

# 让整个前缀缓存一小时，或者完全不打断点
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --cache-ttl long
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-prompt-cache

# 花掉 5 万 token 就停，或者按模型单价花掉一美元就停
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-tokens 50000
pnpm anvil run --cwd .tmp-m0 --prompt "refactor everything" --budget-cost 1 --cost-input 3 --cost-output 15

# 限流或出错的服务商可以多问四次，或者一次都不重试
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --max-retries 4
pnpm anvil run --cwd .tmp-m0 --prompt "keep going" --resume <session-id> --no-retry

# 用不了的参数只回一行拒绝；加 --debug 才带堆栈
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus
pnpm anvil run --cwd .tmp-m0 --prompt "hello" --sandbox bogus --debug

# 不经网关直接连服务商：base URL 与协议都由预设决定
pnpm anvil providers
OPENAI_API_KEY=... pnpm anvil run --cwd .tmp-m0 --prompt "hello" --provider openai --model gpt-5

# 一次运行可以读网页、搜索网络；--no-web 会把两个工具都拿走
pnpm anvil run --cwd .tmp-m0 --prompt "read https://example.com and say what it is about"
pnpm anvil run --cwd .tmp-m0 --prompt "research the release notes" --no-web

# 一次运行能看见 --image 指名的图片，以及 read 工具返回的任何图片
pnpm anvil run --cwd .tmp-m0 --prompt "what is wrong in this screenshot?" --image shot.png
pnpm anvil run --cwd .tmp-m0 --prompt "compare these two" --image before.png --image after.png

# 一次运行自己维护一份待办清单，并在清单变化时打印出来；--no-todos 会把这个工具拿走
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser and make the tests pass"
pnpm anvil run --cwd .tmp-m0 --prompt "port the parser" --no-todos

# 自己跑起来的运行：加一条、看它下次什么时候跑、启动到期的，或者留下来等
pnpm anvil schedule add nightly --every 1h --prompt "run the tests and fix what fails" --cwd .tmp-m0
pnpm anvil schedule --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0
pnpm anvil schedule run --cwd .tmp-m0 --loop
```

只验证协议转换，不启动内核：

```bash
curl.exe -s http://127.0.0.1:8787/v1/models
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/messages \
  -H "content-type: application/json" -d "@fixtures/messages-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/chat/completions \
  -H "content-type: application/json" -d "@fixtures/chat-stream.json"
curl.exe -N -s -X POST http://127.0.0.1:8787/v1/responses \
  -H "content-type: application/json" -d "@fixtures/responses-stream.json"
```
