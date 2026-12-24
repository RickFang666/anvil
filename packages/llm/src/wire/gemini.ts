/**
 * Gemini `generateContent` wire format: canonical requests into the body the API takes, and its
 * responses and SSE chunks back into canonical shapes. Gemini names the model and the streaming mode
 * in the URL rather than the body, so this module also builds the path.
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
	type CanonicalToolChoice,
	type CanonicalUsage,
} from "../canonical.ts";
import { asArray, asNumber, asRecord, asString, requireRecord } from "./access.ts";
import { parseSSEData, type SSEEvent } from "./sse.ts";

export type GeminiPart =
	| { text: string; thought?: boolean }
	| { inlineData: { mimeType: string; data: string } }
	| { functionCall: { name: string; args: Record<string, unknown> } }
	| { functionResponse: { name: string; response: Record<string, unknown> } };

export interface GeminiContent {
	role: "user" | "model";
	parts: GeminiPart[];
}

export interface GeminiRequest {
	contents: GeminiContent[];
	systemInstruction?: { parts: { text: string }[] };
	tools?: { functionDeclarations: { name: string; description: string; parameters: object }[] }[];
	toolConfig?: { functionCallingConfig: { mode: "AUTO" | "ANY" | "NONE"; allowedFunctionNames?: string[] } };
	generationConfig?: { maxOutputTokens?: number; temperature?: number; stopSequences?: string[] };
	/** A context cache the request reads its prefix from, named as the API names it. */
	cachedContent?: string;
}

/** Finish reasons that mean Gemini refused or could not produce the answer. */
const BLOCKED = new Set([
	"SAFETY",
	"RECITATION",
	"BLOCKLIST",
	"PROHIBITED_CONTENT",
	"SPII",
	"IMAGE_SAFETY",
	"MALFORMED_FUNCTION_CALL",
]);

/** `models/<model>:generateContent`, or the streaming method with `alt=sse`. */
export function geminiPath(model: string, stream: boolean): string {
	const id = model.startsWith("models/") ? model.slice("models/".length) : model;
	return `models/${encodeURIComponent(id)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
}

function argumentsOf(raw: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(raw);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function partsOf(message: CanonicalMessage): GeminiPart[] {
	if (message.role === "tool") {
		const text = canonicalText(message.content);
		return [
			{
				functionResponse: {
					name: message.toolName ?? message.toolCallId ?? "",
					response: message.isError === true ? { error: text } : { result: text },
				},
			},
		];
	}
	const parts: GeminiPart[] = [];
	for (const part of message.content) {
		if (part.type === "text") {
			if (part.text.length > 0) parts.push({ text: part.text });
		} else if (part.type === "image") {
			parts.push({ inlineData: { mimeType: part.mimeType, data: part.data } });
		} else if (part.type === "toolCall") {
			parts.push({ functionCall: { name: part.name, args: argumentsOf(part.arguments) } });
		}
		// A reasoning part is left out: Gemini does not take back a thought it did not produce.
	}
	return parts;
}

function toolConfigOf(choice: CanonicalToolChoice): GeminiRequest["toolConfig"] {
	if (choice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
	if (choice === "none") return { functionCallingConfig: { mode: "NONE" } };
	if (choice === "required") return { functionCallingConfig: { mode: "ANY" } };
	return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [choice.name] } };
}

/** A canonical request into a Gemini `generateContent` body. */
export function toGeminiRequest(request: CanonicalRequest): GeminiRequest {
	const systemParts: string[] = request.system === undefined ? [] : [request.system];
	const contents: GeminiContent[] = [];
	for (const message of request.messages) {
		if (message.role === "system") {
			const text = canonicalText(message.content);
			if (text.length > 0) systemParts.push(text);
			continue;
		}
		const parts = partsOf(message);
		if (parts.length === 0) continue;
		// Tool results and user turns are both `user` to Gemini, and it wants them in as few contents
		// as the roles allow.
		const role = message.role === "assistant" ? "model" : "user";
		const last = contents.at(-1);
		if (last !== undefined && last.role === role) last.parts.push(...parts);
		else contents.push({ role, parts });
	}
	const generationConfig = {
		...(request.maxTokens === undefined ? {} : { maxOutputTokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stopSequences: request.stopSequences }),
	};
	return {
		contents,
		...(systemParts.length === 0 ? {} : { systemInstruction: { parts: [{ text: systemParts.join("\n\n") }] } }),
		...(request.tools === undefined || request.tools.length === 0
			? {}
			: {
					tools: [
						{
							functionDeclarations: request.tools.map((tool) => ({
								name: tool.name,
								description: tool.description,
								parameters: tool.parameters,
							})),
						},
					],
				}),
		...(request.toolChoice === undefined ? {} : { toolConfig: toolConfigOf(request.toolChoice) }),
		...(Object.keys(generationConfig).length === 0 ? {} : { generationConfig }),
		...(request.providerOptions?.gemini?.cachedContent === undefined
			? {}
			: { cachedContent: request.providerOptions.gemini.cachedContent }),
	};
}

function finishOf(reason: string | undefined, sawToolCall: boolean): CanonicalFinishReason {
	if (reason !== undefined && BLOCKED.has(reason)) return "error";
	if (reason === "MAX_TOKENS") return "length";
	return sawToolCall ? "toolUse" : "stop";
}

function partsFromGemini(raw: unknown): CanonicalContentPart[] {
	const parts: CanonicalContentPart[] = [];
	for (const [position, entry] of (asArray(raw) ?? []).entries()) {
		const part = asRecord(entry);
		if (part === undefined) continue;
		const call = asRecord(part.functionCall);
		if (call !== undefined) {
			parts.push({
				type: "toolCall",
				id: asString(call.id) ?? `call_${position}`,
				name: asString(call.name) ?? "",
				arguments: JSON.stringify(call.args ?? {}),
			});
			continue;
		}
		const inline = asRecord(part.inlineData);
		if (inline !== undefined) {
			const data = asString(inline.data);
			const mimeType = asString(inline.mimeType);
			if (data !== undefined && mimeType !== undefined) parts.push({ type: "image", data, mimeType });
			continue;
		}
		const text = asString(part.text);
		if (text === undefined || text.length === 0) continue;
		parts.push(part.thought === true ? { type: "reasoning", text } : { type: "text", text });
	}
	return parts;
}

function usageFromGemini(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.promptTokenCount);
	// Thinking tokens are billed as output, so they belong in the output count.
	const outputTokens = (asNumber(raw.candidatesTokenCount) ?? 0) + (asNumber(raw.thoughtsTokenCount) ?? 0);
	const totalTokens = asNumber(raw.totalTokenCount);
	const cacheReadTokens = asNumber(raw.cachedContentTokenCount);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === 0 ? {} : { outputTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
	};
}

/** A non-streaming `generateContent` response body into a canonical response. */
export function fromGeminiResponse(response: unknown): CanonicalResponse {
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
	const blocked = asString(asRecord(root.promptFeedback)?.blockReason);
	const candidate = asRecord((asArray(root.candidates) ?? [])[0]) ?? {};
	const content = partsFromGemini(asRecord(candidate.content)?.parts);
	const reason = asString(candidate.finishReason);
	const finishReason =
		blocked === undefined ? finishOf(reason, content.some((part) => part.type === "toolCall")) : "error";
	return {
		id: asString(root.responseId) ?? "",
		model: asString(root.modelVersion) ?? "",
		content,
		finishReason,
		usage: mergeCanonicalUsage(EMPTY_USAGE, usageFromGemini(asRecord(root.usageMetadata))),
		...(finishReason === "error"
			? {
					error:
						blocked === undefined
							? `gemini stopped the response: ${reason ?? "unknown"}`
							: `gemini blocked the prompt: ${blocked}`,
				}
			: {}),
	};
}

/** Gemini SSE chunks into canonical stream events. One instance per response. */
export class GeminiStreamDecoder {
	#textIndex: number | undefined;
	#reasoningIndex: number | undefined;
	#nextIndex = 0;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#finishReason: CanonicalFinishReason = "stop";
	#sawToolCall = false;
	#started = false;
	#finished = false;
	#id = "";
	#model = "";

	push(event: SSEEvent): CanonicalStreamEvent[] {
		const data = parseSSEData(event);
		if (data === undefined) return [];
		const error = asRecord(data.error);
		if (error !== undefined) {
			return [...this.#start(), ...this.#finish("error", asString(error.message) ?? "upstream error")];
		}

		const id = asString(data.responseId);
		if (id !== undefined && id.length > 0) this.#id = id;
		const model = asString(data.modelVersion);
		if (model !== undefined && model.length > 0) this.#model = model;
		this.#usage = mergeCanonicalUsage(this.#usage, usageFromGemini(asRecord(data.usageMetadata)));

		const blocked = asString(asRecord(data.promptFeedback)?.blockReason);
		if (blocked !== undefined) {
			return [...this.#start(), ...this.#finish("error", `gemini blocked the prompt: ${blocked}`)];
		}

		const events: CanonicalStreamEvent[] = [];
		for (const raw of asArray(data.candidates) ?? []) {
			const candidate = asRecord(raw);
			if (candidate === undefined) continue;
			events.push(...this.#start());
			for (const rawPart of asArray(asRecord(candidate.content)?.parts) ?? []) {
				const part = asRecord(rawPart);
				if (part === undefined) continue;
				const call = asRecord(part.functionCall);
				if (call !== undefined) {
					// A function call arrives whole, so it opens and closes in one chunk.
					const index = this.#nextIndex++;
					this.#sawToolCall = true;
					events.push(...this.#closeText(), ...this.#closeReasoning());
					events.push({
						type: "toolcall_start",
						index,
						id: asString(call.id) ?? `call_${index}`,
						name: asString(call.name) ?? "",
					});
					events.push({ type: "toolcall_delta", index, delta: JSON.stringify(call.args ?? {}) });
					events.push({ type: "toolcall_end", index });
					continue;
				}
				const text = asString(part.text);
				if (text === undefined || text.length === 0) continue;
				events.push(...(part.thought === true ? this.#reasoningDelta(text) : this.#textDelta(text)));
			}
			const finishReason = asString(candidate.finishReason);
			if (finishReason !== undefined && finishReason.length > 0) {
				this.#finishReason = finishOf(finishReason, this.#sawToolCall);
			}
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
		const closed = this.#closeReasoning();
		if (this.#textIndex === undefined) {
			this.#textIndex = this.#nextIndex++;
			return [
				...closed,
				{ type: "text_start", index: this.#textIndex },
				{ type: "text_delta", index: this.#textIndex, delta },
			];
		}
		return [...closed, { type: "text_delta", index: this.#textIndex, delta }];
	}

	#reasoningDelta(delta: string): CanonicalStreamEvent[] {
		const closed = this.#closeText();
		if (this.#reasoningIndex === undefined) {
			this.#reasoningIndex = this.#nextIndex++;
			return [
				...closed,
				{ type: "reasoning_start", index: this.#reasoningIndex },
				{ type: "reasoning_delta", index: this.#reasoningIndex, delta },
			];
		}
		return [...closed, { type: "reasoning_delta", index: this.#reasoningIndex, delta }];
	}

	#closeText(): CanonicalStreamEvent[] {
		if (this.#textIndex === undefined) return [];
		const index = this.#textIndex;
		this.#textIndex = undefined;
		return [{ type: "text_end", index }];
	}

	#closeReasoning(): CanonicalStreamEvent[] {
		if (this.#reasoningIndex === undefined) return [];
		const index = this.#reasoningIndex;
		this.#reasoningIndex = undefined;
		return [{ type: "reasoning_end", index }];
	}

	#finish(reason = this.#finishReason, error?: string): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events = [...this.#closeText(), ...this.#closeReasoning()];
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}
