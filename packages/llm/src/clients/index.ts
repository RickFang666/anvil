import { createAnthropicStreamFn, type AnthropicClientOptions } from "./anthropic.ts";
import { createOpenAIChatStreamFn, type OpenAIChatClientOptions } from "./openai-chat.ts";
import type { WireStreamFn } from "./shared.ts";

export * from "./anthropic.ts";
export * from "./openai-chat.ts";
export * from "./shared.ts";

/** The upstream wire protocols Anvil speaks. */
export type ClientProtocol = "anthropic-messages" | "openai-chat-completions";

export type StreamFnOptions = AnthropicClientOptions & OpenAIChatClientOptions;

/** A stream function for an upstream protocol. */
export function createStreamFn(protocol: ClientProtocol, options: StreamFnOptions = {}): WireStreamFn {
	return protocol === "anthropic-messages"
		? createAnthropicStreamFn(options)
		: createOpenAIChatStreamFn(options);
}
