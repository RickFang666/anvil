/**
 * The wire adapters: one entry per protocol, so the clients and the gateway share a single
 * definition of what each protocol's requests, responses, and stream frames look like.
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

export type WireEndpoint = "messages" | "chat/completions" | "responses";

export interface WireStreamDecoder {
	push(event: SSEEvent): CanonicalStreamEvent[];
	flush(): CanonicalStreamEvent[];
}

export interface WireSSEEncoder {
	encode(event: CanonicalStreamEvent): string;
}

export interface WireAdapter {
	readonly id: WireProtocolId;
	/** Path appended to the provider's base URL. */
	readonly endpoint: WireEndpoint;
	/** How the API key is presented. */
	readonly auth: "x-api-key" | "bearer";
	/** Headers every request of this protocol needs, beyond content type and auth. */
	readonly headers: Record<string, string>;
	/** A canonical request into the body this protocol sends. */
	buildBody(request: CanonicalRequest): unknown;
	/** This protocol's request body into a canonical request. Throws `WireFormatError` when malformed. */
	parseRequest(body: unknown): CanonicalRequest;
	/** A canonical response into the body this protocol answers with. */
	buildResponse(response: CanonicalResponse): unknown;
	/** This protocol's response body into a canonical response. */
	parseResponse(body: unknown): CanonicalResponse;
	createDecoder(): WireStreamDecoder;
	createEncoder(): WireSSEEncoder;
	/** The body this protocol answers a failed request with. */
	errorBody(status: number, message: string): unknown;
}

function errorType(status: number): string {
	return status === 400 ? "invalid_request_error" : "api_error";
}

const ADAPTERS: Record<WireProtocolId, WireAdapter> = {
	"anthropic-messages": {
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
	},
	"openai-chat-completions": {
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
	},
	"openai-responses": {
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
	},
};

export const WIRE_PROTOCOLS = Object.keys(ADAPTERS) as WireProtocolId[];

export function isWireProtocol(value: string): value is WireProtocolId {
	return Object.hasOwn(ADAPTERS, value);
}

/** The adapter for a protocol id. Throws for an id no adapter serves. */
export function wireAdapter(id: string): WireAdapter {
	const adapter = (ADAPTERS as Record<string, WireAdapter | undefined>)[id];
	if (adapter === undefined) throw new Error(`unknown wire protocol: ${id}`);
	return adapter;
}
