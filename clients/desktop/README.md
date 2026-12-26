# The Anvil desktop shell

A native window around the client `anvil ui` serves: it asks which server to talk to, remembers the
answer, and then shows that server's client under `/app/`. It runs no agent of its own — the kernel,
the gateway and the workspace stay in the process the CLI started.

## Run it

It needs a Rust toolchain, and on Windows the WebView2 runtime that Windows 11 already carries:

```bash
pnpm anvil ui --cwd <a project>             # terminal 1: the server, and the client it serves
cd clients/desktop/src-tauri && cargo run   # terminal 2: the shell
```

The window asks for the server's address and, when the server was started with `--token`, for that
token. Both are kept in `connection.json` in the application's own configuration directory, so the
next start has them filled in; delete that file to be asked again.

An installer or a portable binary needs the Tauri CLI: `pnpm dlx @tauri-apps/cli@2 build` from
`clients/desktop/src-tauri`. Bundling is off in `tauri.conf.json` until a release decides its icons
and its signing.

## What is in it

- `shell/` — the connect screen: one page, no build step, and the script that calls the shell's two
  commands.
- `src-tauri/` — the Tauri 2 application: `src/main.rs` holds the window and the two commands
  (`read_connection` and `save_connection`), `tauri.conf.json` the window, the content security
  policy and the identifier, `capabilities/` what the page may call.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This shell is one piece of it;
the [repository](https://github.com/RickFang666/anvil) has the full documentation
([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
