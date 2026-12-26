# Anvil on NSH (experiment)

A native Rust client for Anvil, written against NSH instead of a web view: the same six screens as
`clients/web` (run, sessions, checkpoints, files, jobs, gateway), over the same control API of
`anvil ui`, with no JavaScript in the process.

It is an experiment, not the client Anvil ships. NSH is young, its API moved under the code while
this was written, and a project that wants contributors cannot ask them to learn a toolkit with one
maintainer. The client Anvil ships is `clients/web` — one React application that a browser, the
desktop shell and the phone all load — and the Rust here stays in the repository as a reference for
what a fully native client has to do: read a run's server-sent frames, keep a partial frame until the
rest of it arrives, rejoin a stream from the sequence number the server numbered a frame with, and
hold an approval or a question open while the run waits.

## What is in it

- `src/api/` — the control API in Rust: `client.rs` and `endpoints.rs` for the routes, `sse.rs` for
  the stream parser, `transport.rs` for the seam a host replaces, `model.rs` for the shapes, and
  `testing.rs` for the fixtures the parser is checked against.
- `src/ui/` — one module per screen, and the connect screen that takes the server's address and token.
- `src/lib.rs`, `src/main.rs` — the application and the entry point the platform runs.

## Run it

It needs a Rust toolchain and the NSH crates, and it is not built by CI or by `pnpm build`:

```bash
cd experiments/nsh-client
cargo run
```

Start `anvil ui --cwd <a project>` first (with `--token <a token>` if it is not on loopback), then
type its address and the token on the connect screen. The desktop binary runs on macOS, Windows and
Linux; a phone build would need a TSX entry, which this experiment does not carry.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This experiment is one piece of
it; the [repository](https://github.com/RickFang666/anvil) has the full documentation
([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
