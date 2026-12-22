/**
 * The protocol-neutral request, response, and stream-event shapes the gateway translates between
 * wire formats and the kernel's clients build from a transcript.
 */

import type { Message, ThinkingLevel, Tool, TranscriptContext } from "./types.ts";
import { getCurrentSystemPrompt, getCurrentTools } from "./vendor/transcript.ts";

export interface CanonicalTextPart {
	type: "text";
	text: string;
}

export interface CanonicalImagePart {
	type: "image";
	data: string;
	mimeType: string;
}

export interface CanonicalReasoningPart {
	type: "reasoning";
	text: string;
	signature?: string;
}

/** Tool-call arguments stay raw JSON text here; only the kernel parses them. */
export interface CanonicalToolCallPart {
	type: "toolCall";
	id: string;
	name: string;
	arguments: string;
}

export type CanonicalContentPart =
	| CanonicalTextPart
	| CanonicalImagePart
	| CanonicalReasoningPart
	| CanonicalToolCallPart;

export type CanonicalRole = "system" | "user" | "assistant" | "tool";

export interface CanonicalMessage {
	role: CanonicalRole;
	content: CanonicalContentPart[];
	/** Set on `tool` messages: the call this result answers. */
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
}

export interface CanonicalTool {
	name: string;
	description: string;
	/** JSON Schema of the arguments. */
	parameters: object;
}

export type CanonicalToolChoice = "auto" | "none" | "required" | { name: string };

export type CanonicalReasoningEffort = "minimal" | "low" | "medium" | "high";

/** How long a provider may keep the request's prefix. Providers that cannot cache ignore it. */
export type CanonicalCacheRetention = "none" | "short" | "long";

export interface CanonicalRequest {
	model: string;
	system?: string;
	messages: CanonicalMessage[];
	tools?: CanonicalTool[];
	toolChoice?: CanonicalToolChoice;
	maxTokens?: number;
	temperature?: number;
	stopSequences?: string[];
	stream: boolean;
	reasoningEffort?: CanonicalReasoningEffort;
	/** Where the request asks its provider to cache the prefix. Unset leaves the provider's own default. */
	cacheRetention?: CanonicalCacheRetention;
	/** Stable key that lets a provider route the request to the cache of an earlier one. */
	cacheKey?: string;
	metadata?: Record<string, unknown>;
}

export interface CanonicalUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	totalTokens: number;
}

export type CanonicalFinishReason = "stop" | "length" | "toolUse" | "error";

export type CanonicalStreamEvent =
	| { type: "start"; id: string; model: string }
	| { type: "text_start"; index: number }
	| { type: "text_delta"; index: number; delta: string }
	| { type: "text_end"; index: number }
	| { type: "reasoning_start"; index: number }
	| { type: "reasoning_delta"; index: number; delta: string }
	| { type: "reasoning_end"; index: number }
	| { type: "toolcall_start"; index: number; id: string; name: string }
	| { type: "toolcall_delta"; index: number; delta: string }
	| { type: "toolcall_end"; index: number }
	| { type: "usage"; usage: CanonicalUsage }
	| { type: "finish"; reason: CanonicalFinishReason; error?: string };

export interface CanonicalResponse {
	id: string;
	model: string;
	content: CanonicalContentPart[];
	finishReason: CanonicalFinishReason;
	usage: CanonicalUsage;
	error?: string;
}

export const EMPTY_USAGE: CanonicalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

/** Overlay the fields a later usage report sets; unset fields keep their earlier value. */
export function mergeCanonicalUsage(base: CanonicalUsage, next: Partial<CanonicalUsage>): CanonicalUsage {
	return {
		inputTokens: next.inputTokens ?? base.inputTokens,
		outputTokens: next.outputTokens ?? base.outputTokens,
		cacheReadTokens: next.cacheReadTokens ?? base.cacheReadTokens,
		cacheWriteTokens: next.cacheWriteTokens ?? base.cacheWriteTokens,
		totalTokens: next.totalTokens ?? base.totalTokens,
	};
}

/** Fill in the total for providers that report only the input and output split. */
export function withUsageTotal(usage: CanonicalUsage): CanonicalUsage {
	return usage.totalTokens > 0 ? usage : { ...usage, totalTokens: usage.inputTokens + usage.outputTokens };
}

function reasoningEffortOf(level: ThinkingLevel | undefined): CanonicalReasoningEffort | undefined {
	switch (level) {
		case undefined:
			return undefined;
		case "minimal":
		case "low":
		case "medium":
		case "high":
			return level;
		case "xhigh":
		case "max":
			return "high";
	}
}

function partsOf(message: Message): CanonicalContentPart[] {
	if (message.role === "system") {
		const text = typeof message.content === "string" ? message.content : message.content.map((part) => part.text).join("\n");
		return [{ type: "text", text }];
	}
	if (message.role === "user") {
		if (typeof message.content === "string") return [{ type: "text", text: message.content }];
		return message.content.map((part) =>
			part.type === "text"
				? ({ type: "text", text: part.text } satisfies CanonicalTextPart)
				: ({ type: "image", data: part.data, mimeType: part.mimeType } satisfies CanonicalImagePart),
		);
	}
	if (message.role === "assistant") {
		return message.content.map((block) => {
			if (block.type === "text") return { type: "text", text: block.text } satisfies CanonicalTextPart;
			if (block.type === "thinking") {
				return {
					type: "reasoning",
					text: block.thinking,
					...(block.thinkingSignature === undefined ? {} : { signature: block.thinkingSignature }),
				} satisfies CanonicalReasoningPart;
			}
			return {
				type: "toolCall",
				id: block.id,
				name: block.name,
				arguments: JSON.stringify(block.arguments),
			} satisfies CanonicalToolCallPart;
		});
	}
	return message.content.map((part) =>
		part.type === "text"
			? ({ type: "text", text: part.text } satisfies CanonicalTextPart)
			: ({ type: "image", data: part.data, mimeType: part.mimeType } satisfies CanonicalImagePart),
	);
}

export interface TranscriptToCanonicalOptions {
	model: string;
	stream?: boolean;
	maxTokens?: number;
	temperature?: number;
	reasoning?: ThinkingLevel;
	toolChoice?: "auto" | "none";
	cacheRetention?: CanonicalCacheRetention;
	cacheKey?: string;
}

/** Fold a transcript (system prompt and tools in its system messages) into one canonical request. */
export function transcriptToCanonical(
	context: TranscriptContext,
	options: TranscriptToCanonicalOptions,
): CanonicalRequest {
	const system = getCurrentSystemPrompt(context.messages);
	const tools = getCurrentTools(context.messages);
	const messages: CanonicalMessage[] = [];
	for (const message of context.messages) {
		if (message.role === "system") continue;
		if (message.role === "toolResult") {
			messages.push({
				role: "tool",
				content: partsOf(message),
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				isError: message.isError,
			});
			continue;
		}
		messages.push({ role: message.role, content: partsOf(message) });
	}
	const reasoningEffort = reasoningEffortOf(options.reasoning);
	return {
		model: options.model,
		...(system.length > 0 ? { system } : {}),
		messages,
		...(tools.length > 0 ? { tools: tools.map(toCanonicalTool) } : {}),
		...(options.toolChoice === undefined ? {} : { toolChoice: options.toolChoice }),
		...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
		...(options.temperature === undefined ? {} : { temperature: options.temperature }),
		stream: options.stream ?? true,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
		...(options.cacheRetention === undefined ? {} : { cacheRetention: options.cacheRetention }),
		...(options.cacheKey === undefined ? {} : { cacheKey: options.cacheKey }),
	};
}

function toCanonicalTool(tool: Tool): CanonicalTool {
	return { name: tool.name, description: tool.description, parameters: tool.parameters };
}

/** Fold stream events into the response a non-streaming caller gets. */
export function collectCanonicalResponse(events: readonly CanonicalStreamEvent[]): CanonicalResponse {
	const parts = new Map<number, CanonicalContentPart>();
	let id = "";
	let model = "";
	let finishReason: CanonicalFinishReason = "stop";
	let error: string | undefined;
	let usage: CanonicalUsage = EMPTY_USAGE;

	const block = (index: number): CanonicalContentPart => {
		const existing = parts.get(index);
		if (existing !== undefined) return existing;
		const created: CanonicalContentPart = { type: "text", text: "" };
		parts.set(index, created);
		return created;
	};

	for (const event of events) {
		switch (event.type) {
			case "start":
				id = event.id;
				model = event.model;
				break;
			case "text_start":
				parts.set(event.index, { type: "text", text: "" });
				break;
			case "text_delta": {
				const part = block(event.index);
				if (part.type === "text") part.text += event.delta;
				break;
			}
			case "reasoning_start":
				parts.set(event.index, { type: "reasoning", text: "" });
				break;
			case "reasoning_delta": {
				const part = block(event.index);
				if (part.type === "reasoning") part.text += event.delta;
				break;
			}
			case "toolcall_start":
				parts.set(event.index, { type: "toolCall", id: event.id, name: event.name, arguments: "" });
				break;
			case "toolcall_delta": {
				const part = block(event.index);
				if (part.type === "toolCall") part.arguments += event.delta;
				break;
			}
			case "usage":
				usage = event.usage;
				break;
			case "finish":
				finishReason = event.reason;
				error = event.error;
				break;
			default:
				break;
		}
	}

	return {
		id,
		model,
		content: [...parts.entries()].sort(([left], [right]) => left - right).map(([, part]) => part),
		finishReason,
		usage,
		...(error === undefined ? {} : { error }),
	};
}

/** Text of a canonical message, for protocols that carry tool results as plain text. */
export function canonicalText(content: readonly CanonicalContentPart[]): string {
	return content
		.filter((part): part is CanonicalTextPart => part.type === "text")
		.map((part) => part.text)
		.join("\n");
}
