/**
 * The web as tools: `web_fetch` reads one page, `web_search` asks a search endpoint. Both only
 * read, so a run in read-only mode may still research, and the host rules of `fetch.ts` decide
 * what a fetch may reach.
 */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { bool, int, obj, opt, str } from "@anvil-agent/schema";
import { fetchPage, type FetchOptions } from "./fetch.ts";
import { searchWeb, type SearchOptions, type SearchResult } from "./search.ts";

/** Everything a fetch and a search may be told; the two option sets do not disagree. */
export interface WebToolOptions extends FetchOptions, Omit<SearchOptions, keyof FetchOptions> {}

export interface WebFetchDetails {
	url: string;
	status: number;
	contentType: string;
	bytes: number;
	/** The page was cut at the byte cap before it ended. */
	truncated: boolean;
	/** Characters of text the result carries. */
	chars: number;
}

export interface WebSearchDetails {
	query: string;
	source: string;
	results: SearchResult[];
}

const DEFAULT_MAX_CHARS = 20_000;
const MAX_SEARCH_LIMIT = 20;

const fetchParameters = obj({
	url: str({ description: "Absolute http or https URL of the page to read." }),
	maxChars: opt(int({ minimum: 1, description: `Most characters to return. Default: ${DEFAULT_MAX_CHARS}.` })),
	raw: opt(bool({ description: "Return the body as it arrived, instead of reducing HTML to what a reader sees." })),
});

const searchParameters = obj({
	query: str({ description: "What to look for." }),
	limit: opt(int({ minimum: 1, maximum: MAX_SEARCH_LIMIT, description: "Most results to return. Default: 5." })),
});

/** A tool that only reads, so a read-only policy lets every call through. */
type ReadOnlyTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: "read" };

/** The web tools of one run. */
export function createWebTools(options: WebToolOptions = {}): AgentTool<any>[] {
	return [fetchTool(options), searchTool(options)];
}

function fetchTool(options: WebToolOptions): ReadOnlyTool<typeof fetchParameters, WebFetchDetails> {
	return {
		name: "web_fetch",
		label: "Fetch a page",
		effect: "read",
		description:
			"Read one page from the web and return its text: what a reader would see on an HTML page, or the JSON it serves. " +
			"Reaches public http and https hosts only, refuses anything that is not text, follows redirects, and cuts a page that is too large.",
		parameters: fetchParameters,
		async execute(_toolCallId, params, signal) {
			try {
				const page = await fetchPage(params.url, {
					...options,
					...(params.raw === true ? { raw: true } : {}),
					...signalOf(options.signal, signal),
				});
				const maxChars = params.maxChars ?? DEFAULT_MAX_CHARS;
				const cut = page.text.length > maxChars;
				const body = cut ? page.text.slice(0, maxChars) : page.text;
				const notes = [`${page.url} (${page.status}${page.contentType === "" ? "" : `, ${page.contentType}`})`];
				if (page.truncated) notes.push("the page was cut at the byte cap before it ended");
				if (cut) notes.push(`showing the first ${maxChars} of ${page.text.length} characters`);
				const details: WebFetchDetails = {
					url: page.url,
					status: page.status,
					contentType: page.contentType,
					bytes: page.bytes,
					truncated: page.truncated,
					chars: body.length,
				};
				const head = notes.join(" — ");
				if (body === "") return ok(`${head}\n\n(the page carries no text)`, details);
				return ok(`${head}\n\n${body}`, details);
			} catch (error) {
				return failed(messageOf(error), {
					url: params.url,
					status: 0,
					contentType: "",
					bytes: 0,
					truncated: false,
					chars: 0,
				});
			}
		},
	};
}

function searchTool(options: WebToolOptions): ReadOnlyTool<typeof searchParameters, WebSearchDetails> {
	return {
		name: "web_search",
		label: "Search the web",
		effect: "read",
		description:
			"Search the web and return titles, URLs and snippets; read a result with web_fetch. " +
			"Needs a backend: BRAVE_API_KEY in the environment, or an endpoint the project names in .anvil/config.json.",
		parameters: searchParameters,
		async execute(_toolCallId, params, signal) {
			try {
				const found = await searchWeb(params.query, {
					...options,
					...(params.limit === undefined ? {} : { limit: params.limit }),
					...signalOf(options.signal, signal),
				});
				const details: WebSearchDetails = { query: found.query, source: found.source, results: found.results };
				if (found.results.length === 0) return ok(`No results for ${JSON.stringify(found.query)} from ${found.source}.`, details);
				const lines = found.results.map((result, index) => {
					const snippet = result.snippet === "" ? "" : `\n   ${result.snippet}`;
					return `${index + 1}. ${result.title}\n   ${result.url}${snippet}`;
				});
				return ok(`${found.results.length} result(s) for ${JSON.stringify(found.query)} from ${found.source}:\n${lines.join("\n")}`, details);
			} catch (error) {
				return failed(messageOf(error), { query: params.query, source: "", results: [] });
			}
		},
	};
}

/** The caller's signal, the tool call's own, or both: a search stops when either does. */
function signalOf(outer: AbortSignal | undefined, inner: AbortSignal | undefined): { signal?: AbortSignal } {
	if (outer === undefined) return inner === undefined ? {} : { signal: inner };
	if (inner === undefined) return { signal: outer };
	return { signal: AbortSignal.any([outer, inner]) };
}

function ok<T>(body: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text: body }], details };
}

function failed<T>(body: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text: body }], details, isError: true };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
