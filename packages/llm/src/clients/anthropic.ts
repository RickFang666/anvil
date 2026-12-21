import { AnthropicStreamDecoder, toAnthropicRequest } from "../wire/anthropic.ts";
import { createWireStreamFn, type WireProtocol, type WireStreamFn } from "./shared.ts";

export interface AnthropicClientOptions {
	/** How the API key is presented. Default: `x-api-key`; Anthropic-compatible gateways often want a bearer token. */
	auth?: "x-api-key" | "bearer";
	/** Headers merged into every request. */
	headers?: Record<string, string>;
}

/** A stream function for the Anthropic Messages API. */
export function createAnthropicStreamFn(options: AnthropicClientOptions = {}): WireStreamFn {
	const protocol: WireProtocol = {
		endpoint: "messages",
		auth: options.auth ?? "x-api-key",
		headers: { "anthropic-version": "2023-06-01", ...options.headers },
		buildBody: toAnthropicRequest,
		createDecoder: () => new AnthropicStreamDecoder(),
	};
	return createWireStreamFn(protocol);
}
