# @anvil-agent/web-client

The Anvil client in the browser: one conversation per session over the control API of `anvil ui`, written in React and built by Vite.

## Run it

```
pnpm install
pnpm -C clients/web build
pnpm anvil ui --cwd <a project>
```

The build lands in `apps/ui/client`, which `anvil ui` serves at `http://127.0.0.1:8788/app/` and sends `/` to; `--assets <dir>` serves another build, and `pnpm -C clients/web dev` serves the client from Vite with `/api` proxied to a server on port 8788.

## What is in it

- **The conversation**: what you sent, the answer as it streams with its reasoning behind a fold, the tool calls that followed each other as one group you open, the approvals and questions of the run, and the notices it raised.
- **The composer**: starts a run or steers the one at work, with the model and the permission mode beside it and the todo list of the run above it.
- **The sessions**: every session of the workspace, newest first, grouped by day and searchable.
- **The panel**: what the session changed as a diff you can undo, the files of the workspace, and the tokens and cost it spent.

`Ctrl+B` hides the sessions, `Ctrl+J` the panel, `Ctrl+I` focuses the composer and `Esc` stops the run; `?session=<id>` and `?run=<id>` are links of their own.

## How it is put together

- `src/client.ts` builds the client from `@anvil-agent/client-api`, so every route is one typed method and a run's frames arrive as events.
- `src/store.ts` holds what the client shows and remembers the model, the permission mode and which panels are open.
- `src/components` holds one file per part — the timeline, the rows, the composer, the header, the sessions and the panel; the styling is Tailwind, built into the bundle.
- The bundle loads no inline script or style, which is what the server's content security policy allows.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This client is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
