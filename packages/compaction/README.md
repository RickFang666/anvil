# @anvil-agent/compaction

Planning an automatic compaction: when a transcript approaches the model's context window, the oldest complete turns are replaced by one summary entry. This package decides where to cut and writes the request that asks for the summary; the run does the summarizing.

## Install

npm install @anvil-agent/compaction

## Use

```ts
import { planCompaction, renderSummaryRequest, type TranscriptEntry } from "@anvil-agent/compaction";

const transcript: TranscriptEntry[] = [
  { entryId: "e1", message: { role: "user", content: "Add a health check to the server", timestamp: 0 } },
  { entryId: "e2", message: { role: "user", content: "Now write the test for it", timestamp: 1 } },
  { entryId: "e3", message: { role: "user", content: "Run the suite and fix what fails", timestamp: 2 } },
  { entryId: "e4", message: { role: "user", content: "Open a pull request", timestamp: 3 } },
];

// A real window is 200_000 tokens; these small numbers keep the example short.
const plan = planCompaction(transcript, { contextWindow: 40, reserveTokens: 8, keepRecentTokens: 8 });
if (plan !== undefined) {
  // The first three turns are dropped and the last one is kept.
  const request = renderSummaryRequest(plan.dropped); // send this to a model
  console.log(`${plan.dropped.length} dropped, ${plan.tokensBefore} -> ${plan.tokensAfter} tokens`);
}
```

- `planCompaction(transcript, options)` answers `undefined` while the transcript still fits; otherwise `cut`, `dropped` and `kept` mark the split. The cut always lands on a user message, so a turn is dropped whole and no tool call loses its result.
- `renderSummaryRequest(dropped)` is the request for the handoff note, and `SUMMARY_SYSTEM_PROMPT` is the system prompt that goes with it.
- `estimateTokens`, `estimateMessageTokens` and `renderMessage` are the measurements the plan uses: four characters per token, no tokenizer.
- `options` takes `contextWindow` plus optional `reserveTokens` (default 16384) and `keepRecentTokens` (default 20000).

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
