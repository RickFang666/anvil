/**
 * Cohere v2 Chat wire format: canonical requests into the body `POST /v2/chat` takes, its responses
 * back into canonical shapes, and its event stream back into canonical stream events. Cohere keeps
 * the model in the body, names the call a tool message answers with `tool_call_id`, and streams
 * frames whose `type` says what each one carries.
 */

import {
	canonicalText,
	EMPTY_USAGE,
	mergeCanonicalUsage,
	withUsageTotal,
	type CanonicalCitation,
	type CanonicalContentPart,
	type CanonicalFinishReason,
	type CanonicalMessage,
	type CanonicalRequest,
	type CanonicalResponse,
	type CanonicalStreamEvent,
	type CanonicalToolCallPart,
	type CanonicalToolChoice,
	type CanonicalUsage,
} from "../canonical.ts";
import { asArray, asNumber, asRecord, asString, requireRecord } from "./access.ts";

export type CohereContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface CohereToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

export interface CohereMessage {
	role: "system" | "user" | "assistant" | "tool";
	content?: CohereContentPart[];
	tool_calls?: CohereToolCall[];
	tool_call_id?: string;
}

export interface CohereRequest {
	model: string;
	messages: CohereMessage[];
	tools?: { type: "function"; function: { name: string; description: string; parameters: object } }[];
	tool_choice?: "REQUIRED" | "NONE";
	max_tokens?: number;
	temperature?: number;
	stop_sequences?: string[];
	/** Reasoning models think before they answer; `type` defaults to `enabled` on Cohere's side. */
	thinking?: { type?: "enabled" | "disabled"; token_budget?: number };
	stream: boolean;
}

/** `https://api.cohere.com` becomes `https://api.cohere.com/v2/chat`; a base that names a version keeps it. */
export function cohereUrl(baseUrl: string): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	const versioned = /\/v\d+$/i.test(trimmed);
	return `${trimmed}${versioned ? "" : "/v2"}/chat`;
}

function partsOf(message: CanonicalMessage): CohereContentPart[] {
	const parts: CohereContentPart[] = [];
	for (const part of message.content) {
		if (part.type === "text") {
			if (part.text.length > 0) parts.push({ type: "text", text: part.text });
		} else if (part.type === "image") {
			parts.push({ type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } });
		}
		// A reasoning part is left out: only the model that issued a thought may be given it back.
	}
	return parts;
}

function toolCallsOf(message: CanonicalMessage): CohereToolCall[] {
	return message.content
		.filter((part): part is CanonicalToolCallPart => part.type === "toolCall")
		.map((part) => ({
			id: part.id,
			type: "function" as const,
			function: { name: part.name, arguments: part.arguments },
		}));
}

function messageOf(message: CanonicalMessage): CohereMessage | undefined {
	if (message.role === "tool") {
		return {
			role: "tool",
			tool_call_id: message.toolCallId ?? "",
			content: [{ type: "text", text: canonicalText(message.content) }],
		};
	}
	const content = partsOf(message);
	if (message.role === "assistant") {
		const toolCalls = toolCallsOf(message);
		if (content.length === 0 && toolCalls.length === 0) return undefined;
		return {
			role: "assistant",
			...(content.length === 0 ? {} : { content }),
			...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
		};
	}
	if (content.length === 0) return undefined;
	return { role: message.role === "system" ? "system" : "user", content };
}

/** Cohere asks for a tool with `REQUIRED` and forbids one with `NONE`; a named tool has no equivalent. */
function toolChoiceOf(choice: CanonicalToolChoice | undefined): "REQUIRED" | "NONE" | undefined {
	if (choice === "required") return "REQUIRED";
	if (choice === "none") return "NONE";
	return undefined;
}

function thinkingOf(request: CanonicalRequest): CohereRequest["thinking"] {
	const options = request.providerOptions?.cohere;
	if (options === undefined) return undefined;
	if (options.thinking === undefined && options.thinkingTokenBudget === undefined) return undefined;
	return {
		...(options.thinking === undefined ? {} : { type: options.thinking ? ("enabled" as const) : ("disabled" as const) }),
		...(options.thinkingTokenBudget === undefined ? {} : { token_budget: options.thinkingTokenBudget }),
	};
}

/** A canonical request into a Cohere v2 chat body. */
export function toCohereRequest(request: CanonicalRequest): CohereRequest {
	const messages: CohereMessage[] = [];
	if (request.system !== undefined && request.system.length > 0) {
		messages.push({ role: "system", content: [{ type: "text", text: request.system }] });
	}
	for (const message of request.messages) {
		const wire = messageOf(message);
		if (wire !== undefined) messages.push(wire);
	}
	const toolChoice = toolChoiceOf(request.toolChoice);
	const tools = request.tools ?? [];
	const thinking = thinkingOf(request);
	return {
		model: request.model,
		messages,
		...(tools.length === 0
			? {}
			: {
					tools: tools.map((tool) => ({
						type: "function" as const,
						function: { name: tool.name, description: tool.description, parameters: tool.parameters },
					})),
				}),
		...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
		...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stop_sequences: request.stopSequences }),
		...(thinking === undefined ? {} : { thinking }),
		stream: request.stream,
	};
}

function finishOf(reason: string | undefined, sawToolCall: boolean): CanonicalFinishReason {
	if (reason !== undefined && reason.startsWith("ERROR")) return "error";
	if (reason === "MAX_TOKENS") return "length";
	if (reason === "TOOL_CALL") return "toolUse";
	return sawToolCall ? "toolUse" : "stop";
}

/** Cohere counts tokens under `usage`, and older bodies carry the same counts under `meta`. */
function usageOf(root: Record<string, unknown>): Partial<CanonicalUsage> {
	const source = asRecord(root.usage) ?? asRecord(root.meta);
	const tokens = asRecord(source?.tokens) ?? asRecord(source?.billed_units);
	if (tokens === undefined) return {};
	const inputTokens = asNumber(tokens.input_tokens);
	const outputTokens = asNumber(tokens.output_tokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
	};
}

function partsOfMessage(message: Record<string, unknown>): CanonicalContentPart[] {
	const parts: CanonicalContentPart[] = [];
	const plan = asString(message.tool_plan);
	if (plan !== undefined && plan.length > 0) parts.push({ type: "reasoning", text: plan });

	const raw = message.content;
	if (typeof raw === "string") {
		if (raw.length > 0) parts.push({ type: "text", text: raw });
	} else {
		for (const entry of asArray(raw) ?? []) {
			const block = asRecord(entry);
			if (block === undefined) continue;
			const thinking = asString(block.thinking);
			if (thinking !== undefined && thinking.length > 0) {
				parts.push({ type: "reasoning", text: thinking });
				continue;
			}
			const text = asString(block.text);
			if (text !== undefined && text.length > 0) parts.push({ type: "text", text });
		}
	}

	for (const entry of asArray(message.tool_calls) ?? []) {
		const call = asRecord(entry);
		if (call === undefined) continue;
		const fn = asRecord(call.function);
		parts.push({
			type: "toolCall",
			id: asString(call.id) ?? "",
			name: asString(fn?.name) ?? "",
			arguments: asString(fn?.arguments) ?? "",
		});
	}
	return parts;
}

/** A citation the answer's text points at; Cohere sends one object per frame, or a list in a body. */
function citationOf(raw: unknown): CanonicalCitation | undefined {
	const record = asRecord(raw);
	if (record === undefined) return undefined;
	const start = asNumber(record.start);
	const end = asNumber(record.end);
	const text = asString(record.text);
	if (start === undefined || end === undefined || text === undefined) return undefined;
	const documentIds = (asArray(record.document_ids) ?? []).filter((id): id is string => typeof id === "string");
	const sources = asArray(record.sources) ?? [];
	return {
		start,
		end,
		text,
		...(documentIds.length === 0 ? {} : { documentIds }),
		...(sources.length === 0 ? {} : { sources }),
	};
}

function citationsOf(raw: unknown): CanonicalCitation[] {
	const entries = asArray(raw) ?? (asRecord(raw) === undefined ? [] : [raw]);
	const citations: CanonicalCitation[] = [];
	for (const entry of entries) {
		const citation = citationOf(entry);
		if (citation !== undefined) citations.push(citation);
	}
	return citations;
}

/** A non-streaming Cohere chat response body into a canonical response. */
export function fromCohereResponse(response: unknown): CanonicalResponse {
	const root = requireRecord(response, "response");
	const id = asString(root.id) ?? "";
	const message = asRecord(root.message);
	if (message === undefined) {
		const failure = asString(root.message) ?? asString(root.detail) ?? "cohere returned no message";
		return { id, model: "", content: [], finishReason: "error", usage: EMPTY_USAGE, error: failure };
	}
	const content = partsOfMessage(message);
	const citations = citationsOf(message.citations ?? root.citations);
	const reason = asString(root.finish_reason);
	const finishReason = finishOf(reason, content.some((part) => part.type === "toolCall"));
	return {
		id,
		model: "",
		content,
		finishReason,
		usage: withUsageTotal(mergeCanonicalUsage(EMPTY_USAGE, usageOf(root))),
		...(citations.length === 0 ? {} : { citations }),
		...(finishReason === "error" ? { error: `cohere stopped the response: ${reason ?? "unknown"}` } : {}),
	};
}

interface OpenBlock {
	kind: "text" | "reasoning" | "tool";
	/** The canonical index, which is not Cohere's own block index. */
	index: number;
}

function endOf(block: OpenBlock): CanonicalStreamEvent {
	if (block.kind === "text") return { type: "text_end", index: block.index };
	if (block.kind === "reasoning") return { type: "reasoning_end", index: block.index };
	return { type: "toolcall_end", index: block.index };
}

function startOf(kind: "text" | "reasoning", index: number): CanonicalStreamEvent {
	return kind === "text" ? { type: "text_start", index } : { type: "reasoning_start", index };
}

function deltaOf(kind: "text" | "reasoning", index: number, delta: string): CanonicalStreamEvent {
	return kind === "text" ? { type: "text_delta", index, delta } : { type: "reasoning_delta", index, delta };
}

/** Cohere stream frames into canonical stream events. One instance per response. */
export class CohereStreamDecoder {
	readonly #content = new Map<number, OpenBlock>();
	#nextIndex = 0;
	#plan: OpenBlock | undefined;
	#tool: OpenBlock | undefined;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#finishReason: CanonicalFinishReason = "stop";
	#finishError: string | undefined;
	#sawToolCall = false;
	#started = false;
	#finished = false;

	push(frame: Record<string, unknown>): CanonicalStreamEvent[] {
		const delta = asRecord(frame.delta);
		const message = asRecord(delta?.message);
		switch (asString(frame.type)) {
			case "message-start":
				return this.#start(asString(frame.id) ?? "");
			case "content-start": {
				const position = asNumber(frame.index) ?? 0;
				const kind = asString(asRecord(message?.content)?.type) === "thinking" ? "reasoning" : "text";
				return [...this.#start(""), ...this.#open(position, kind)];
			}
			case "content-delta": {
				const position = asNumber(frame.index) ?? 0;
				const block = asRecord(message?.content);
				if (block === undefined) return [];
				const thinking = asString(block.thinking);
				if (thinking !== undefined) return this.#delta(position, "reasoning", thinking);
				const text = asString(block.text);
				if (text === undefined || text.length === 0) return [];
				return this.#delta(position, "text", text);
			}
			case "content-end":
				return this.#close(asNumber(frame.index) ?? 0);
			case "tool-plan-delta": {
				const plan = asString(message?.tool_plan);
				if (plan === undefined || plan.length === 0) return [];
				return this.#planDelta(plan);
			}
			case "tool-call-start": {
				const call = asRecord(message?.tool_calls);
				if (call === undefined) return [];
				const fn = asRecord(call.function);
				const index = this.#nextIndex++;
				this.#sawToolCall = true;
				this.#tool = { kind: "tool", index };
				const events: CanonicalStreamEvent[] = [
					...this.#start(""),
					{ type: "toolcall_start", index, id: asString(call.id) ?? `call_${index}`, name: asString(fn?.name) ?? "" },
				];
				const args = asString(fn?.arguments);
				if (args !== undefined && args.length > 0) events.push({ type: "toolcall_delta", index, delta: args });
				return events;
			}
			case "tool-call-delta": {
				const args = asString(asRecord(asRecord(message?.tool_calls)?.function)?.arguments);
				const tool = this.#tool;
				if (tool === undefined || args === undefined || args.length === 0) return [];
				return [{ type: "toolcall_delta", index: tool.index, delta: args }];
			}
			case "tool-call-end": {
				const tool = this.#tool;
				this.#tool = undefined;
				return tool === undefined ? [] : [endOf(tool)];
			}
			case "citation-start": {
				const citations = citationsOf(message?.citations);
				return [...this.#start(""), ...citations.map((citation) => ({ type: "citation" as const, citation }))];
			}
			case "citation-end":
				return [];
			case "message-end": {
				const reason = asString(delta?.finish_reason);
				this.#finishReason = finishOf(reason, this.#sawToolCall);
				if (this.#finishReason === "error") this.#finishError = `cohere stopped the response: ${reason ?? "unknown"}`;
				this.#usage = mergeCanonicalUsage(this.#usage, usageOf(delta ?? {}));
				return [];
			}
			default:
				return [];
		}
	}

	/** Events owed at end of stream: the blocks the upstream never closed, usage, and the finish event. */
	flush(): CanonicalStreamEvent[] {
		return [...this.#start(""), ...this.#finish()];
	}

	#start(id: string): CanonicalStreamEvent[] {
		if (this.#started) return [];
		this.#started = true;
		return [{ type: "start", id, model: "" }];
	}

	#open(position: number, kind: "text" | "reasoning"): CanonicalStreamEvent[] {
		if (this.#content.has(position)) return [];
		const index = this.#nextIndex++;
		this.#content.set(position, { kind, index });
		return [startOf(kind, index)];
	}

	#delta(position: number, kind: "text" | "reasoning", delta: string): CanonicalStreamEvent[] {
		const block = this.#content.get(position);
		if (block !== undefined && block.kind === kind) return [deltaOf(kind, block.index, delta)];
		// A block that changes what it carries ends where it stood, and the new kind opens after it.
		const events: CanonicalStreamEvent[] = block === undefined ? [] : [endOf(block)];
		const index = this.#nextIndex++;
		this.#content.set(position, { kind, index });
		return [...events, startOf(kind, index), deltaOf(kind, index, delta)];
	}

	#close(position: number): CanonicalStreamEvent[] {
		const block = this.#content.get(position);
		if (block === undefined) return [];
		this.#content.delete(position);
		return [endOf(block)];
	}

	#planDelta(delta: string): CanonicalStreamEvent[] {
		const plan = this.#plan;
		if (plan !== undefined) return [{ type: "reasoning_delta", index: plan.index, delta }];
		const index = this.#nextIndex++;
		this.#plan = { kind: "reasoning", index };
		return [{ type: "reasoning_start", index }, { type: "reasoning_delta", index, delta }];
	}

	#finish(reason = this.#finishReason, error = this.#finishError): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events: CanonicalStreamEvent[] = [];
		for (const position of [...this.#content.keys()]) events.push(...this.#close(position));
		for (const block of [this.#plan, this.#tool]) {
			if (block !== undefined) events.push(endOf(block));
		}
		this.#plan = undefined;
		this.#tool = undefined;
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}

/** One frame of a Cohere stream: a `data:` line of an event stream, or a line of JSON on its own. */
function frameOf(line: string): Record<string, unknown> | undefined {
	const trimmed = line.trim();
	if (!trimmed.startsWith("data:") && !trimmed.startsWith("{")) return undefined;
	const data = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
	if (data === "[DONE]") return undefined;
	try {
		return asRecord(JSON.parse(data));
	} catch {
		return undefined;
	}
}

/** The frames of a Cohere stream body, one at a time. */
export async function* readCohereFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const frame = frameOf(buffer.slice(0, newline));
				buffer = buffer.slice(newline + 1);
				if (frame !== undefined) yield frame;
				newline = buffer.indexOf("\n");
			}
		}
		buffer += decoder.decode();
		const frame = frameOf(buffer);
		if (frame !== undefined) yield frame;
	} finally {
		reader.releaseLock();
	}
}

/** A Cohere chat stream body into canonical stream events. */
export async function* parseCohereStream(body: ReadableStream<Uint8Array>): AsyncGenerator<CanonicalStreamEvent> {
	const decoder = new CohereStreamDecoder();
	for await (const frame of readCohereFrames(body)) {
		for (const event of decoder.push(frame)) yield event;
	}
	for (const event of decoder.flush()) yield event;
}
