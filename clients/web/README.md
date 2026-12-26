# @anvil-agent/web-client

The Anvil client in the browser: six screens over the control API of `anvil ui`, written in React and built by Vite.

## Run it

```
pnpm install
pnpm -C clients/web build
pnpm anvil ui --cwd <a project>
```

The build lands in `apps/ui/client`, which `anvil ui` serves at `http://127.0.0.1:8788/app/`; `--assets <dir>` serves another build, and `pnpm -C clients/web dev` serves the client from Vite with `/api` proxied to a server on port 8788.

## What is in it

- **Run**: start a run, watch its text and tool calls as they stream, answer an approval or a question, stop it, and reopen any earlier run.
- **Sessions**: the sessions of the project, a search across their transcripts, and one session's usage, todos, delegations and events.
- **Checkpoints**: what a session changed in the workspace, and the undo of the newest checkpoint.
- **Files**: the workspace tree and the text of a file.
- **Jobs**: background runs with their logs, and the project's schedule.
- **Gateway**: health, models, usage and the account pool of the model gateway.

Every screen is a link: `?tab=<screen>`, `?session=<id>` and `?run=<id>` open one on its own.

## How it is put together

- `src/client.ts` builds the client from `@anvil-agent/client-api`, so every route is one typed method and a run's frames arrive as events.
- `src/hooks.ts` holds `useLoad`, the one way a screen reads something that can fail or be reloaded.
- `src/ui.tsx` holds the panels, buttons and fields the screens share; the styling is Tailwind, built into the bundle.
- The bundle loads no inline script or style, which is what the server's content security policy allows.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This client is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
