/**
 * Named providers: the base URL, wire protocol, and key environment variable of the services a run
 * can talk to directly, without a gateway in between.
 */

import type { UpstreamProtocolId, WireAuth } from "./wire/registry.ts";

export interface ProviderPreset {
	id: string;
	/** The wire protocol the provider's API speaks. */
	protocol: UpstreamProtocolId;
	/** Base URL of the API, version path included when the provider has one. */
	baseUrl: string;
	/** Environment variable that holds the API key. */
	apiKeyEnv: string;
	/** How the key is presented, when it differs from the protocol's own way. */
	auth?: WireAuth;
	/** Headers every request to this provider needs. */
	headers?: Record<string, string>;
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
	anthropic: {
		id: "anthropic",
		protocol: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		apiKeyEnv: "ANTHROPIC_API_KEY",
	},
	openai: {
		id: "openai",
		protocol: "openai-responses",
		baseUrl: "https://api.openai.com/v1",
		apiKeyEnv: "OPENAI_API_KEY",
	},
	"openai-chat": {
		id: "openai-chat",
		protocol: "openai-chat-completions",
		baseUrl: "https://api.openai.com/v1",
		apiKeyEnv: "OPENAI_API_KEY",
	},
	openrouter: {
		id: "openrouter",
		protocol: "openai-chat-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		apiKeyEnv: "OPENROUTER_API_KEY",
	},
	deepseek: {
		id: "deepseek",
		protocol: "openai-chat-completions",
		baseUrl: "https://api.deepseek.com/v1",
		apiKeyEnv: "DEEPSEEK_API_KEY",
	},
	moonshot: {
		id: "moonshot",
		protocol: "openai-chat-completions",
		baseUrl: "https://api.moonshot.cn/v1",
		apiKeyEnv: "MOONSHOT_API_KEY",
	},
	zhipu: {
		id: "zhipu",
		protocol: "openai-chat-completions",
		baseUrl: "https://open.bigmodel.cn/api/paas/v4",
		apiKeyEnv: "ZHIPU_API_KEY",
	},
	"volcengine-ark": {
		id: "volcengine-ark",
		protocol: "openai-responses",
		baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
		apiKeyEnv: "ARK_API_KEY",
	},
	"volcengine-ark-anthropic": {
		id: "volcengine-ark-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "https://ark.cn-beijing.volces.com/api/compatible",
		apiKeyEnv: "ARK_API_KEY",
		auth: "bearer",
	},
	gemini: {
		id: "gemini",
		protocol: "gemini-generate-content",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		apiKeyEnv: "GEMINI_API_KEY",
	},
	bedrock: {
		id: "bedrock",
		protocol: "bedrock-converse",
		// Bedrock is regional: point the base URL at the region the models are enabled in.
		baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
		apiKeyEnv: "AWS_BEARER_TOKEN_BEDROCK",
	},
	cohere: {
		id: "cohere",
		protocol: "cohere-chat",
		baseUrl: "https://api.cohere.com",
		apiKeyEnv: "COHERE_API_KEY",
	},
	mistral: {
		id: "mistral",
		protocol: "openai-chat-completions",
		// Mistral's OpenAI-compatible endpoint; the native one at /v1 speaks its own dialect.
		baseUrl: "https://api.mistral.ai/openai/v1",
		apiKeyEnv: "MISTRAL_API_KEY",
	},
};

/** The preset for a provider id, or undefined when no preset carries that name. */
export function providerPreset(id: string): ProviderPreset | undefined {
	return PROVIDER_PRESETS[id];
}
