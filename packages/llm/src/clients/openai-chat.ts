import { OpenAIChatStreamDecoder, toOpenAIChatRequest } from "../wire/openai-chat.ts";
import { createWireStreamFn, type WireProtocol, type WireStreamFn } from "./shared.ts";

export interface OpenAIChatClientOptions {
	/** Headers merged into every request. */
	headers?: Record<string, string>;
}

/** A stream function for the OpenAI Chat Completions API. */
export function createOpenAIChatStreamFn(options: OpenAIChatClientOptions = {}): WireStreamFn {
	const protocol: WireProtocol = {
		endpoint: "chat/completions",
		auth: "bearer",
		headers: { ...options.headers },
		buildBody: toOpenAIChatRequest,
		createDecoder: () => new OpenAIChatStreamDecoder(),
	};
	return createWireStreamFn(protocol);
}
