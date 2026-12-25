/**
 * Finding a session by what was said in it: every entry a session file holds is searched, branches
 * included, and each hit comes back with the entry it is in and a one-line snippet around it.
 */

import type { ImageContent, Message, TextContent } from "@anvil-agent/llm";
import type { SessionEntry, SessionMetaPayload, SummaryPayload } from "@anvil-agent/protocol";
import { listSessions } from "./listing.ts";
import { Session } from "./session.ts";

export interface SessionMatch {
	sessionId: string;
	file: string;
	title?: string;
	entryId: string;
	/** What the entry is: `user`, `assistant`, `system`, `tool result: <name>`, `summary` or `title`. */
	role: string;
	timestamp: number;
	/** The line the match is on, cut to a readable length. */
	snippet: string;
}

export interface SearchSessionsOptions {
	/** Most matches to return. Default: 50. */
	limit?: number;
}

const DEFAULT_LIMIT = 50;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 80;

/** One session file. At most one match per entry: the first hit is the one that matters. */
export async function searchSession(
	file: string,
	query: string,
	options: SearchSessionsOptions = {},
): Promise<SessionMatch[]> {
	const needle = query.trim().toLowerCase();
	if (needle.length === 0) return [];
	const limit = options.limit ?? DEFAULT_LIMIT;
	if (limit <= 0) return [];

	const session = await Session.open(file);
	const title = session.meta().title;
	const matches: SessionMatch[] = [];
	for (const entry of session.entries) {
		const found = searchable(entry);
		if (found === undefined) continue;
		const at = found.text.toLowerCase().indexOf(needle);
		if (at === -1) continue;
		matches.push({
			sessionId: session.id,
			file: session.file,
			...(title === undefined ? {} : { title }),
			entryId: entry.id,
			role: found.role,
			timestamp: entry.timestamp,
			snippet: snippetOf(found.text, at),
		});
		if (matches.length >= limit) break;
	}
	return matches;
}

/** Every session in a directory, newest first. A file that does not parse is skipped. */
export async function searchSessions(
	dir: string,
	query: string,
	options: SearchSessionsOptions = {},
): Promise<SessionMatch[]> {
	const limit = options.limit ?? DEFAULT_LIMIT;
	const matches: SessionMatch[] = [];
	for (const summary of await listSessions(dir)) {
		if (matches.length >= limit) break;
		matches.push(...(await searchSession(summary.file, query, { limit: limit - matches.length })));
	}
	return matches;
}

function searchable(entry: SessionEntry): { role: string; text: string } | undefined {
	if (entry.kind === "meta") {
		const { title } = entry.payload as SessionMetaPayload;
		return title === undefined ? undefined : { role: "title", text: title };
	}
	if (entry.kind === "summary") {
		return { role: "summary", text: (entry.payload as SummaryPayload).summary };
	}
	const message = entry.payload as Message;
	switch (message.role) {
		case "user":
			return { role: "user", text: contentText(message.content) };
		case "system":
			return { role: "system", text: contentText(message.content) };
		case "toolResult":
			return { role: `tool result: ${message.toolName}`, text: contentText(message.content) };
		case "assistant":
			return {
				role: "assistant",
				text: message.content
					.map((part) =>
						part.type === "text"
							? part.text
							: part.type === "thinking"
								? part.thinking
								: `${part.name} ${JSON.stringify(part.arguments)}`,
					)
					.join("\n"),
			};
	}
}

function contentText(content: string | (TextContent | ImageContent)[]): string {
	if (typeof content === "string") return content;
	return content.map((part) => (part.type === "text" ? part.text : `[image ${part.mimeType}]`)).join("\n");
}

/** The line the match starts on, with a little of what comes before and after it. */
function snippetOf(text: string, at: number): string {
	const lineStart = text.lastIndexOf("\n", at) + 1;
	const lineEnd = text.indexOf("\n", at);
	const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
	const offset = at - lineStart;
	const from = Math.max(0, offset - SNIPPET_BEFORE);
	const to = Math.min(line.length, offset + SNIPPET_AFTER);
	const cut = line.slice(from, to).replaceAll(/\s+/g, " ").trim();
	return `${from > 0 ? "…" : ""}${cut}${to < line.length ? "…" : ""}`;
}
