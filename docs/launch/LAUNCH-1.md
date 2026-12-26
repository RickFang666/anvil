# Launch #1 — the complete kit (W2)

Everything needed to post Anvil on launch day: Show HN, three subreddits, an X thread, five
Chinese-language posts, prepared answers to the critiques that will come, and a launch-day
checklist. Nothing here has been posted anywhere. Edit the copy to your own voice before posting —
plain, first-person and specific beats polished.

- **When:** Tuesday–Thursday, 8–10 a.m. Pacific (11 a.m.–1 p.m. Eastern, 00:00–02:00 Beijing).
  Chinese channels: the same evening, 20:00–22:00 Beijing time.
- **Order:** Show HN first (it sets the frame), then the X thread within the hour, then Reddit
  posts spaced 2–3 hours apart (never the same text twice), Chinese posts that evening.
- **One narrative, three proofs** (ROADMAP-V2 §4): the 10-second hook is the gateway (pool keys →
  429 failover → priced ledger); the first lines after the hook show the control plane (host Claude
  Code / Codex / Gemini CLI / OpenCode beside Anvil's own MIT agent; unified sessions, checkpoints
  and undo, permission rules; web / desktop / mobile clients; run a configured outside agent from
  the web client with live tool calls and in-place approvals). Proof is
  [docs/EVIDENCE.md](../../docs/EVIDENCE.md), [bench/README.md](../../bench/README.md) and the
  honest [What Anvil is not](../../README.md#what-anvil-is-not) /
  [Where Anvil is behind](../../docs/COMPARISON.md#where-anvil-is-behind).

---

## 0. Before you post: the release gate and claims checklist

Do not post until every box is true **on the published tag** you are announcing. Every sentence in
this kit is written against the repository as of 2026-12-26; a claim that is only true in `main` is
marked below.

- [ ] **0.2.0 (or later) is on npm** and a clean machine can run `npx -y @anvil-agent/cli@0.2.0 demo --ui`
      and see the client at `http://127.0.0.1:8788/app/` within 60 seconds, and
      `npm i -g @anvil-agent/cli && anvil demo --ui` does the same.
- [ ] **The dual-account demo works**: `anvil demo --ui` shows two pooled accounts, the first
      answers 429 once, Gateway → Routing shows it cooling and Gateway → Usage shows the failed
      attempt beside the requests the second account served. (This is W2 work; the published
      `demo.ts` must be the dual-account version, not the single-account one.)
- [ ] **docs/EVIDENCE.md exists and is linked**; the overhead numbers you quote are copied from
      it (or from a fresh `node bench/overhead.mjs` run on the release commit — say which machine
      and Node version). If EVIDENCE.md is not ready, drop the p50/p95 sentence rather than
      quoting bench/README.md's sample run as if it were EVIDENCE.md.
- [ ] **Outside-agent runs in the web client** (`POST /api/runs` with `{ prompt, agent }`, the
      agent picker in the composer, live tool calls and in-place approvals) are in the tag you are
      announcing. They are in `main` as of 2026-12-26 and planned for 0.3.0. If the tag does not
      have them yet, use the fallback sentence in §6 instead of the claim.
- [ ] **Docker image** `ghcr.io/<org>/anvil` is pushed, if you mention Docker. If it is not, do not
      mention Docker.
- [ ] **The repository URL is final** (`github.com/RickFang666/anvil` today, or
      `github.com/anvil-agent/anvil` after the org move — see `METADATA.md` §8). Replace every
      `REPO_URL` placeholder below with the final URL before posting.
- [ ] **Issue #1 is answered and closed; the eight `good first issue`s are open; the welcome post
      is pinned** (`METADATA.md` §6–§7). People will click through within minutes.
- [ ] **Screenshots are the ones in `docs/screenshots/`** (refreshed 2026-12-26) and
      `docs/assets/social-preview.png` is uploaded.
- [ ] **You can reproduce the two demos yourself, once, on a clean directory**, right before
      posting: `npx -y @anvil-agent/cli@<version> demo --ui`, and the 5-minute
      [POOL-CLAUDE-CODE.md](../../docs/POOL-CLAUDE-CODE.md) flow with two real keys.
- [ ] **You are reachable for the next 6 hours** and will answer every substantive comment within
      24 hours.

Placeholder used below: `REPO_URL` = the repository URL.

**Facts you may quote, and their source**

| Claim | Where it is true |
| --- | --- |
| 4 client protocols in (Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, Gemini generateContent), 7 upstream dialects out (+ Bedrock Converse, Cohere Chat v2, Mistral) | README, `packages/llm/src/wire/` |
| Pool: `order`, `round-robin`, `least-used`, `weighted`; `weight`, `maxConcurrent`, cooldown or `retry-after`, `quota` windows, `aliases`; 429/5xx benches the account; `x-anvil-account` response header | README, docs/POOL-CLAUDE-CODE.md |
| `anvil route claude|codex|gemini|opencode --model <id>` rewrites only the gateway settings, backs up as `.anvil-backup`, `--restore` puts it back | docs/POOL-CLAUDE-CODE.md, `anvil route` output |
| `anvil usage` prices the ledger from `.anvil/prices.json` (`anvil prices --sync`, default source models.dev) or `prices` in `.anvil/config.json`; list prices, not a bill | README, docs/COMPARISON.md |
| Six outside-agent presets over ACP: Claude Code, Codex CLI, GitHub Copilot CLI, Gemini CLI, Goose, OpenCode | `packages/acp-client/src/registry.ts`, docs/ACP.md |
| Outside agents run under the project's permission mode and rules (`deny` wins even in `full-access`), approvals and questions in place, recorded as a session | README, docs/EVIDENCE.md |
| Own kernel vendored from pi (MIT), two runtime dependencies (`diff`, `partial-json`), no native modules, no telemetry | README, NOTICE |
| Clients: web (`anvil ui`), Tauri 2 desktop shell (from source), React Native + Expo phone app (from source, Expo Go), one control API (`@anvil-agent/client-api`) | README, docs/CLIENT.md |
| 825 passing tests in 74 files, offline (`pnpm test`, 2026-12-26) | re-run `pnpm test` before quoting a number |
| Gateway overhead, same-protocol forwarding, offline scripted upstream: added p50 0.59–0.83 ms, added p95 0.75–1.72 ms across the 4 client protocols in JSON and streaming (Windows 11, Node v22.17.0, 2026-12-26; budget 50 ms); cross-protocol translation is not measured | docs/EVIDENCE.md §4, `node bench/overhead.mjs` |

---

## 1. Show HN

HN titles are capped at 80 characters. The title says what it is; no superlatives, no "revolutionary",
no "free Claude".

**Primary title (72 characters):**

> Show HN: Anvil – control plane for coding agents with a built-in gateway

Alternates (pick one, do not A/B in the same day):

- `Show HN: A local gateway that pools keys and meters Claude Code, Codex, OpenCode` (80 — the
  gateway hook first, if you would rather lead with the 10-second demo)
- `Show HN: Run Claude Code, Codex and OpenCode behind one local gateway` (69)
- `Show HN: Anvil – run Claude Code, Codex, Gemini CLI and OpenCode in one place` (77)

**URL field:** `REPO_URL`

**Body (text):**

```text
Anvil is an open-source control plane for coding agents with a built-in local gateway. I built it
because I wanted to run Claude Code, Codex and OpenCode on the same repos with keys from different
providers (Anthropic, DeepSeek, Kimi, OpenRouter), and I could not answer three questions: which
account just got rate limited, what did this week cost per account, and which rules apply when an
agent other than the one I wrote is the one editing files.

The 10-second version is the gateway. Two API keys in .anvil/gateway.json, `anvil route claude
--model fast`, and Claude Code talks to one local URL: the first account answers 429, the gateway
benches it and the same request goes to the second, the response carries x-anvil-account, and
`anvil usage` prints a priced ledger per account and model. No key needed to watch it happen:

    npx -y @anvil-agent/cli demo --ui

That starts a scripted upstream with two pooled accounts (the first answers 429 once) and serves
the client at http://127.0.0.1:8788/app/ (pass --open to launch your browser): Gateway → Routing
shows the cooling account while Gateway → Usage shows the failed attempt next to what the second
account served. It is a temporary directory, nothing leaves your machine.

The gateway is one module, not the whole product. The rest is a control plane and an agent of its
own:

- Host the agents you already use beside Anvil's own. `anvil agents add claude` (also codex, gemini,
  copilot, goose, opencode) configures the agent over ACP. In the web client, pick that agent in the
  composer instead of "Anvil agent" — or POST /api/runs with { prompt, agent } — and its tool calls
  stream live in the same conversation, approvals and questions are answered in place, and the run
  is recorded as a session like any other. `anvil agents run <name> --prompt "..."` does the same
  from a terminal.
- One policy over your agent and outside agents. Four permission modes and one ordered list of
  allow/deny/ask rules over tool, path and command; a deny rule refuses even in full-access, and the
  event log names the rule. Every write is checkpointed: `anvil diff`, `anvil undo`.
- Own agent kernel, vendored from pi (MIT): read/write/edit/bash/glob/grep, subagents, worktree
  delegation, MCP and ACP in both directions, LSP diagnostics, sessions you can resume, fork, search
  and export, compaction, memory and skills. Two runtime dependencies (diff, partial-json), no
  telemetry.
- One control API behind a web client, a Tauri 2 desktop shell and a React Native/Expo phone app.
- The gateway itself: four client protocols in (Anthropic Messages, OpenAI Chat, OpenAI Responses,
  Gemini generateContent), seven upstream dialects out (those plus Bedrock Converse, Cohere Chat v2,
  Mistral); a pool with weights, concurrency, cooldown, quota windows and aliases; a gateway console
  (Agents, Accounts, Routing, Usage) in the same client.

What it is not, before you ask:

- Not a subscription pool. It pools only your own API keys, a tokenCommand that mints a fresh key,
  or a provider's own device sign-in. It does not read Claude Code's or Codex's login state or
  imitate OAuth clients, and it will not get you free Claude.
- Not a hosted service or a cloud relay: loopback by default, --host 0.0.0.0 needs --token, no
  telemetry.
- Not an installed app yet: the desktop shell and phone app build from source, and there are no
  signed installers, push notifications or QR pairing yet.
- Not a finished Orca or T3 Code replacement: no Slack/Linear/GitHub bots, no one-click commit/push/PR,
  no TUI.
- No sandbox on Windows; --sandbox auto is opt-in Seatbelt/bubblewrap on macOS and Linux.
- Not a bill: usage is priced at list rates from your price table, not what your provider charged.

I also wrote down where other tools are ahead: docs/COMPARISON.md has a "Where Anvil is behind"
section next to the feature tables. The four proofs (429 failover with usage, a deny rule stopping an
outside agent, undo, and gateway overhead p50/p95 from `node bench/overhead.mjs`) are in
docs/EVIDENCE.md, each with the command and raw output.

Stack: TypeScript monorepo (pnpm), Node 22.17+, MIT. The repo has 825 offline tests across 74 files;
CI runs typecheck, the client build and the tests on Linux and Windows.

I'll be here all day. What I would most like to hear: does "gateway + control plane in one" match
how you actually run agents, and what breaks first when you try it on your own repo?
```

**First comment (post immediately after submitting, as the author):**

```text
Links, since the post is long:

- Repo: REPO_URL
- 60-second zero-key demo: npx -y @anvil-agent/cli demo --ui  (or npm i -g @anvil-agent/cli)
- Pool your Claude Code keys in 5 minutes: REPO_URL/blob/main/docs/POOL-CLAUDE-CODE.md
- Evidence (429 failover + ledger, deny rule on an outside agent, undo, gateway overhead):
  REPO_URL/blob/main/docs/EVIDENCE.md
- Comparison and "Where Anvil is behind": REPO_URL/blob/main/docs/COMPARISON.md
- Good first issues: REPO_URL/issues?q=label%3A%22good+first+issue%22

One thing the README says that I want to repeat here: `anvil route claude` only makes Claude Code
talk to the gateway (pool, failover, ledger). Anvil's permission rules apply to its own agent and to
outside agents it drives over ACP — when you pick Claude Code in the client's composer or run
`anvil agents run claude`, not when Claude Code talks to the gateway directly.
```

### Prepared answers to likely critiques

Answer fast, short, without defensiveness. If a comment is right, say so and link the file or open
an issue. Never argue a benchmark you have not run.

**"How is this different from T3 Code / Orca / Magpie / LiteLLM?"**

> - **T3 Code and Orca** are control planes that drive agents through your existing logins. Anvil
>   has the same ambition — host Claude Code, Codex, Gemini CLI, OpenCode; one session history;
>   web/desktop/mobile — and adds three things they do not have: a key pool with 429 failover and a
>   priced ledger, one rule engine over Anvil's own agent *and* outside agents driven over ACP, and
>   checkpoints/undo for every write. Orca is Electron-first and Yolo by default; Anvil is
>   server-first (one control API behind browser, Tauri shell and phone app) and deny-wins by
>   default. Where T3/Orca are ahead: T3 has one-click PRs and more hosted agents, Orca has 40+ CLIs,
>   bots and parallel orchestration views. That is in "Where Anvil is behind".
> - **Magpie** is a local gateway and agent-config host that pools subscriptions and rewrites ~100
>   agent configs. It has no agent, sessions, checkpoints or rules, and it pools subscription
>   sessions, which its own AGENTS.md flags as a ToS risk. Anvil pools only your own API keys /
>   tokenCommand / device login, and the gateway is one module next to a kernel and a control plane.
>   Where Magpie is ahead today: routing groups, privacy masking, far more config rewriters.
> - **LiteLLM** is a Python proxy for OpenAI-format APIs: many providers, virtual keys, budgets,
>   enterprise spend tracking. Anvil is a local Node CLI aimed at coding agents: four client
>   protocols in, seven upstream dialects out, `anvil route` for four installed agents with backup
>   and restore, a console, and the ledger lives beside the agent kernel and its sessions. Where
>   LiteLLM is ahead: provider breadth, hosted proxy mode, virtual keys/RBAC, team spend tracking.
>   If you need those, use LiteLLM.

**"ToS? Is this a way to get free Claude / pool my Claude Pro subscription?"**

> No. Anvil pools only your own API keys (billed by your provider), a `tokenCommand` that mints a
> fresh key, or a provider's own device sign-in (`anvil login <account>`). It does not touch
> Claude Pro/Max or ChatGPT subscription sessions, does not read Claude Code's or Codex's login
> files, and does not imitate an OAuth client. `anvil route claude` edits only the base URL/model
> settings in Claude Code's own config file, keeps a `.anvil-backup` and `--restore` puts it back.
> Pooling several of your own API keys is still subject to your provider's terms — don't use it to
> get around limits you agreed to. The README says this under "What Anvil is not".

**"Why not a TUI?"**

> Anvil is web-first on purpose: one control API (`@anvil-agent/client-api`) serves the browser
> client, the Tauri desktop shell, the React Native phone app and scripts. A full TUI is not on the
> roadmap; `anvil chat` exists for terminal sessions, and Claude Code, Codex and OpenCode already
> have excellent TUIs — Anvil can host them instead of competing with them.

**"Is it free?"**

> MIT. Free to use, self-host, modify and embed; no account, no paid tier, no hosted service, no
> telemetry. You pay your model providers directly. The desktop shell and phone app are free too,
> but you build them from source today — there are no signed installers yet.

**"Does the deny rule really apply to Claude Code?"**

> Only when Anvil is driving it. When you pick Claude Code in the client's composer, or run
> `anvil agents run claude`, or hand it a worktree with `delegate`, the agent runs over ACP and its
> reads, writes, commands and permission requests go through Anvil's mode and rules — a deny rule
> refuses even in full-access and the event log names the rule (docs/EVIDENCE.md reproduces it).
> When you only run `anvil route claude`, Claude Code talks to the gateway directly; Anvil sees
> HTTP requests (pool, failover, ledger) and cannot see or block tool calls. That distinction is in
> the README.

**"Why ACP instead of PTY scraping?"**

> ACP gives structured tool calls and real permission requests, so approvals can be answered in
> place and the policy can decide before the write happens. Each preset carries its install and
> sign-in command, and `anvil agents check` proves the handshake without sending a prompt or
> spending anything.

**"Security: can other devices on my LAN / the internet reach it?"**

> Loopback by default (`127.0.0.1`). `anvil ui --host 0.0.0.0` refuses to start without `--token`
> (a shared token, plain HTTP — fine on your LAN, not beyond it). For anything outside your LAN use
> Tailscale or SSH; there is no cloud relay, no pairing code or QR flow yet (next on the roadmap),
> and no telemetry.

**"Does it work on Windows?"**

> Yes for the CLI, the client and the gateway — CI runs on Linux and Windows. `anvil route` writes
> the Windows config paths. The one real gap is the OS sandbox: `--sandbox auto` uses Seatbelt on
> macOS and bubblewrap on Linux, and on Windows it reports that it cannot enforce one. A Windows
> sandbox is an open research issue (good first issue #3).

**"The demo is scripted — is the 429 failover real?"**

> The demo uses a scripted upstream on purpose, so you can see the whole path with no key. With
> real keys, `docs/POOL-CLAUDE-CODE.md` and the first proof in `docs/EVIDENCE.md` reproduce the
> same failover: two accounts serving one model, the first returns 429, the request is served by
> the second, `x-anvil-account` names it and `anvil usage` prices both attempts.

**"How much overhead does the gateway add?"** (numbers from docs/EVIDENCE.md §4; re-run and update
if the release commit differs)

> `node bench/overhead.mjs` runs offline against a scripted upstream, interleaves direct and
> gateway requests, and reports added p50/p95 per protocol; it fails if any added p50 is over 50 ms.
> On Windows 11 with Node 22.17 the added latency was 0.59–0.83 ms at p50 and 0.75–1.72 ms at p95
> across the four client protocols in JSON and streaming mode (EVIDENCE.md §4). That is
> same-protocol forwarding on loopback — it does not measure cross-protocol translation, network
> latency, failover or agent task quality; Anvil does not claim benchmark scores against other
> agents.

**"Another wrapper / AI-written slop?"**

> Fair question to ask of any new repo. What is real: the kernel is vendored from pi (MIT, credited
> in NOTICE), the gateway, policy, sessions and clients are TypeScript in this repo with 825
> offline tests, CI on Linux and Windows, and every feature claim links to a command you can run.
> What is not done yet is listed in "Where Anvil is behind" and the roadmap, and the maintainer
> answers every issue and PR.

**"What about routing groups / privacy masking / more providers / more agents?"**

> Not yet. Routing groups across providers and optional masking are planned after the client work
> (ROADMAP.md); provider presets and outside-agent presets are deliberately small, data-only
> contributions — two of the good first issues.

---

## 2. Reddit

Reddit is where drive-by promotion gets removed. Read each subreddit's rules and its self-promotion
policy on the day (they change), check whether the account meets its age/karma thresholds, and
follow the norms below. Post as a **text post** with the links in the body, disclose authorship in
the first two lines, and answer comments as the author. Never post the same text to two subs.

**Shared rules for all three:**

- Disclose: "I built this" / "I'm the author" in the first lines. No pretending to be a user.
- Lead with the problem and what you tried; put the repo link after the substance.
- One sub per day at most; space posts 2–3 hours; reply to every comment for 6 hours.
- If a mod removes a post, do not repost it — message the mods once, politely.
- Do not argue about upvotes; do not delete critical comments.

### r/ClaudeAI

Norms: the sub is for Claude users and is strict about self-promotion and about anything that looks
like "free Claude". Frame it as a tool you built for your own Claude Code workflow, disclose, give
the value first (key pooling, switching Claude Code to other providers' keys, the usage ledger,
hosting Claude Code in a client with checkpoints and undo), and keep the "not a subscription pool"
point explicit. A "Guide" or "Discussion" flavored post does better than a bare launch.

**Title:**

> I built a local gateway + client for Claude Code: pool your own API keys, fail over on 429, see what each key spent

**Body:**

```text
I'm the author of Anvil (MIT, open source). I run Claude Code on several repos with more than one
Anthropic key plus DeepSeek / Kimi / GLM / OpenRouter keys, and I wanted three things it doesn't
give me on its own: a 429 on one key doesn't stop my session, I can see what each account actually
spent, and I can point Claude Code at a different provider's key without hand-editing
~/.claude/settings.json every time.

What it does for Claude Code specifically:

- Pool your own keys. Accounts live in .anvil/gateway.json and name the env var that holds the key.
  Two accounts serving the same model or alias are a pool: a 429 or 5xx benches one for the cooldown
  (or its retry-after) and the request goes to the next; the response says who served it
  (x-anvil-account). Weights, a concurrency cap and daily/hourly quotas are per account.
- Run Claude Code on other providers' keys. The gateway translates Anthropic Messages to the
  upstream's own protocol (OpenAI Chat/Responses, Gemini, Bedrock, Cohere, Mistral), so Claude Code
  can talk to a DeepSeek, Kimi (Moonshot), GLM (Zhipu) or OpenRouter account by asking for one model
  name or alias.
- Point Claude Code at it with one command: `anvil route claude --model fast`. It writes only the
  gateway settings into ~/.claude/settings.json, keeps the old file as settings.json.anvil-backup,
  and `anvil route claude --restore` puts it back. (codex, gemini and opencode work the same way.)
- See the bill: every attempt lands in a local ledger, and `anvil usage` prices it per account and
  model from a price table (anvil prices --sync reads models.dev). It is list prices, not your
  provider's invoice.
- The rest of Anvil: a local client (web, plus a Tauri desktop shell and an Expo phone app you
  build from source) where you can also pick Claude Code itself as the agent to run — it drives it
  over ACP with tool calls streaming live, approvals in place, checkpoints and `anvil undo`, and
  one allow/deny/ask rule list that a deny rule enforces even in full-access. Anvil also has its own
  MIT agent (vendored from pi) if you want to try something other than Claude Code.

What it is not: it does not pool Claude Pro/Max subscription sessions, does not read Claude Code's
login, does not imitate OAuth, and will not get you free Claude. Only your own API keys. Pooling
multiple keys you own is still subject to Anthropic's terms — don't use it to dodge limits you
agreed to.

Try it with no key: `npx -y @anvil-agent/cli demo --ui` (a scripted upstream, two pooled accounts,
the first answers 429 once — open Gateway → Routing and Usage to see the failover and the ledger).
Real keys, 5 minutes: docs/POOL-CLAUDE-CODE.md.

Repo: REPO_URL — there's a "What Anvil is not" section and a "Where Anvil is behind" section in
docs/COMPARISON.md; I'd rather you read those before deciding. Feedback very welcome, especially
from people with two keys and a rate limit that keeps hitting.
```

### r/ChatGPTCoding

Norms: tool showcases are welcome if they are substantive and disclosed; the audience uses Codex
CLI, Claude Code, Cursor, Aider and local models. Lead with Codex CLI and the control-plane story,
show the honest limits, invite "what would make you switch" feedback. No "free API" framing.

**Title:**

> Anvil: open-source control plane for coding agents with a built-in local gateway (host Claude Code / Codex / Gemini CLI / OpenCode, pool keys, 429 failover, priced ledger)

**Body:**

```text
I'm the author. Anvil is an MIT TypeScript project that started as a local gateway for my own
Claude Code + Codex setup and grew a control plane around it:

- Host the agents you already use beside Anvil's own MIT agent. `anvil agents add claude|codex|gemini|copilot|goose|opencode` configures each over ACP (install, sign-in and handshake check included). In the web client you pick the agent in the composer — or POST /api/runs with { prompt, agent } — and its tool calls stream live in the same conversation, approvals/questions are answered in place, and the run is saved as a session. From a terminal: `anvil agents run codex --prompt "..."`.
- One policy for all of them. Permission modes + one ordered allow/deny/ask rule list over tool, path and command; a deny rule wins even in full-access and the event log names the rule. Every write is checkpointed (anvil diff / anvil undo).
- Built-in local gateway. Four client protocols in (Anthropic Messages, OpenAI Chat, OpenAI Responses, Gemini generateContent), seven upstream dialects out (plus Bedrock Converse, Cohere Chat v2, Mistral). Accounts in .anvil/gateway.json with weight, maxConcurrent, cooldown, quota windows, aliases. A 429/5xx benches the account and the request moves on; x-anvil-account says who served it; `anvil usage` prices the ledger per account and model.
- `anvil route codex --model <id>` (also claude, gemini, opencode) points an installed agent at the gateway and backs up its config; `--restore` puts it back. Codex CLI can run on a non-OpenAI account through the gateway's protocol translation.
- Clients: browser client (anvil ui), a Tauri 2 desktop shell and a React Native/Expo phone app, all on one control API (@anvil-agent/client-api).

Zero-key demo: `npx -y @anvil-agent/cli demo --ui` — scripted upstream, two pooled accounts, first answers 429 once; the client shows the cooling account in Gateway → Routing and the failover in Usage.

Honest limits: not a subscription pool (own API keys / tokenCommand / device login only — no reading Codex or Claude Code logins, no OAuth imitation); no signed desktop/mobile installers yet; no TUI; no one-click PR flow or Slack/Linear bots; no Windows sandbox; usage is list-price, not a bill. Details: README "What Anvil is not" and docs/COMPARISON.md "Where Anvil is behind".

Repo: REPO_URL · 5-minute key-pool guide: docs/POOL-CLAUDE-CODE.md · evidence with raw output: docs/EVIDENCE.md

What would make this useful in your setup, and what's missing before you'd switch from your current Codex/Claude Code workflow? Happy to answer anything.
```

### r/LocalLLaMA

Norms: allergic to wrappers, cloud hype and self-promo without participation; strongly favors
local-first, no telemetry, self-hosted, OpenAI-compatible endpoints (Ollama, vLLM, LM Studio).
Frame as a self-hosted local gateway + control plane that works with local OpenAI-compatible
servers as accounts, disclose authorship up front, do not oversell, and check the sub's rules on
self-promotion (many subs ask you to use a weekly thread or to have prior participation — if in
doubt, post it as a comment in the weekly self-promotion/"what are you working on" thread instead
of a top-level post).

**Title:**

> Anvil: a local, self-hosted gateway + control plane for coding agents (works with local OpenAI-compatible endpoints, no telemetry, MIT)

**Body:**

```text
I'm the author. Anvil is an MIT, self-hosted gateway and client for coding agents. It is not a
model and not a cloud service: everything runs on your machine, binds to 127.0.0.1 by default, and
has no telemetry or account.

Why it might fit a local setup:

- Local endpoints are just accounts. .anvil/gateway.json entries are { protocol, baseUrl, models,
  apiKeyEnv } — point an account at Ollama / vLLM / LM Studio / llama.cpp's OpenAI-compatible server
  (protocol openai-chat-completions) and clients that only speak Anthropic Messages or OpenAI
  Responses can reach it through the gateway's protocol translation (4 client protocols in, 7
  upstream dialects out: OpenAI Chat/Responses, Anthropic, Gemini, Bedrock, Cohere, Mistral).
- One URL for several backends. A pool of accounts serving one model name with weights,
  concurrency, cooldown, quotas and aliases; a 429/5xx benches the account and the request fails
  over; `anvil usage` keeps a priced ledger per account and model (prices from your own table —
  list prices, not a bill).
- Point installed agents at it: `anvil route claude|codex|gemini|opencode --model <id>` rewrites
  only the gateway settings, keeps a backup, `--restore` puts it back.
- It also has its own MIT agent kernel (vendored from pi: tools, sessions, checkpoints/undo,
  permission rules, MCP + ACP both directions, LSP diagnostics, subagents) and a local client —
  browser, plus Tauri desktop shell and Expo phone app you build from source — where you can run
  Anvil's agent or a configured outside agent (Claude Code, Codex, Gemini CLI, OpenCode, Goose,
  Copilot over ACP) with live tool calls and in-place approvals. Two runtime deps (diff,
  partial-json), Node 22.17+.

Try it with no key and no model: `npx -y @anvil-agent/cli demo --ui` (scripted upstream, two
pooled accounts, the first answers 429 once; the client shows the failover in Gateway → Routing /
Usage).

Honest limits: the gateway's protocol matrix covers text/streaming and tool calls, not every
provider feature (audio, embeddings, some cache fields); no routing groups across providers or
privacy masking yet; no sandbox on Windows (opt-in Seatbelt/bubblewrap elsewhere); no installed
apps yet. README "What Anvil is not" and docs/COMPARISON.md "Where Anvil is behind" say the rest.
It does not pool subscriptions — own API keys or a local endpoint only.

Repo: REPO_URL · Evidence (429 failover, deny rule, undo, gateway overhead p50/p95):
docs/EVIDENCE.md

If you run a local OpenAI-compatible server behind coding agents, I'd like to know which endpoint
and which agent — that's the setup I most want to make sure works.
```

---

## 3. X / Twitter thread

Six posts. Attach the screenshot or the 15-second GIF named in each post
(`docs/screenshots/*.png`, `docs/assets/social-preview.png`). Keep the repo link in post 1 and post 6
(the algorithm buries link-only posts; put the link in the last post too).

**1/** (attach: `docs/screenshots/gateway-routing.png` or the 15-second GIF of `demo --ui`)

> You already run Claude Code, Codex, Gemini CLI or OpenCode — and juggle keys across Anthropic,
> DeepSeek, Kimi, GLM, OpenRouter.
>
> I built Anvil: an open-source control plane for coding agents with a built-in local gateway.
>
> 10-second hook: pool your keys → 429 → automatic failover → priced ledger. 🧵

**2/** (attach: `docs/screenshots/gateway-usage.png`)

> The gateway is one module. Two keys in `.anvil/gateway.json` → `anvil route claude --model fast`
> → the first account answers 429, gets benched, the request goes to the second, and
> `anvil usage` shows what each account spent.
>
> 4 client protocols in, 7 upstream dialects out. Claude Code can run on a DeepSeek / Kimi / GLM /
> OpenRouter key.

**3/** (attach: `docs/screenshots/client.png`)

> The rest is the control plane. Host Claude Code, Codex, Gemini CLI, OpenCode, Goose or Copilot
> over ACP beside Anvil's own MIT agent.
>
> Pick the agent in the web composer (or POST /api/runs { prompt, agent }): tool calls stream live,
> approvals are answered in place, the run is saved as a session.
>
> One allow/deny/ask rule list applies to both — a deny rule wins even in full-access. Every write
> is checkpointed: `anvil diff`, `anvil undo`.

**4/** (attach: `docs/screenshots/gateway-agents.png`)

> `anvil route claude|codex|gemini|opencode` points an installed agent at the gateway, backs up its
> config, and `--restore` puts it back. The gateway console in the client: Agents, Accounts,
> Routing (live pool, cooldown, key refresh), Usage — edits hot-reload a running gateway.

**5/** (attach: `docs/screenshots/mobile-conversation.png` + `docs/screenshots/client-files.png`)

> One control API (@anvil-agent/client-api) behind a web client, a Tauri 2 desktop shell and a
> React Native / Expo phone app — sessions, live runs, approvals, gateway.
>
> Own kernel vendored from pi (MIT): MCP + ACP both ways, LSP diagnostics, subagents, worktree
> delegation, compaction, memory. 2 runtime deps. No telemetry.

**6/**

> What it is NOT:
> · not a subscription pool (own API keys / tokenCommand / device login only — no free Claude)
> · not hosted, no cloud relay, loopback by default
> · no signed installers yet; no TUI; no Windows sandbox; list prices, not a bill
>
> Try it with zero keys: `npx -y @anvil-agent/cli demo --ui`
> MIT · REPO_URL

**Single-tweet alternative (if you skip the thread):**

> Anvil: open-source control plane for coding agents with a built-in local gateway. Host Claude
> Code, Codex, Gemini CLI and OpenCode beside Anvil's own MIT agent — one workspace, checkpoints
> and undo, rules, web/desktop/mobile clients — plus pool keys, 429 failover and a priced ledger.
> `npx -y @anvil-agent/cli demo --ui` · REPO_URL

---

## 4. 中文渠道

统一口径（所有中文帖一致）：**Anvil 是一个开源的 coding agent 控制平面，内置本地网关。** 10 秒钩子是网关
（多 key 池化 → 429 自动切换 → 计价账本）；紧接着展示控制平面（把 Claude Code、Codex、Gemini CLI、OpenCode
和 Anvil 自己的 MIT agent 放进同一个工作区；统一会话、检查点/撤销、权限规则；Web / 桌面 / 手机客户端；在
Web 客户端里直接运行配置好的外部 agent，工具调用实时可见、审批就地完成，脚本里是
`POST /api/runs { prompt, agent }`）。所有帖子都写清楚"不是什么"：不池化订阅、不是"免费 Claude"、不是托管服务、
还没有签名安装包、Windows 没有沙箱、账本是牌价不是账单。

链接用最终仓库地址 `REPO_URL`（中文文档：`REPO_URL/blob/main/README.zh-CN.md`、
`docs/POOL-CLAUDE-CODE.zh-CN.md`、`docs/COMPARISON.zh-CN.md`）。

### V2EX · 分享创造

V2EX 的规矩：自荐必须在标题标注「分享创造」，一个项目不要重复发；正文给足信息、直接贴链接；被吐槽就接着，
不要删帖或小号顶帖。建议节点：分享创造。

**标题：**

> [分享创造] Anvil：把 Claude Code / Codex / Gemini CLI / OpenCode 放进一个控制平面，内置本地网关（key 池化 / 429 切换 / 计价账本）

**正文：**

```text
Anvil 是一个开源的 coding agent 控制平面（MIT，TypeScript），内置一个本地网关。项目刚发布 0.2.0，想请大家试试、拍砖。

先说 10 秒能验证的钩子——网关：
· 两把 key 写进 .anvil/gateway.json，anvil route claude --model fast，Claude Code 只认一个本地地址；
· 第一把 key 回 429，网关把它冷却，同一个请求落到第二把，响应头 x-anvil-account 说明是谁服务的；
· anvil usage 按账户和模型打出计价账本（anvil prices --sync 从 models.dev 读牌价，或自己在 config 里写价格）。
· 4 种客户端协议进（Anthropic Messages / OpenAI Chat / OpenAI Responses / Gemini generateContent），7 种上游协议出（另有 Bedrock Converse、Cohere Chat v2、Mistral）。Claude Code 可以直接跑在 DeepSeek / Kimi / GLM / OpenRouter 的 key 上。
· 还支持 anvil route codex / gemini / opencode，改配置前自动备份，--restore 一键还原。

但网关只是其中一块。大头是控制平面 + 自有 agent：
· 把已有的 agent 托管进来：anvil agents add claude|codex|gemini|copilot|goose|opencode 通过 ACP 配置好（含安装、登录、握手检查 anvil agents check）。在 Web 客户端的输入框里选中它（或脚本 POST /api/runs { prompt, agent }），工具调用实时流式显示，审批和提问就地回答，这次运行照常落成会话；终端里是 anvil agents run <name> --prompt "..."。
· 一套权限规则管所有 agent：四种权限模式 + 有序的 allow / deny / ask 规则（按工具、路径、命令），deny 在 full-access 下也生效；每次写入都有检查点，anvil diff / anvil undo。
· 自有内核 vendored 自 pi（MIT）：读写改文件、bash、子代理、worktree 委派、MCP 与 ACP 双向、LSP 诊断、可恢复可分叉的会话树、自动压缩、memory / skills。内核只有 2 个运行时依赖，无遥测。
· 同一套控制 API（@anvil-agent/client-api）背后是 Web 客户端、Tauri 2 桌面壳和 React Native / Expo 手机端（后两者目前从源码构建）。

不需要任何 key 就能看完整流程：
  npx -y @anvil-agent/cli demo --ui
会起一个脚本化的上游和两个池化账户（第一个先回一次 429），在 http://127.0.0.1:8788/app/ 打开客户端；切到 Gateway → Routing 能看到第一个账户在冷却，Gateway → Usage 能看到那次失败的尝试和第二个账户实际服务的请求。临时目录，不联网。

不是什么（先写清楚）：
· 不池化订阅、不模拟 OAuth、不读 Claude Code / Codex 的登录态，只池化你自己的 API key / tokenCommand / 服务商自己的设备登录；不是"免费 Claude"。
· 不是托管服务，没有云中继；默认只监听 127.0.0.1，--host 0.0.0.0 必须带 --token。
· 还没有签名的桌面 / 手机安装包；没有 TUI；没有 Slack / Linear / GitHub bots 和一键 PR；Windows 上还没有沙箱。
· anvil usage 是牌价估算，不是你服务商的账单。

哪里还落后于别人（对比 T3 Code / Orca / Magpie / LiteLLM 等）写在 docs/COMPARISON.zh-CN.md 的「Where Anvil is behind」里。

仓库：REPO_URL
5 分钟上手指南（两把 key → 网关 → anvil route claude → 429 → anvil usage）：REPO_URL/blob/main/docs/POOL-CLAUDE-CODE.zh-CN.md
证据（双账户 429 切换 + 账本、外部 agent 被 deny 规则拦下、anvil undo、网关转发开销 p50/p95）：REPO_URL/blob/main/docs/EVIDENCE.md

想听的真实反馈：你平时用哪个 agent、几把 key？跑 demo 或真实 key 时哪一步先卡住？
```

### 即刻

即刻的风格：短句、第一人称、口语化，图比字重要。配图顺序：social-preview.png、
gateway-routing.png、gateway-usage.png、client.png。不要放外链在正文第一行，链接放评论区。

**正文：**

```text
给 Claude Code、Codex、Gemini CLI、OpenCode 做了一个"控制平面"：Anvil。

先说最爽的一点：两把 API key 放进本地网关，第一把 429 了，请求自动切到第二把，`anvil usage` 还能看到每个账户花了多少。不需要 key 就能看：`npx -y @anvil-agent/cli demo --ui`。

然后才是大头——它把这些 agent 和 Anvil 自己的 MIT agent 放进同一个工作区：统一会话、检查点 / undo、一套 allow / deny 规则（deny 在 full-access 下也拦得住）、Web + 桌面 + 手机客户端。在 Web 里选中 Claude Code，工具调用实时刷出来，审批就地点。

不是订阅池，不是"免费 Claude"，只池化你自己的 API key。MIT 开源，没有遥测。

试完来评论区骂我，尤其是 429 那段。
```

**评论区第一条：**

```text
仓库：REPO_URL
中文 README：REPO_URL/blob/main/README.zh-CN.md
5 分钟上手：REPO_URL/blob/main/docs/POOL-CLAUDE-CODE.zh-CN.md
```

### Linux.do

Linux.do 对开源、自托管、技术细节友好，反感硬广和空话。帖子写清楚架构、怎么跑、隐私与边界，自荐身份放第一行；
分类建议「开发调优」或「搞七捻三」里合适的一个（按发帖时版块实际规则选），标签可带 `开源`、`AI`。

**标题：**

> 【开源自荐】Anvil：开源的 coding agent 控制平面 + 内置本地网关（key 池化 / 429 故障转移 / 计价账本，MIT，无遥测）

**正文：**

```text
我是作者，来自荐一个刚发 0.2.0 的开源项目 Anvil（MIT，TypeScript）。一句话：一个本地控制平面，把 Claude Code、Codex、Gemini CLI、OpenCode 和 Anvil 自己的 agent 放进同一个工作区，并且内置一个本地网关负责池化 key、429 自动切换和计价账本。

【为什么做】
我自己同时用 Claude Code、Codex 和 OpenCode，手里有 Anthropic 和 DeepSeek / Kimi / GLM / OpenRouter 的几把 key。三个问题一直没答案：哪把 key 刚被限流了？这周每个账户花了多少？换一个 agent 干活时，权限规则还算不算数？

【10 秒验证：网关】
· .anvil/gateway.json 里写账户（只写 apiKeyEnv 环境变量名，文件里没有密钥），同模型的账户自动成池：weight、maxConcurrent、cooldown、quota 窗口、aliases；
· anvil route claude --model fast 只改 Claude Code 配置里指向网关的那几项，原文件备份成 .anvil-backup，--restore 还原；codex / gemini / opencode 同理；
· 上游 429 / 5xx → 账户冷却（尊重 retry-after）→ 请求落到下一个账户，响应头 x-anvil-account 写明是谁服务的；
· 4 种客户端协议进（Anthropic Messages、OpenAI Chat、OpenAI Responses、Gemini generateContent），7 种上游协议出（另加 Bedrock Converse、Cohere Chat v2、Mistral）；
· anvil usage 按账户和模型打出计价账本（anvil prices --sync 读 models.dev，或 .anvil/config.json 里写 prices）。

【控制平面与自有内核】
· anvil agents add claude|codex|gemini|copilot|goose|opencode 通过 ACP 配置外部 agent；在 Web 客户端输入框里选它（或 POST /api/runs { prompt, agent }），工具调用实时流式显示、审批就地完成、会话照常落盘；终端里 anvil agents run <name> --prompt "..."；
· 外部 agent 的读写和命令走 Anvil 的权限模式与规则：deny 在 full-access 下也生效，事件日志会写出是哪条规则；
· 自有内核 vendored 自 pi（MIT，NOTICE 里有署名）：工具、检查点 / anvil diff / anvil undo、可 resume / fork / search / export 的会话树、MCP 与 ACP 双向、LSP 诊断、子代理、worktree 委派、压缩、memory / skills；运行时依赖只有 diff 和 partial-json；
· 一套控制 API（@anvil-agent/client-api）背后：Web 客户端、Tauri 2 桌面壳、React Native / Expo 手机端（后两者目前从源码构建）；网关控制台（Agents / Accounts / Routing / Usage）就在同一个客户端里，保存后 POST /admin/reload 热重载运行中的网关。

【零 key 试一下】
  npx -y @anvil-agent/cli demo --ui
脚本化上游 + 两个池化账户（第一个先回一次 429），打开 http://127.0.0.1:8788/app/；Gateway → Routing 看冷却，Gateway → Usage 看账本。临时目录，不联网。真实 key 的 5 分钟流程见 docs/POOL-CLAUDE-CODE.zh-CN.md。

【隐私与边界】
· 默认只绑 127.0.0.1；--host 0.0.0.0 必须带 --token（明文 HTTP，只建议局域网；外网请走 Tailscale / SSH，没有云中继）；
· 无遥测、无账号、无 Anvil 服务器；API 不回传密钥；
· 不池化订阅、不模拟 OAuth、不读厂商 CLI 登录态，只用自己的 API key / tokenCommand / 服务商设备登录；
· 还没有签名的桌面 / 手机安装包，没有 TUI，没有一键 PR，Windows 上没有沙箱；anvil usage 是牌价不是账单。

【测试与对比】
825 个离线测试（74 个文件，pnpm test），CI 在 Linux 和 Windows 上跑 typecheck、客户端构建和测试；网关转发开销基准在 bench/overhead.mjs（node bench/overhead.mjs，可离线复现）。和 T3 Code / Orca / Magpie / LiteLLM 的区别以及我们落后在哪，写在 docs/COMPARISON.zh-CN.md 的「Where Anvil is behind」。

仓库：REPO_URL
证据：REPO_URL/blob/main/docs/EVIDENCE.md

欢迎直接在这里拍砖，issue 区有 8 个 good first issue。
```

### 掘金

掘金是技术文章平台：标题不夸张，正文要有结构、代码和可复现的步骤，营销味越轻越好；文末可以放仓库链接和
"利益相关：作者"。建议标签：开源、TypeScript、AI、Agent。

**标题：**

> 给 Claude Code 写一个本地网关，顺手做成 coding agent 控制平面：Anvil 0.2 架构与上手

**正文（Markdown）：**

```markdown
> 利益相关：我是 Anvil 的作者。项目 MIT 开源，刚发布 0.2.0。

## 为什么要再做一套

我同时用 Claude Code、Codex 和 OpenCode，手里有几把不同厂商的 API key。日常有三个问题：

1. 一把 key 被 429 了，会话就卡住；
2. 这周每个账户、每个模型到底花了多少，没有一张按账户拆开的账；
3. 换一个 agent 干活，权限规则、检查点、撤销这些"护栏"就换了实现。

Anvil 的拆法是三层：**控制平面 + 客户端**（大头）、**自有 agent 内核**、**内置本地网关**（一块，不是全部）。
10 秒能看懂的是网关；真正想留下人的是控制平面。

## 第一层：网关（10 秒钩子）

`.anvil/gateway.json` 只写环境变量名，不落密钥：

```json
{
  "route": "weighted",
  "cooldownSeconds": 60,
  "accounts": [
    { "id": "anthropic-a", "provider": "anthropic", "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com", "apiKeyEnv": "ANTHROPIC_API_KEY",
      "models": ["claude-sonnet-4-5"], "aliases": { "fast": "claude-sonnet-4-5" },
      "weight": 2, "maxConcurrent": 4,
      "quota": { "window": "day", "maxTokens": 2000000, "maxRequests": 500 } },
    { "id": "anthropic-b", "provider": "anthropic", "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com", "apiKeyEnv": "ANTHROPIC_API_KEY_2",
      "models": ["claude-sonnet-4-5"], "aliases": { "fast": "claude-sonnet-4-5" } }
  ]
}
```

```bash
anvil gateway --cwd <project>                  # 127.0.0.1:8787
anvil route claude --model fast                # 只改 ~/.claude/settings.json 里指向网关的项，原文件备份为 .anvil-backup
anvil usage                                    # 按账户和模型计价（anvil prices --sync 读 models.dev）
anvil route claude --restore                   # 还原
```

关键点：

- 同模型（或同别名）的账户自动成池，四种策略：`order` / `round-robin` / `least-used` / `weighted`；
- 上游 429 / 5xx → 按 `retry-after` 或 `cooldownSeconds` 冷却该账户 → 请求顺延到下一个，响应头 `x-anvil-account` 标出实际服务的账户；
- 4 种客户端协议进（Anthropic Messages、OpenAI Chat、OpenAI Responses、Gemini generateContent），7 种上游方言出（再加 Bedrock Converse、Cohere Chat v2、Mistral），所以 Claude Code 可以跑在 DeepSeek / Kimi / GLM / OpenRouter 的 key 上；
- 账本 `.anvil/gateway-usage.jsonl` 跨重启保留；`anvil usage` 输出的是牌价估算，不是服务商账单。

## 第二层：控制平面与客户端

- `anvil agents add claude|codex|gemini|copilot|goose|opencode` 把外部 agent 以 ACP 方式配好；`anvil agents check` 只做握手、不花钱；
- Web 客户端输入框里选 agent（或 `POST /api/runs { "prompt": "...", "agent": "claude" }`）：工具调用实时流式进入同一个会话，审批 / 提问就地回答，运行记录照常落成 session；终端里是 `anvil agents run <name> --prompt "..."`；
- 外部 agent 的读写、命令和权限请求走 Anvil 的权限模式和有序规则（allow / deny / ask，按工具、路径、命令）；`deny` 在 `full-access` 下也生效；
- 一次控制 API（`@anvil-agent/client-api`）同时服务 Web、Tauri 2 桌面壳和 React Native / Expo 手机端；网关控制台（Agents / Accounts / Routing / Usage）在同一个客户端里，保存后 `POST /admin/reload` 热重载。

## 第三层：自有内核

内核 vendored 自 pi（MIT）：工作区工具（read / write / edit / bash / glob / grep）、检查点与 `anvil diff` / `anvil undo`、可 resume / fork / search / export 的会话树、MCP 与 ACP 双向、LSP 诊断、子代理与 worktree 委派、自动压缩、memory / skills / hooks。运行时依赖只有 `diff` 和 `partial-json`，无原生模块，无遥测。

## 零 key 复现

```bash
npx -y @anvil-agent/cli demo --ui
```

脚本化上游 + 两个池化账户（第一个先回一次 429），浏览器打开 `http://127.0.0.1:8788/app/`：Gateway → Routing 能看到第一个账户在冷却，Gateway → Usage 能看到失败的那次尝试和第二个账户服务的请求。

真实 key 的 5 分钟流程（含 DeepSeek / Kimi / GLM / OpenRouter 示例）：`docs/POOL-CLAUDE-CODE.zh-CN.md`。

## 边界与对比

- 不池化订阅、不模拟 OAuth、不读厂商 CLI 登录态；只用自己的 API key / tokenCommand / 服务商设备登录；
- 默认只绑 127.0.0.1，`--host 0.0.0.0` 必须配 `--token`；没有云中继；
- 还没有签名的桌面 / 手机安装包、没有 TUI、Windows 上没有沙箱；
- 对比 T3 Code / Orca / Magpie / LiteLLM 的差异和落后项：`docs/COMPARISON.zh-CN.md` 的「Where Anvil is behind」。

## 仓库与证据

- 仓库：REPO_URL
- 证据（双账户 429 切换 + 账本、deny 规则拦下外部 agent、undo、网关转发开销 p50/p95）：REPO_URL/blob/main/docs/EVIDENCE.md
- 基准：`node bench/overhead.mjs`，离线可复现
- good first issue 8 个，欢迎认领

欢迎在评论区讨论：你现在的多 agent / 多 key 工作流是怎么管的？
```

### 知乎

知乎的风格：先回答问题本身，再自然带出项目；开头声明利益相关；优缺点都写，避免硬广。建议以「回答」形式发在相关问题上
（例如"如何管理 Claude Code 的多 API key / 限流问题？""有哪些好用的 coding agent 控制台 / 网关？"这类问题下），
或作为文章发布，标题用下面的。

**标题（文章）：**

> 如何用一个本地网关管理 Claude Code、Codex、OpenCode 的多把 API key？——Anvil 的设计与取舍

**正文：**

```markdown
> 利益相关：我是 Anvil 的作者，项目 MIT 开源，当前版本 0.2.0。下面既写它解决什么，也写它现在不解决什么。

如果你同时用 Claude Code、Codex、Gemini CLI、OpenCode，手里还有几把不同厂商的 API key，大概率遇到过三件事：

1. 某一把 key 触发 429，会话就停在那里；
2. 想知道每个账户、每个模型这周花了多少，只能自己去翻各家后台；
3. 换一个 agent 干活，权限规则、检查点、撤销这些护栏就得重新配一遍。

Anvil 的做法是把这三件事拆成三层：**内置本地网关**（入口）、**控制平面 + 客户端**（主体）、**自有 agent 内核**。

## 一、网关：多 key 池化、429 切换、计价账本

在项目里放一个 `.anvil/gateway.json`，每个账户只写 key 所在的环境变量名：

```json
{
  "accounts": [
    { "id": "anthropic-a", "provider": "anthropic", "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com", "apiKeyEnv": "ANTHROPIC_API_KEY",
      "models": ["claude-sonnet-4-5"], "aliases": { "fast": "claude-sonnet-4-5" } },
    { "id": "anthropic-b", "provider": "anthropic", "protocol": "anthropic-messages",
      "baseUrl": "https://api.anthropic.com", "apiKeyEnv": "ANTHROPIC_API_KEY_2",
      "models": ["claude-sonnet-4-5"], "aliases": { "fast": "claude-sonnet-4-5" } }
  ]
}
```

然后：

```bash
anvil gateway --cwd <project>
anvil route claude --model fast      # 只改 ~/.claude/settings.json 里指向网关的项，原文件备份；--restore 还原
anvil usage                          # 按账户与模型计价（anvil prices --sync 读 models.dev）
```

服务同一模型（或别名）的账户自动成池，支持权重、并发上限、冷却时间、配额窗口和别名。某个账户回 429 或 5xx，
网关把它冷却（尊重 `retry-after`），同一个请求顺延到下一个账户，响应头 `x-anvil-account` 写明实际服务的账户。
协议层面是 4 进 7 出：Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini generateContent
四种客户端协议进，另外支持 Bedrock Converse、Cohere Chat v2、Mistral 上游——所以 Claude Code 也能跑在
DeepSeek、Kimi、GLM、OpenRouter 的 key 上。`anvil route` 对 codex、gemini、opencode 同理。

## 二、控制平面：把已有 agent 放进同一个工作区

这部分是我认为比网关更有价值、也更难被替代的地方：

- 通过 ACP 托管 Claude Code、Codex CLI、Gemini CLI、OpenCode、Goose、Copilot（`anvil agents add <preset>`，附带安装、登录与握手检查）；
- 在 Web 客户端里选中某个 agent（或脚本调用 `POST /api/runs { prompt, agent }`），它的工具调用实时流式进入同一个会话，审批与提问就地回答，运行照常记录为会话；终端里用 `anvil agents run <name> --prompt "..."`；
- 外部 agent 的读、写、命令和权限请求走 Anvil 的权限模式和有序规则（allow / deny / ask，按工具、路径、命令匹配），`deny` 在 `full-access` 下也生效，事件日志会写明命中了哪条规则；
- 每次写入都有检查点，`anvil diff` 看改动，`anvil undo` 撤销；
- Web 客户端、Tauri 2 桌面壳、React Native / Expo 手机端共用一套控制 API（`@anvil-agent/client-api`）；网关控制台（Agents / Accounts / Routing / Usage）就在同一个客户端里。

需要说清楚一个边界：`anvil route claude` 只是让 Claude Code 通过网关发请求（池化、切换、账本）；Anvil 的权限规则作用于
它自己的 agent 以及它通过 ACP 驱动的外部 agent（客户端里选 agent、`anvil agents run`、`delegate`），而不是"直接连网关"的
Claude Code。

## 三、自有内核与取舍

内核 vendored 自 pi（MIT）：工作区工具、可 resume / fork 的会话树、检查点、压缩、MCP 与 ACP 双向、LSP 诊断、子代理与
worktree 委派。运行时依赖只有 `diff` 和 `partial-json`，没有原生模块，没有遥测，默认只监听 127.0.0.1。

明确不做的事：

- **不池化订阅**，不模拟 OAuth，不读 Claude Code / Codex 的登录态——只用自己的 API key、`tokenCommand` 或服务商自己的设备登录。它不是"免费 Claude"。
- 不做托管服务或云中继；`--host 0.0.0.0` 必须配 `--token`，外网请走 Tailscale / SSH。
- 还没有签名的桌面 / 手机安装包，没有 TUI，没有 Slack / Linear / GitHub bots 和一键 PR，Windows 上还没有沙箱。
- `anvil usage` 是按牌价估算，不是你服务商的账单。

## 四、怎么试

```bash
npx -y @anvil-agent/cli demo --ui
```

不需要任何 key：脚本化上游 + 两个池化账户，第一个先回一次 429；在 `http://127.0.0.1:8788/app/` 的 Gateway → Routing
能看到冷却中的账户，Gateway → Usage 能看到那次失败的尝试和第二个账户服务的请求。真实 key 的 5 分钟流程见
`docs/POOL-CLAUDE-CODE.zh-CN.md`。

和 T3 Code、Orca、Magpie、LiteLLM 的逐项对比以及"我们落后在哪"，都写在仓库的 `docs/COMPARISON.zh-CN.md` 里；证据在
`docs/EVIDENCE.md`。仓库：REPO_URL。欢迎在评论区指出问题，issue 区有 8 个 good first issue。
```

---

## 5. Launch-day checklist

### T−1 day

- [ ] Run the release gate in §0 end to end on a clean machine (or a fresh temp directory and a
      fresh `npx` cache): `npx -y @anvil-agent/cli@<version> demo --ui` and the real-key flow.
- [ ] Confirm the links in every post resolve on the final `REPO_URL` (README anchors
      `#what-anvil-is-not`, `docs/EVIDENCE.md`, `docs/COMPARISON.md#where-anvil-is-behind`,
      `docs/POOL-CLAUDE-CODE.md`, the good-first-issues query).
- [ ] Issue #1 answered and closed; the eight `good first issue`s open with labels; welcome post
      pinned in Discussions; social preview uploaded; Wiki off; description/topics/homepage set
      (`METADATA.md`).
- [ ] **Pin issue #1 handling done, and pin a launch feedback issue**: open
      "Launch feedback: what broke when you tried Anvil?" with labels `feedback`, `needs-triage`,
      pin it for launch week, and close/unpin after 7 days with a summary comment. (Close #1 first;
      do not reuse it as the feedback thread.)
- [ ] Screenshots and the 15-second GIF (if recorded) are uploaded wherever the posts need them
      (X, 即刻); the social preview unfurls correctly.
- [ ] Prepare a private notes file with: the exact version number, the EVIDENCE.md numbers, the
      `pnpm test` summary, the bench machine/Node version, and the `x-anvil-account` header sample.
- [ ] Read each subreddit's rules and self-promotion policy on the day; check account age/karma
      thresholds; check whether r/LocalLLaMA wants it in the weekly thread instead.
- [ ] Decide the posting window: Tuesday–Thursday 8–10 a.m. PT. Set an alarm for the 24-hour reply
      window.

### Launch hour (T0)

- [ ] Submit Show HN (title + URL, text body, first comment immediately). Do **not** ask anyone to
      upvote; do not share the HN link in group chats asking for votes.
- [ ] Post the X thread within the hour (attach the images/GIF).
- [ ] Pin the HN tab and the X notifications; reply to the first comments within minutes. Short
      answers, links to files, "you're right, opened #N" when something is broken.
- [ ] Open the new issues that comments produce with a `needs-triage` label as you go; say so in
      the reply.

### First 2–6 hours

- [ ] Reddit: r/ClaudeAI at T0+2h, r/ChatGPTCoding at T0+4h, r/LocalLLaMA at T0+6h (or its weekly
      thread). Each as a text post, each reply answered as the author.
- [ ] Chinese channels in the Beijing evening (20:00–22:00): V2EX 分享创造 → Linux.do → 掘金 → 知乎 →
      即刻 (即刻 can go earlier with the images).
- [ ] Watch for the same three critiques (different from T3/Orca/Magpie/LiteLLM; ToS; "free
      Claude?") and reuse the prepared answers — update the prepared answers with anything new.
- [ ] If a comment finds a real bug: acknowledge, reproduce, open an issue, link it; if it is a
      quick fix and the release is fresh, fix it and ship a patch release the same week — do not
      hot-patch quietly.
- [ ] Do not edit the post body in the first hours (HN shows edits; Reddit shows "edited"); add
      corrections as comments.

### 24 hours

- [ ] Answer every substantive comment on every channel (even a short "thanks, that's a fair
      point — tracked in #N"). Target: first response < 24h on every issue.
- [ ] Triage all new issues: label (`bug`, `enhancement`, `needs-triage`, `good first issue` when
      it qualifies), thank the reporter, say what happens next.
- [ ] Thank anyone who opened a PR; review within 48 hours; keep the bar in CONTRIBUTING (small
      fixes merge fast, new surfaces need an issue first).
- [ ] Post a short "what I heard" summary in the pinned feedback issue and in Discussions (what
      people asked for, what is already on the roadmap, what is not planned and why).
- [ ] Record the numbers (stars, npm downloads, issues, PRs, top three complaints) in a private
      note for the W2 review — not as a KPI promise.

### 48–72 hours

- [ ] Close the feedback issue with a summary; unpin it.
- [ ] Ship fixes for anything embarrassing (README/install problems first) as a patch release; if
      nothing broke, do not release just to release.
- [ ] Only after Launch #1 is over: submit to directories (awesome-cli-apps, awesome-ai-agents,
      awesome-coding-agents, awesome-mcp-servers, MCP Registry, ACP Registry, alternativeto, libhunt)
      — never before.
- [ ] Post a follow-up only when there is something new (e.g. the 0.3.0 "start Claude Code from the
      browser, approve it on your phone" short video) — not a re-post of the same launch.

### Don't

- Don't use superlatives, "revolutionary", "10x", "self-improving", or benchmark claims against
  other agents.
- Don't say or imply "free Claude", "unlimited", or anything about pooling subscriptions.
- Don't post the same text to several subreddits or ask friends to upvote.
- Don't reply to criticism with "works on my machine"; reproduce it or ask for `anvil doctor`
  output.
- Don't add a star prompt to the CLI or the client.

---

## 6. After 0.2.0: what to update in this kit

- **`REPO_URL`** everywhere: after the org move (`METADATA.md` §8) or if the repository is renamed.
- **Version numbers** (`0.2.0`, `0.2.1`, `0.3.0`): replace with the tag you are announcing; update the
  `npx -y @anvil-agent/cli@<version>` pin in the release gate.
- **Test count** (825 tests / 74 files): re-run `pnpm test` and update the Show HN body if the
  number moved.
- **EVIDENCE.md numbers**: copy the p50/p95 from the file or a fresh `node bench/overhead.mjs` run;
  never quote the sample numbers in `bench/README.md` as if they were a run on the release commit.
- **Outside-agent runs in the web client** (⟦0.3.0⟧ sentences): if the announced tag does not
  include `POST /api/runs { prompt, agent }` / the composer agent picker, replace the sentences
  that describe picking an outside agent in the web client with this fallback:
  > "Configured outside agents run from the terminal with `anvil agents run <name> --prompt \"...\"`
  > under the project's permission rules and are recorded as sessions; running them live inside the
  > web client with in-place approvals is the next release (0.3.0)."
  Affected places: Show HN body ("Host the agents you already use…"), Show HN first comment (the
  `anvil agents run claude` mention stays valid), X thread post 3, r/ChatGPTCoding bullet 1,
  r/ClaudeAI bullet "The rest of Anvil", V2EX / Linux.do / 掘金 / 知乎 control-plane paragraphs.
- **Docker**: add the `docker run … ghcr.io/<org>/anvil` line only once the image is published and
  the `<org>` is final.
- **`docs/POOL-CLAUDE-CODE.md` / `docs/EVIDENCE.md` / `docs/COMPARISON.md` anchors**: re-check the
  links in §0 after any doc rename.
- **Screenshots**: the refreshed set in `docs/screenshots/` is from 0.2.x (`gateway-*.png` show
  four accounts on `127.0.0.1:8798` with a demo pool; `client*.png` and `mobile-*.png` come from a
  local run against a scripted upstream). When the demo's own Gateway console looks the same
  (two accounts `acct-a` / `acct-b`, `429 · cooling`), prefer re-capturing the gateway shots from
  `anvil demo --ui` itself so the images match the 60-second demo exactly.
