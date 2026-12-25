# @anvil-agent/gateway

An HTTP gateway in front of several model accounts: it accepts Anthropic Messages, OpenAI Chat Completions, OpenAI Responses and Gemini `generateContent` requests, translates each one into the protocol its upstream account speaks, streams the answer back in the client's protocol, fails over between accounts, and counts what every attempt spent.

## Install

npm install @anvil-agent/gateway

## Use

```ts
import { loadAccounts, startGateway } from "@anvil-agent/gateway";

const accounts = await loadAccounts(".anvil/gateway.json");

const { url } = await startGateway({
  port: 8787,
  accounts,
  usageFile: ".anvil/gateway-usage.jsonl",
  strategy: "round-robin",
  logger: (message) => console.log(`[gateway] ${message}`),
});

console.log(`listening on ${url}`);
```

`.anvil/gateway.json` holds `{ "accounts": [ { "id": "ark", "provider": "volcengine-ark", "protocol": "anthropic-messages", "baseUrl": "https://ark.cn-beijing.volces.com/api/compatible", "apiKeyEnv": "ARK_API_KEY", "models": ["doubao-seed-evolving"] } ] }`: the key is read from the environment variable the account names, so the file carries no secret.

- `loadAccounts(path, env?)` and `parseAccounts(text, env?)` read and validate that file; `defaultAccounts(upstream)` serves mock accounts against one upstream URL when there is none.
- `startGateway(options)` listens on `port` and returns `{ server, url, usage? }`; `createGatewayHandler(options)` is the same handler for a server of your own. Beside the model endpoints the gateway answers `GET /health`, `GET /v1/models`, `GET /v1beta/models`, `GET /usage`, `GET /pool` and `POST /pool/refresh`.
- `AccountPool` orders the accounts that serve a model (`order`, `round-robin`, `least-used`, `weighted`), benches one that answers `429` or `5xx` for `cooldownMs`, and with `QuotaLedger` tries an account whose window is spent last instead of refusing the request.
- `TokenStore` mints a key with an account's `tokenCommand` and renews the token of an account that signed in (`signIn`, `openTokenStore`); `GatewayState` remembers which model each session is on and opens the model-switch gate; `UsageLedger` and `openUsageFile` keep the ledger in memory and on disk.

The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
