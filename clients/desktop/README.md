# The Anvil desktop client

A native window around the Anvil client. On start it uses the server it remembers, or a local one at
`http://127.0.0.1:8788`; when nothing answers there and an `anvil` command is installed (beside the
app, in its resources, or on PATH) the window starts `anvil ui` for the home directory itself, so
opening the app is all a person has to do. The kernel, the gateway and the workspace stay in the
server process.

## Run it

It needs a Rust toolchain, and on Windows the WebView2 runtime that Windows 11 already carries:

```bash
pnpm anvil ui --cwd <a project>             # optional: the window starts one itself when `anvil` is on PATH
cd clients/desktop/src-tauri && cargo run   # the desktop window
```

The window goes straight to the server it used last when that server still answers, else to a local
one at `http://127.0.0.1:8788` (starting `anvil ui` with the `anvil` command found through `ANVIL_CLI`,
next to the program, in `resources/`, or on PATH). Only when neither answers does the connect form
wait for an address and, when the server was started with `--token`, a token. Both are kept in
`connection.json` in the application's own configuration directory.

## Package it

An installer or a portable binary needs the Tauri CLI: `pnpm dlx @tauri-apps/cli@2 build` from
`clients/desktop/src-tauri`. Bundling is off in `tauri.conf.json` until a release decides its icons,
its signing and whether it carries a copy of the CLI beside the app.

## What is in it

- `shell/` — the connect screen: one page, no build step, and the script that calls the window's
  commands (`read_connection`, `save_connection`, `local_server`, `server_answers`).
- `src-tauri/` — the Tauri 2 application: `src/main.rs` holds the window, the saved connection and
  the local server it may start, `tauri.conf.json` the window, the content security policy and the
  identifier, `capabilities/` what the page may call.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This client is one piece of it;
the [repository](https://github.com/RickFang666/anvil) has the full documentation
([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
