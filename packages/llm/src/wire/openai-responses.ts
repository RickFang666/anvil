/**
 * OpenAI Responses wire format: canonical requests, responses, and stream events to and from the
 * shapes the `/v1/responses` API speaks.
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

export type OpenAIResponsesContentPart =
	| { type: "input_text" | "output_text"; text: string }
	| { type: "input_image"; image_url: string };

export interface OpenAIResponsesMessageItem {
	role: "user" | "assistant" | "system" | "developer";
	content: OpenAIResponsesContentPart[];
}

export interface OpenAIResponsesFunctionCallItem {
	type: "function_call";
	call_id: string;
	name: string;
	arguments: string;
}

export interface OpenAIResponsesFunctionCallOutputItem {
	type: "function_call_output";
	call_id: string;
	output: string;
}

export interface OpenAIResponsesReasoningItem {
	type: "reasoning";
	id: string;
	summary: { type: "summary_text"; text: string }[];
}

export type OpenAIResponsesInputItem =
	| OpenAIResponsesMessageItem
	| OpenAIResponsesFunctionCallItem
	| OpenAIResponsesFunctionCallOutputItem
	| OpenAIResponsesReasoningItem;

export type OpenAIResponsesOutputItem =
	| { type: "message"; id: string; role: "assistant"; content: { type: "output_text"; text: string }[] }
	| { type: "function_call"; id: string; call_id: string; name: string; arguments: string }
	| { type: "reasoning"; id: string; summary: { type: "summary_text"; text: string }[] };

export interface OpenAIResponsesTool {
	type: "function";
	name: string;
	description: string;
	parameters: object;
	strict: false;
}

export interface OpenAIResponsesRequest {
	model: string;
	input: OpenAIResponsesInputItem[];
	instructions?: string;
	tools?: OpenAIResponsesTool[];
	tool_choice?: "auto" | "none" | "required" | { type: "function"; name: string };
	max_output_tokens?: number;
	temperature?: number;
	stream: boolean;
	reasoning?: { effort: CanonicalReasoningEffort };
	prompt_cache_key?: string;
	metadata?: Record<string, unknown>;
}

export interface OpenAIResponsesUsage {
	input_tokens: number;
	output_tokens: number;
	total_tokens: number;
	input_tokens_details?: { cached_tokens: number };
	output_tokens_details?: { reasoning_tokens: number };
}

export interface OpenAIResponsesResponse {
	id: string;
	object: "response";
	created_at: number;
	model: string;
	status: "completed" | "incomplete" | "failed";
	output: OpenAIResponsesOutputItem[];
	usage: OpenAIResponsesUsage;
	incomplete_details?: { reason: string };
	error?: { message: string; type: string };
}

const EFFORTS: readonly CanonicalReasoningEffort[] = ["minimal", "low", "medium", "high"];

/** OpenAI rejects a `prompt_cache_key` longer than 64 characters. */
function clampPromptCacheKey(key: string): string {
	return key.length <= 64 ? key : key.slice(0, 64);
}

/**
 * Only a reasoning item this API issued can be replayed by id; a signature from another provider is
 * meaningless here, so such a part is left out of the input rather than sent as a broken item.
 */
function isReasoningId(id: string | undefined): id is string {
	return id !== undefined && id.startsWith("rs_");
}

function usageToResponses(usage: CanonicalUsage): OpenAIResponsesUsage {
	return {
		input_tokens: usage.inputTokens,
		output_tokens: usage.outputTokens,
		total_tokens: withUsageTotal(usage).totalTokens,
		...(usage.cacheReadTokens === undefined || usage.cacheReadTokens === 0
			? {}
			: { input_tokens_details: { cached_tokens: usage.cacheReadTokens } }),
	};
}

function usageFromResponses(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.input_tokens);
	const outputTokens = asNumber(raw.output_tokens);
	const totalTokens = asNumber(raw.total_tokens);
	const cacheReadTokens = asNumber(asRecord(raw.input_tokens_details)?.cached_tokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
	};
}

function contentParts(content: unknown, what: string): CanonicalContentPart[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	const parts: CanonicalContentPart[] = [];
	for (const raw of requireArray(content, what)) {
		const part = asRecord(raw);
		if (part === undefined) continue;
		const type = asString(part.type);
		if (type === "text" || type === "input_text" || type === "output_text") {
			const text = asString(part.text);
			if (text !== undefined) parts.push({ type: "text", text });
			continue;
		}
		if (type === "input_image" || type === "image_url") {
			const url =
				type === "input_image"
					? asString(part.image_url)
					: (asString(asRecord(part.image_url)?.url) ?? asString(part.image_url));
			if (url === undefined) continue;
			const image = parseDataUrl(url);
			parts.push(image === undefined ? { type: "text", text: `[image: ${url}]` } : { type: "image", ...image });
		}
	}
	return parts;
}

function itemParts(item: Record<string, unknown>, what: string): CanonicalContentPart[] {
	switch (asString(item.type)) {
		case "message":
			return contentParts(item.content, `${what}.content`).filter((part) => part.type === "text");
		case "function_call": {
			const rawArguments = item.arguments;
			return [
				{
					type: "toolCall",
					id: asString(item.call_id) ?? asString(item.id) ?? "",
					name: asString(item.name) ?? "",
					arguments: typeof rawArguments === "string" ? rawArguments : JSON.stringify(rawArguments ?? {}),
				},
			];
		}
		case "reasoning": {
			const text = (asArray(item.summary) ?? [])
				.map((entry) => asString(asRecord(entry)?.text) ?? "")
				.filter((entry) => entry.length > 0)
				.join("\n");
			const id = asString(item.id);
			return [{ type: "reasoning", text, ...(id === undefined ? {} : { signature: id }) }];
		}
		default:
			return [];
	}
}

/** Consecutive assistant items (a message, its calls, its reasoning) belong to one canonical turn. */
function pushAssistant(messages: CanonicalMessage[], parts: CanonicalContentPart[]): void {
	if (parts.length === 0) return;
	const previous = messages.at(-1);
	if (previous !== undefined && previous.role === "assistant") {
		previous.content.push(...parts);
		return;
	}
	messages.push({ role: "assistant", content: parts });
}

function toolsFromResponses(tools: unknown): CanonicalTool[] | undefined {
	const raw = asArray(tools);
	if (raw === undefined || raw.length === 0) return undefined;
	return raw.map((entry, position) => {
		const tool = requireRecord(entry, `tools[${position}]`);
		const fn = asRecord(tool.function) ?? tool;
		return {
			name: requireString(fn.name, `tools[${position}].name`),
			description: asString(fn.description) ?? "",
			parameters: asRecord(fn.parameters) ?? {},
		};
	});
}

function toolChoiceFromResponses(choice: unknown): CanonicalToolChoice | undefined {
	if (typeof choice === "string") {
		return choice === "auto" || choice === "none" || choice === "required" ? choice : undefined;
	}
	const raw = asRecord(choice);
	const name = asString(raw?.name) ?? asString(asRecord(raw?.function)?.name);
	return name === undefined ? undefined : { name };
}

function effortFromResponses(reasoning: unknown): CanonicalReasoningEffort | undefined {
	const raw = asString(asRecord(reasoning)?.effort);
	return raw !== undefined && (EFFORTS as readonly string[]).includes(raw) ? (raw as CanonicalReasoningEffort) : undefined;
}

/** An OpenAI Responses request body into the canonical request. Throws `WireFormatError` when malformed. */
export function fromOpenAIResponsesRequest(request: unknown): CanonicalRequest {
	const root = requireRecord(request, "request");
	const model = requireString(root.model, "model");
	const systemParts: string[] = [];
	const instructions = asString(root.instructions);
	if (instructions !== undefined && instructions.length > 0) systemParts.push(instructions);
	const messages: CanonicalMessage[] = [];
	const rawInput = root.input;
	if (typeof rawInput === "string") {
		messages.push({ role: "user", content: [{ type: "text", text: rawInput }] });
	} else {
		for (const [position, raw] of requireArray(rawInput, "input").entries()) {
			const item = requireRecord(raw, `input[${position}]`);
			const what = `input[${position}]`;
			const role = asString(item.role);
			const type = asString(item.type) ?? (role === undefined ? undefined : "message");
			switch (type) {
				case "message": {
					if (role === "system" || role === "developer") {
						const text = canonicalText(contentParts(item.content, `${what}.content`));
						if (text.length > 0) systemParts.push(text);
						break;
					}
					if (role === "user") {
						messages.push({ role: "user", content: contentParts(item.content, `${what}.content`) });
						break;
					}
					if (role === "assistant") {
						pushAssistant(
							messages,
							contentParts(item.content, `${what}.content`).filter((part) => part.type === "text"),
						);
						break;
					}
					throw new WireFormatError(`${what}.role must be system, developer, user, or assistant`);
				}
				case "function_call":
				case "reasoning":
					pushAssistant(messages, itemParts(item, what));
					break;
				case "function_call_output":
					messages.push({
						role: "tool",
						content: contentParts(item.output, `${what}.output`),
						toolCallId: asString(item.call_id) ?? "",
					});
					break;
				default:
					throw new WireFormatError(
						`${what}.type must be message, function_call, function_call_output, or reasoning`,
					);
			}
		}
	}
	const tools = toolsFromResponses(root.tools);
	const toolChoice = toolChoiceFromResponses(root.tool_choice);
	const maxTokens = asNumber(root.max_output_tokens);
	const temperature = asNumber(root.temperature);
	const reasoningEffort = effortFromResponses(root.reasoning);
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
		stream: asBoolean(root.stream) ?? false,
		...(reasoningEffort === undefined ? {} : { reasoningEffort }),
		...(metadata === undefined ? {} : { metadata }),
		...(cacheKey === undefined ? {} : { cacheKey, cacheRetention: "short" as const }),
	};
}

function userContent(parts: readonly CanonicalContentPart[]): OpenAIResponsesContentPart[] {
	const visible = parts.filter((part) => part.type === "text" || part.type === "image");
	return visible.map((part): OpenAIResponsesContentPart =>
		part.type === "text"
			? { type: "input_text", text: part.text }
			: { type: "input_image", image_url: `data:${part.mimeType};base64,${part.data}` },
	);
}

/** One canonical assistant turn becomes the items the API expects, in the order they were produced. */
function assistantItems(input: OpenAIResponsesInputItem[], parts: readonly CanonicalContentPart[]): void {
	let message: OpenAIResponsesMessageItem | undefined;
	const flush = (): void => {
		if (message === undefined) return;
		input.push(message);
		message = undefined;
	};
	for (const part of parts) {
		if (part.type === "text") {
			message ??= { role: "assistant", content: [] };
			message.content.push({ type: "output_text", text: part.text });
			continue;
		}
		if (part.type === "toolCall") {
			flush();
			input.push({ type: "function_call", call_id: part.id, name: part.name, arguments: part.arguments });
			continue;
		}
		if (part.type === "reasoning" && isReasoningId(part.signature)) {
			flush();
			input.push({
				type: "reasoning",
				id: part.signature,
				summary: part.text.length === 0 ? [] : [{ type: "summary_text", text: part.text }],
			});
		}
	}
	flush();
}

function toolChoiceToResponses(choice: CanonicalToolChoice): OpenAIResponsesRequest["tool_choice"] {
	if (choice === "auto" || choice === "none" || choice === "required") return choice;
	return { type: "function", name: choice.name };
}

/** A canonical request into an OpenAI Responses request body. */
export function toOpenAIResponsesRequest(request: CanonicalRequest): OpenAIResponsesRequest {
	const input: OpenAIResponsesInputItem[] = [];
	const systemParts: string[] = request.system === undefined ? [] : [request.system];
	for (const message of request.messages) {
		switch (message.role) {
			case "system": {
				const text = canonicalText(message.content);
				if (text.length > 0) systemParts.push(text);
				break;
			}
			case "user":
				input.push({ role: "user", content: userContent(message.content) });
				break;
			case "assistant":
				assistantItems(input, message.content);
				break;
			case "tool":
				input.push({
					type: "function_call_output",
					call_id: message.toolCallId ?? "",
					output: canonicalText(message.content),
				});
				break;
		}
	}
	return {
		model: request.model,
		input,
		...(systemParts.length === 0 ? {} : { instructions: systemParts.join("\n\n") }),
		...(request.tools === undefined || request.tools.length === 0
			? {}
			: {
					tools: request.tools.map((tool) => ({
						type: "function" as const,
						name: tool.name,
						description: tool.description,
						parameters: tool.parameters,
						strict: false as const,
					})),
				}),
		...(request.toolChoice === undefined ? {} : { tool_choice: toolChoiceToResponses(request.toolChoice) }),
		...(request.maxTokens === undefined ? {} : { max_output_tokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		// The Responses API has no stop sequences.
		stream: request.stream,
		...(request.reasoningEffort === undefined ? {} : { reasoning: { effort: request.reasoningEffort } }),
		...(request.cacheKey === undefined || request.cacheRetention === "none"
			? {}
			: { prompt_cache_key: clampPromptCacheKey(request.cacheKey) }),
		...(request.metadata === undefined ? {} : { metadata: request.metadata }),
	};
}

function outputItems(parts: readonly CanonicalContentPart[]): OpenAIResponsesOutputItem[] {
	const items: OpenAIResponsesOutputItem[] = [];
	let message: Extract<OpenAIResponsesOutputItem, { type: "message" }> | undefined;
	const flush = (): void => {
		if (message === undefined) return;
		items.push(message);
		message = undefined;
	};
	for (const [position, part] of parts.entries()) {
		switch (part.type) {
			case "text":
				message ??= { type: "message", id: `msg_${position}`, role: "assistant", content: [] };
				message.content.push({ type: "output_text", text: part.text });
				break;
			case "reasoning":
				flush();
				items.push({
					type: "reasoning",
					id: isReasoningId(part.signature) ? part.signature : `rs_${position}`,
					summary: part.text.length === 0 ? [] : [{ type: "summary_text", text: part.text }],
				});
				break;
			case "toolCall":
				flush();
				items.push({
					type: "function_call",
					id: `fc_${position}`,
					call_id: part.id,
					name: part.name,
					arguments: part.arguments,
				});
				break;
			case "image":
				break;
		}
	}
	flush();
	return items;
}

/** A canonical response into a non-streaming Responses response body. */
export function toOpenAIResponsesResponse(response: CanonicalResponse): OpenAIResponsesResponse {
	const status = response.error !== undefined ? "failed" : response.finishReason === "length" ? "incomplete" : "completed";
	return {
		id: response.id,
		object: "response",
		created_at: Math.floor(Date.now() / 1000),
		model: response.model,
		status,
		output: outputItems(response.content),
		usage: usageToResponses(response.usage),
		...(status === "incomplete" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
		...(response.error === undefined ? {} : { error: { message: response.error, type: "api_error" } }),
	};
}

/** A non-streaming Responses response body into a canonical response. */
export function fromOpenAIResponsesResponse(response: unknown): CanonicalResponse {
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
	const content: CanonicalContentPart[] = [];
	for (const [position, raw] of (asArray(root.output) ?? []).entries()) {
		const item = asRecord(raw);
		if (item !== undefined) content.push(...itemParts(item, `output[${position}]`));
	}
	return {
		id: asString(root.id) ?? "",
		model: asString(root.model) ?? "",
		content,
		finishReason:
			asString(root.status) === "incomplete" || asString(asRecord(root.incomplete_details)?.reason) === "max_output_tokens"
				? "length"
				: content.some((part) => part.type === "toolCall")
					? "toolUse"
					: "stop",
		usage: mergeCanonicalUsage(EMPTY_USAGE, usageFromResponses(asRecord(root.usage))),
	};
}

type BlockKind = "text" | "reasoning" | "toolCall";

function startEvent(kind: BlockKind, index: number, outputIndex: number): CanonicalStreamEvent {
	switch (kind) {
		case "text":
			return { type: "text_start", index };
		case "reasoning":
			return { type: "reasoning_start", index };
		case "toolCall":
			return { type: "toolcall_start", index, id: `call_${outputIndex}`, name: "" };
	}
}

function deltaEvent(kind: BlockKind, index: number, delta: string): CanonicalStreamEvent {
	switch (kind) {
		case "text":
			return { type: "text_delta", index, delta };
		case "reasoning":
			return { type: "reasoning_delta", index, delta };
		case "toolCall":
			return { type: "toolcall_delta", index, delta };
	}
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

/** Responses SSE frames into canonical stream events. One instance per response. */
export class OpenAIResponsesStreamDecoder {
	#blocks = new Map<number, { index: number; kind: BlockKind }>();
	#nextIndex = 0;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#started = false;
	#finished = false;
	#sawToolCall = false;
	#id = "";
	#model = "";

	push(event: SSEEvent): CanonicalStreamEvent[] {
		const data = parseSSEData(event);
		if (data === undefined) return [];
		const type = event.event ?? asString(data.type) ?? "";
		switch (type) {
			case "response.created":
			case "response.in_progress": {
				const response = asRecord(data.response) ?? {};
				this.#id = asString(response.id) ?? this.#id;
				this.#model = asString(response.model) ?? this.#model;
				this.#usage = mergeCanonicalUsage(this.#usage, usageFromResponses(asRecord(response.usage)));
				return this.#start();
			}
			case "response.output_item.added": {
				const item = asRecord(data.item) ?? {};
				const outputIndex = asNumber(data.output_index) ?? 0;
				switch (asString(item.type)) {
					case "message":
						return this.#open(outputIndex, "text");
					case "reasoning":
						return this.#open(outputIndex, "reasoning");
					case "function_call": {
						this.#sawToolCall = true;
						const events = this.#start();
						if (!this.#blocks.has(outputIndex)) {
							const index = this.#nextIndex++;
							this.#blocks.set(outputIndex, { index, kind: "toolCall" });
							events.push({
								type: "toolcall_start",
								index,
								id: asString(item.call_id) ?? asString(item.id) ?? `call_${outputIndex}`,
								name: asString(item.name) ?? "",
							});
						}
						return events;
					}
					default:
						return this.#start();
				}
			}
			case "response.output_text.delta":
				return this.#delta(asNumber(data.output_index) ?? 0, "text", asString(data.delta) ?? "");
			case "response.reasoning_summary_text.delta":
				return this.#delta(asNumber(data.output_index) ?? 0, "reasoning", asString(data.delta) ?? "");
			case "response.function_call_arguments.delta": {
				this.#sawToolCall = true;
				return this.#delta(asNumber(data.output_index) ?? 0, "toolCall", asString(data.delta) ?? "");
			}
			case "response.output_item.done":
				return this.#close(asNumber(data.output_index) ?? 0);
			case "response.completed":
			case "response.incomplete": {
				const response = asRecord(data.response) ?? {};
				this.#usage = mergeCanonicalUsage(this.#usage, usageFromResponses(asRecord(response.usage)));
				const reason: CanonicalFinishReason =
					type === "response.incomplete" || asString(asRecord(response.incomplete_details)?.reason) === "max_output_tokens"
						? "length"
						: this.#sawToolCall
							? "toolUse"
							: "stop";
				return this.#finish(reason);
			}
			case "response.failed": {
				const error = asRecord(asRecord(data.response)?.error);
				return this.#finish("error", asString(error?.message) ?? "upstream error");
			}
			case "error":
				return this.#finish("error", asString(data.message) ?? "upstream error");
			default:
				return [];
		}
	}

	/** Events owed at end of stream: blocks the upstream never closed, usage, and the finish event. */
	flush(): CanonicalStreamEvent[] {
		return [...this.#start(), ...this.#finish(this.#sawToolCall ? "toolUse" : "stop")];
	}

	#start(): CanonicalStreamEvent[] {
		if (this.#started) return [];
		this.#started = true;
		return [{ type: "start", id: this.#id, model: this.#model }];
	}

	#open(outputIndex: number, kind: BlockKind): CanonicalStreamEvent[] {
		const events = this.#start();
		const existing = this.#blocks.get(outputIndex);
		if (existing !== undefined) return events;
		const index = this.#nextIndex++;
		this.#blocks.set(outputIndex, { index, kind });
		events.push(startEvent(kind, index, outputIndex));
		return events;
	}

	#delta(outputIndex: number, kind: BlockKind, delta: string): CanonicalStreamEvent[] {
		if (delta.length === 0) return [];
		const events = this.#open(outputIndex, kind);
		const block = this.#blocks.get(outputIndex);
		if (block === undefined) return events;
		events.push(deltaEvent(kind, block.index, delta));
		return events;
	}

	#close(outputIndex: number): CanonicalStreamEvent[] {
		const block = this.#blocks.get(outputIndex);
		if (block === undefined) return [];
		this.#blocks.delete(outputIndex);
		return [endEvent(block.kind, block.index)];
	}

	#finish(reason: CanonicalFinishReason, error?: string): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events: CanonicalStreamEvent[] = this.#start();
		for (const block of [...this.#blocks.values()].sort((left, right) => left.index - right.index)) {
			events.push(endEvent(block.kind, block.index));
		}
		this.#blocks.clear();
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}

interface EncodedBlock {
	kind: BlockKind;
	itemId: string;
	outputIndex: number;
	/** Text, reasoning summary, or call arguments, as they accumulate. */
	text: string;
	callId: string;
	name: string;
	announced: boolean;
	closed: boolean;
}

function itemIdOf(kind: BlockKind, index: number): string {
	switch (kind) {
		case "text":
			return `msg_${index}`;
		case "reasoning":
			return `rs_${index}`;
		case "toolCall":
			return `fc_${index}`;
	}
}

function itemOf(block: EncodedBlock): OpenAIResponsesOutputItem {
	switch (block.kind) {
		case "text":
			return {
				type: "message",
				id: block.itemId,
				role: "assistant",
				content: [{ type: "output_text", text: block.text }],
			};
		case "reasoning":
			return {
				type: "reasoning",
				id: block.itemId,
				summary: block.text.length === 0 ? [] : [{ type: "summary_text", text: block.text }],
			};
		case "toolCall":
			return {
				type: "function_call",
				id: block.itemId,
				call_id: block.callId,
				name: block.name,
				arguments: block.text,
			};
	}
}

/** Canonical stream events into Responses SSE frames. One instance per response. */
export class OpenAIResponsesSSEEncoder {
	#blocks = new Map<number, EncodedBlock>();
	#order: number[] = [];
	#sequence = 0;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#id = "resp_anvil";
	#model = "";
	#created = Math.floor(Date.now() / 1000);

	encode(event: CanonicalStreamEvent): string {
		switch (event.type) {
			case "start":
				this.#id = event.id.length > 0 ? event.id : this.#id;
				this.#model = event.model;
				return this.#frame("response.created", { response: this.#response("in_progress") });
			case "text_start":
				return this.#added(this.#block(event.index, "text"));
			case "text_delta": {
				const block = this.#block(event.index, "text");
				const opened = this.#added(block);
				block.text += event.delta;
				return (
					opened +
					this.#frame("response.output_text.delta", {
						item_id: block.itemId,
						output_index: block.outputIndex,
						content_index: 0,
						delta: event.delta,
					})
				);
			}
			case "text_end":
				return this.#close(event.index);
			case "reasoning_start":
				return this.#added(this.#block(event.index, "reasoning"));
			case "reasoning_delta": {
				const block = this.#block(event.index, "reasoning");
				const opened = this.#added(block);
				block.text += event.delta;
				return (
					opened +
					this.#frame("response.reasoning_summary_text.delta", {
						item_id: block.itemId,
						output_index: block.outputIndex,
						summary_index: 0,
						delta: event.delta,
					})
				);
			}
			case "reasoning_end":
				return this.#close(event.index);
			case "toolcall_start": {
				const block = this.#block(event.index, "toolCall");
				block.callId = event.id;
				block.name = event.name;
				return this.#added(block);
			}
			case "toolcall_delta": {
				const block = this.#block(event.index, "toolCall");
				const opened = this.#added(block);
				block.text += event.delta;
				return (
					opened +
					this.#frame("response.function_call_arguments.delta", {
						item_id: block.itemId,
						output_index: block.outputIndex,
						delta: event.delta,
					})
				);
			}
			case "toolcall_end":
				return this.#close(event.index);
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

	#frame(type: string, payload: Record<string, unknown>): string {
		return formatSSE(type, JSON.stringify({ type, sequence_number: this.#sequence++, ...payload }));
	}

	#block(index: number, kind: BlockKind): EncodedBlock {
		const existing = this.#blocks.get(index);
		if (existing !== undefined) return existing;
		const block: EncodedBlock = {
			kind,
			itemId: itemIdOf(kind, index),
			outputIndex: this.#order.length,
			text: "",
			callId: "",
			name: "",
			announced: false,
			closed: false,
		};
		this.#blocks.set(index, block);
		this.#order.push(index);
		return block;
	}

	/** The frames that open a block, once: an upstream client sees the item before its deltas. */
	#added(block: EncodedBlock): string {
		if (block.announced) return "";
		block.announced = true;
		const item =
			block.kind === "text"
				? { type: "message", id: block.itemId, role: "assistant", content: [] }
				: block.kind === "reasoning"
					? { type: "reasoning", id: block.itemId, summary: [] }
					: {
							type: "function_call",
							id: block.itemId,
							call_id: block.callId,
							name: block.name,
							arguments: "",
						};
		const added = this.#frame("response.output_item.added", { output_index: block.outputIndex, item });
		if (block.kind !== "text") return added;
		return (
			added +
			this.#frame("response.content_part.added", {
				item_id: block.itemId,
				output_index: block.outputIndex,
				content_index: 0,
				part: { type: "output_text", text: "", annotations: [] },
			})
		);
	}

	#close(index: number): string {
		const block = this.#blocks.get(index);
		if (block === undefined || block.closed) return "";
		block.closed = true;
		const where = { item_id: block.itemId, output_index: block.outputIndex };
		let out: string;
		switch (block.kind) {
			case "text":
				out =
					this.#frame("response.output_text.done", { ...where, content_index: 0, text: block.text }) +
					this.#frame("response.content_part.done", {
						...where,
						content_index: 0,
						part: { type: "output_text", text: block.text, annotations: [] },
					});
				break;
			case "reasoning":
				out = this.#frame("response.reasoning_summary_text.done", { ...where, summary_index: 0, text: block.text });
				break;
			case "toolCall":
				out = this.#frame("response.function_call_arguments.done", { ...where, arguments: block.text });
				break;
		}
		return out + this.#frame("response.output_item.done", { output_index: block.outputIndex, item: itemOf(block) });
	}

	#finish(event: Extract<CanonicalStreamEvent, { type: "finish" }>): string {
		let out = "";
		for (const index of this.#order) out += this.#close(index);
		if (event.reason === "error") {
			return (
				out +
				this.#frame("response.failed", {
					response: {
						...this.#response("failed"),
						error: { message: event.error ?? "upstream error", type: "api_error" },
					},
				})
			);
		}
		if (event.reason === "length") {
			return (
				out +
				this.#frame("response.incomplete", {
					response: { ...this.#response("incomplete"), incomplete_details: { reason: "max_output_tokens" } },
				})
			);
		}
		return out + this.#frame("response.completed", { response: this.#response("completed") });
	}

	#response(status: "in_progress" | "completed" | "incomplete" | "failed"): Record<string, unknown> {
		return {
			id: this.#id,
			object: "response",
			created_at: this.#created,
			model: this.#model,
			status,
			output: this.#order.flatMap((index) => {
				const block = this.#blocks.get(index);
				return block === undefined ? [] : [itemOf(block)];
			}),
			usage: usageToResponses(this.#usage),
		};
	}
}
