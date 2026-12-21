import type { WireProtocol } from "@anvil/protocol";

export interface GatewayAccount {
	id: string;
	provider: string;
	protocol: WireProtocol;
	baseUrl: string;
	apiKey: string;
	/** Model ids this account serves, as clients name them. */
	models: string[];
}

/**
 * The accounts a gateway serves when it is started with only an upstream URL: two accounts on the
 * Anthropic protocol (so failover has somewhere to go) and one on the OpenAI protocol.
 */
export function defaultAccounts(upstream: string): GatewayAccount[] {
	const baseUrl = upstream.replace(/\/+$/, "");
	return [
		{
			id: "acct-a",
			provider: "mock-anthropic",
			protocol: "anthropic-messages",
			baseUrl,
			apiKey: "key-a",
			models: ["mock-anthropic"],
		},
		{
			id: "acct-b",
			provider: "mock-anthropic",
			protocol: "anthropic-messages",
			baseUrl,
			apiKey: "key-b",
			models: ["mock-anthropic"],
		},
		{
			id: "acct-c",
			provider: "mock-openai",
			protocol: "openai-chat-completions",
			baseUrl,
			apiKey: "key-c",
			models: ["mock-openai"],
		},
	];
}
