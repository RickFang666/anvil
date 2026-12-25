/**
 * Anvil's sessions as tools, so another agent can read what a session did: which sessions exist,
 * what one of them said, and where something was discussed. Every tool here only reads.
 */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { bool, int, obj, opt, str } from "@anvil-agent/schema";
import { loadExport, renderJson, renderMarkdown } from "./export.ts";
import { listSessions, resolveSessionFile, type SessionSummary } from "./listing.ts";
import { searchSessions, type SessionMatch } from "./search.ts";

const MAX_SEARCH_LIMIT = 200;

const listParameters = obj({});
const readParameters = obj({
	session: str({ description: "Session id, or the path of a session file." }),
	entry: opt(str({ description: "Read the branch that ends at this entry. Default: the active branch." })),
	format: opt(str({ description: "`markdown` (default) for a transcript, `json` for the entries and events." })),
	events: opt(bool({ description: "Include the event log in the JSON form. Default: false." })),
});
const searchParameters = obj({
	query: str({ description: "Text to look for in every session." }),
	limit: opt(int({ minimum: 1, maximum: MAX_SEARCH_LIMIT, description: "Most matches to return. Default: 50." })),
});

export interface SessionReadDetails {
	id: string;
	entries: number;
	format: string;
}

/** A tool that only reads, so a read-only policy lets every call through. */
type ReadOnlyTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: "read" };

/** The read-only session tools of one session directory. */
export function createSessionTools(dir: string): AgentTool<any>[] {
	return [listTool(dir), readTool(dir), searchTool(dir)];
}

function listTool(dir: string): ReadOnlyTool<typeof listParameters, { sessions: SessionSummary[] }> {
	return {
		name: "session_list",
		label: "List sessions",
		effect: "read",
		description:
			"List the Anvil sessions of this workspace, newest first: id, when it last changed, how many messages it holds, " +
			"the model it ran on and its title.",
		parameters: listParameters,
		async execute() {
			const sessions = await listSessions(dir);
			if (sessions.length === 0) return text(`No sessions in ${dir}.`, { sessions });
			const lines = sessions.map(
				(session) =>
					`${session.id}  ${new Date(session.updatedAt).toISOString()}  ${session.messages} msg(s)  ${session.model.provider}/${session.model.model}  ${session.title ?? "(untitled)"}`,
			);
			return text(`${sessions.length} session(s) in ${dir}:\n${lines.join("\n")}`, { sessions });
		},
	};
}

function readTool(dir: string): ReadOnlyTool<typeof readParameters, SessionReadDetails> {
	return {
		name: "session_read",
		label: "Read a session",
		effect: "read",
		description:
			"Read one Anvil session: a Markdown transcript with every message, tool call and result, or, with `format: \"json\"`, " +
			"its entries and, with `events: true`, its event log.",
		parameters: readParameters,
		async execute(_toolCallId, params) {
			const format = params.format ?? "markdown";
			const details: SessionReadDetails = { id: params.session, entries: 0, format };
			if (format !== "markdown" && format !== "json") {
				return failed(`Unknown format ${format}; use markdown or json.`, details);
			}
			try {
				const file = await resolveSessionFile(dir, params.session);
				const exported = await loadExport(file, {
					...(params.entry === undefined ? {} : { entryId: params.entry }),
					events: params.events === true,
				});
				details.id = exported.id;
				details.entries = exported.entries.length;
				return text(format === "json" ? renderJson(exported) : renderMarkdown(exported), details);
			} catch (error) {
				return failed(`Could not read session ${params.session}: ${messageOf(error)}`, details);
			}
		},
	};
}

function searchTool(dir: string): ReadOnlyTool<typeof searchParameters, { matches: SessionMatch[] }> {
	return {
		name: "session_search",
		label: "Search sessions",
		effect: "read",
		description:
			"Search every Anvil session for text: messages, thinking, tool calls, tool results, compaction summaries and titles. " +
			"Returns one line per matching entry: the session, when it was written, what the entry is and a snippet.",
		parameters: searchParameters,
		async execute(_toolCallId, params) {
			const matches = await searchSessions(dir, params.query, params.limit === undefined ? {} : { limit: params.limit });
			if (matches.length === 0) return text(`No session in ${dir} mentions ${JSON.stringify(params.query)}.`, { matches });
			const lines = matches.map(
				(match) => `${match.sessionId}  ${new Date(match.timestamp).toISOString()}  ${match.role}  ${match.snippet}`,
			);
			return text(`${matches.length} match(es) in ${dir}:\n${lines.join("\n")}`, { matches });
		},
	};
}

function text<T>(body: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text: body }], details };
}

function failed<T>(body: string, details: T): AgentToolResult<T> {
	return { content: [{ type: "text", text: body }], details, isError: true };
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
