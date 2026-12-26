import type { CanonicalProviderOptions } from "@anvil-agent/llm";
import type { UpstreamProtocol, WireAuth } from "@anvil-agent/protocol";

/** A command that prints a fresh key for an account on its standard output. */
export interface TokenCommand {
	command: string;
	args: string[];
}

/** Where a provider signs an account in by itself: the OAuth 2.0 device authorization grant (RFC 8628). */
export interface AccountLogin {
	/** Where the provider hands out a device code and the code a person types. */
	deviceUrl: string;
	/** Where the gateway trades that code for a token, and a refresh token for a new one. */
	tokenUrl: string;
	clientId: string;
	/** What the provider should grant, when it asks. */
	scope?: string;
}

/** What an account may spend in one window of time: the tokens and requests a plan allows. */
export interface AccountQuota {
	/** How long one window lasts, in milliseconds. */
	windowMs: number;
	maxTokens?: number;
	maxRequests?: number;
}

export interface GatewayAccount {
	id: string;
	provider: string;
	protocol: UpstreamProtocol;
	baseUrl: string;
	apiKey: string;
	/** Model ids this account serves upstream. */
	models: string[];
	/** Names a client may ask for instead, each mapped to a model this account serves. */
	aliases?: Record<string, string>;
	/** How the key is presented, when it differs from the protocol's own way. */
	auth?: WireAuth;
	/** Headers every request to this account needs. */
	headers?: Record<string, string>;
	/**
	 * Settings of this account's own protocol, for a client protocol that cannot carry them. A
	 * setting the request itself carries wins over the account's.
	 */
	options?: CanonicalProviderOptions;
	/** How much of the traffic a pool spreads this account's way, against the others serving the same model. Default: 1. */
	weight?: number;
	/** How many requests this account may carry at once before a pool looks elsewhere. Default: no limit. */
	maxConcurrent?: number;
	/**
	 * A command that prints a fresh key for this account. The gateway runs it when the account starts
	 * without a key, when an upstream refuses the key it has, and when `POST /pool/refresh` asks.
	 */
	tokenCommand?: TokenCommand;
	/**
	 * Where this account signs in, so that `anvil login <account>` walks the provider's own flow and
	 * the gateway keeps the token it issued, refreshing it with the refresh token it carries.
	 */
	login?: AccountLogin;
	/**
	 * What this account may spend in one window of time. A pool tries an account that has spent it
	 * last, so the traffic moves to the accounts that still have room.
	 */
	quota?: AccountQuota;
}

/** One step of a routing group's failover chain: an account and the model it sends upstream. */
export interface GatewayGroupTarget {
	account: string;
	model: string;
}

/**
 * Routing groups by name: each is an ordered failover chain of targets. A client that asks for
 * `group/<name>` tries the targets in order and records usage under the account and upstream model
 * that answered, so a group may span accounts, providers and models.
 */
export type GatewayGroups = Record<string, GatewayGroupTarget[]>;

/**
 * The model this account sends upstream for the name a client asked for, or undefined when it
 * serves that name neither itself nor under an alias.
 */
export function upstreamModel(account: GatewayAccount, model: string): string | undefined {
	if (account.models.includes(model)) return model;
	return account.aliases?.[model];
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
