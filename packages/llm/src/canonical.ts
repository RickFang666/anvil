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

export interface CohereProviderOptions {
	/** Ask a reasoning model to think before it answers. */
	thinking?: boolean;
	/** Most tokens Cohere may spend thinking. */
	thinkingTokenBudget?: number;
}

export interface MistralProviderOptions {
	/** Prepend Mistral's safety prompt to the system message. */
	safePrompt?: boolean;
	/** Seed for a repeatable sampling. */
	randomSeed?: number;
	/** Let the model emit several tool calls in one turn. */
	parallelToolCalls?: boolean;
}

export interface GeminiProviderOptions {
	/** A context cache the request reads instead of sending the prefix again, e.g. `cachedContents/abc`. */
	cachedContent?: string;
}

/**
 * Settings only one protocol has. They ride along the canonical request and each translator sends
 * the ones its own protocol understands; a protocol that has no such setting drops it.
 */
export interface CanonicalProviderOptions {
	cohere?: CohereProviderOptions;
	mistral?: MistralProviderOptions;
	gemini?: GeminiProviderOptions;
}

/** A span of the answer an upstream attributes to a document it was given. */
export interface CanonicalCitation {
	start: number;
	end: number;
	text: string;
	documentIds?: string[];
	/** The upstream's own source records, kept as they came. */
	sources?: unknown[];
}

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
	/** Settings of a single protocol, for the protocols that have them. */
	providerOptions?: CanonicalProviderOptions;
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
	| { type: "citation"; citation: CanonicalCitation }
	| { type: "finish"; reason: CanonicalFinishReason; error?: string };

export interface CanonicalResponse {
	id: string;
	model: string;
	content: CanonicalContentPart[];
	finishReason: CanonicalFinishReason;
	usage: CanonicalUsage;
	/** Citations the upstream reported, in the order it reported them. */
	citations?: CanonicalCitation[];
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
	providerOptions?: CanonicalProviderOptions;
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
		...(options.providerOptions === undefined ? {} : { providerOptions: options.providerOptions }),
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
	const citations: CanonicalCitation[] = [];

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
			case "citation":
				citations.push(event.citation);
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
		...(citations.length === 0 ? {} : { citations }),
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

const PROTOCOL_KEYS = ["cohere", "mistral", "gemini"] as const;

function recordOf(value: unknown, key: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`"${key}" must be an object`);
	}
	return value as Record<string, unknown>;
}

function settingsOf(value: unknown, key: string, known: readonly string[]): Record<string, unknown> {
	const raw = recordOf(value, key);
	for (const name of Object.keys(raw)) {
		if (!known.includes(name)) {
			throw new Error(`"${key}" has an unknown setting "${name}" (known: ${known.join(", ")})`);
		}
	}
	return raw;
}

function booleanOf(value: unknown, key: string): boolean {
	if (typeof value !== "boolean") throw new Error(`"${key}" must be true or false`);
	return value;
}

function integerOf(value: unknown, key: string, least: number): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < least) {
		throw new Error(`"${key}" must be a whole number of at least ${least}`);
	}
	return value;
}

function textOf(value: unknown, key: string): string {
	if (typeof value !== "string" || value.length === 0) throw new Error(`"${key}" must be a non-empty string`);
	return value;
}

/** Per-protocol settings from configuration, checked setting by setting. */
export function parseProviderOptions(value: unknown): CanonicalProviderOptions {
	const raw = recordOf(value, "providerOptions");
	for (const key of Object.keys(raw)) {
		if (!PROTOCOL_KEYS.includes(key as (typeof PROTOCOL_KEYS)[number])) {
			throw new Error(`"providerOptions" has an unknown protocol "${key}" (known: ${PROTOCOL_KEYS.join(", ")})`);
		}
	}
	const options: CanonicalProviderOptions = {};
	if (raw.cohere !== undefined) {
		const cohere = settingsOf(raw.cohere, "providerOptions.cohere", ["thinking", "thinkingTokenBudget"]);
		options.cohere = {
			...(cohere.thinking === undefined ? {} : { thinking: booleanOf(cohere.thinking, "providerOptions.cohere.thinking") }),
			...(cohere.thinkingTokenBudget === undefined
				? {}
				: { thinkingTokenBudget: integerOf(cohere.thinkingTokenBudget, "providerOptions.cohere.thinkingTokenBudget", 1) }),
		};
	}
	if (raw.mistral !== undefined) {
		const mistral = settingsOf(raw.mistral, "providerOptions.mistral", ["safePrompt", "randomSeed", "parallelToolCalls"]);
		options.mistral = {
			...(mistral.safePrompt === undefined ? {} : { safePrompt: booleanOf(mistral.safePrompt, "providerOptions.mistral.safePrompt") }),
			...(mistral.randomSeed === undefined ? {} : { randomSeed: integerOf(mistral.randomSeed, "providerOptions.mistral.randomSeed", 0) }),
			...(mistral.parallelToolCalls === undefined
				? {}
				: { parallelToolCalls: booleanOf(mistral.parallelToolCalls, "providerOptions.mistral.parallelToolCalls") }),
		};
	}
	if (raw.gemini !== undefined) {
		const gemini = settingsOf(raw.gemini, "providerOptions.gemini", ["cachedContent"]);
		options.gemini = {
			...(gemini.cachedContent === undefined
				? {}
				: { cachedContent: textOf(gemini.cachedContent, "providerOptions.gemini.cachedContent") }),
		};
	}
	return options;
}

/** Lay `overlay` over `base` setting by setting; a setting `overlay` names wins. */
export function mergeProviderOptions(
	base: CanonicalProviderOptions | undefined,
	overlay: CanonicalProviderOptions | undefined,
): CanonicalProviderOptions | undefined {
	if (base === undefined) return overlay;
	if (overlay === undefined) return base;
	const cohere = { ...base.cohere, ...overlay.cohere };
	const mistral = { ...base.mistral, ...overlay.mistral };
	const gemini = { ...base.gemini, ...overlay.gemini };
	return {
		...(Object.keys(cohere).length === 0 ? {} : { cohere }),
		...(Object.keys(mistral).length === 0 ? {} : { mistral }),
		...(Object.keys(gemini).length === 0 ? {} : { gemini }),
	};
}

/** The request an upstream receives: its account's own settings, under the ones the request carries. */
export function withProviderOptions(
	request: CanonicalRequest,
	options: CanonicalProviderOptions | undefined,
): CanonicalRequest {
	const providerOptions = mergeProviderOptions(options, request.providerOptions);
	return providerOptions === undefined ? request : { ...request, providerOptions };
}
