/**
 * The wire adapters: one entry per protocol, so the clients and the gateway share a single
 * definition of what each protocol's requests, responses, and stream frames look like. An upstream
 * adapter is all it takes to talk to a provider; a wire adapter also serves clients, so it parses
 * their requests and answers in their own response and error shapes.
 */

import type { CanonicalRequest, CanonicalResponse, CanonicalStreamEvent } from "../canonical.ts";
import {
	AnthropicSSEEncoder,
	AnthropicStreamDecoder,
	fromAnthropicRequest,
	fromAnthropicResponse,
	toAnthropicRequest,
	toAnthropicResponse,
} from "./anthropic.ts";
import { bedrockPath, fromBedrockResponse, parseBedrockStream, toBedrockRequest } from "./bedrock.ts";
import { cohereUrl, fromCohereResponse, parseCohereStream, toCohereRequest } from "./cohere.ts";
import {
	fromGeminiRequest,
	fromGeminiResponse,
	geminiError,
	GeminiSSEEncoder,
	GeminiStreamDecoder,
	geminiPath,
	toGeminiRequest,
	toGeminiResponse,
} from "./gemini.ts";
import { fromMistralResponse, mistralUrl, MistralStreamDecoder, toMistralRequest } from "./mistral.ts";
import {
	fromOpenAIChatRequest,
	fromOpenAIChatResponse,
	OpenAIChatSSEEncoder,
	OpenAIChatStreamDecoder,
	toOpenAIChatRequest,
	toOpenAIChatResponse,
} from "./openai-chat.ts";
import {
	fromOpenAIResponsesRequest,
	fromOpenAIResponsesResponse,
	OpenAIResponsesSSEEncoder,
	OpenAIResponsesStreamDecoder,
	toOpenAIResponsesRequest,
	toOpenAIResponsesResponse,
} from "./openai-responses.ts";
import { parseSSE, type SSEEvent } from "./sse.ts";
import { endpointUrl } from "./urls.ts";

export type WireProtocolId =
	| "anthropic-messages"
	| "openai-chat-completions"
	| "openai-responses"
	| "gemini-generate-content";

/** Every protocol an upstream account can speak, the client protocols included. */
export type UpstreamProtocolId =
	| WireProtocolId
	| "gemini-generate-content"
	| "bedrock-converse"
	| "cohere-chat"
	| "mistral-chat";

/**
 * The path a protocol answers at. Gemini names the model and the mode in the path, so its entry is a
 * template and its adapter builds the real one.
 */
export type WireEndpoint = "messages" | "chat/completions" | "responses" | "models/{model}:generateContent";

/** How an API key is presented. */
export type WireAuth = "x-api-key" | "bearer" | "x-goog-api-key";

export interface WireStreamDecoder {
	push(event: SSEEvent): CanonicalStreamEvent[];
	flush(): CanonicalStreamEvent[];
}

export interface WireSSEEncoder {
	encode(event: CanonicalStreamEvent): string;
}

export interface UpstreamAdapter {
	readonly id: UpstreamProtocolId;
	/** How the API key is presented. */
	readonly auth: WireAuth;
	/** Headers every request of this protocol needs, beyond content type and auth. */
	headers(request: CanonicalRequest): Record<string, string>;
	/** The URL a request goes to. Gemini and Bedrock name the model and the streaming mode in it. */
	url(baseUrl: string, request: CanonicalRequest): string;
	/** A canonical request into the body this protocol sends. */
	buildBody(request: CanonicalRequest): unknown;
	/** This protocol's response body into a canonical response. */
	parseResponse(body: unknown): CanonicalResponse;
	/** Canonical events of a streaming response, however the protocol frames it. */
	stream(body: ReadableStream<Uint8Array>): AsyncGenerator<CanonicalStreamEvent>;
}

/** What a client protocol may name outside the request body: Gemini puts the model and the mode in the URL. */
export interface WireRequestContext {
	model?: string;
	stream?: boolean;
}

export interface WireAdapter extends UpstreamAdapter {
	readonly id: WireProtocolId;
	/** Path appended to the provider's base URL. */
	readonly endpoint: WireEndpoint;
	createDecoder(): WireStreamDecoder;
	/** This protocol's request body into a canonical request. Throws `WireFormatError` when malformed. */
	parseRequest(body: unknown, context?: WireRequestContext): CanonicalRequest;
	/** A canonical response into the body this protocol answers with. */
	buildResponse(response: CanonicalResponse): unknown;
	createEncoder(): WireSSEEncoder;
	/** The body this protocol answers a failed request with. */
	errorBody(status: number, message: string): unknown;
}

function errorType(status: number): string {
	return status === 400 ? "invalid_request_error" : "api_error";
}

/** Server-Sent Events into canonical events, through a fresh decoder per response. */
function sseStream(
	create: () => WireStreamDecoder,
): (body: ReadableStream<Uint8Array>) => AsyncGenerator<CanonicalStreamEvent> {
	return async function* (body) {
		const decoder = create();
		for await (const frame of parseSSE(body)) {
			for (const event of decoder.push(frame)) yield event;
		}
		for (const event of decoder.flush()) yield event;
	};
}

interface WireAdapterSpec extends Omit<WireAdapter, "url" | "headers" | "stream"> {
	headers: Record<string, string>;
}

/** A wire adapter answers at a fixed path over SSE, so its URL, headers and stream follow from that. */
function atEndpoint(spec: WireAdapterSpec): WireAdapter {
	return {
		...spec,
		headers: () => spec.headers,
		url: (baseUrl) => endpointUrl(baseUrl, spec.endpoint),
		stream: sseStream(spec.createDecoder),
	};
}

const ADAPTERS: Record<WireProtocolId, WireAdapter> = {
	"anthropic-messages": atEndpoint({
		id: "anthropic-messages",
		endpoint: "messages",
		auth: "x-api-key",
		headers: { "anthropic-version": "2023-06-01" },
		buildBody: toAnthropicRequest,
		parseRequest: fromAnthropicRequest,
		buildResponse: toAnthropicResponse,
		parseResponse: fromAnthropicResponse,
		createDecoder: () => new AnthropicStreamDecoder(),
		createEncoder: () => new AnthropicSSEEncoder(),
		errorBody: (status, message) => ({ type: "error", error: { type: errorType(status), message } }),
	}),
	"openai-chat-completions": atEndpoint({
		id: "openai-chat-completions",
		endpoint: "chat/completions",
		auth: "bearer",
		headers: {},
		buildBody: toOpenAIChatRequest,
		parseRequest: fromOpenAIChatRequest,
		buildResponse: toOpenAIChatResponse,
		parseResponse: fromOpenAIChatResponse,
		createDecoder: () => new OpenAIChatStreamDecoder(),
		createEncoder: () => new OpenAIChatSSEEncoder(),
		errorBody: (status, message) => ({ error: { message, type: errorType(status) } }),
	}),
	"openai-responses": atEndpoint({
		id: "openai-responses",
		endpoint: "responses",
		auth: "bearer",
		headers: {},
		buildBody: toOpenAIResponsesRequest,
		parseRequest: fromOpenAIResponsesRequest,
		buildResponse: toOpenAIResponsesResponse,
		parseResponse: fromOpenAIResponsesResponse,
		createDecoder: () => new OpenAIResponsesStreamDecoder(),
		createEncoder: () => new OpenAIResponsesSSEEncoder(),
		errorBody: (status, message) => ({ error: { message, type: errorType(status) } }),
	}),
	"gemini-generate-content": {
		id: "gemini-generate-content",
		endpoint: "models/{model}:generateContent",
		auth: "x-goog-api-key",
		headers: () => ({}),
		url: (baseUrl, request) => endpointUrl(baseUrl, geminiPath(request.model, request.stream)),
		buildBody: toGeminiRequest,
		parseResponse: fromGeminiResponse,
		createDecoder: () => new GeminiStreamDecoder(),
		stream: sseStream(() => new GeminiStreamDecoder()),
		parseRequest: (body, context) =>
			fromGeminiRequest(body, { model: context?.model ?? "", stream: context?.stream ?? false }),
		buildResponse: toGeminiResponse,
		createEncoder: () => new GeminiSSEEncoder(),
		errorBody: (status, message) => geminiError(status, message),
	},
};

const UPSTREAM_ADAPTERS: Record<UpstreamProtocolId, UpstreamAdapter> = {
	...ADAPTERS,
	"bedrock-converse": {
		id: "bedrock-converse",
		auth: "bearer",
		headers: (request) => ({
			accept: request.stream ? "application/vnd.amazon.eventstream" : "application/json",
		}),
		url: (baseUrl, request) =>
			`${baseUrl.replace(/\/+$/, "")}/${bedrockPath(request.model, request.stream)}`,
		buildBody: toBedrockRequest,
		parseResponse: fromBedrockResponse,
		stream: parseBedrockStream,
	},
	"cohere-chat": {
		id: "cohere-chat",
		auth: "bearer",
		headers: (request) => ({ accept: request.stream ? "text/event-stream" : "application/json" }),
		url: (baseUrl) => cohereUrl(baseUrl),
		buildBody: toCohereRequest,
		parseResponse: fromCohereResponse,
		stream: parseCohereStream,
	},
	"mistral-chat": {
		id: "mistral-chat",
		auth: "bearer",
		headers: (request) => ({ accept: request.stream ? "text/event-stream" : "application/json" }),
		url: (baseUrl) => mistralUrl(baseUrl),
		buildBody: toMistralRequest,
		parseResponse: fromMistralResponse,
		stream: sseStream(() => new MistralStreamDecoder()),
	},
};

export const WIRE_PROTOCOLS = Object.keys(ADAPTERS) as WireProtocolId[];

export const UPSTREAM_PROTOCOLS = Object.keys(UPSTREAM_ADAPTERS) as UpstreamProtocolId[];

export function isWireProtocol(value: string): value is WireProtocolId {
	return Object.hasOwn(ADAPTERS, value);
}

export function isUpstreamProtocol(value: string): value is UpstreamProtocolId {
	return Object.hasOwn(UPSTREAM_ADAPTERS, value);
}

/** The adapter for a client protocol id. Throws for an id no adapter serves. */
export function wireAdapter(id: string): WireAdapter {
	const adapter = (ADAPTERS as Record<string, WireAdapter | undefined>)[id];
	if (adapter === undefined) throw new Error(`unknown wire protocol: ${id}`);
	return adapter;
}

/** The adapter for an upstream protocol id. Throws for an id no adapter serves. */
export function upstreamAdapter(id: string): UpstreamAdapter {
	const adapter = (UPSTREAM_ADAPTERS as Record<string, UpstreamAdapter | undefined>)[id];
	if (adapter === undefined) throw new Error(`unknown upstream protocol: ${id}`);
	return adapter;
}

/** The header that carries an API key, the way `auth` names. */
export function authHeaders(auth: WireAuth, key: string): Record<string, string> {
	if (auth === "bearer") return { authorization: `Bearer ${key}` };
	if (auth === "x-goog-api-key") return { "x-goog-api-key": key };
	return { "x-api-key": key };
}
