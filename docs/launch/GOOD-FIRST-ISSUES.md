# Good first issues

Eight scoped issues to open on GitHub after 0.2.0 is pushed. Each one is useful for the roadmap,
touches a small set of files, and does not need core-team context to finish. Copy the **Title**,
set the **Labels**, paste the **Body** into the issue form, then add the `good first issue` label
(GitHub lists those on the repository's "Good first issues" page and on goodfirstissue.dev).

Labels to create once (`Issues → Labels → New label`): `gateway`, `providers`, `acp`, `sandbox`,
`client`, `a11y`, `mobile`, `docs`, `benchmark`, `ci`. `good first issue`, `help wanted`, `bug` and
`enhancement` already exist.

How to reply to a claim: "Thanks — it's yours. Open a draft PR whenever you have something to look
at; ask here if anything in `CONTRIBUTING.md` is unclear." One issue, one contributor. If an issue
goes quiet for two weeks, ask once and then unassign.

Common ground rules to put in the first comment of every issue:

> Read [CONTRIBUTING.md](../../CONTRIBUTING.md) first (`pnpm install`, `pnpm typecheck`,
> `pnpm test`; tabs, double quotes, `.ts` extensions in relative imports, no new runtime
> dependency). Tests are offline: local HTTP servers and temp directories, never a real provider.
> Do not edit `vendor/`. Paste the command you ran and its output in the PR.

---

## 1. Add provider presets for xAI, Groq, SiliconFlow and DashScope

**Labels:** `good first issue`, `enhancement`, `providers`

**Background.** `anvil providers` lists the provider presets that `anvil run --provider <id>` and
`anvil chat --provider <id>` use to talk to a provider directly, without a gateway. Today there are
13 (`anthropic`, `openai`, `openai-chat`, `openrouter`, `deepseek`, `moonshot`, `zhipu`,
`volcengine-ark`, `volcengine-ark-anthropic`, `gemini`, `bedrock`, `cohere`, `mistral`). Several
popular OpenAI-compatible services are missing, and for them a preset is a few lines of data.

**What to do.** Add four presets to `PROVIDER_PRESETS` in `packages/llm/src/providers.ts`:

| id (suggested) | base URL | key variable | protocol |
| --- | --- | --- | --- |
| `xai` | `https://api.x.ai/v1` | `XAI_API_KEY` | `openai-chat-completions` |
| `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | `openai-chat-completions` |
| `siliconflow` | `https://api.siliconflow.cn/v1` | `SILICONFLOW_API_KEY` | `openai-chat-completions` |
| `dashscope` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `openai-chat-completions` |

Confirm each base URL, key variable and protocol against the provider's own documentation and link
that page in the PR description — do not copy from this table blindly. If one of them turns out not
to be plain OpenAI Chat Completions compatible, drop it and say why in the PR.

**Acceptance criteria.**

- [ ] `anvil providers` (or `pnpm anvil providers`) prints the new presets with protocol, base URL
      and key variable.
- [ ] `test/providers.test.ts` has a test that every new preset resolves through `providerPreset`
      and produces the expected endpoint URL, and that no two presets share an id.
- [ ] The preset list where it is enumerated in prose is updated together: `docs/POOL-CLAUDE-CODE.md`
      and `docs/POOL-CLAUDE-CODE.zh-CN.md` (the `anvil providers` line), and `llms.txt`.
- [ ] `pnpm typecheck` and `pnpm test` pass; no new dependency.

**Files to touch:** `packages/llm/src/providers.ts`, `test/providers.test.ts`,
`docs/POOL-CLAUDE-CODE.md`, `docs/POOL-CLAUDE-CODE.zh-CN.md`, `llms.txt`.

**Size:** ~1 hour. **Mentor note:** a preset only changes the direct-provider path; gateway accounts
in `.anvil/gateway.json` are separate and need no change.

---

## 2. Add an outside-agent preset for one more ACP-speaking agent

**Labels:** `good first issue`, `enhancement`, `acp`

**Background.** `anvil agents add <preset>` writes one of six checked presets into
`.anvil/config.json`: `claude`, `codex`, `copilot`, `gemini`, `goose`, `opencode`. Each preset
records how to start the agent over ACP on stdio, how to install it and how to sign in
(`OUTSIDE_AGENT_PRESETS` in `packages/acp-client/src/registry.ts`). More people can host their
agent beside Anvil's own once their agent has a preset.

**What to do.** Pick one agent that documents an ACP (Agent Client Protocol) stdio mode and is not
in the list — candidates include Qwen Code, Kiro CLI, Mistral Vibe and Cursor CLI; verify from the
agent's own docs that it really speaks ACP over stdio. Add one preset with `name`, `title`,
`agent.command` (and `args` when it needs a flag such as `--acp`), `install`, `installCommand`,
`signIn`, `signInCommand` (when it is one command) and `docs`. Add it to the preset list in
`docs/ACP.md` and `docs/ACP.zh-CN.md`, and to `test/agent-registry.test.ts`.

**Acceptance criteria.**

- [ ] `anvil agents` lists the new preset, and `anvil agents add <preset> --cwd <tmp dir>` writes a
      valid `agents.<name>` entry into `.anvil/config.json`.
- [ ] `anvil agents check <name>` prints a passing handshake on your machine; paste the output (and
      the agent version) in the PR. If you cannot install the agent, say so in the PR — a unit test
      plus the agent's documentation link is enough to review, and a maintainer will run the check.
- [ ] A test in `test/agent-registry.test.ts` asserts the preset's shape (name, command, install and
      sign-in text, docs URL) and that preset names stay unique.
- [ ] No code is copied from the agent; only its documented command lines are recorded.
- [ ] `pnpm typecheck` and `pnpm test` pass.

**Files to touch:** `packages/acp-client/src/registry.ts`, `test/agent-registry.test.ts`,
`docs/ACP.md`, `docs/ACP.zh-CN.md`.

**Size:** ~1–2 hours. **Mentor note:** the `docs` field must be a real URL you checked; a dead link
fails review.

---

## 3. Windows sandbox research: what can actually enforce a shell boundary on Windows?

**Labels:** `good first issue`, `research`, `sandbox`, `help wanted`

**Background.** `--sandbox auto` wraps an allowed shell command in Seatbelt on macOS or bubblewrap
on Linux (`packages/sandbox/src/index.ts`). On Windows a Node process has nothing to enforce with,
so `findSandbox()` returns `{ kind: "none", reason }` and `planSandbox()` says so. Codex CLI's
sandbox covers Windows and Anvil's does not — it is listed under
[Where Anvil is behind](../../docs/COMPARISON.md#where-anvil-is-behind). Before anyone writes code,
we need a clear-eyed write-up of the options and their real prerequisites.

**What to do.** Write `docs/SANDBOX-WINDOWS.md` (English; a Chinese sibling is welcome but not
required for this issue) covering:

1. The options — e.g. Windows Sandbox, AppContainer / restricted tokens with a low-integrity
   token, Job Objects, WDAC / AppLocker, WSL2, and doing nothing — and for each: what it isolates
   (filesystem writes, network, process tree), what it needs (Windows edition, admin rights,
   reboot, virtualization, third-party binaries), and whether a plain Node child process can use it.
2. How the boundary maps onto the existing `SandboxPolicy` (`writable` paths, `network`) and the
   `SandboxKind` / `SandboxPlan` shape, and what `--sandbox required` should do when the chosen
   mechanism is unavailable.
3. A recommendation: the smallest design worth building, its failure modes, and what to tell users
   on Windows Home until then.

Cite a source URL for every factual claim about Windows features. Link the new page from the
sandbox bullet in `docs/COMPARISON.md` and `docs/COMPARISON.zh-CN.md` ("Where Anvil is behind").

**Acceptance criteria.**

- [ ] `docs/SANDBOX-WINDOWS.md` exists with an options matrix, sources, and a concrete
      recommendation with a sketch of the code change (function names from
      `packages/sandbox/src/index.ts`).
- [ ] Every option says plainly whether it works from a normal (non-admin) Node process on Windows
      11 Home and Pro.
- [ ] No production code changes are required for this issue; a follow-up issue is opened from the
      recommendation if the maintainer agrees.
- [ ] Links from `docs/COMPARISON.md` and `docs/COMPARISON.zh-CN.md` resolve.

**Files to touch:** `docs/SANDBOX-WINDOWS.md` (new), `docs/COMPARISON.md`,
`docs/COMPARISON.zh-CN.md`; read `packages/sandbox/src/index.ts`.

**Size:** ~half a day of reading and writing. **Mentor note:** "it cannot be done" is an acceptable
answer if the sources support it — say what the closest partial boundary would cost.

---

## 4. Screen-reader announcements for run status and approvals in the web client

**Labels:** `good first issue`, `a11y`, `client`

**Background.** The web client (`clients/web`) is mostly careful about accessibility: dialogs trap
focus, tabs support arrow keys, tables use `scope="col"`. Two dynamic moments are silent for screen
reader users today: the run status badge in the header changes between Idle / Running / Done /
Error / Cancelled with no live region, and a new approval or question appears in the timeline
(`ApprovalView` in `Rows.tsx`) without being announced.

**What to do.**

- Add a visually hidden `aria-live="polite"` (or `role="status"`) region that announces the status
  transition once — e.g. "Run finished", "Run failed", "Run cancelled" — without reading the badge
  on every render.
- Announce a newly arrived pending approval or question assertively or politely (pick one and say
  why in the PR), e.g. "Approval needed: bash", linking to the row with `aria-describedby`.
- Do **not** steal focus from the composer while the user is typing. Moving focus to the approval
  is acceptable only when focus is not inside the textarea and the document has no dialog open —
  or simply leave focus alone and announce.
- Keep the visible UI unchanged; the existing `sr-only` utility (or Tailwind's `sr-only`) should be
  reused.

**Acceptance criteria.**

- [ ] With the DOM inspected (or VoiceOver / NVDA), a run that goes Running → Done announces the
      result once; a run that fails announces the failure.
- [ ] A new approval row is announced when it appears, and the announcement does not repeat when
      the row re-renders.
- [ ] Typing in the composer while a run starts does not lose focus or text.
- [ ] No visual change at 1440×900 and 390×844; `pnpm -C clients/web typecheck` and
      `pnpm -C clients/web build` pass.

**Files to touch:** `clients/web/src/components/Header.tsx`,
`clients/web/src/components/Rows.tsx`, possibly `clients/web/src/store.ts`.

**Size:** ~2–3 hours. **Mentor note:** the store already exposes `conversation.status` and the rows
of the conversation; prefer deriving the announcement text from a previous-value ref in a small
component over adding new global state.

---

## 5. Narrow the mobile app's iOS transport security to local networks

**Labels:** `good first issue`, `mobile`, `security`

**Background.** `clients/mobile/app.json` sets both `NSAllowsLocalNetworking` and
`NSAllowsArbitraryLoads: true` under `ios.infoPlist.NSAppTransportSecurity`. `NSAllowsArbitraryLoads`
turns App Transport Security off for every host, which is wider than the app needs: the app talks to
`anvil ui` on the local network or over a VPN. It should be narrowed before any standalone iOS build
ships.

**What to do.** Work out what the app actually needs on iOS — plain `http://` to a LAN IPv4/IPv6
address, to a `.local` hostname, and to `localhost` — and configure ATS accordingly (for example
`NSAllowsLocalNetworking` with `NSAllowsArbitraryLoads` removed, plus `NSExceptionDomains` only if
a documented case requires it). Check against Apple's ATS documentation what each key allows, and
write the result down in `clients/mobile/README.md` under "Connect": what works over http, what
needs https or a VPN, and what a user should expect on a public network.

**Acceptance criteria.**

- [ ] `NSAllowsArbitraryLoads` is removed from `clients/mobile/app.json` (or the PR explains, with
      sources, why a narrower setting cannot work yet).
- [ ] `clients/mobile/README.md` explains the ATS settings in one short paragraph and keeps the
      `anvil ui --host 0.0.0.0 --token` instructions accurate.
- [ ] `pnpm -C clients/mobile typecheck` passes; `npx expo config --type public` (or the Expo
      config output) shows the intended `infoPlist`.
- [ ] If you have a Mac, note in the PR whether a LAN connection still works in the simulator; if
      not, say it was not tested on a device — a maintainer will check.

**Files to touch:** `clients/mobile/app.json`, `clients/mobile/README.md`.

**Size:** ~1–2 hours. **Mentor note:** this is configuration and documentation, not a rewrite of
the transport; `src/transport.ts` stays as it is.

---

## 6. Routing guide for Codex CLI, Gemini CLI and OpenCode

**Labels:** `good first issue`, `docs`

**Background.** [POOL-CLAUDE-CODE.md](../../docs/POOL-CLAUDE-CODE.md) walks through pooling keys
for Claude Code end to end. `anvil route` also supports `codex`, `gemini` and `opencode`, but there
is no page that shows what each one writes, how to confirm traffic really goes through the gateway,
and the gotchas that are specific to each agent (for example Gemini CLI reading the first `.env` it
finds and `GOOGLE_API_KEY` winning over `GEMINI_API_KEY`).

**What to do.** Write `docs/ROUTE-AGENTS.md` and `docs/ROUTE-AGENTS.zh-CN.md` with one section per
agent (Codex CLI, Gemini CLI, OpenCode; Claude Code can be a short pointer to POOL-CLAUDE-CODE.md):

- the config file(s) `anvil route <agent> --model <id>` writes and where the backup goes;
- how to verify with real commands — `curl -s http://127.0.0.1:8787/v1/models`, one prompt in the
  agent, then `anvil pool` / the `x-anvil-account` response header — with terminal output pasted
  from a run you did yourself;
- how to undo it (`anvil route <agent> --restore`);
- two or three things that commonly go wrong and how to check them.

Link the page from the docs table in `README.md` / `README.zh-CN.md` and from
`docs/POOL-CLAUDE-CODE.md` / `docs/POOL-CLAUDE-CODE.zh-CN.md`. Use the existing pages for tone:
short sentences, exact commands, no marketing.

**Acceptance criteria.**

- [ ] Both language versions exist, with the same sections and commands.
- [ ] Every command shown was run on a real machine with the gateway up; the PR says which agent
      versions you used.
- [ ] The Gemini CLI `.env` / `GOOGLE_API_KEY` caveat matches `docs/QUICKSTART.md` and `anvil route`
      output.
- [ ] Relative links resolve; `pnpm typecheck` is unaffected.

**Files to touch:** `docs/ROUTE-AGENTS.md` (new), `docs/ROUTE-AGENTS.zh-CN.md` (new),
`docs/POOL-CLAUDE-CODE.md`, `docs/POOL-CLAUDE-CODE.zh-CN.md`, `README.md`, `README.zh-CN.md`.

**Size:** ~2–3 hours. **Mentor note:** if an agent cannot be tested on your machine, leave that
section as a clearly marked TODO in the PR rather than writing untested steps.

---

## 7. Benchmark matrix: time cross-protocol translation in `bench/overhead.mjs`

**Labels:** `good first issue`, `benchmark`

**Background.** `bench/overhead.mjs` measures how much latency the gateway adds for same-protocol
forwarding: four client protocols, each answered by a scripted upstream in the same protocol, p50
and p95, with a 50 ms budget on the added p50. The gateway's headline is four client protocols in
and seven upstream dialects out, so cross-protocol translation is the part users cannot see from
the current table.

**What to do.** Add a `--matrix` mode to `bench/overhead.mjs` that times cross-protocol pairs
against the same kind of scripted upstream: the client speaks one protocol, the upstream account
speaks another, so every request goes through the translators. Cover at least Anthropic →
OpenAI Chat, Anthropic → OpenAI Responses, Anthropic → Gemini, OpenAI Responses → Anthropic,
OpenAI Chat → Anthropic and Gemini → Anthropic (more if they are cheap). Keep the default
(same-protocol) output and exit codes exactly as they are, print the pair names in each row, apply
the same budget, and document the new mode and a sample run in `bench/README.md`.

**Acceptance criteria.**

- [ ] `node bench/overhead.mjs` output is unchanged in shape and still passes.
- [ ] `node bench/overhead.mjs --matrix` runs offline with no key, reports added p50/p95 per pair,
      and exits non-zero when a row's added p50 exceeds the threshold.
- [ ] `bench/README.md` documents `--matrix`, the pairs covered, and includes a real sample table
      from your machine (say which OS and Node version).
- [ ] No new dependency; the script stays plain Node ESM.

**Files to touch:** `bench/overhead.mjs`, `bench/README.md`.

**Size:** ~3–4 hours. **Mentor note:** reuse the existing upstream and gateway helpers in the
script; do not start a second benchmark file.

---

## 8. Docs link checker in CI (`pnpm check:docs`)

**Labels:** `good first issue`, `ci`, `docs`

**Background.** The README, `docs/*.md`, `llms.txt` and the client READMEs cross-link each other
and embed screenshots by relative path, and most pages have a `*.zh-CN.md` sibling. A missing file
or a renamed heading breaks a link silently. Nothing checks them today.

**What to do.** Add `scripts/check-docs-links.mjs` (plain Node ESM, built-ins only) and wire it in
as `pnpm check:docs` plus a step in `.github/workflows/ci.yml`.

- Scan `README.md`, `README.zh-CN.md`, `CONTRIBUTING*.md`, `SECURITY*.md`, `CODE_OF_CONDUCT*.md`,
  `ROADMAP*.md`, `docs/**/*.md`, `clients/*/README.md`, `apps/cli/README.md` and `llms.txt`.
- Check every relative link and image path: the target file exists (relative to the file that
  links it), and a `#fragment` matches a heading slug in the target (GitHub's slug rules: lowercase,
  spaces to hyphens, punctuation dropped — handle duplicates with `-1`, `-2`).
- Skip external URLs (`http:`, `https:`, `mailto:`) without fetching them, and skip fenced code
  blocks and inline code so example commands are not parsed as links.
- Print each broken link as `file:line → target (reason)` and exit 1 when there is any; exit 0 with
  a one-line summary otherwise.
- Fix any links the new checker finds in the same PR (or list them if fixing needs a maintainer).

**Acceptance criteria.**

- [ ] `pnpm check:docs` passes on the branch and fails on a deliberately broken link (show both
      runs in the PR).
- [ ] `package.json` has `"check:docs": "node scripts/check-docs-links.mjs"`, and
      `.github/workflows/ci.yml` runs it in the `check` job.
- [ ] The script has no dependency, handles Windows and Linux paths, and finishes in a few seconds.
- [ ] `pnpm typecheck` and `pnpm test` are unaffected.

**Files to touch:** `scripts/check-docs-links.mjs` (new), `package.json`,
`.github/workflows/ci.yml`, and any pages with broken links.

**Size:** ~3 hours. **Mentor note:** keep the anchor algorithm small and commented with a link to
GitHub's heading-anchor rules; do not add a markdown parser dependency.
