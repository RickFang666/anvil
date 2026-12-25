/**
 * Planning an automatic compaction. When a transcript approaches the model's context window, the
 * oldest complete turns are replaced by one summary entry; the session keeps every original entry
 * on disk. Nothing here calls a model: the run does the summarizing.
 */

import type { Message } from "@anvil-agent/llm";

/** Room left for the next answer. */
export const DEFAULT_RESERVE_TOKENS = 16_384;
/** How much recent conversation survives a compaction. */
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;
/** A tool result is trimmed to this many characters before it reaches the summarizer. */
export const MAX_SUMMARY_TOOL_RESULT_CHARS = 2_000;

export const SUMMARY_SYSTEM_PROMPT = `You compact a coding session so another agent can continue it without reading the original transcript.
Answer with the handoff note only: no preamble, no tool calls, no questions.`;

export interface TranscriptEntry {
	entryId: string;
	message: Message;
}

export interface CompactionOptions {
	contextWindow: number;
	/** Room left for the next answer. Default: {@link DEFAULT_RESERVE_TOKENS}. */
	reserveTokens?: number;
	/** How much recent conversation survives a compaction. Default: {@link DEFAULT_KEEP_RECENT_TOKENS}. */
	keepRecentTokens?: number;
}

export interface CompactionPlan {
	/** Index in the transcript of the first entry that survives. */
	cut: number;
	dropped: TranscriptEntry[];
	kept: TranscriptEntry[];
	tokensBefore: number;
	tokensAfter: number;
}

/** Four characters per token: enough to decide when to compact, and it costs no tokenizer. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
	if (typeof content === "string") return content;
	return content.map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`)).join("");
}

/** One message as plain text. Thinking is left out: the next agent does not need it. */
export function renderMessage(message: Message, maxToolResultChars = Number.POSITIVE_INFINITY): string {
	switch (message.role) {
		case "system":
			return `[system]\n${textOf(message.content)}`;
		case "user":
			return `[user]\n${textOf(message.content)}`;
		case "assistant": {
			const parts: string[] = [];
			for (const block of message.content) {
				if (block.type === "text") parts.push(block.text);
				else if (block.type === "toolCall") parts.push(`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`);
			}
			return `[assistant]\n${parts.join("\n")}`;
		}
		case "toolResult": {
			const text = textOf(message.content);
			const trimmed = text.length > maxToolResultChars ? `${text.slice(0, maxToolResultChars)}…` : text;
			return `[tool result ${message.toolName}${message.isError ? " (error)" : ""}]\n${trimmed}`;
		}
	}
}

export function estimateMessageTokens(message: Message): number {
	return estimateTokens(renderMessage(message)) + 4;
}

/**
 * Where to cut, or undefined when the transcript still fits. The cut always lands on a user
 * message, so a turn is dropped whole and no tool call loses its result.
 */
export function planCompaction(
	transcript: readonly TranscriptEntry[],
	options: CompactionOptions,
): CompactionPlan | undefined {
	const reserve = options.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
	const keepRecent = options.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS;
	const tokens = transcript.map((entry) => estimateMessageTokens(entry.message));
	const tokensBefore = tokens.reduce((sum, value) => sum + value, 0);
	if (transcript.length === 0 || tokensBefore <= options.contextWindow - reserve) return undefined;

	// Walk back until the kept tail covers keepRecent; that index is where the cut wants to land.
	let cut = transcript.length;
	let recent = 0;
	while (cut > 0 && recent < keepRecent) {
		cut--;
		recent += tokens[cut];
	}
	cut = Math.min(cut, transcript.length - 1);
	// Stepping back to a user message keeps a little more than asked, never less. Cutting anywhere
	// else would split a turn and leave a tool call without its result.
	while (cut > 0 && transcript[cut].message.role !== "user") cut--;
	if (cut <= 0 || transcript[cut].message.role !== "user") return undefined;

	return {
		cut,
		dropped: transcript.slice(0, cut),
		kept: transcript.slice(cut),
		tokensBefore,
		tokensAfter: tokens.slice(cut).reduce((sum, value) => sum + value, 0),
	};
}

/** The request that asks a model to write the handoff note for the dropped turns. */
export function renderSummaryRequest(dropped: readonly TranscriptEntry[]): string {
	const transcript = dropped
		.map((entry) => renderMessage(entry.message, MAX_SUMMARY_TOOL_RESULT_CHARS))
		.join("\n\n");
	return `Summarize the session below so another agent can continue it without reading it.

Write a handoff note in plain text, under 400 words, with these sections:
- Goal: what the user asked for, in their terms.
- State: what is done and what is on disk right now.
- Decisions: choices later work depends on, with the reason.
- Next: what remains, in order.

Keep file paths, commands and identifiers exact. Do not invent anything the transcript does not say,
and do not answer the user's request again.

<transcript>
${transcript}
</transcript>`;
}
