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
import { fromGeminiResponse, GeminiStreamDecoder, geminiPath, toGeminiRequest } from "./gemini.ts";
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
import type { SSEEvent } from "./sse.ts";

export type WireProtocolId = "anthropic-messages" | "openai-chat-completions" | "openai-responses";

/** Every protocol an upstream account can speak, the client protocols included. */
export type UpstreamProtocolId = WireProtocolId | "gemini-generate-content";

export type WireEndpoint = "messages" | "chat/completions" | "responses";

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
	readonly headers: Record<string, string>;
	/** Path appended to the provider's base URL. Gemini names the model and the streaming mode here. */
	path(request: CanonicalRequest): string;
	/** A canonical request into the body this protocol sends. */
	buildBody(request: CanonicalRequest): unknown;
	/** This protocol's response body into a canonical response. */
	parseResponse(body: unknown): CanonicalResponse;
	createDecoder(): WireStreamDecoder;
}

export interface WireAdapter extends UpstreamAdapter {
	readonly id: WireProtocolId;
	/** Path appended to the provider's base URL. */
	readonly endpoint: WireEndpoint;
	/** This protocol's request body into a canonical request. Throws `WireFormatError` when malformed. */
	parseRequest(body: unknown): CanonicalRequest;
	/** A canonical response into the body this protocol answers with. */
	buildResponse(response: CanonicalResponse): unknown;
	createEncoder(): WireSSEEncoder;
	/** The body this protocol answers a failed request with. */
	errorBody(status: number, message: string): unknown;
}

function errorType(status: number): string {
	return status === 400 ? "invalid_request_error" : "api_error";
}

/** A wire adapter answers at a fixed path, so its `path` is its endpoint. */
function atEndpoint(adapter: Omit<WireAdapter, "path">): WireAdapter {
	return { ...adapter, path: () => adapter.endpoint };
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
};

const UPSTREAM_ADAPTERS: Record<UpstreamProtocolId, UpstreamAdapter> = {
	...ADAPTERS,
	"gemini-generate-content": {
		id: "gemini-generate-content",
		auth: "x-goog-api-key",
		headers: {},
		path: (request) => geminiPath(request.model, request.stream),
		buildBody: toGeminiRequest,
		parseResponse: fromGeminiResponse,
		createDecoder: () => new GeminiStreamDecoder(),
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
