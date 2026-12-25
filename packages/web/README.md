# @anvil-agent/web

What a run may read from the web: `web_fetch` reads one page and returns the text a reader would see, and `web_search` returns titles, URLs and snippets. Both only read, so a read-only run may still research, and a fetch is the one tool that leaves the machine, so every hop of it is checked.

## Install

npm install @anvil-agent/web

## Use

```ts
import { createWebTools, fetchPage, searchWeb } from "@anvil-agent/web";

const page = await fetchPage("https://example.com/docs", { maxBytes: 200_000 });
console.log(page.status, page.truncated, page.text);

const found = await searchWeb("git worktree", { endpoint: "https://searx.example.com/search" });
for (const result of found.results) console.log(result.title, result.url);

const tools = createWebTools({ timeoutMs: 15_000 }); // web_fetch and web_search
```

- `fetchPage(url, options?)` follows redirects itself and checks every hop: http and https only, public hosts only unless `allowPrivate` is set, a byte cap on the body, a timeout on the whole thing, and a body that is not text is refused. It answers with a `FetchedPage`: where the page ended up, its status and content type, its text, and whether it was cut.
- The text is what a reader would see: `htmlToText(html)` drops scripts, styles and markup and decodes entities, JSON is indented, and `raw: true` returns the body as it arrived. `isPrivateHostname(hostname)` and `isPrivateAddress(address)` are the host rules a fetch obeys.
- `searchWeb(query, options?)` needs a backend: `BRAVE_API_KEY` from the environment, or an `endpoint` the project names, which wins over Brave and may live on a private host. With neither it fails with a `WebError` that says what to set.
- `createWebTools(options?)` returns the `web_fetch` and `web_search` tools of one run, both with `effect: "read"`. `parseWebConfig(value)` validates the `web` setting of `.anvil/config.json`.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
