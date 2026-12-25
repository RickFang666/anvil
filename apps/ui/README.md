# @anvil-agent/ui

The local web UI that `anvil ui` serves: one page in front of the same runs `anvil run` starts, with no build step. It listens on the loopback interface, so the page, its JSON API and the runs it streams stay on the machine that started them.

## Install

npm install @anvil-agent/ui

The `anvil` command depends on this package, so `npm install -g @anvil-agent/cli` brings it along.

## Use

```bash
anvil ui
```

The command prints `[ui] open http://127.0.0.1:8788 in a browser`; `--port`, `--host` and `--cwd` change where it listens and which workspace it serves. The page shows the session list, the transcript with its tool calls and diffs, the event timeline, and the tokens and cost of a run. Enter sends a message, Stop (or closing the tab) cancels the run, and a tool call the permission mode does not allow on its own is approved in the page.

- The page reads a small JSON API (`GET /api/state`, `GET /api/sessions`, `GET /api/sessions/<id>`, `GET /api/sessions/<id>/events`) and one streaming endpoint, `POST /api/run`, which sends `text`, `tool`, `domain`, `approval` and `result` events.
- `startUi(options)` is the server `anvil ui` starts: it returns the `url` and `port` it listens on and a `close()` that cancels every run still in flight.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
