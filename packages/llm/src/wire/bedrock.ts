/**
 * Amazon Bedrock Converse wire format: canonical requests into the body Converse takes, its
 * responses back into canonical shapes, and its stream back into canonical stream events. Converse
 * names the model and the streaming mode in the URL, and streams in the AWS event stream framing
 * rather than in Server-Sent Events.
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
import { asArray, asNumber, asRecord, asString, requireRecord, WireFormatError } from "./access.ts";

/** A prompt cache breakpoint: everything before it in the request is cached. */
export type BedrockCachePoint = { cachePoint: { type: "default" } };

export type BedrockContentPart =
	| { text: string }
	| { image: { format: "png" | "jpeg" | "gif" | "webp"; source: { bytes: string } } }
	| { toolUse: { toolUseId: string; name: string; input: Record<string, unknown> } }
	| { toolResult: { toolUseId: string; content: { text: string }[]; status: "success" | "error" } }
	| BedrockCachePoint;

export interface BedrockMessage {
	role: "user" | "assistant";
	content: BedrockContentPart[];
}

type BedrockToolChoice = { auto: object } | { any: object } | { tool: { name: string } };

export interface BedrockRequest {
	messages: BedrockMessage[];
	system?: ({ text: string } | BedrockCachePoint)[];
	inferenceConfig?: { maxTokens?: number; temperature?: number; stopSequences?: string[] };
	toolConfig?: {
		tools: ({ toolSpec: { name: string; description: string; inputSchema: { json: object } } } | BedrockCachePoint)[];
		toolChoice?: BedrockToolChoice;
	};
}

/** Some models reject a cachePoint outright, so a breakpoint is only written when the caller asks for one. */
function cachePoint(): BedrockCachePoint {
	return { cachePoint: { type: "default" } };
}

/** Stop reasons that mean the model refused or could not produce the answer. */
const REFUSED = new Set([
	"guardrail_intervened",
	"content_filtered",
	"malformed_model_output",
	"malformed_tool_use",
]);

const MAX_FRAME_BYTES = 24 * 1024 * 1024;
const text = new TextDecoder();

/** Bedrock's path label keeps only `A-Za-z0-9_.-~`; everything else is percent-encoded. */
function encodeModelId(model: string): string {
	return encodeURIComponent(model).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

/** `model/<modelId>/converse`, or the streaming method. */
export function bedrockPath(model: string, stream: boolean): string {
	return `model/${encodeModelId(model)}/${stream ? "converse-stream" : "converse"}`;
}

function inputOf(raw: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(raw);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function imageFormat(mimeType: string): "png" | "jpeg" | "gif" | "webp" | undefined {
	switch (mimeType) {
		case "image/png":
			return "png";
		case "image/jpeg":
			return "jpeg";
		case "image/gif":
			return "gif";
		case "image/webp":
			return "webp";
		default:
			return undefined;
	}
}

function partsOf(message: CanonicalMessage): BedrockContentPart[] {
	if (message.role === "tool") {
		return [
			{
				toolResult: {
					toolUseId: message.toolCallId ?? "",
					content: [{ text: canonicalText(message.content) }],
					status: message.isError === true ? "error" : "success",
				},
			},
		];
	}
	const parts: BedrockContentPart[] = [];
	for (const part of message.content) {
		if (part.type === "text") {
			if (part.text.length > 0) parts.push({ text: part.text });
		} else if (part.type === "image") {
			const format = imageFormat(part.mimeType);
			if (format !== undefined) parts.push({ image: { format, source: { bytes: part.data } } });
		} else if (part.type === "toolCall") {
			parts.push({ toolUse: { toolUseId: part.id, name: part.name, input: inputOf(part.arguments) } });
		}
		// A reasoning part is left out: only the model that issued a thought may be given it back.
	}
	return parts;
}

function toolChoiceOf(choice: CanonicalToolChoice): BedrockToolChoice | undefined {
	if (choice === "auto") return { auto: {} };
	if (choice === "required") return { any: {} };
	if (choice === "none") return undefined;
	return { tool: { name: choice.name } };
}

/** A canonical request into a Bedrock Converse body. */
export function toBedrockRequest(request: CanonicalRequest): BedrockRequest {
	const system: string[] = request.system === undefined ? [] : [request.system];
	const messages: BedrockMessage[] = [];
	for (const message of request.messages) {
		if (message.role === "system") {
			const systemText = canonicalText(message.content);
			if (systemText.length > 0) system.push(systemText);
			continue;
		}
		const parts = partsOf(message);
		if (parts.length === 0) continue;
		// Tool results are user turns to Bedrock, and consecutive turns of one role become one message.
		const role = message.role === "assistant" ? "assistant" : "user";
		const last = messages.at(-1);
		if (last !== undefined && last.role === role) last.content.push(...parts);
		else messages.push({ role, content: parts });
	}
	const inferenceConfig = {
		...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
		...(request.temperature === undefined ? {} : { temperature: request.temperature }),
		...(request.stopSequences === undefined || request.stopSequences.length === 0
			? {}
			: { stopSequences: request.stopSequences }),
	};
	const toolChoice = request.toolChoice === undefined ? undefined : toolChoiceOf(request.toolChoice);
	const tools = request.toolChoice === "none" ? [] : (request.tools ?? []);
	const systemParts: ({ text: string } | BedrockCachePoint)[] = system.map((entry) => ({ text: entry }));
	const toolSpecs: ({ toolSpec: { name: string; description: string; inputSchema: { json: object } } } | BedrockCachePoint)[] =
		tools.map((tool) => ({
			toolSpec: {
				name: tool.name,
				description: tool.description,
				inputSchema: { json: tool.parameters },
			},
		}));
	const lastMessage = messages.at(-1);
	if (request.cacheRetention === "long") {
		if (systemParts.length > 0) systemParts.push(cachePoint());
		if (toolSpecs.length > 0) toolSpecs.push(cachePoint());
		if (lastMessage !== undefined) lastMessage.content.push(cachePoint());
	}
	return {
		messages,
		...(systemParts.length === 0 ? {} : { system: systemParts }),
		...(Object.keys(inferenceConfig).length === 0 ? {} : { inferenceConfig }),
		...(toolSpecs.length === 0
			? {}
			: {
					toolConfig: {
						tools: toolSpecs,
						...(toolChoice === undefined ? {} : { toolChoice }),
					},
				}),
	};
}

function finishOf(reason: string | undefined, sawToolCall: boolean): CanonicalFinishReason {
	if (reason !== undefined && REFUSED.has(reason)) return "error";
	if (reason === "max_tokens" || reason === "model_context_window_exceeded") return "length";
	if (reason === "tool_use") return "toolUse";
	return sawToolCall ? "toolUse" : "stop";
}

function partsFromBedrock(raw: unknown): CanonicalContentPart[] {
	const parts: CanonicalContentPart[] = [];
	for (const entry of asArray(raw) ?? []) {
		const part = asRecord(entry);
		if (part === undefined) continue;
		const use = asRecord(part.toolUse);
		if (use !== undefined) {
			parts.push({
				type: "toolCall",
				id: asString(use.toolUseId) ?? "",
				name: asString(use.name) ?? "",
				arguments: JSON.stringify(use.input ?? {}),
			});
			continue;
		}
		const reasoning = asRecord(asRecord(part.reasoningContent)?.reasoningText);
		if (reasoning !== undefined) {
			const thought = asString(reasoning.text);
			const signature = asString(reasoning.signature);
			if (thought !== undefined && thought.length > 0) {
				parts.push({
					type: "reasoning",
					text: thought,
					...(signature === undefined ? {} : { signature }),
				});
			}
			continue;
		}
		const partText = asString(part.text);
		if (partText !== undefined && partText.length > 0) parts.push({ type: "text", text: partText });
	}
	return parts;
}

function usageFromBedrock(raw: Record<string, unknown> | undefined): Partial<CanonicalUsage> {
	if (raw === undefined) return {};
	const inputTokens = asNumber(raw.inputTokens);
	const outputTokens = asNumber(raw.outputTokens);
	const totalTokens = asNumber(raw.totalTokens);
	const cacheReadTokens = asNumber(raw.cacheReadInputTokens);
	const cacheWriteTokens = asNumber(raw.cacheWriteInputTokens);
	return {
		...(inputTokens === undefined ? {} : { inputTokens }),
		...(outputTokens === undefined ? {} : { outputTokens }),
		...(totalTokens === undefined ? {} : { totalTokens }),
		...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
		...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
	};
}

/** A non-streaming Converse response body into a canonical response. */
export function fromBedrockResponse(response: unknown): CanonicalResponse {
	const root = requireRecord(response, "response");
	if (asRecord(root.output) === undefined) {
		const failure = asString(root.message) ?? asString(root.__type);
		if (failure !== undefined) {
			return { id: "", model: "", content: [], finishReason: "error", usage: EMPTY_USAGE, error: failure };
		}
	}
	const content = partsFromBedrock(asRecord(asRecord(root.output)?.message)?.content);
	const reason = asString(root.stopReason);
	const finishReason = finishOf(reason, content.some((part) => part.type === "toolCall"));
	return {
		id: "",
		model: "",
		content,
		finishReason,
		usage: mergeCanonicalUsage(EMPTY_USAGE, usageFromBedrock(asRecord(root.usage))),
		...(finishReason === "error" ? { error: `bedrock stopped the response: ${reason ?? "unknown"}` } : {}),
	};
}

export interface BedrockFrame {
	/** `event`, `exception` or `error`. */
	messageType: string;
	eventType?: string;
	exceptionType?: string;
	errorMessage?: string;
	payload: Record<string, unknown> | undefined;
}

/**
 * One frame of the AWS event stream: a 12-byte prelude (total length, headers length, prelude
 * CRC), the headers, the payload, and a message CRC. The checksums are not verified, so a frame a
 * proxy re-chunked is still read.
 */
function decodeFrame(frame: Uint8Array, headersLength: number): BedrockFrame {
	const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
	const headers: Record<string, string> = {};
	let offset = 12;
	const end = 12 + headersLength;
	while (offset < end) {
		const nameLength = view.getUint8(offset);
		offset += 1;
		const name = text.decode(frame.subarray(offset, offset + nameLength));
		offset += nameLength;
		const valueType = view.getUint8(offset);
		offset += 1;
		switch (valueType) {
			case 7: {
				const length = view.getUint16(offset);
				offset += 2;
				headers[name] = text.decode(frame.subarray(offset, offset + length));
				offset += length;
				break;
			}
			case 0:
			case 1:
				break;
			case 2:
				offset += 1;
				break;
			case 3:
				offset += 2;
				break;
			case 4:
				offset += 4;
				break;
			case 5:
			case 8:
				offset += 8;
				break;
			case 6: {
				const length = view.getUint16(offset);
				offset += 2 + length;
				break;
			}
			case 9:
				offset += 16;
				break;
			default:
				throw new WireFormatError(`bedrock frame header has an unknown value type ${valueType}`);
		}
	}
	let payload: Record<string, unknown> | undefined;
	try {
		payload = asRecord(JSON.parse(text.decode(frame.subarray(end, frame.byteLength - 4))));
	} catch {
		payload = undefined;
	}
	return {
		messageType: headers[":message-type"] ?? "event",
		...(headers[":event-type"] === undefined ? {} : { eventType: headers[":event-type"] }),
		...(headers[":exception-type"] === undefined ? {} : { exceptionType: headers[":exception-type"] }),
		...(headers[":error-message"] === undefined ? {} : { errorMessage: headers[":error-message"] }),
		payload,
	};
}

/** The frames of an AWS event stream body, one at a time. */
export async function* readBedrockFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<BedrockFrame> {
	const reader = body.getReader();
	let buffer = new Uint8Array(0);
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value !== undefined && value.byteLength > 0) {
				const next = new Uint8Array(buffer.byteLength + value.byteLength);
				next.set(buffer);
				next.set(value, buffer.byteLength);
				buffer = next;
			}
			while (buffer.byteLength >= 12) {
				const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
				const total = view.getUint32(0);
				const headersLength = view.getUint32(4);
				if (total < 16 || total > MAX_FRAME_BYTES) {
					throw new WireFormatError(`bedrock frame length ${total} is out of range`);
				}
				if (buffer.byteLength < total) break;
				yield decodeFrame(buffer.subarray(0, total), headersLength);
				buffer = buffer.slice(total);
			}
		}
	} finally {
		reader.releaseLock();
	}
}

interface OpenBlock {
	kind: "pending" | "text" | "reasoning" | "tool";
	/** The canonical index, once the block has produced something. */
	index?: number;
}

/** Bedrock stream frames into canonical stream events. One instance per response. */
export class BedrockStreamDecoder {
	readonly #blocks = new Map<number, OpenBlock>();
	#nextIndex = 0;
	#usage: CanonicalUsage = EMPTY_USAGE;
	#finishReason: CanonicalFinishReason = "stop";
	#finishError: string | undefined;
	#sawToolCall = false;
	#started = false;
	#finished = false;

	push(frame: BedrockFrame): CanonicalStreamEvent[] {
		if (frame.messageType === "exception") {
			const message = asString(frame.payload?.message) ?? frame.exceptionType ?? "upstream error";
			return [...this.#start(), ...this.#finish("error", message)];
		}
		if (frame.messageType === "error") {
			return [...this.#start(), ...this.#finish("error", frame.errorMessage ?? "upstream error")];
		}
		const payload = frame.payload ?? {};
		const events: CanonicalStreamEvent[] = [];
		switch (frame.eventType) {
			case "messageStart":
				events.push(...this.#start());
				break;
			case "contentBlockStart": {
				const position = asNumber(payload.contentBlockIndex) ?? 0;
				const use = asRecord(asRecord(payload.start)?.toolUse);
				if (use === undefined) {
					this.#blocks.set(position, { kind: "pending" });
					events.push(...this.#start());
					break;
				}
				const index = this.#nextIndex++;
				this.#sawToolCall = true;
				this.#blocks.set(position, { kind: "tool", index });
				events.push(
					...this.#start(),
					{
						type: "toolcall_start",
						index,
						id: asString(use.toolUseId) ?? `call_${index}`,
						name: asString(use.name) ?? "",
					},
				);
				break;
			}
			case "contentBlockDelta": {
				const position = asNumber(payload.contentBlockIndex) ?? 0;
				const delta = asRecord(payload.delta);
				if (delta === undefined) break;
				const deltaText = asString(delta.text);
				if (deltaText !== undefined && deltaText.length > 0) {
					events.push(...this.#textDelta(position, deltaText));
					break;
				}
				const input = asString(asRecord(delta.toolUse)?.input);
				if (input !== undefined && input.length > 0) {
					const block = this.#blocks.get(position);
					if (block?.kind === "tool" && block.index !== undefined) {
						events.push({ type: "toolcall_delta", index: block.index, delta: input });
					}
					break;
				}
				const thought = asString(asRecord(delta.reasoningContent)?.text);
				if (thought !== undefined && thought.length > 0) {
					events.push(...this.#reasoningDelta(position, thought));
				}
				break;
			}
			case "contentBlockStop":
				events.push(...this.#close(asNumber(payload.contentBlockIndex) ?? 0));
				break;
			case "messageStop": {
				const reason = asString(payload.stopReason);
				if (reason !== undefined) {
					this.#finishReason = finishOf(reason, this.#sawToolCall);
					if (this.#finishReason === "error") this.#finishError = `bedrock stopped the response: ${reason}`;
				}
				break;
			}
			case "metadata":
				this.#usage = mergeCanonicalUsage(this.#usage, usageFromBedrock(asRecord(payload.usage)));
				break;
			default:
				break;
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
		return [{ type: "start", id: "", model: "" }];
	}

	#blockOf(position: number): OpenBlock {
		const block = this.#blocks.get(position) ?? { kind: "pending" as const };
		this.#blocks.set(position, block);
		return block;
	}

	#textDelta(position: number, delta: string): CanonicalStreamEvent[] {
		const block = this.#blockOf(position);
		if (block.kind === "text" && block.index !== undefined) {
			return [{ type: "text_delta", index: block.index, delta }];
		}
		if (block.kind !== "pending") return [];
		const index = this.#nextIndex++;
		block.kind = "text";
		block.index = index;
		return [
			{ type: "text_start", index },
			{ type: "text_delta", index, delta },
		];
	}

	#reasoningDelta(position: number, delta: string): CanonicalStreamEvent[] {
		const block = this.#blockOf(position);
		if (block.kind === "reasoning" && block.index !== undefined) {
			return [{ type: "reasoning_delta", index: block.index, delta }];
		}
		if (block.kind !== "pending") return [];
		const index = this.#nextIndex++;
		block.kind = "reasoning";
		block.index = index;
		return [
			{ type: "reasoning_start", index },
			{ type: "reasoning_delta", index, delta },
		];
	}

	#close(position: number): CanonicalStreamEvent[] {
		const block = this.#blocks.get(position);
		if (block === undefined) return [];
		this.#blocks.delete(position);
		if (block.index === undefined) return [];
		if (block.kind === "text") return [{ type: "text_end", index: block.index }];
		if (block.kind === "reasoning") return [{ type: "reasoning_end", index: block.index }];
		if (block.kind === "tool") return [{ type: "toolcall_end", index: block.index }];
		return [];
	}

	#finish(reason = this.#finishReason, error = this.#finishError): CanonicalStreamEvent[] {
		if (this.#finished) return [];
		this.#finished = true;
		const events: CanonicalStreamEvent[] = [];
		for (const position of [...this.#blocks.keys()]) events.push(...this.#close(position));
		events.push({ type: "usage", usage: withUsageTotal(this.#usage) });
		events.push(
			reason === "error"
				? { type: "finish", reason: "error", error: error ?? "upstream error" }
				: { type: "finish", reason },
		);
		return events;
	}
}

/** A Bedrock `converse-stream` body into canonical stream events. */
export async function* parseBedrockStream(body: ReadableStream<Uint8Array>): AsyncGenerator<CanonicalStreamEvent> {
	const decoder = new BedrockStreamDecoder();
	for await (const frame of readBedrockFrames(body)) {
		for (const event of decoder.push(frame)) yield event;
	}
	for (const event of decoder.flush()) yield event;
}
