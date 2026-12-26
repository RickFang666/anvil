# Contributing to Anvil

English | [简体中文](CONTRIBUTING.zh-CN.md)

Thanks for helping. Anvil is a TypeScript monorepo: an agent kernel, a protocol-translating model
gateway, and the packages around them. This page is everything you need to run it, change it and
get a change merged.

## Requirements

- Node.js 22.17 or newer
- pnpm (the version in `packageManager`; `corepack enable` picks it up)
- git — worktree delegation and two test suites use it
- a Rust toolchain, only to build the desktop shell in `clients/desktop`

## Setup

```bash
pnpm install
pnpm typecheck
pnpm test
```

To drive the kernel without a real provider, run the scripted upstream and a gateway in front of it:

```bash
pnpm mock-upstream                                          # terminal 1
pnpm anvil gateway --port 8787 --upstream http://127.0.0.1:8799   # terminal 2
pnpm anvil run --cwd .tmp-dev --prompt "create hello.ts then read it back"   # terminal 3
```

`pnpm anvil doctor --cwd <dir>` tells you what a workspace is missing before you debug a run.

## Where things live

| Path | What belongs there |
| --- | --- |
| `packages/protocol`, `packages/schema` | Shared domain types; JSON Schema builders and validation. |
| `packages/llm` | Canonical request/response/stream shapes, the wire translators, the adapter registry, provider presets. |
| `packages/agent-core`, `packages/tools` | The agent loop and the workspace tools. |
| `packages/session`, `packages/compaction` | The session tree, the event log, and automatic compaction. |
| `packages/gateway` | Accounts, routing, failover, protocol translation, the model-switch gate. |
| `packages/server` | The composition root of one run. |
| `packages/*` (the rest) | One concern each: policy, memory, skills, deferral, codemode, extensions, worktrees, mcp, config. |
| `apps/cli` | The `anvil` command: argument parsing and the terminal, nothing else. |
| `packages/client-api` | The control API of `anvil ui` as a typed client: one method per route, the stream parser, the transport a shell replaces. |
| `clients/web` | The React client `anvil ui` serves under `/app/`. `pnpm build:client` builds it into `apps/ui/client`; `pnpm -C clients/web dev` serves it from Vite with `/api` proxied to a server on port 8788. |
| `clients/desktop` | The Tauri 2 shell around that client: `cargo run --manifest-path clients/desktop/src-tauri/Cargo.toml` starts it against a running `anvil ui`. It is not part of `pnpm typecheck` or `pnpm test`; CI builds it on its own. |
| `experiments` | Kept but not shipped: nothing here is built, tested or published. |
| `test` | One Vitest file per feature; `fixtures` and `scripts` hold the things tests and demos share. |
| `vendor` | Code copied from pi (MIT). Do not edit it here; change it upstream or wrap it. |

A new capability is a new package under `packages/`, wired into `packages/server` and exposed by
`apps/cli`. Keep the CLI thin: it parses flags and prints, the packages decide.

## Conventions

- TypeScript in strict mode, ES modules, `.ts` extensions in relative imports, no build step for
  development: `pnpm build` only emits the `dist` a published package ships.
- Tabs for indentation, double quotes, semicolons, named exports.
- Comments explain why, not what. A comment that repeats the code is deleted in review.
- No new runtime dependency without an issue first; the kernel stays small.
- Tests are offline and deterministic: local HTTP servers and temporary directories, never a real
  provider and never the network.
- Every behaviour change updates `README.md` and `README.zh-CN.md` together, and the page under
  `docs/` that describes it.

## Commits and pull requests

- One logical change per commit; the subject is an imperative sentence ("Add grep and glob tools").
- Do not add generated-by or co-author trailers to commits.
- Run `pnpm typecheck`, `pnpm build:client` and `pnpm test` before you push; CI runs all three on
  Linux and Windows, and builds the desktop shell on its own.
- A pull request says what changed and why, and checks the boxes in the template.

## Build and publish

Every package develops against its TypeScript sources and publishes the JavaScript and the type
declarations that `pnpm build` emits into its own `dist`:

```bash
pnpm build                                  # dist/src/*.js and *.d.ts per package, plus the files a package ships beside its code
pnpm -r pack --pack-destination .tmp-pack   # one tarball per package, each with its dist and its manifest
pnpm -r publish                             # the maintainer's step, with an npm account
```

The `publishConfig` of each manifest points `exports` and `bin` at `dist` and marks the package
public, so a tarball carries the build and not the sources while the workspace keeps importing
`src`. Each package is built against the declarations of the packages it depends on, so the build
order follows the workspace dependencies. `test/packaging.test.ts` fails when a package is added
without that manifest.

## Reporting bugs

Open an issue with the bug template. Include the output of `anvil doctor --cwd <dir>` and the exact
command you ran. Never paste API keys, and strip transcripts before you attach them.

## License

Anvil is MIT. By contributing you agree that your contribution is licensed under the same terms;
see `LICENSE`, and `NOTICE` for the vendored parts of pi.
