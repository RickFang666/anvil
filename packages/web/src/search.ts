/**
 * A search behind an endpoint the project names. Anvil ships no search backend of its own: with a
 * key it asks Brave, and otherwise it asks whatever endpoint the configuration names (a SearXNG
 * instance, for one). A search with neither fails by saying what to set, instead of answering
 * nothing.
 *
 * Unlike a fetch, the endpoint is named by the project and not by the model, so it may live on a
 * private host: a local SearXNG is a normal thing to run.
 */

import { WebError } from "./fetch.ts";

export interface SearchOptions {
	/** The fetch to use. Default: the global one. */
	fetch?: typeof globalThis.fetch;
	/** Key for Brave's web search. Default: `BRAVE_API_KEY` from the environment. */
	apiKey?: string;
	/** An endpoint that answers with a list of results. Wins over Brave. */
	endpoint?: string;
	/** Most results to return. Default: 5, at most 20. */
	limit?: number;
	/** Milliseconds one search may take. Default: 20000. */
	timeoutMs?: number;
	/** Cancels the search from outside. */
	signal?: AbortSignal;
}

export interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

export interface SearchResponse {
	query: string;
	/** Where the results came from: `brave`, or the host of the endpoint the project named. */
	source: string;
	results: SearchResult[];
}

const BRAVE_ENDPOINT = "https://api.search.brave.com/res/v1/web/search";
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const DEFAULT_TIMEOUT_MS = 20_000;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isHttp(url: string): boolean {
	try {
		const protocol = new URL(url).protocol;
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
}

function firstText(...values: unknown[]): string {
	for (const value of values) {
		if (typeof value === "string" && value.trim() !== "") return value.trim();
	}
	return "";
}

/** Both shapes a search endpoint answers with: Brave's `web.results` and a plain `results` list. */
function readResults(payload: unknown): SearchResult[] {
	const root = asRecord(payload);
	if (root === undefined) return [];
	const list = Array.isArray(root.results) ? root.results : asRecord(root.web)?.results;
	if (!Array.isArray(list)) return [];
	const results: SearchResult[] = [];
	for (const entry of list) {
		const record = asRecord(entry);
		if (record === undefined || typeof record.url !== "string" || !isHttp(record.url)) continue;
		results.push({
			title: firstText(record.title) || record.url,
			url: record.url,
			snippet: firstText(record.description, record.content, record.snippet),
		});
	}
	return results;
}

function endpointUrl(endpoint: string): URL {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		throw new WebError(`${endpoint} is not a URL`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new WebError(`${url.protocol}// is not a search endpoint: only http and https`);
	}
	return url;
}

/** One search, from whichever backend the options and the environment name. */
export async function searchWeb(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
	const text = query.trim();
	if (text === "") throw new WebError("a search needs a query");
	const fetchFn = options.fetch ?? globalThis.fetch;
	const limit = Math.min(Math.max(options.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
	const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
	const own = options.endpoint?.trim();
	const apiKey = (options.apiKey ?? process.env.BRAVE_API_KEY ?? "").trim();
	if ((own === undefined || own === "") && apiKey === "") {
		throw new WebError(
			"no search backend: set BRAVE_API_KEY in the environment, or name an endpoint in .anvil/config.json " +
				'("web": { "endpoint": "https://searx.example.com/search" })',
		);
	}
	const brave = own === undefined || own === "";
	const url = brave ? new URL(BRAVE_ENDPOINT) : endpointUrl(own);
	url.searchParams.set("q", text);
	if (brave) url.searchParams.set("count", String(limit));
	else url.searchParams.set("format", "json");
	const response = await fetchFn(url, {
		signal,
		headers: {
			accept: "application/json",
			...(brave ? { "x-subscription-token": apiKey } : {}),
		},
	});
	if (!response.ok) {
		throw new WebError(`${url.host} answered ${response.status} to a search${brave ? " (is the key right?)" : ""}`);
	}
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new WebError(`${url.host} did not answer a search with JSON`);
	}
	return { query: text, source: brave ? "brave" : url.host, results: readResults(payload).slice(0, limit) };
}
