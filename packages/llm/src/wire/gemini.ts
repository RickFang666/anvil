/**
 * Gemini `generateContent` wire format: canonical requests into the body the API takes, and its
 * responses and SSE chunks back into canonical shapes. Gemini names the model and the streaming mode
 * in the URL rather than the body, so this module also builds the path, and reads a client's request
 * with the model and the mode the URL named.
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
	type CanonicalTool,
	type CanonicalToolChoice,
	type CanonicalUsage,
} from "../canonical.ts";
import {
	asArray,
	asNumber,
	asRecord,
	asString,
	requireArray,
	requireRecord,
	requireString,
	WireFormatError,
} from "./access.ts";
import { parseSSEData, type SSEEvent } from "./sse.ts";

export type GeminiPart =
	| { text: string; thought?: boolean }
	| { inlineData: { mimeType: string; data: string } }
	| { functionCall: { id?: string; name: string; args: Record<string, unknown> } }
	| { functionResponse: { id?: string; name: string; response: Record<string, unknown> } };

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

/** What a Gemini client names in the URL rather than in the body. */
export interface GeminiRequestContext {
	model: string;
	stream: boolean;
}

function toolResultOf(response: Record<string, unknown>): { text: string; isError: boolean } {
	const error = response.error;
	if (error !== undefined) return { text: typeof error === "string" ? error : JSON.stringify(error), isError: true };
	for (const key of ["result", "output", "content"] as const) {
		const value = response[key];
		if (typeof value === "string") return { text: value, isError: false };
	}
	return { text: JSON.stringify(response), isError: false };
}

/**
 * Gemini contents into canonical messages. A function response is its own canonical `tool` message,
 * and it carries no call id in the older API, so an answer is matched to the call of that name the
 * request asked for earlier.
 */
function messagesFromGemini(contents: readonly unknown[]): CanonicalMessage[] {
	const messages: CanonicalMessage[] = [];
	const callIds = new Map<string, string[]>();
	for (const [position, raw] of contents.entries()) {
		const content = requireRecord(raw, `contents[${position}]`);
		const role = asString(content.role) ?? "user";
		if (role !== "user" && role !== "model") {
			throw new WireFormatError(`contents[${position}].role must be "user" or "model"`);
		}
		const parts = requireArray(content.parts, `contents[${position}].parts`);
		let pending: CanonicalContentPart[] = [];
		const flush = (): void => {
			if (pending.length === 0) return;
			messages.push({ role: role === "model" ? "assistant" : "user", content: pending });
			pending = [];
		};
		for (const [partPosition, rawPart] of parts.entries()) {
			const part = requireRecord(rawPart, `contents[${position}].parts[${partPosition}]`);
			const answer = asRecord(part.functionResponse);
			if (answer !== undefined) {
				flush();
				const name = asString(answer.name) ?? "";
				const result = toolResultOf(asRecord(answer.response) ?? {});
				const awaited = callIds.get(name);
				messages.push({
					role: "tool",
					content: [{ type: "text", text: result.text }],
					toolCallId: asString(answer.id) ?? awaited?.shift() ?? name,
					toolName: name,
					isError: result.isError,
				});
				continue;
			}
			const call = asRecord(part.functionCall);
			if (call !== undefined) {
				const name = asString(call.name) ?? "";
				const id = asString(call.id) ?? `call_${position}_${partPosition}`;
				const seen = callIds.get(name) ?? [];
				seen.push(id);
				callIds.set(name, seen);
				pending.push({ type: "toolCall", id, name, arguments: JSON.stringify(call.args ?? {}) });
				continue;
			}
			const inline = asRecord(part.inlineData);
			if (inline !== undefined) {
				const data = asString(inline.data);
				const mimeType = asString(inline.mimeType);
				if (data !== undefined && mimeType !== undefined) pending.push({ type: "image", data, mimeType });
				continue;
			}
			const text = asString(part.text);
			if (text === undefined || text.length === 0) continue;
			pending.push(part.thought === true ? { type: "reasoning", text } : { type: "text", text });
		}
		flush();
	}
	return messages;
}

function systemTextOf(raw: unknown): string | undefined {
	const instruction = asRecord(raw);
	if (instruction === undefined) return undefined;
	const texts = (asArray(instruction.parts) ?? [])
		.map((part) => asString(asRecord(part)?.text) ?? "")
		.filter((text) => text.length > 0);
	return texts.length === 0 ? undefined : texts.join("\n\n");
}

function toolsFromGemini(raw: unknown): CanonicalTool[] | undefined {
	const declarations = (asArray(raw) ?? []).flatMap((entry) => asArray(asRecord(entry)?.functionDeclarations) ?? []);
	const tools: CanonicalTool[] = [];
	for (const entry of declarations) {
		const declaration = asRecord(entry);
		const name = asString(declaration?.name);
		if (declaration === undefined || name === undefined) continue;
		tools.push({
			name,
			description: asString(declaration.description) ?? "",
			parameters: asRecord(declaration.parameters) ?? {},
		});
	}
	return tools.length === 0 ? undefined : tools;
}

function toolChoiceFromGemini(raw: unknown): CanonicalToolChoice | undefined {
	const config = asRecord(asRecord(raw)?.functionCallingConfig);
	const mode = asString(config?.mode);
	if (mode === "AUTO") return "auto";
	if (mode === "NONE") return "none";
	if (mode === "ANY") {
		const allowed = (asArray(config?.allowedFunctionNames) ?? []).filter(
			(entry): entry is string => typeof entry === "string",
		);
		return allowed.length === 1 ? { name: allowed[0] } : "required";
	}
	return undefined;
}

/** A Gemini `generateContent` request body into the canonical request. Throws `WireFormatError` when malformed. */
export function fromGeminiRequest(body: unknown, context: GeminiRequestContext): CanonicalRequest {
	const root = requireRecord(body, "request");
	const model = requireString(context.model, "model");
	const messages = messagesFromGemini(requireArray(root.contents, "contents"));
	const system = systemTextOf(root.systemInstruction);
	const tools = toolsFromGemini(root.tools);
	const toolChoice = toolChoiceFromGemini(root.toolConfig);
	const generation = asRecord(root.generationConfig) ?? {};
	const maxTokens = asNumber(generation.maxOutputTokens);
	const temperature = asNumber(generation.temperature);
	const stopSequences = (asArray(generation.stopSequences) ?? []).filter(
		(entry): entry is string => typeof entry === "string",
	);
	const cachedContent = asString(root.cachedContent);
	return {
		model,
		...(system === undefined ? {} : { system }),
		messages,
		...(tools === undefined ? {} : { tools }),
		...(toolChoice === undefined ? {} : { toolChoice }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(temperature === undefined ? {} : { temperature }),
		...(stopSequences.length === 0 ? {} : { stopSequences }),
		stream: context.stream,
		...(cachedContent === undefined ? {} : { providerOptions: { gemini: { cachedContent } } }),
	};
}

function geminiFinishReason(reason: CanonicalFinishReason): string {
	return reason === "length" ? "MAX_TOKENS" : "STOP";
}

function usageToGemini(usage: CanonicalUsage): Record<string, number> {
	return {
		promptTokenCount: usage.inputTokens,
		candidatesTokenCount: usage.outputTokens,
		totalTokenCount: usage.totalTokens > 0 ? usage.totalTokens : usage.inputTokens + usage.outputTokens,
		...(usage.cacheReadTokens === undefined ? {} : { cachedContentTokenCount: usage.cacheReadTokens }),
	};
}

/** The body a Gemini client gets for a failed request. */
export function geminiError(status: number, message: string): { error: { code: number; message: string; status: string } } {
	const name = status === 400 ? "INVALID_ARGUMENT" : status === 404 ? "NOT_FOUND" : "INTERNAL";
	return { error: { code: status, message, status: name } };
}

/** A canonical response into a non-streaming `generateContent` response body. */
export function toGeminiResponse(response: CanonicalResponse): unknown {
	if (response.error !== undefined) return geminiError(502, response.error);
	const parts: GeminiPart[] = [];
	for (const part of response.content) {
		if (part.type === "text") {
			if (part.text.length > 0) parts.push({ text: part.text });
		} else if (part.type === "reasoning") {
			parts.push({ text: part.text, thought: true });
		} else if (part.type === "image") {
			parts.push({ inlineData: { mimeType: part.mimeType, data: part.data } });
		} else {
			parts.push({
				functionCall: {
					name: part.name,
					args: argumentsOf(part.arguments),
					...(part.id.length > 0 ? { id: part.id } : {}),
				},
			});
		}
	}
	return {
		candidates: [{ content: { role: "model", parts }, finishReason: geminiFinishReason(response.finishReason), index: 0 }],
		usageMetadata: usageToGemini(response.usage),
		...(response.model.length > 0 ? { modelVersion: response.model } : {}),
		...(response.id.length > 0 ? { responseId: response.id } : {}),
	};
}

function frame(body: unknown): string {
	return `data: ${JSON.stringify(body)}\n\n`;
}

/** Canonical stream events into Gemini `alt=sse` frames. One instance per response. */
export class GeminiSSEEncoder {
	#id = "";
	#model = "";
	#usage: CanonicalUsage = EMPTY_USAGE;
	#calls = new Map<number, { id: string; name: string; args: string }>();

	encode(event: CanonicalStreamEvent): string {
		switch (event.type) {
			case "start":
				this.#id = event.id;
				this.#model = event.model;
				return "";
			case "text_delta":
				return this.#chunk([{ text: event.delta }]);
			case "reasoning_delta":
				return this.#chunk([{ text: event.delta, thought: true }]);
			case "toolcall_start":
				this.#calls.set(event.index, { id: event.id, name: event.name, args: "" });
				return "";
			case "toolcall_delta": {
				const call = this.#calls.get(event.index);
				if (call !== undefined) call.args += event.delta;
				return "";
			}
			case "toolcall_end": {
				const call = this.#calls.get(event.index);
				this.#calls.delete(event.index);
				if (call === undefined) return "";
				return this.#chunk([
					{
						functionCall: {
							name: call.name,
							args: argumentsOf(call.args),
							...(call.id.length > 0 ? { id: call.id } : {}),
						},
					},
				]);
			}
			case "usage":
				this.#usage = event.usage;
				return "";
			case "finish":
				if (event.reason === "error") return frame(geminiError(502, event.error ?? "upstream error"));
				return frame({
					candidates: [
						{ content: { role: "model", parts: [] }, finishReason: geminiFinishReason(event.reason), index: 0 },
					],
					usageMetadata: usageToGemini(this.#usage),
					...(this.#model.length > 0 ? { modelVersion: this.#model } : {}),
					...(this.#id.length > 0 ? { responseId: this.#id } : {}),
				});
			default:
				// Block boundaries and citations have no frame of their own in this protocol.
				return "";
		}
	}

	#chunk(parts: GeminiPart[]): string {
		return frame({
			candidates: [{ content: { role: "model", parts }, index: 0 }],
			...(this.#model.length > 0 ? { modelVersion: this.#model } : {}),
			...(this.#id.length > 0 ? { responseId: this.#id } : {}),
		});
	}
}
