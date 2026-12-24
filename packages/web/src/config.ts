/**
 * The `web` setting of a configuration file: which search backend a run may ask, and how far a
 * fetch may reach. A key belongs in the user's own file, not in a project file that is committed.
 */

export interface WebConfig {
	/** Key for Brave's web search. Default: `BRAVE_API_KEY` from the environment. */
	apiKey?: string;
	/** An endpoint that answers with a list of results, such as a SearXNG instance. */
	endpoint?: string;
	/** Let a fetch reach a loopback, link-local or private host. Default: off. */
	allowPrivate?: boolean;
	/** Bytes one page may return; the rest is cut. */
	maxBytes?: number;
	/** Milliseconds one page or one search may take. */
	timeoutMs?: number;
}

const WEB_FIELDS = ["apiKey", "endpoint", "allowPrivate", "maxBytes", "timeoutMs"];

/** The `web` setting of a configuration file, validated. The caller names the file in its errors. */
export function parseWebConfig(value: unknown): WebConfig {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("an object");
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!WEB_FIELDS.includes(key)) {
			throw new Error(`an object without "${key}" (known settings: ${WEB_FIELDS.join(", ")})`);
		}
	}
	const config: WebConfig = {};
	if (record.apiKey !== undefined) {
		if (typeof record.apiKey !== "string" || record.apiKey.trim() === "") {
			throw new Error('an object whose "apiKey" is a non-empty string');
		}
		config.apiKey = record.apiKey.trim();
	}
	if (record.endpoint !== undefined) {
		if (typeof record.endpoint !== "string" || !isHttp(record.endpoint)) {
			throw new Error('an object whose "endpoint" is an absolute http or https URL');
		}
		config.endpoint = record.endpoint;
	}
	if (record.allowPrivate !== undefined) {
		if (typeof record.allowPrivate !== "boolean") throw new Error('an object whose "allowPrivate" is true or false');
		config.allowPrivate = record.allowPrivate;
	}
	if (record.maxBytes !== undefined) {
		if (!isPositiveInteger(record.maxBytes)) throw new Error('an object whose "maxBytes" is a whole number of at least 1');
		config.maxBytes = record.maxBytes;
	}
	if (record.timeoutMs !== undefined) {
		if (!isPositiveInteger(record.timeoutMs)) throw new Error('an object whose "timeoutMs" is a whole number of at least 1');
		config.timeoutMs = record.timeoutMs;
	}
	return config;
}

function isHttp(value: string): boolean {
	try {
		const protocol = new URL(value).protocol;
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1;
}
