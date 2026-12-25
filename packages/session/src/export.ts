/**
 * A session as something that can be read outside Anvil: a Markdown transcript of one branch, or
 * the branch's entries and its event log as JSON.
 */

import type { ImageContent, Message, TextContent } from "@anvil-agent/llm";
import type { DomainEvent, ModelRef, SessionEntry, SessionMetaPayload } from "@anvil-agent/protocol";
import { readEvents } from "./events.ts";
import { eventFileFor, Session, SessionError } from "./session.ts";

export interface ExportedSession {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model: ModelRef;
	forkedFrom?: { sessionId: string; entryId: string | null };
	/** The exported branch, root first. */
	entries: readonly SessionEntry[];
	/** The branch as the model sees it: compaction summaries applied, each message with its entry. */
	transcript: readonly { entryId: string; message: Message }[];
	events: readonly DomainEvent[];
}

export interface LoadExportOptions {
	/** Branch to export: the one that ends at this entry. Default: the active leaf. */
	entryId?: string;
	/** Read the event log next to the session. Default: on. */
	events?: boolean;
}

export async function loadExport(file: string, options: LoadExportOptions = {}): Promise<ExportedSession> {
	const session = await Session.open(file);
	const entries = session.branch(options.entryId);
	const root = entries.toReversed().find((entry) => entry.kind === "meta");
	if (root === undefined) throw new SessionError(`${file} has no meta entry`);
	const meta = root.payload as SessionMetaPayload;
	return {
		id: session.id,
		file: session.file,
		...(meta.title === undefined ? {} : { title: meta.title }),
		cwd: meta.cwd,
		model: meta.model,
		...(meta.forkedFrom === undefined ? {} : { forkedFrom: meta.forkedFrom }),
		entries,
		transcript: session.transcript(options.entryId),
		events: options.events === false ? [] : await readEvents(eventFileFor(session.file)),
	};
}

/** The branch as a document: one section per message, tool calls and their results included. */
export function renderMarkdown(exported: ExportedSession): string {
	const lines: string[] = [
		`# ${exported.title ?? "Anvil session"}`,
		"",
		`- Session: \`${exported.id}\``,
		`- Model: \`${exported.model.provider}/${exported.model.model}\``,
		`- Workspace: \`${exported.cwd}\``,
		...(exported.forkedFrom === undefined
			? []
			: [`- Forked from: \`${exported.forkedFrom.sessionId}\` at \`${exported.forkedFrom.entryId ?? "leaf"}\``]),
		"",
	];
	let tokens = 0;
	let cost = 0;
	for (const { message } of exported.transcript) {
		if (message.role === "system") {
			lines.push("## System", "", contentText(message.content), "");
			continue;
		}
		if (message.role === "user") {
			lines.push("## User", "", contentText(message.content), "");
			continue;
		}
		if (message.role === "toolResult") {
			lines.push(`## Tool result: ${message.toolName}${message.isError ? " (error)" : ""}`, "");
			lines.push(...fenced(contentText(message.content)), "");
			continue;
		}
		lines.push("## Assistant", "");
		for (const part of message.content) {
			if (part.type === "text") {
				lines.push(part.text, "");
				continue;
			}
			if (part.type === "thinking") {
				lines.push(...quote(part.thinking), "");
				continue;
			}
			lines.push(`### Tool call: ${part.name}`, "", ...fenced(JSON.stringify(part.arguments, null, 2), "json"), "");
		}
		if (message.errorMessage !== undefined) lines.push(...quote(`error: ${message.errorMessage}`), "");
		tokens += message.usage.totalTokens;
		cost += message.usage.cost.total;
	}
	lines.push("---", "", `${exported.transcript.length} message(s) · ${tokens} tokens · $${cost.toFixed(4)}`, "");
	return lines.join("\n");
}

/** The branch and its event log, exactly as the session file holds them. */
export function renderJson(exported: ExportedSession): string {
	const meta: SessionMetaPayload = {
		cwd: exported.cwd,
		model: exported.model,
		...(exported.title === undefined ? {} : { title: exported.title }),
		...(exported.forkedFrom === undefined ? {} : { forkedFrom: exported.forkedFrom }),
	};
	return JSON.stringify(
		{ id: exported.id, file: exported.file, meta, entries: exported.entries, events: exported.events },
		null,
		2,
	);
}

function contentText(content: string | (TextContent | ImageContent)[]): string {
	if (typeof content === "string") return content;
	return content
		.map((part) => (part.type === "text" ? part.text : `[image ${part.mimeType}]`))
		.join("\n");
}

/** A code fence longer than the longest run of backticks inside, so content cannot close it. */
function fenced(text: string, language = "text"): string[] {
	const runs = text.match(/`+/g) ?? [];
	const ticks = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
	return [ticks + language, text, ticks];
}

function quote(text: string): string[] {
	return text.split("\n").map((line) => `> ${line}`);
}
