# @anvil-agent/llm

The protocol layer under Anvil's clients and gateway: one canonical request, response and stream-event shape, a wire adapter per protocol that translates to and from it, and the stream function the agent loop calls.

## Install

npm install @anvil-agent/llm

## Use

```ts
import { authHeaders, upstreamAdapter, wireAdapter } from "@anvil-agent/llm";

// An Anthropic client's request body, read as the canonical request.
const request = wireAdapter("anthropic-messages").parseRequest({
  model: "claude-sonnet-4-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: "hello" }],
});

// The same request, in the protocol an OpenAI Responses account speaks.
const upstream = upstreamAdapter("openai-responses");
const response = await fetch(upstream.url("https://api.openai.com/v1", request), {
  method: "POST",
  headers: { "content-type": "application/json", ...authHeaders("bearer", process.env.OPENAI_API_KEY ?? "") },
  body: JSON.stringify(upstream.buildBody(request)),
});

// The account's answer, read back as a canonical response.
const answer = upstream.parseResponse(await response.json());
```

- `wireAdapter(id)` serves a client protocol (`WIRE_PROTOCOLS`: Anthropic Messages, OpenAI Chat Completions, OpenAI Responses, Gemini `generateContent`): it parses a request, builds a response, and encodes and decodes stream frames. `upstreamAdapter(id)` speaks to a provider and covers those four plus Bedrock Converse, Cohere Chat v2 and Mistral's chat dialect (`UPSTREAM_PROTOCOLS`).
- `createStreamFn(protocol, options?)` turns a protocol into the stream function the kernel calls: a `Model` and a transcript (`normalizeContext`) in, a stream of message events out, with the bounded retries of `retry.ts` around the request.
- The `Canonical*` shapes are the protocol-neutral middle: `transcriptToCanonical`, `collectCanonicalResponse` and `canonicalText` build and read them, and `withProviderOptions` adds the settings only one protocol has (Cohere's thinking, Mistral's `safePrompt`, Gemini's `cachedContent`).
- `providerPreset(id)` and `PROVIDER_PRESETS` name the base URL, protocol and key variable of the services a run can talk to directly; `priceTokens`, `parsePriceCatalog` and `mergePriceCatalogs` price what a response spent.

The [architecture notes](https://github.com/RickFang666/anvil/blob/main/docs/ARCHITECTURE.md) describe how it fits into a run.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
