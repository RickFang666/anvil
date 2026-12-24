/**
 * Anthropic Messages wire format: canonical requests, responses, and stream events to and from the
 * shapes the `/v1/messages` API speaks.
 */

import {
	canonicalText,
	EMPTY_USAGE,
	mergeCanonicalUsage,
	withUsageTotal,
	type CanonicalContentPart,
	type CanonicalCacheRetention,
	type CanonicalFinishReason,
	type CanonicalMessage,
	type CanonicalReasoningEffort,
	type CanonicalRequest,
	type CanonicalResponse,
	type CanonicalStreamEvent,
	type CanonicalTool,
	type CanonicalToolChoice,
	type CanonicalUsage,
} from "../canonical.ts";
import { parseToolCallArguments } from "../vendor/json-parse.ts";
import {
	asArray,
	asBoolean,
	asNumber,
	asRecord,
	asString,
	requireArray,
	requireRecord,
	requireString,
	WireFormatError,
} from "./access.ts";
import { formatSSE, parseSSEData, type SSEEvent } from "./sse.ts";

const DEFAULT_MAX_TOKENS = 4096;

const THINKING_BUDGETS: Record<CanonicalReasoningEffort, number> = {
	minimal: 1024,
	low: 2048,
	medium: 4096,
	high: 8192,
};

export interface AnthropicCacheControl {
	type: "ephemeral";
	ttl?: "5m" | "1h";
}

export type AnthropicContentBlock =
	| { type: "text"; text: string; cache_control?: AnthropicCacheControl }
	| { type: "image"; source: { type: "base64"; media_type: string; data: string }; cache_control?: AnthropicCacheControl }
	| { type: "thinking"; thinking: string; signature?: string }
	| { type: "tool_use"; id: string; name: string; input: unknown }
	| {
			type: "tool_result";
			tool_use_id: string;
			content: AnthropicContentBlock[];
			is_error?: boolean;
			cache_control?: AnthropicCacheControl;
	  };

export interface AnthropicMessage {
	role: "user" | "assistant";
	content: AnthropicContentBlock[];
}

export interface AnthropicTool {
	name: string;
	description: string;
	input_schema: object;
	cache_control?: AnthropicCacheControl;
}

export type AnthropicSystemBlock = { type: "text"; text: string; cache_control?: AnthropicCacheControl };

export type AnthropicToolChoice =
	| { type: "auto" }
	| { type: "none" }
	| { type: "any" }
	| { type: "tool"; name: string };

export interface AnthropicUsage {
	input_tokens: number;
	output_tokens: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
}

export interface AnthropicRequest {
	model: string;
	messages: AnthropicMessage[];
	system?: string | AnthropicSystemBlock[];
	tools?: AnthropicTool[];
	tool_choice?: AnthropicToolChoice;
	max_tokens: number;
	temperature?: number;
	stop_sequences?: string[];
	stream: boolean;
	thinking?: { type: "enabled"; budget_tokens: number };
	metadata?: Record<string, unknown>;
}

export interface AnthropicResponse {
	id: string;
	type: "message";
	role: "assistant";
	model: string;
	content: AnthropicContentBlock[];
	stop_reason: string;
	stop_sequence: string | null;
	usage: AnthropicUsage;
}

export interface AnthropicErrorResponse {
	type: "error";
	error: { type: string; message: string };
}

function toAnthropicStopReason(reason: CanonicalFinishReason): string {
	switch (reason) {
		case "length":
			return "max_tokens";
		case "toolUse":
			return "tool_use";
		default:
			return "end_turn";
	}
}

function fromAnthropicStopReason(reason: string): CanonicalFinishReason {
	switch (reason) {
		case "max_tokens":
			return "length";
		case "tool_use":
			return "toolUse";
		default:
			return "stop";
	}
}

function usageToAnthropic(usage: CanonicalUsage): AnthropicUsage {
	return {
		input_tokens: usage.inputTokens,
		output_tokens: usage.outputTokens,
		...(usage.cacheReadTokens === undefined ? {} : { cache_read_input_tokens: usage.cacheReadTokens }),
		...(usage.cacheWriteTokens === undefined ? {} : { cache_creation_input_tokens: usage.cacheWriteTokens }),
	};
}

function usageFromAnthropic(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.input_tokens);
	const outputTokens = asNumber(raw.output_tokens);
	const cacheReadTokens = asNumber(raw.cache_read_input_tokens);
	const cacheWriteTokens = asNumber(raw.cache_creation_input_tokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
		...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
	};
}

function imagePart(source: unknown): CanonicalContentPart | undefined {
	const raw = asRecord(source);
	if (raw === undefined) return undefined;
	const data = asString(raw.data);
	const mimeType = asString(raw.media_type) ?? "image/png";
	if (asString(raw.type) === "base64" && data !== undefined) return { type: "image", data, mimeType };
	const url = asString(raw.url);
	return url === undefined ? undefined : { type: "text", text: `[image: ${url}]` };
}

function assistantParts(content: unknown, what: string): CanonicalContentPart[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	const parts: CanonicalContentPart[] = [];
	for (const raw of requireArray(content, what)) {
		const block = asRecord(raw);
		if (block === undefined) continue;
		switch (asString(block.type)) {
			case "text": {
				const text = asString(block.text);
				if (text !== undefined) parts.push({ type: "text", text });
				break;
			}
			case "thinking": {
				const signature = asString(block.signature);
				parts.push({
					type: "reasoning",
					text: asString(block.thinking) ?? "",
					...(signature === undefined ? {} : { signature }),
				});
				break;
			}
			case "redacted_thinking":
				parts.push({ type: "reasoning", text: "", signature: asString(block.data) ?? "" });
				break;
			case "tool_use":
				parts.push({
					type: "toolCall",
					id: asString(block.id) ?? "",
					name: asString(block.name) ?? "",
					arguments: JSON.stringify(block.input ?? {}),
				});
				break;
			case "image": {
				const image = imagePart(block.source);
				if (image !== undefined) parts.push(image);
				break;
			}
			default:
				break;
		}
	}
	return parts;
}

function toolResultParts(content: unknown): CanonicalContentPart[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	const parts: CanonicalContentPart[] = [];
	for (const raw of asArray(content) ?? []) {
		const block = asRecord(raw);
		if (block === undefined) continue;
		if (asString(block.type) === "text") {
			const text = asString(block.text);
			if (text !== undefined) parts.push({ type: "text", text });
		} else if (asString(block.type) === "image") {
			const image = imagePart(block.source);
			if (image !== undefined) parts.push(image);
		}
	}
	return parts;
}

/** A user message: tool results become their own canonical tool messages, everything else stays user content. */
function pushUserMessage(messages: CanonicalMessage[], content: unknown, what: string): void {
	if (typeof content === "string") {
		messages.push({ role: "user", content: [{ type: "text", text: content }] });
		return;
	}
	const parts: CanonicalContentPart[] = [];
	for (const raw of requireArray(content, what)) {
		const block = asRecord(raw);
		if (block === undefined) continue;
		const type = asString(block.type);
		if (type === "tool_result") {
			messages.push({
				role: "tool",
				content: toolResultParts(block.content),
				toolCallId: asString(block.tool_use_id) ?? "",
				isError: asBoolean(block.is_error) ?? false,
			});
			continue;
		}
		if (type === "text") {
			const text = asString(block.text);
			if (text !== undefined) parts.push({ type: "text", text });
		} else if (type === "image") {
			const image = imagePart(block.source);
			if (image !== undefined) parts.push(image);
		}
	}
	if (parts.length > 0) messages.push({ role: "user", content: parts });
}

function systemText(system: unknown): string | undefined {
	if (typeof system === "string") return system.length > 0 ? system : undefined;
	const blocks = asArray(system);
	if (blocks === undefined) return undefined;
	const text = blocks
		.map((block) => asString(asRecord(block)?.text) ?? "")
		.join("\n\n")
		.trim();
	return text.length > 0 ? text : undefined;
}

function cacheControlFor(retention: CanonicalCacheRetention | undefined): AnthropicCacheControl | undefined {
	if (retention === undefined || retention === "none") return undefined;
	return { type: "ephemeral", ttl: retention === "long" ? "1h" : "5m" };
}

/** Only these block kinds may carry a breakpoint; thinking and tool_use would be rejected upstream. */
function markCacheControl(
	block: AnthropicContentBlock,
	control: AnthropicCacheControl | undefined,
): AnthropicContentBlock {
	if (control === undefined) return block;
	if (block.type !== "text" && block.type !== "image" && block.type !== "tool_result") return block;
	return { ...block, cache_control: control };
}

/** Longest cache TTL the client asked for, so a passthrough gateway keeps its retention. */
function cacheRetentionFromAnthropic(root: Record<string, unknown>): CanonicalCacheRetention | undefined {
	let seen = false;
	let long = false;
	const inspect = (value: unknown): void => {
		const control = asRecord(asRecord(value)?.cache_control);
		if (control === undefined) return;
		seen = true;
		if (asString(control.ttl) === "1h") long = true;
	};
	for (const block of asArray(root.system) ?? []) inspect(block);
	for (const tool of asArray(root.tools) ?? []) inspect(tool);
	for (const message of asArray(root.messages) ?? []) {
		const content = asRecord(message)?.content;
		if (typeof content === "string") continue;
		for (const block of asArray(content) ?? []) inspect(block);
	}
	if (!seen) return undefined;
	return long ? "long" : "short";
}

function toolsFromAnthropic(tools: unknown): CanonicalTool[] | undefined {
	const raw = asArray(tools);
	if (raw === undefined || raw.length === 0) return undefined;
	return raw.map((entry, position) => {
		const tool = requireRecord(entry, `tools[${position}]`);
		return {
			name: requireString(tool.name, `tools[${position}].name`),
			description: asString(tool.description) ?? "",
			parameters: asRecord(tool.input_schema) ?? {},
		};
	});
}

function toolChoiceFromAnthropic(choice: unknown): CanonicalToolChoice | undefined {
	const raw = asRecord(choice);
	if (raw === undefined) return undefined;
	switch (asString(raw.type)) {
		case "auto":
			return "auto";
		case "none":
			return "none";
		case "any":
			return "required";
		case "tool": {
			const name = asString(raw.name);
			return name === undefined ? "auto" : { name };
		}
		default:
			return undefined;
	}
}

function thinkingToEffort(thinking: unknown): CanonicalReasoningEffort | undefined {
	const raw = asRecord(thinking);
	if (raw === undefined || asString(raw.type) !== "enabled") return undefined;
	const budget = asNumber(raw.budget_tokens) ?? THINKING_BUDGETS.medium;
	if (budget <= THINKING_BUDGETS.minimal) return "minimal";
	if (budget <= THINKING_BUDGETS.low) return "low";
	if (budget <= THINKING_BUDGETS.medium) return "medium";
	return "high";
}

/** An Anthropic Messages request body into the canonical request. Throws `WireFormatError` when malformed. */
export function fromAnthropicRequest(request: unknown): CanonicalRequest {
	const root = requireRecord(request, "request");
	const model = requireString(root.model, "model");
	const system = systemText(root.system);
	const messages: CanonicalMessage[] = [];
	const rawMessages = requireArray(root.messages, "messages");
	for (const [position, raw] of rawMessages.entries()) {
		const message = requireRecord(raw, `messages[${position}]`);
		const role = asString(message.role);
		if (role === "assistant") {
			messages.push({ role: "assistant", content: assistantParts(message.content, `messages[${position}].content`) });
		} else if (role === "user") {
			pushUserMessage(messages, message.content, `messages[${position}].content`);
		} else {
			throw new WireFormatError(`messages[${position}].role must be "user" or "assistant"`);
		}
	}
	const tools = toolsFromAnthropic(root.tools);
	const toolChoice = toolChoiceFromAnthropic(root.tool_choice);
	const maxTokens = asNumber(root.max_tokens);
	const temperature = asNumber(root.temperature);
	const stopSequences = asArray(root.stop_sequences)?.filter((entry): entry is string => typeof entry === "string");
	const reasoningEffort = thinkingToEffort(root.thinking);
	const metadata = asRecord(root.metadata);
	const cacheRetention = cacheRetentionFromAnthropic(root);
	return {
		model,
		...(system === undefined ? {} : { system }),
		messages,
		...(tools === undefined ? {} : { tools }),
		...(toolChoice === undefined ? {} : { toolChoice }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(temperature === undefined ? {} : { temperature }),
		...(stopSequences === undefined || stopSequences.length === 0 ? {} : { stopSequences }),
		stream: asBoolean(root.stream) ?? false,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
		...(metadata === undefined ? {} : { metadata }),
		...(cacheRetention === undefined ? {} : { cacheRetention }),
	};
}

function contentToAnthropic(parts: readonly CanonicalContentPart[]): AnthropicContentBlock[] {
	return parts.map((part): AnthropicContentBlock => {
		switch (part.type) {
			case "text":
				return { type: "text", text: part.text };
			case "image":
				return { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.data } };
			case "reasoning":
				return {
					type: "thinking",
					thinking: part.text,
					...(part.signature === undefined ? {} : { signature: part.signature }),
				};
			case "toolCall":
				return {
					type: "tool_use",
					id: part.id,
					name: part.name,
					input: parseToolCallArguments(part.arguments).arguments,
				};
		}
	});
}

function toolChoiceToAnthropic(choice: CanonicalToolChoice): AnthropicToolChoice {
	if (choice === "auto") return { type: "auto" };
	if (choice === "none") return { type: "none" };
	if (choice === "required") return { type: "any" };
	return { type: "tool", name: choice.name };
}

/** A canonical request into an Anthropic Messages request body. */
export function toAnthropicRequest(request: CanonicalRequest): AnthropicRequest {
	const messages: AnthropicMessage[] = [];
	const systemParts: string[] = request.system === undefined ? [] : [request.system];
	for (const message of request.messages) {
		if (message.role === "system") {
			const text = canonicalText(message.content);
			if (text.length > 0) systemParts.push(text);
			continue;
		}
		if (message.role === "tool") {
			const content = contentToAnthropic(message.content);
			const block: AnthropicContentBlock = {
				type: "tool_result",
				tool_use_id: message.toolCallId ?? "",
				content: content.length === 0 ? [{ type: "text", text: "" }] : content,
				...(message.isError === true ? { is_error: true } : {}),
			};
			const previous = messages.at(-1);
			if (
				previous !== undefined &&
				previous.role === "user" &&
				previous.content.every((entry) => entry.type === "tool_result")
			) {
				previous.content.push(block);
			} else {
				messages.push({ role: "user", content: [block] });
			}
			continue;
		}
		messages.push({ role: message.role, content: contentToAnthropic(message.content) });
	}

	const budget = request.reasoningEffort === undefined ? undefined : THINKING_BUDGETS[request.reasoningEffort];
	// Anthropic rejects a thinking budget that is not below max_tokens, and temperature with thinking on.
	const maxTokens = Math.max(request.maxTokens ?? DEFAULT_MAX_TOKENS, budget === undefined ? 0 : budget + 1024);

	const system = systemParts.length === 0 ? undefined : systemParts.join("\n\n");
	const tools: AnthropicTool[] | undefined =
		request.tools === undefined || request.tools.length === 0
			? undefined
			: request.tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					input_schema: tool.parameters,
				}));

	// Three breakpoints cover the whole stable prefix: tools, system, and the last user turn.
	const cacheControl = cacheControlFor(request.cacheRetention);
	if (cacheControl !== undefined) {
		if (tools !== undefined) {
			const last = tools.length - 1;
			tools[last] = { ...tools[last], cache_control: cacheControl };
		}
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			const message = messages[index];
			if (message.role !== "user") continue;
			const blockIndex = message.content.length - 1;
			if (blockIndex >= 0) message.content[blockIndex] = markCacheControl(message.content[blockIndex], cacheControl);
			break;
		}
	}

	return {
		model: request.model,
		messages,
		...(system === undefined
			? {}
			: { system: cacheControl === undefined ? system : [{ type: "text", text: system, cache_control: cacheControl }] }),
		...(tools === undefined ? {} : { tools }),
		...(request.toolChoice === undefined ? {} : { tool_choice: toolChoiceToAnthropic(request.toolChoice) }),
		max_tokens: maxTokens,
		...(request.temperature === undefined || budget !== undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stop_sequences: request.stopSequences }),
		stream: request.stream,
		...(budget === undefined ? {} : { thinking: { type: "enabled", budget_tokens: budget } }),
		...(request.metadata === undefined ? {} : { metadata: request.metadata }),
	};
}

/** A canonical response into a non-streaming Anthropic Messages response body. */
export function toAnthropicResponse(response: CanonicalResponse): AnthropicResponse | AnthropicErrorResponse {
	if (response.error !== undefined) {
		return { type: "error", error: { type: "api_error", message: response.error } };
	}
	return {
		id: response.id,
		type: "message",
		role: "assistant",
		model: response.model,
		content: contentToAnthropic(response.content),
		stop_reason: toAnthropicStopReason(response.finishReason),
		stop_sequence: null,
		usage: usageToAnthropic(response.usage),
	};
}

/** A non-streaming Anthropic Messages response body into a canonical response. */
export function fromAnthropicResponse(response: unknown): CanonicalResponse {
	const root = requireRecord(response, "response");
	const error = asRecord(root.error);
	if (asString(root.type) === "error" && error !== undefined) {
		return {
			id: "",
			model: "",
			content: [],
			finishReason: "error",
			usage: EMPTY_USAGE,
			error: asString(error.message) ?? "upstream error",
		};
	}
	return {
		id: asString(root.id) ?? "",
		model: asString(root.model) ?? "",
		content: assistantParts(root.content, "content"),
		finishReason: fromAnthropicStopReason(asString(root.stop_reason) ?? "end_turn"),
		usage: mergeCanonicalUsage(EMPTY_USAGE, usageFromAnthropic(asRecord(root.usage))),
	};
}

type BlockKind = "text" | "reasoning" | "toolCall";

function frame(event: string, data: unknown): string {
	return formatSSE(event, JSON.stringify(data));
}

function endEvent(kind: BlockKind, index: number): CanonicalStreamEvent {
	switch (kind) {
		case "text":
			return { type: "text_end", index };
		case "reasoning":
			return { type: "reasoning_end", index };
		case "toolCall":
			return { type: "toolcall_end", index };
	}
}

/** Anthropic Messages SSE frames into canonical stream events. One instance per response. */
export class AnthropicStreamDecoder {
	#kinds = new Map<number, BlockKind>();
	#usage: CanonicalUsage = EMPTY_USAGE;
	#stopReason: CanonicalFinishReason = "stop";
	#started = false;
	#finished = false;
	#id = "";
	#model = "";

	push(event: SSEEvent): CanonicalStreamEvent[] {
		const data = parseSSEData(event);
		if (data === undefined) return [];
		switch (event.event ?? asString(data.type) ?? "") {
			case "message_start": {
				const message = asRecord(data.message) ?? {};
				this.#id = asString(message.id) ?? "";
				this.#model = asString(message.model) ?? "";
				this.#usage = mergeCanonicalUsage(this.#usage, usageFromAnthropic(asRecord(message.usage)));
				return this.#start();
			}
			case "content_block_start": {
				const index = asNumber(data.index) ?? 0;
				const block = asRecord(data.content_block) ?? {};
				const events = this.#start();
				switch (asString(block.type)) {
					case "text":
						this.#kinds.set(index, "text");
						events.push({ type: "text_start", index });
						break;
					case "thinking":
					case "redacted_thinking":
						this.#kinds.set(index, "reasoning");
						events.push({ type: "reasoning_start", index });
						break;
					case "tool_use":
						this.#kinds.set(index, "toolCall");
						events.push({
							type: "toolcall_start",
							index,
							id: asString(block.id) ?? "",
							name: asString(block.name) ?? "",
						});
						break;
					default:
						break;
				}
				return events;
			}
			case "content_block_delta": {
				const index = asNumber(data.index) ?? 0;
				const delta = asRecord(data.delta) ?? {};
				switch (asString(delta.type)) {
					case "text_delta":
						return [{ type: "text_delta", index, delta: asString(delta.text) ?? "" }];
					case "thinking_delta":
						return [{ type: "reasoning_delta", index, delta: asString(delta.thinking) ?? "" }];
					case "input_json_delta":
						return [{ type: "toolcall_delta", index, delta: asString(delta.partial_json) ?? "" }];
					default:
						return [];
				}
			}
			case "content_block_stop":
				return this.#close(asNumber(data.index) ?? 0);
			case "message_delta": {
				const delta = asRecord(data.delta) ?? {};
				const stopReason = asString(delta.stop_reason);
				if (stopReason !== undefined) this.#stopReason = fromAnthropicStopReason(stopReason);
				this.#usage = mergeCanonicalUsage(this.#usage, usageFromAnthropic(asRecord(data.usage)));
				return [];
			}
			case "message_stop":
				return this.#finish();
			case "error": {
				const error = asRecord(data.error);
				return this.#finish("error", asString(error?.message) ?? "upstream error");
			}
			default:
				return [];
		}
	}

	/** Events owed at end of stream: blocks the upstream never closed, usage, and the finish event. */
	flush(): CanonicalStreamEvent[] {
		return [...this.#start(), ...this.#finish()];
	}

	#start(): CanonicalStreamEvent[] {
		if (this.#started) return [];
		this.#started = true;
		return [{ type: "start", id: this.#id, model: this.#model }];
	}

	#close(index: number): CanonicalStreamEvent[] {
		const kind = this.#kinds.get(index);
		if (kind === undefined) return [];
		this.#kinds.delete(index);
		return [endEvent(kind, index)];
	}

	#finish(reason = this.#stopReason, error?: string): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events: CanonicalStreamEvent[] = [];
		for (const index of [...this.#kinds.keys()].sort((left, right) => left - right)) {
			events.push(...this.#close(index));
		}
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}

/** Canonical stream events into Anthropic Messages SSE frames. One instance per response. */
export class AnthropicSSEEncoder {
	#open = new Map<number, BlockKind>();
	#usage: CanonicalUsage = EMPTY_USAGE;
	#id = "msg_anvil";
	#model = "";

	encode(event: CanonicalStreamEvent): string {
		switch (event.type) {
			case "start":
				this.#id = event.id.length > 0 ? event.id : this.#id;
				this.#model = event.model;
				return frame("message_start", {
					type: "message_start",
					message: {
						id: this.#id,
						type: "message",
						role: "assistant",
						model: this.#model,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage: { input_tokens: 0, output_tokens: 0 },
					},
				});
			case "text_start":
				return this.#openBlock(event.index, "text", { type: "text", text: "" });
			case "text_delta":
				return frame("content_block_delta", {
					type: "content_block_delta",
					index: event.index,
					delta: { type: "text_delta", text: event.delta },
				});
			case "text_end":
				return this.#closeBlock(event.index);
			case "reasoning_start":
				return this.#openBlock(event.index, "reasoning", { type: "thinking", thinking: "" });
			case "reasoning_delta":
				return frame("content_block_delta", {
					type: "content_block_delta",
					index: event.index,
					delta: { type: "thinking_delta", thinking: event.delta },
				});
			case "reasoning_end":
				return this.#closeBlock(event.index);
			case "toolcall_start":
				return this.#openBlock(event.index, "toolCall", {
					type: "tool_use",
					id: event.id,
					name: event.name,
					input: {},
				});
			case "toolcall_delta":
				return frame("content_block_delta", {
					type: "content_block_delta",
					index: event.index,
					delta: { type: "input_json_delta", partial_json: event.delta },
				});
			case "toolcall_end":
				return this.#closeBlock(event.index);
			case "usage":
				this.#usage = event.usage;
				return "";
			case "finish":
				return this.#finish(event);
			default:
				// A citation has no place in this protocol's stream, so it is dropped.
				return "";
		}
	}

	#openBlock(index: number, kind: BlockKind, block: unknown): string {
		this.#open.set(index, kind);
		return frame("content_block_start", { type: "content_block_start", index, content_block: block });
	}

	#closeBlock(index: number): string {
		this.#open.delete(index);
		return frame("content_block_stop", { type: "content_block_stop", index });
	}

	#finish(event: Extract<CanonicalStreamEvent, { type: "finish" }>): string {
		let out = "";
		for (const index of [...this.#open.keys()].sort((left, right) => left - right)) {
			out += this.#closeBlock(index);
		}
		if (event.reason === "error") {
			return (
				out +
				frame("error", {
					type: "error",
					error: { type: "api_error", message: event.error ?? "upstream error" },
				})
			);
		}
		out += frame("message_delta", {
			type: "message_delta",
			delta: { stop_reason: toAnthropicStopReason(event.reason), stop_sequence: null },
			usage: usageToAnthropic(this.#usage),
		});
		return out + frame("message_stop", { type: "message_stop" });
	}
}
