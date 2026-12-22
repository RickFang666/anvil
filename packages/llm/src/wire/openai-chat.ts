/**
 * OpenAI Chat Completions wire format: canonical requests, responses, and stream events to and from
 * the shapes the `/v1/chat/completions` API speaks.
 */

import {
	canonicalText,
	EMPTY_USAGE,
	mergeCanonicalUsage,
	withUsageTotal,
	type CanonicalContentPart,
	type CanonicalFinishReason,
	type CanonicalMessage,
	type CanonicalReasoningEffort,
	type CanonicalRequest,
	type CanonicalResponse,
	type CanonicalStreamEvent,
	type CanonicalTool,
	type CanonicalToolCallPart,
	type CanonicalToolChoice,
	type CanonicalUsage,
} from "../canonical.ts";
import {
	asArray,
	asBoolean,
	asNumber,
	asRecord,
	asString,
	parseDataUrl,
	requireArray,
	requireRecord,
	requireString,
	WireFormatError,
} from "./access.ts";
import { formatSSE, parseSSEData, type SSEEvent } from "./sse.ts";

export interface OpenAIChatToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

export type OpenAIChatContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface OpenAIAssistantMessage {
	role: "assistant";
	content: string | null;
	tool_calls?: OpenAIChatToolCall[];
	reasoning_content?: string;
}

export type OpenAIChatMessage =
	| { role: "system"; content: string }
	| { role: "user"; content: string | OpenAIChatContentPart[] }
	| { role: "tool"; tool_call_id: string; content: string }
	| OpenAIAssistantMessage;

export interface OpenAIChatRequest {
	model: string;
	messages: OpenAIChatMessage[];
	tools?: { type: "function"; function: { name: string; description: string; parameters: object } }[];
	tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
	max_tokens?: number;
	temperature?: number;
	stop?: string[];
	stream: boolean;
	stream_options?: { include_usage: boolean };
	reasoning_effort?: CanonicalReasoningEffort;
	prompt_cache_key?: string;
	metadata?: Record<string, unknown>;
}

export interface OpenAIChatUsage {
	prompt_tokens: number;
	completion_tokens: number;
	total_tokens: number;
	prompt_tokens_details?: { cached_tokens: number };
}

export interface OpenAIChatResponse {
	id: string;
	object: "chat.completion";
	created: number;
	model: string;
	choices: { index: number; message: OpenAIAssistantMessage; finish_reason: string }[];
	usage: OpenAIChatUsage;
}

export interface OpenAIChatErrorResponse {
	error: { message: string; type: string };
}

const EFFORTS: readonly CanonicalReasoningEffort[] = ["minimal", "low", "medium", "high"];

function toOpenAIFinishReason(reason: CanonicalFinishReason): string {
	switch (reason) {
		case "length":
			return "length";
		case "toolUse":
			return "tool_calls";
		default:
			return "stop";
	}
}

function fromOpenAIFinishReason(reason: string): CanonicalFinishReason {
	switch (reason) {
		case "length":
			return "length";
		case "tool_calls":
		case "function_call":
			return "toolUse";
		default:
			return "stop";
	}
}

function usageToOpenAI(usage: CanonicalUsage): OpenAIChatUsage {
	return {
		prompt_tokens: usage.inputTokens,
		completion_tokens: usage.outputTokens,
		total_tokens: withUsageTotal(usage).totalTokens,
		...(usage.cacheReadTokens === undefined || usage.cacheReadTokens === 0
			? {}
			: { prompt_tokens_details: { cached_tokens: usage.cacheReadTokens } }),
	};
}

function usageFromOpenAI(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.prompt_tokens);
	const outputTokens = asNumber(raw.completion_tokens);
	const totalTokens = asNumber(raw.total_tokens);
	const cacheReadTokens = asNumber(asRecord(raw.prompt_tokens_details)?.cached_tokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
	};
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	const parts: string[] = [];
	for (const raw of asArray(content) ?? []) {
		const part = asRecord(raw);
		if (part === undefined) continue;
		if (asString(part.type) === "text") {
			const text = asString(part.text);
			if (text !== undefined) parts.push(text);
		}
	}
	return parts.join("\n");
}

function userParts(content: unknown, what: string): CanonicalContentPart[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	const parts: CanonicalContentPart[] = [];
	for (const raw of requireArray(content, what)) {
		const part = asRecord(raw);
		if (part === undefined) continue;
		const type = asString(part.type);
		if (type === "text") {
			const text = asString(part.text);
			if (text !== undefined) parts.push({ type: "text", text });
			continue;
		}
		if (type === "image_url") {
			const url = asString(asRecord(part.image_url)?.url);
			if (url === undefined) continue;
			const image = parseDataUrl(url);
			parts.push(image === undefined ? { type: "text", text: `[image: ${url}]` } : { type: "image", ...image });
		}
	}
	return parts;
}

function assistantParts(message: Record<string, unknown>): CanonicalContentPart[] {
	const parts: CanonicalContentPart[] = [];
	const reasoning = asString(message.reasoning_content);
	if (reasoning !== undefined && reasoning.length > 0) parts.push({ type: "reasoning", text: reasoning });
	const text = textOf(message.content);
	if (text.length > 0) parts.push({ type: "text", text });
	for (const raw of asArray(message.tool_calls) ?? []) {
		const call = asRecord(raw);
		if (call === undefined) continue;
		const fn = asRecord(call.function) ?? {};
		const rawArguments = fn.arguments;
		parts.push({
			type: "toolCall",
			id: asString(call.id) ?? "",
			name: asString(fn.name) ?? "",
			arguments: typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {}),
		});
	}
	return parts;
}

function toolsFromOpenAI(tools: unknown): CanonicalTool[] | undefined {
	const raw = asArray(tools);
	if (raw === undefined || raw.length === 0) return undefined;
	return raw.map((entry, position) => {
		const tool = requireRecord(entry, `tools[${position}]`);
		const fn = requireRecord(tool.function, `tools[${position}].function`);
		return {
			name: requireString(fn.name, `tools[${position}].function.name`),
			description: asString(fn.description) ?? "",
			parameters: asRecord(fn.parameters) ?? {},
		};
	});
}

function toolChoiceFromOpenAI(choice: unknown): CanonicalToolChoice | undefined {
	if (typeof choice === "string") {
		return choice === "auto" || choice === "none" || choice === "required" ? choice : undefined;
	}
	const name = asString(asRecord(asRecord(choice)?.function)?.name);
	return name === undefined ? undefined : { name };
}

function effortFromOpenAI(value: unknown): CanonicalReasoningEffort | undefined {
	const raw = asString(value);
	return raw !== undefined && (EFFORTS as readonly string[]).includes(raw) ? (raw as CanonicalReasoningEffort) : undefined;
}

/** OpenAI rejects a `prompt_cache_key` longer than 64 characters. */
function clampPromptCacheKey(key: string): string {
	return key.length <= 64 ? key : key.slice(0, 64);
}

/** An OpenAI Chat Completions request body into the canonical request. Throws `WireFormatError` when malformed. */
export function fromOpenAIChatRequest(request: unknown): CanonicalRequest {
	const root = requireRecord(request, "request");
	const model = requireString(root.model, "model");
	const systemParts: string[] = [];
	const messages: CanonicalMessage[] = [];
	for (const [position, raw] of requireArray(root.messages, "messages").entries()) {
		const message = requireRecord(raw, `messages[${position}]`);
		const what = `messages[${position}]`;
		switch (asString(message.role)) {
			case "system":
			case "developer": {
				const text = textOf(message.content);
				if (text.length > 0) systemParts.push(text);
				break;
			}
			case "user":
				messages.push({ role: "user", content: userParts(message.content, `${what}.content`) });
				break;
			case "assistant":
				messages.push({ role: "assistant", content: assistantParts(message) });
				break;
			case "tool":
				messages.push({
					role: "tool",
					content: userParts(message.content, `${what}.content`),
					toolCallId: asString(message.tool_call_id) ?? "",
				});
				break;
			default:
				throw new WireFormatError(`${what}.role must be system, developer, user, assistant, or tool`);
		}
	}
	const tools = toolsFromOpenAI(root.tools);
	const toolChoice = toolChoiceFromOpenAI(root.tool_choice);
	const maxTokens = asNumber(root.max_tokens) ?? asNumber(root.max_completion_tokens);
	const temperature = asNumber(root.temperature);
	const stop = typeof root.stop === "string" ? [root.stop] : asArray(root.stop)?.filter((entry): entry is string => typeof entry === "string");
	const reasoningEffort = effortFromOpenAI(root.reasoning_effort);
	const metadata = asRecord(root.metadata);
	const cacheKey = asString(root.prompt_cache_key);
	return {
		model,
		...(systemParts.length === 0 ? {} : { system: systemParts.join("\n\n") }),
		messages,
		...(tools === undefined ? {} : { tools }),
		...(toolChoice === undefined ? {} : { toolChoice }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(temperature === undefined ? {} : { temperature }),
		...(stop === undefined || stop.length === 0 ? {} : { stopSequences: stop }),
		stream: asBoolean(root.stream) ?? false,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
		...(metadata === undefined ? {} : { metadata }),
		...(cacheKey === undefined ? {} : { cacheKey, cacheRetention: "short" as const }),
	};
}

function contentToOpenAI(parts: readonly CanonicalContentPart[]): string | OpenAIChatContentPart[] {
	const visible = parts.filter((part) => part.type === "text" || part.type === "image");
	if (visible.every((part) => part.type === "text")) return canonicalText(visible);
	return visible.map((part): OpenAIChatContentPart =>
		part.type === "text"
			? { type: "text", text: part.text }
			: { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } },
	);
}

function assistantMessageToOpenAI(parts: readonly CanonicalContentPart[]): OpenAIAssistantMessage {
	const text = canonicalText(parts);
	const reasoning = parts
		.filter((part): part is Extract<CanonicalContentPart, { type: "reasoning" }> => part.type === "reasoning")
		.map((part) => part.text)
		.join("\n");
	const toolCalls = parts
		.filter((part): part is CanonicalToolCallPart => part.type === "toolCall")
		.map((part) => ({
			id: part.id,
			type: "function" as const,
			function: { name: part.name, arguments: part.arguments },
		}));
	return {
		role: "assistant",
		content: text.length > 0 ? text : null,
		...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
		...(reasoning.length === 0 ? {} : { reasoning_content: reasoning }),
	};
}

function toolChoiceToOpenAI(choice: CanonicalToolChoice): OpenAIChatRequest["tool_choice"] {
	if (choice === "auto" || choice === "none" || choice === "required") return choice;
	return { type: "function", function: { name: choice.name } };
}

/** A canonical request into an OpenAI Chat Completions request body. */
export function toOpenAIChatRequest(request: CanonicalRequest): OpenAIChatRequest {
	const messages: OpenAIChatMessage[] = [];
	const systemParts: string[] = request.system === undefined ? [] : [request.system];
	for (const message of request.messages) {
		switch (message.role) {
			case "system": {
				const text = canonicalText(message.content);
				if (text.length > 0) systemParts.push(text);
				break;
			}
			case "user":
				messages.push({ role: "user", content: contentToOpenAI(message.content) });
				break;
			case "assistant":
				messages.push(assistantMessageToOpenAI(message.content));
				break;
			case "tool":
				messages.push({ role: "tool", tool_call_id: message.toolCallId ?? "", content: canonicalText(message.content) });
				break;
		}
	}
	if (systemParts.length > 0) messages.unshift({ role: "system", content: systemParts.join("\n\n") });
	return {
		model: request.model,
		messages,
		...(request.tools === undefined || request.tools.length === 0
			? {}
			: {
					tools: request.tools.map((tool) => ({
						type: "function" as const,
						function: { name: tool.name, description: tool.description, parameters: tool.parameters },
					})),
				}),
		...(request.toolChoice === undefined ? {} : { tool_choice: toolChoiceToOpenAI(request.toolChoice) }),
		...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stop: request.stopSequences }),
		stream: request.stream,
		...(request.stream ? { stream_options: { include_usage: true } } : {}),
		...(request.reasoningEffort === undefined ? {} : { reasoning_effort: request.reasoningEffort }),
		...(request.cacheKey === undefined || request.cacheRetention === "none"
			? {}
			: { prompt_cache_key: clampPromptCacheKey(request.cacheKey) }),
		...(request.metadata === undefined ? {} : { metadata: request.metadata }),
	};
}

/** A canonical response into a non-streaming Chat Completions response body. */
export function toOpenAIChatResponse(response: CanonicalResponse): OpenAIChatResponse | OpenAIChatErrorResponse {
	if (response.error !== undefined) {
		return { error: { message: response.error, type: "api_error" } };
	}
	return {
		id: response.id,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model: response.model,
		choices: [
			{
				index: 0,
				message: assistantMessageToOpenAI(response.content),
				finish_reason: toOpenAIFinishReason(response.finishReason),
			},
		],
		usage: usageToOpenAI(response.usage),
	};
}

/** A non-streaming Chat Completions response body into a canonical response. */
export function fromOpenAIChatResponse(response: unknown): CanonicalResponse {
	const root = requireRecord(response, "response");
	const error = asRecord(root.error);
	if (error !== undefined) {
		return {
			id: "",
			model: "",
			content: [],
			finishReason: "error",
			usage: EMPTY_USAGE,
			error: asString(error.message) ?? "upstream error",
		};
	}
	const choice = asRecord((asArray(root.choices) ?? [])[0]) ?? {};
	return {
		id: asString(root.id) ?? "",
		model: asString(root.model) ?? "",
		content: assistantParts(asRecord(choice.message) ?? {}),
		finishReason: fromOpenAIFinishReason(asString(choice.finish_reason) ?? "stop"),
		usage: mergeCanonicalUsage(EMPTY_USAGE, usageFromOpenAI(asRecord(root.usage))),
	};
}

/** Chat Completions SSE frames into canonical stream events. One instance per response. */
export class OpenAIChatStreamDecoder {
	#textIndex: number | undefined;
	#reasoningIndex: number | undefined;
	#toolIndexes = new Map<number, number>();
	#nextIndex = 0;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#finishReason: CanonicalFinishReason = "stop";
	#started = false;
	#finished = false;
	#id = "";
	#model = "";

	push(event: SSEEvent): CanonicalStreamEvent[] {
		const data = parseSSEData(event);
		if (data === undefined) return [];
		const error = asRecord(data.error);
		if (error !== undefined) return this.#finish("error", asString(error.message) ?? "upstream error");

		const events: CanonicalStreamEvent[] = [];
		const id = asString(data.id);
		if (id !== undefined && id.length > 0) this.#id = id;
		const model = asString(data.model);
		if (model !== undefined && model.length > 0) this.#model = model;
		this.#usage = mergeCanonicalUsage(this.#usage, usageFromOpenAI(asRecord(data.usage)));

		for (const raw of asArray(data.choices) ?? []) {
			const choice = asRecord(raw);
			if (choice === undefined) continue;
			events.push(...this.#start());
			const delta = asRecord(choice.delta) ?? {};
			const content = asString(delta.content);
			if (content !== undefined && content.length > 0) events.push(...this.#textDelta(content));
			const reasoning = asString(delta.reasoning_content);
			if (reasoning !== undefined && reasoning.length > 0) events.push(...this.#reasoningDelta(reasoning));
			for (const rawCall of asArray(delta.tool_calls) ?? []) {
				const call = asRecord(rawCall);
				if (call === undefined) continue;
				const providerIndex = asNumber(call.index) ?? 0;
				const fn = asRecord(call.function) ?? {};
				let index = this.#toolIndexes.get(providerIndex);
				if (index === undefined) {
					index = this.#nextIndex++;
					this.#toolIndexes.set(providerIndex, index);
					events.push({
						type: "toolcall_start",
						index,
						id: asString(call.id) ?? `call_${providerIndex}`,
						name: asString(fn.name) ?? "",
					});
				}
				const args = asString(fn.arguments);
				if (args !== undefined && args.length > 0) events.push({ type: "toolcall_delta", index, delta: args });
			}
			const finishReason = asString(choice.finish_reason);
			if (finishReason !== undefined && finishReason.length > 0) this.#finishReason = fromOpenAIFinishReason(finishReason);
		}
		return events;
	}

	/** Events owed at end of stream: the blocks the upstream never closed, usage, and the finish event. */
	flush(): CanonicalStreamEvent[] {
		return [...this.#start(), ...this.#finish()];
	}

	#start(): CanonicalStreamEvent[] {
		if (this.#started) return [];
		this.#started = true;
		return [{ type: "start", id: this.#id, model: this.#model }];
	}

	#textDelta(delta: string): CanonicalStreamEvent[] {
		if (this.#textIndex === undefined) {
			this.#textIndex = this.#nextIndex++;
			return [
				{ type: "text_start", index: this.#textIndex },
				{ type: "text_delta", index: this.#textIndex, delta },
			];
		}
		return [{ type: "text_delta", index: this.#textIndex, delta }];
	}

	#reasoningDelta(delta: string): CanonicalStreamEvent[] {
		if (this.#reasoningIndex === undefined) {
			this.#reasoningIndex = this.#nextIndex++;
			return [
				{ type: "reasoning_start", index: this.#reasoningIndex },
				{ type: "reasoning_delta", index: this.#reasoningIndex, delta },
			];
		}
		return [{ type: "reasoning_delta", index: this.#reasoningIndex, delta }];
	}

	#finish(reason = this.#finishReason, error?: string): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events: CanonicalStreamEvent[] = [];
		if (this.#textIndex !== undefined) {
			events.push({ type: "text_end", index: this.#textIndex });
			this.#textIndex = undefined;
		}
		if (this.#reasoningIndex !== undefined) {
			events.push({ type: "reasoning_end", index: this.#reasoningIndex });
			this.#reasoningIndex = undefined;
		}
		for (const index of [...this.#toolIndexes.values()].sort((left, right) => left - right)) {
			events.push({ type: "toolcall_end", index });
		}
		this.#toolIndexes.clear();
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}

/** Canonical stream events into Chat Completions SSE frames. One instance per response. */
export class OpenAIChatSSEEncoder {
	#toolIndexes = new Map<number, number>();
	#usage: CanonicalUsage = EMPTY_USAGE;
	#created = Math.floor(Date.now() / 1000);
	#id = "chatcmpl-anvil";
	#model = "";

	encode(event: CanonicalStreamEvent): string {
		switch (event.type) {
			case "start":
				this.#id = event.id.length > 0 ? event.id : this.#id;
				this.#model = event.model;
				return this.#chunk({ choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });
			case "text_delta":
				return this.#chunk({ choices: [{ index: 0, delta: { content: event.delta }, finish_reason: null }] });
			case "reasoning_delta":
				return this.#chunk({
					choices: [{ index: 0, delta: { reasoning_content: event.delta }, finish_reason: null }],
				});
			case "toolcall_start": {
				const index = this.#toolIndexes.size;
				this.#toolIndexes.set(event.index, index);
				return this.#chunk({
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [
									{
										index,
										id: event.id,
										type: "function",
										function: { name: event.name, arguments: "" },
									},
								],
							},
							finish_reason: null,
						},
					],
				});
			}
			case "toolcall_delta":
				return this.#chunk({
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [
									{ index: this.#toolIndexes.get(event.index) ?? 0, function: { arguments: event.delta } },
								],
							},
							finish_reason: null,
						},
					],
				});
			case "usage":
				this.#usage = event.usage;
				return "";
			case "finish":
				return this.#finish(event);
			default:
				return "";
		}
	}

	#chunk(data: Record<string, unknown>): string {
		return formatSSE(
			undefined,
			JSON.stringify({
				id: this.#id,
				object: "chat.completion.chunk",
				created: this.#created,
				model: this.#model,
				...data,
			}),
		);
	}

	#finish(event: Extract<CanonicalStreamEvent, { type: "finish" }>): string {
		if (event.reason === "error") {
			const frame = formatSSE(
				undefined,
				JSON.stringify({ error: { message: event.error ?? "upstream error", type: "api_error" } }),
			);
			return frame + formatSSE(undefined, "[DONE]");
		}
		const finish = this.#chunk({
			choices: [{ index: 0, delta: {}, finish_reason: toOpenAIFinishReason(event.reason) }],
		});
		const usage = this.#chunk({ choices: [], usage: usageToOpenAI(this.#usage) });
		return finish + usage + formatSSE(undefined, "[DONE]");
	}
}
