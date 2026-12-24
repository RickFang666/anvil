/**
 * Mistral's own chat dialect: canonical requests into the body `POST /v1/chat/completions` takes
 * when it is not the OpenAI-compatible endpoint, its responses back into canonical shapes, and its
 * stream chunks back into canonical stream events. Mistral spells a forced tool call `any`, carries
 * an image as a bare URL string, names the tool a result answers, accepts tool call ids of exactly
 * nine letters and digits, reports usage on the last chunk, and refuses parameters it does not know.
 */

import {
	canonicalText,
	EMPTY_USAGE,
	mergeCanonicalUsage,
	withUsageTotal,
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
import { OpenAIChatStreamDecoder } from "./openai-chat.ts";
import { parseSSEData, type SSEEvent } from "./sse.ts";

export type MistralContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: string };

export interface MistralToolCall {
	id: string;
	type: "function";
	function: { name: string; arguments: string };
}

export type MistralMessage =
	| { role: "system"; content: string }
	| { role: "user"; content: string | MistralContentPart[] }
	| { role: "assistant"; content: string; tool_calls?: MistralToolCall[] }
	| { role: "tool"; tool_call_id: string; name?: string; content: string };

export interface MistralRequest {
	model: string;
	messages: MistralMessage[];
	tools?: { type: "function"; function: { name: string; description: string; parameters: object } }[];
	tool_choice?: "auto" | "any" | "none";
	max_tokens?: number;
	temperature?: number;
	stop?: string[];
	safe_prompt?: boolean;
	random_seed?: number;
	parallel_tool_calls?: boolean;
	stream: boolean;
}

/** `https://api.mistral.ai` becomes `https://api.mistral.ai/v1/chat/completions`; a base that names a version keeps it. */
export function mistralUrl(baseUrl: string): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	const versioned = /\/v\d+$/i.test(trimmed);
	return `${trimmed}${versioned ? "" : "/v1"}/chat/completions`;
}

const TOOL_CALL_ID = /^[A-Za-z0-9]{9}$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

function hash(text: string, seed: number): number {
	let value = seed;
	for (const character of text) {
		value ^= character.codePointAt(0) ?? 0;
		value = Math.imul(value, 0x01000193) >>> 0;
	}
	return value >>> 0;
}

function digits(value: number, count: number): string {
	let out = "";
	let rest = value;
	for (let position = 0; position < count; position++) {
		out += ALPHABET[rest % 62];
		rest = Math.floor(rest / 62);
	}
	return out;
}

/**
 * Mistral rejects a tool call id that is not exactly nine ASCII letters and digits, so an id from
 * another provider becomes a stable one that fits: the same id always becomes the same id, which is
 * what keeps a result matched to the call it answers.
 */
export function mistralToolCallId(id: string): string {
	if (TOOL_CALL_ID.test(id)) return id;
	return digits(hash(id, 0x811c9dc5), 5) + digits(hash(`anvil:${id}`, 0x01000193), 4);
}

function contentOf(message: CanonicalMessage): string | MistralContentPart[] {
	const visible = message.content.filter((part) => part.type === "text" || part.type === "image");
	if (visible.every((part) => part.type === "text")) return canonicalText(visible);
	return visible.map((part): MistralContentPart =>
		part.type === "text"
			? { type: "text", text: part.text }
			: { type: "image_url", image_url: `data:${part.mimeType};base64,${part.data}` },
	);
}

function toolCallsOf(message: CanonicalMessage): MistralToolCall[] {
	return message.content
		.filter((part): part is CanonicalToolCallPart => part.type === "toolCall")
		.map((part) => ({
			id: mistralToolCallId(part.id),
			type: "function" as const,
			function: { name: part.name, arguments: part.arguments },
		}));
}

/** The tool each call in this request names, so a result that carries no name of its own gets one. */
function callNames(messages: readonly CanonicalMessage[]): Map<string, string> {
	const names = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const part of message.content) {
			if (part.type === "toolCall") names.set(part.id, part.name);
		}
	}
	return names;
}

/** Mistral knows `auto`, `any` and `none`; a named tool has no equivalent, so it becomes a forced call. */
function toolChoiceOf(choice: CanonicalToolChoice): "auto" | "any" | "none" {
	if (choice === "auto") return "auto";
	if (choice === "none") return "none";
	return "any";
}

/** A canonical request into a Mistral chat body. */
export function toMistralRequest(request: CanonicalRequest): MistralRequest {
	const names = callNames(request.messages);
	const messages: MistralMessage[] = [];
	const systemParts: string[] = request.system === undefined || request.system.length === 0 ? [] : [request.system];
	for (const message of request.messages) {
		switch (message.role) {
			case "system": {
				const text = canonicalText(message.content);
				if (text.length > 0) systemParts.push(text);
				break;
			}
			case "user":
				messages.push({ role: "user", content: contentOf(message) });
				break;
			case "assistant": {
				const toolCalls = toolCallsOf(message);
				// A thought is left out: only the model that issued one may be given it back.
				messages.push({
					role: "assistant",
					content: canonicalText(message.content),
					...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
				});
				break;
			}
			case "tool": {
				const id = message.toolCallId ?? "";
				const name = message.toolName ?? names.get(id);
				messages.push({
					role: "tool",
					tool_call_id: mistralToolCallId(id),
					...(name === undefined ? {} : { name }),
					content: canonicalText(message.content),
				});
				break;
			}
		}
	}
	if (systemParts.length > 0) messages.unshift({ role: "system", content: systemParts.join("\n\n") });
	const tools = request.tools ?? [];
	const options = request.providerOptions?.mistral;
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
		...(tools.length === 0 || request.toolChoice === undefined
			? {}
			: { tool_choice: toolChoiceOf(request.toolChoice) }),
		...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stop: request.stopSequences }),
		...(options?.safePrompt === undefined ? {} : { safe_prompt: options.safePrompt }),
		...(options?.randomSeed === undefined ? {} : { random_seed: options.randomSeed }),
		...(options?.parallelToolCalls === undefined ? {} : { parallel_tool_calls: options.parallelToolCalls }),
		stream: request.stream,
	};
}

function usageOf(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.prompt_tokens);
	const outputTokens = asNumber(raw.completion_tokens);
	const totalTokens = asNumber(raw.total_tokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
	};
}

function finishOf(reason: string | undefined, sawToolCall: boolean): CanonicalFinishReason {
	switch (reason) {
		case "length":
		case "model_length":
			return "length";
		case "tool_calls":
			return "toolUse";
		default:
			return sawToolCall ? "toolUse" : "stop";
	}
}

/** The text of a chunk list, or of a chunk that holds one. */
function textOf(raw: unknown): string {
	if (typeof raw === "string") return raw;
	const texts: string[] = [];
	for (const entry of asArray(raw) ?? []) {
		const text = asString(asRecord(entry)?.text);
		if (text !== undefined && text.length > 0) texts.push(text);
	}
	return texts.join("\n");
}

function partsOfMessage(message: Record<string, unknown>): CanonicalContentPart[] {
	const parts: CanonicalContentPart[] = [];
	const raw = message.content;
	if (typeof raw === "string") {
		if (raw.length > 0) parts.push({ type: "text", text: raw });
	} else {
		for (const entry of asArray(raw) ?? []) {
			const chunk = asRecord(entry);
			if (chunk === undefined) continue;
			if (asString(chunk.type) === "thinking") {
				const thinking = textOf(chunk.thinking);
				if (thinking.length > 0) parts.push({ type: "reasoning", text: thinking });
				continue;
			}
			const text = asString(chunk.text);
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

/** A non-streaming Mistral chat response body into a canonical response. */
export function fromMistralResponse(response: unknown): CanonicalResponse {
	const root = requireRecord(response, "response");
	const id = asString(root.id) ?? "";
	const model = asString(root.model) ?? "";
	const choices = asArray(root.choices);
	if (choices === undefined || choices.length === 0) {
		const failure =
			asString(root.message) ?? asString(asRecord(root.error)?.message) ?? "mistral returned no choices";
		return { id, model, content: [], finishReason: "error", usage: EMPTY_USAGE, error: failure };
	}
	const choice = asRecord(choices[0]) ?? {};
	const content = partsOfMessage(asRecord(choice.message) ?? {});
	return {
		id,
		model,
		content,
		finishReason: finishOf(asString(choice.finish_reason), content.some((part) => part.type === "toolCall")),
		usage: withUsageTotal(mergeCanonicalUsage(EMPTY_USAGE, usageOf(asRecord(root.usage)))),
	};
}

/**
 * Mistral streams the chunks of the Chat Completions API, so its frames go through that decoder
 * once the stop reason only Mistral sends is spelled the way it knows.
 */
export class MistralStreamDecoder {
	readonly #inner = new OpenAIChatStreamDecoder();

	push(event: SSEEvent): CanonicalStreamEvent[] {
		const data = parseSSEData(event);
		const choices = data === undefined ? undefined : asArray(data.choices);
		if (data === undefined || choices === undefined) return this.#inner.push(event);
		let changed = false;
		const rewritten = choices.map((raw) => {
			const choice = asRecord(raw);
			if (choice === undefined || asString(choice.finish_reason) !== "model_length") return raw;
			changed = true;
			return { ...choice, finish_reason: "length" };
		});
		return this.#inner.push(changed ? { ...event, data: JSON.stringify({ ...data, choices: rewritten }) } : event);
	}

	flush(): CanonicalStreamEvent[] {
		return this.#inner.flush();
	}
}
