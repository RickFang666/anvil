# The Anvil desktop client

A native window around the Anvil client. On start it uses the server it remembers, or a local one at
`http://127.0.0.1:8788`; when nothing answers there and an `anvil` command is installed (beside the
app, in its resources, or on PATH) the window starts `anvil ui` for the home directory itself, so
opening the app is all a person has to do. The packaged app carries that command and its own Node
runtime in `resources/`, so it needs nothing installed. The kernel, the gateway and the workspace
stay in the server process.

## Run it

It needs a Rust toolchain, and on Windows the WebView2 runtime that Windows 11 already carries:

```bash
pnpm anvil ui --cwd <a project>             # optional: the window starts one itself when `anvil` is on PATH
cd clients/desktop/src-tauri && cargo run   # the desktop window
```

The window goes straight to the server it used last when that server still answers, else to a local
one at `http://127.0.0.1:8788` (starting `anvil ui` with the `anvil` command found through `ANVIL_CLI`,
next to the program, in `resources/` or `resources/cli/`, or on PATH). Only when neither answers does
the connect form wait for an address and, when the server was started with `--token`, a token. Both
are kept in `connection.json` in the application's own configuration directory.

## Development loop

```bash
pnpm dev:desktop [workspace]     # default workspace: ../tmp/real-workspace beside the repo
```

This starts three things and keeps them running: the server under `tsx watch` on port 8788 (edits
under `apps/` and `packages/` restart it), the Vite dev server for `clients/web` on port 5173 (HMR,
`/api` proxied to the server), and the Tauri window pointed at `http://localhost:5173/app/` — so an
edit to the client hot-reloads in the open window and an edit to the server restarts it behind the
window. Changes under `src-tauri/` need a rebuild: stop the script and run it again (or
`cargo run --manifest-path clients/desktop/src-tauri/Cargo.toml`).

## Package it

The installer carries its own runtime, so the installed app needs no Node, npm or terminal:

```bash
node scripts/desktop-bundle.mjs             # from the repository root, after `pnpm build`: packs the CLI into
                                            # src-tauri/resources/cli and fetches Node 22.17 into src-tauri/resources/node
cd clients/desktop/src-tauri && pnpm dlx @tauri-apps/cli@2 build
```

The NSIS installer lands in `src-tauri/target/release/bundle/nsis/Anvil_<version>_x64-setup.exe`
and installs `anvil-desktop.exe` beside `resources\cli` (the packed `@anvil-agent/cli` with
`anvil.cmd` and `anvil` wrappers that run it with the bundled Node) and `resources\node`
(`node.exe`). `resources/`
is generated and gitignored; `scripts/desktop-bundle.mjs` is idempotent and takes `--skip-node`,
`--skip-cli` and `--force-node`. A debug `cargo build` without `resources/` still works and falls
back to `anvil` on PATH. See [docs/RELEASING.md](../../docs/RELEASING.md#desktop-installer) for
signing and what is still to do.

## What is in it

- `shell/` — the connect screen: one page, no build step, and the script that calls the window's
  commands (`read_connection`, `save_connection`, `local_server`, `server_answers`).
- `src-tauri/` — the Tauri 2 application: `src/main.rs` holds the window, the saved connection and
  the local server it may start, `tauri.conf.json` the window, the content security policy, the
  identifier and the NSIS bundle with its resources (`tauri.macos.conf.json` and
  `tauri.linux.conf.json` override the targets and resource paths for those platforms),
  `capabilities/` what the page may call.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This client is one piece of it;
the [repository](https://github.com/RickFang666/anvil) has the full documentation
([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
