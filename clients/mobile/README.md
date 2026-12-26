# The Anvil mobile app

A native phone client for the control API of `anvil ui`, built with React Native and Expo (TypeScript). It shares `@anvil-agent/client-api` with the web client and the desktop shell: every route is one typed method and a run's frames arrive as events. It runs no agent of its own — the kernel, the gateway and the workspace stay in the process the CLI started on your computer.

## Run it

```bash
pnpm install
pnpm -C clients/mobile start
```

The Expo dev server prints a QR code: scan it with Expo Go (SDK 58) on a phone on the same network, or press `a` / `i` for an Android emulator or iOS simulator (`pnpm -C clients/mobile android`, `pnpm -C clients/mobile ios`). The app uses only modules Expo Go already carries, so the first run needs no development build; `npx expo run:android` or EAS makes a standalone app later.

The same app also runs in a browser for a quick preview: `pnpm -C clients/mobile web` serves it at `http://localhost:8081`, and `?server=http://127.0.0.1:8788&token=<token>` in that address prefills the Connect screen. A browser reaches `anvil ui` cross-origin, so the server has to answer CORS preflight and headers (and a token is required, because the server refuses untokened requests from another origin); `npx expo export --platform web` writes a static build to `dist/`.

`pnpm -C clients/mobile typecheck` type-checks the app.

## Connect

On the computer, start the server so the phone can reach it, with pairing on:

```bash
anvil ui --cwd <a project> --host 0.0.0.0 --pair
```

The server prints a one-time code such as `ABCD-EFGH`, good for five minutes. On the phone pick **Pair with code**, enter `http://<computer's LAN address>:8788`, the code and an optional device name: the app posts the code to `/api/pair/claim`, gets a device token of its own, tests it against `/api/state`, and remembers the connection. Each phone is listed in `<project>/.anvil/devices.json` (by token hash only) and can be revoked without touching the others.

A shared secret still works: start the server with `--token <token>` instead and pick **Token** on the phone. The address and token are kept in AsyncStorage, so the next start goes straight to the sessions. Plain http is allowed for local-network addresses (iOS `NSAllowsLocalNetworking` / `NSAllowsArbitraryLoads`, Android `usesCleartextTraffic`); use https or a VPN when the server is not on your own network.

## What is in it

- **Connect**: the server URL with either a pairing code (single-use, expires in minutes) or the optional shared token, tested against `/api/state` before the connection is remembered, with the `anvil ui` command to run beside it.
- **Sessions**: every session of the workspace, newest first, with its model, age and message count; search filters the list and asks the server for matching messages, pull down to refresh, and "New session" starts a fresh conversation.
- **Conversation**: the transcript — what you sent, the answer as it streams, tool calls with their status and result, approvals, questions and notices — followed live while a run works. Approvals are Allow once / Allow session / Deny; questions take a choice or a written answer. The composer sends, or while a run works steers it, queues a follow-up or stops it, with the model and permission mode beside it.
- **Settings**: the connected server and workspace (and `Paired as <name>` for a paired phone), the default model and permission mode for new runs, a link to the gateway, and Disconnect.
- **Gateway**: health, the routing pool (accounts, quotas, keys) and usage (totals and per account/model).

## How it is put together

- `src/transport.ts` — the `Transport` of `@anvil-agent/client-api` for a phone: JSON over `fetch`; the server-sent stream over `XMLHttpRequest`, because React Native's `fetch` has no streaming body. `onprogress` hands over `responseText` as it grows, the new slice is fed to the package's `SseParser`, and each frame goes to the client; `AbortSignal` aborts the request.
- `src/pairing.ts` — `claimPairing(base, code, name)`: `POST /api/pair/claim` for a device token, with the server's refusal message (wrong, expired or used code, pairing off) passed through as an `ApiError`.
- `src/store.ts` — zustand state: the connection (persisted in AsyncStorage, with the device name a paired phone was given), the `ControlClient` built from the transport, sessions, the conversation (rebuilt from a transcript with `conversationFromTranscript`, folded from a run's frames with `applyRunEvent`), the followed run, models, server state and errors. A dropped stream is rejoined from the last sequence it saw.
- `src/components/` — plain React Native screens on the web client's zinc theme with an amber accent: `ConnectScreen`, `SessionsScreen`, `ConversationScreen` with `Rows` and `Composer`, `SettingsScreen`, `GatewayScreen`, and the shared `ui` pieces.
- `App.tsx` — the navigation state: connect → sessions → conversation, settings, gateway; Android's back button walks back to the sessions.
- `metro.config.js` — watches the repository root and resolves modules from the app and the repository, so the workspace package `@anvil-agent/client-api` bundles from source.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This app is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
