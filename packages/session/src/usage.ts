/**
 * What a transcript spent: the tokens and the cost its assistant messages reported. A run prices
 * every response as it happens, so this is what the run itself said it used, not a second guess.
 */

import type { Message } from "@anvil-agent/llm";

export interface TranscriptUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	/** USD the run reported for these responses. */
	cost: number;
}

/** The sum over a transcript's assistant messages; undefined when it has none. */
export function transcriptUsage(transcript: readonly { message: Message }[]): TranscriptUsage | undefined {
	let found = false;
	const total: TranscriptUsage = {
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		totalTokens: 0,
		cost: 0,
	};
	for (const { message } of transcript) {
		if (message.role !== "assistant") continue;
		found = true;
		total.inputTokens += message.usage.input;
		total.outputTokens += message.usage.output;
		total.cacheReadTokens += message.usage.cacheRead;
		total.cacheWriteTokens += message.usage.cacheWrite;
		total.totalTokens += message.usage.totalTokens;
		total.cost += message.usage.cost.total;
	}
	return found ? total : undefined;
}
