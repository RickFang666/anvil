# Changelog

All notable changes to Anvil are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Every package in the
workspace shares one version.

## [Unreleased]

## [0.2.0] - 2026-12-26

### Added

- **Zero-key browser demo: `anvil demo --ui`.** `anvil demo` keeps its scripted upstream and one-turn
  run, and with `--ui` leaves that gateway and workspace up behind the local client at
  `http://127.0.0.1:8788/app/` until Ctrl+C (`--open` opens the browser, `--port`, `--host` and
  `--token` pass through to `anvil ui`). The demo's upstream pools two accounts: the first answers
  HTTP 429 once, so the run shows the gateway failing over to the second account and the priced
  ledger that follows it.
- **Gateway console in the client.** A gateway button in the client header opens a console over
  `.anvil/gateway.json` and the running gateway, in four tabs:
  - **Agents**: points an installed Claude Code, Codex CLI, Gemini CLI or OpenCode at the gateway,
    or puts it back.
  - **Accounts**: adds, edits and deletes accounts, with keys kept in environment variables or
    inline, starting from provider presets (Anthropic, OpenAI, OpenRouter, DeepSeek, Moonshot,
    Zhipu, Volcengine Ark, Gemini, Bedrock, Cohere, Mistral). A key is never sent back to the
    browser; the console only says whether one is set.
  - **Routing**: the pool's strategy (`order`, `round-robin`, `least-used`, `weighted`) and cooldown,
    the live pool and key refresh.
  - **Usage**: what the gateway spent per account and model.
  - Saving validates the edit, writes `.anvil/gateway.json` atomically and asks a running gateway to
    pick it up through `POST /admin/reload`; the gateway keeps its state, usage ledger and cooldowns
    across a reload. `.anvil/gateway.json` now also carries the optional `route` and
    `cooldownSeconds` beside `accounts`.
  - The console is served by new control API routes: `GET`/`PUT /api/gateway/config`,
    `GET /api/gateway/agents`, `POST /api/gateway/agents/<name>/route`, `POST /api/gateway/agents/<name>/restore`
    and `POST /api/gateway/reload`.
- **`anvil agents run <name> --prompt "<text>"`.** Hands one prompt straight to an outside agent
  configured in `.anvil/config.json` over ACP, under the project's permission mode and rules
  (interactive terminal approvals with `[y/N]`; a non-interactive run refuses what it cannot decide
  itself), and records the turn as a session of the workspace so `anvil sessions`, `anvil events`,
  `anvil search` and `anvil export` read it back like any other run. `--permission`, `--session-dir`
  and `--no-events` are accepted beside `--cwd`.
- **The client and its control API.** `anvil ui` now serves a built React client under `/app/`
  (packed inside `@anvil-agent/ui`): one conversation per session with the answer streamed in, the
  reasoning behind a fold, tool calls grouped with their arguments, patch and result, approvals and
  questions answered in place (allow once, allow for the session, deny; answer with a choice or in
  your own words), steering and queued follow-ups for a run at work, a searchable session list, and
  a side panel with checkpoint diffs and one-click undo, workspace files, and tokens and cost.
  `?session=` and `?run=` in the address bar reopen a session or rejoin a run after a reload.
  A `--host` that leaves loopback requires `--token`; the client's own files load without it and
  every `/api` route wants `Authorization: Bearer <token>` or `?token=`.
- **`@anvil-agent/client-api`**, a new package: the typed client of the control API (one method per
  route, the stream parser, the transport a shell replaces), shared by the web client, the desktop
  shell and the phone. The control API covers runs and their SSE stream, approvals, questions,
  sessions and transcripts, models, checkpoints, files, jobs, schedule, the gateway and the gateway
  console.
- **Desktop shell** (`clients/desktop`): a Tauri 2 window that asks which `anvil ui` to talk to and
  loads the client that server serves; it bundles no UI of its own.
- **Mobile client** (`clients/mobile`, private): a React Native + Expo app over
  `@anvil-agent/client-api` with connect, sessions, conversation (live runs, approvals and
  questions, steering), settings and gateway screens, its own streaming transport, and a typecheck
  job in CI.
- **UI design system**: surface, line, text and semantic colour tokens plus spacing and motion in
  `@theme`, and shared primitives in the client (buttons, inputs, select, tabs, badges, cards, stat
  tiles, modal and confirm dialogs, banners, empty and error states, spinners, tables, toasts), with
  the client's screens rebuilt on them.
- **Gateway overhead benchmark**: `bench/overhead.mjs` runs a scripted upstream and the real gateway
  and measures the added latency for Anthropic `/v1/messages`, OpenAI `/v1/chat/completions`, OpenAI
  `/v1/responses` and Gemini `:generateContent`, streaming and non-streaming, reporting p50/p95 and
  exiting non-zero when an added p50 is over 50 ms. `bench/README.md` documents the method, the
  budget and the options.
- **Docker image**: a multi-stage `Dockerfile` builds the workspace, packs the publishable packages
  and installs those tarballs into a production-only image that runs as the unprivileged `node` user
  with `/data` as the working directory. One image serves both entry points:
  `gateway --host 0.0.0.0 --upstream <url>` on 8787 and `demo --ui --host 0.0.0.0 --port 8788` on
  8788; the entrypoint generates a UI token for the run when `--host` leaves loopback and no
  `--token` was given, and prints the URL.
- **Release tooling**: `.github/workflows/publish.yml` publishes every public package on a `v*` tag
  in dependency order with npm OIDC trusted publishing and provenance; `docs/RELEASING.md` covers
  the one-time trusted-publisher setup and the release checklist; `scripts/smoke-installed.mjs`
  (`pnpm smoke`) packs, npm-installs and smokes the published artifact; CI gains a `build` job (build,
  installed-CLI smoke, overhead budget) and a separate `mobile` job.

### Changed

- **Clearer "no model configured" error.** A run started with neither `--provider` nor a reachable
  gateway now fails with `no model configured: no gateway answers at <url>. Start one with anvil
  gateway --upstream <url>, set "provider" in .anvil/config.json, pass --provider, or run anvil demo
  for a turn with no key` instead of a bare request error.
- **Documentation**: new `docs/CLIENT.md` (the client, the desktop shell and every control API
  route), `docs/RELEASING.md`, `bench/README.md`; `docs/COMMANDS.md` and the READMEs cover the
  gateway console, `anvil agents run` and `anvil demo --ui`.
- **Versions**: every workspace package bumped from 0.1.1 to 0.2.0.

### Fixed

- **`@anvil-agent/ui` now ships the built client.** 0.1.1 published the package without the client,
  so `anvil ui` fell back to its built-in page. `pnpm build` builds `clients/web` into
  `apps/ui/client`, and the package's `files` includes `client/` beside `dist/`, so an installed
  `anvil ui` serves the client under `/app/`.

## [0.1.1] - 2026-12-26

### Changed

- `README.md` and `README.zh-CN.md` rewritten as a front page, with the detail moved into `docs/`.
- Every package ships a README and npm metadata (repository, homepage, keywords).
- Every workspace package bumped to 0.1.1.

### Fixed

- Kept the quota test on a time window that cannot roll over in the middle of the run.

## [0.1.0] - 2026-12-26

### Added

- First public release, published under the `@anvil-agent` scope.
- **Gateway**: Anthropic Messages, OpenAI Chat Completions, OpenAI Responses and Gemini
  `generateContent` in; Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, Gemini,
  Bedrock Converse, Cohere Chat v2 and Mistral out. Accounts from `.anvil/gateway.json` with keys in
  environment variables, minted by a `tokenCommand`, or obtained through the provider's own device
  sign-in (`anvil login`). Pooling with `order`, `round-robin`, `least-used` and `weighted`
  strategies, weights, `maxConcurrent`, cooldown on 429/5xx (honouring `retry-after`), per-window
  quotas, model aliases, a model-switch gate, and a usage ledger on disk that `anvil usage` prices
  per model; `anvil pool` shows the live pool.
- **Agent kernel**: workspace tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`), code mode,
  subagents and project-defined subagents, todo list, `ask`, web fetch and search, image input,
  language-server diagnostics, MCP in both directions, an ACP agent for editors, and outside agents
  driven over ACP (delegation in worktrees, `anvil agents add/install/login/check`). Permission
  modes and rules, lifecycle hooks, extensions, project slash commands, prompt-cache breakpoints,
  automatic compaction, token and cost budgets, bounded retries, and an opt-in OS sandbox
  (Seatbelt on macOS, bubblewrap on Linux).
- **Sessions**: an append-only tree with resume, fork, search, export and import, an event log,
  checkpoints behind `anvil diff` and `anvil undo`, background jobs (`anvil run --background`,
  `anvil jobs`), and scheduled runs (`anvil schedule`).
- **Commands**: `anvil chat`, `anvil run`, `anvil demo` (a zero-key scripted turn in the terminal),
  `anvil ui` (built-in page), `anvil acp`, `anvil mcp`, `anvil route claude|codex|gemini|opencode`,
  `anvil doctor`, `anvil init`, `anvil prices [--sync]`, `anvil providers`, `anvil sessions`,
  `anvil export`, `anvil import`.
- MIT, TypeScript, two runtime dependencies (`diff` and `partial-json`), Node.js 22.17 or newer.

[Unreleased]: https://github.com/RickFang666/anvil/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/RickFang666/anvil/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/RickFang666/anvil/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/RickFang666/anvil/releases/tag/v0.1.0
