import type { CanonicalProviderOptions } from "@anvil/llm";
import type { UpstreamProtocol, WireAuth } from "@anvil/protocol";

export interface GatewayAccount {
	id: string;
	provider: string;
	protocol: UpstreamProtocol;
	baseUrl: string;
	apiKey: string;
	/** Model ids this account serves, as clients name them. */
	models: string[];
	/** How the key is presented, when it differs from the protocol's own way. */
	auth?: WireAuth;
	/** Headers every request to this account needs. */
	headers?: Record<string, string>;
	/**
	 * Settings of this account's own protocol, for a client protocol that cannot carry them. A
	 * setting the request itself carries wins over the account's.
	 */
	options?: CanonicalProviderOptions;
}

/**
 * The accounts a gateway serves when it is started with only an upstream URL: two accounts on the
 * Anthropic protocol (so failover has somewhere to go), one on the OpenAI Chat protocol and one on
 * the OpenAI Responses protocol.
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
		{
			id: "acct-d",
			provider: "mock-responses",
			protocol: "openai-responses",
			baseUrl,
			apiKey: "key-d",
			models: ["mock-responses"],
		},
	];
}
