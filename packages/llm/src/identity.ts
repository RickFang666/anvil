/**
 * How requests identify Anvil to providers: the `User-Agent` and provider attribution headers.
 */

export type UserAgentMode = "short" | "detailed" | { custom: string };

export interface ClientAttribution {
	/** App name sent to providers that accept one. */
	name: string;
	/** App URL. Sent only when set, so a project without a public URL sends no referer. */
	url?: string;
	/** App categories, e.g. `["cli-agent"]`. */
	categories?: string[];
}

export const ANVIL_ATTRIBUTION: ClientAttribution = { name: "anvil", categories: ["cli-agent"] };

export const ANVIL_VERSION = "0.1.0";

/** Every field is optional; absent fields use Anvil's defaults. Plain JSON, so it can be persisted. */
export interface ClientIdentity {
	/** Default: `"detailed"`. */
	userAgent?: UserAgentMode;
	/** Absent or `null`: no attribution. `null` also turns off attribution set by a merged identity. */
	attribution?: ClientAttribution | null;
	/** Version in the detailed `User-Agent`. */
	version?: string;
	/** Trailing product token of the `User-Agent`: one token without spaces, optionally with a version. */
	client?: string;
}

/** The provider and endpoint a request goes to. */
export interface ClientIdentityTarget {
	readonly provider: string;
	readonly baseUrl: string;
}

const DEFAULT_CLIENT = "anvil-llm";

/** Merge identities field by field; later sources win and undefined fields are skipped. */
export function mergeClientIdentity(...sources: (ClientIdentity | undefined)[]): ClientIdentity | undefined {
	let merged: ClientIdentity | undefined;
	for (const source of sources) {
		if (!source) continue;
		merged = { ...merged };
		if (source.userAgent !== undefined) merged.userAgent = source.userAgent;
		if (source.attribution !== undefined) merged.attribution = source.attribution;
		if (source.version !== undefined) merged.version = source.version;
		if (source.client !== undefined) merged.client = source.client;
	}
	return merged;
}

function runtimeDescription(): string | undefined {
	if (typeof process === "undefined") return undefined;
	const versions = process.versions;
	if (versions?.bun) return `bun/${versions.bun}`;
	if (versions?.node) return `node/${process.version}`;
	return undefined;
}

/** The `User-Agent` value of an identity. */
export function formatUserAgent(identity?: ClientIdentity): string {
	const mode = identity?.userAgent ?? "detailed";
	if (typeof mode === "object") return mode.custom;
	const client = identity?.client ?? DEFAULT_CLIENT;
	const suffix = client === "" ? "" : ` ${client}`;
	if (mode === "short") return `anvil${suffix}`;
	const product = `anvil/${identity?.version ?? ANVIL_VERSION}`;
	const runtime = runtimeDescription();
	const base = runtime ? `${product} (${process.platform}; ${runtime}; ${process.arch})` : `${product} (browser)`;
	return `${base}${suffix}`;
}

function isOpenRouter(target: ClientIdentityTarget): boolean {
	return target.provider === "openrouter" || target.baseUrl.includes("openrouter.ai");
}

/** Provider attribution headers of an identity for a request target. Empty when attribution is off. */
export function getAttributionHeaders(
	target: ClientIdentityTarget,
	identity?: ClientIdentity,
): Record<string, string> {
	const attribution = identity?.attribution;
	if (!attribution) return {};
	const { name, url, categories } = attribution;
	if (!isOpenRouter(target)) return {};
	return {
		...(url === undefined ? {} : { "HTTP-Referer": url }),
		"X-OpenRouter-Title": name,
		...(categories === undefined || categories.length === 0
			? {}
			: { "X-OpenRouter-Categories": categories.join(",") }),
	};
}

/**
 * Default headers an identity adds to a request. Clients apply them below model and request
 * headers, so configured headers override them and `null` request headers remove them.
 */
export function getIdentityHeaders(
	target: ClientIdentityTarget,
	identity?: ClientIdentity,
): Record<string, string> {
	return { "User-Agent": formatUserAgent(identity), ...getAttributionHeaders(target, identity) };
}
