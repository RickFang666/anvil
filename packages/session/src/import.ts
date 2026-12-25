/**
 * The other half of an export: a JSON dump becomes a session file again, entries and event log
 * included, so a session can move to another machine, workspace or session directory.
 */

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DomainEvent, SessionEntry, SessionMetaPayload } from "@anvil-agent/protocol";
import { eventFileFor, parseEntry, Session, SessionError } from "./session.ts";

/** What `anvil export --format json` writes; any object with these fields imports as well. */
export interface SessionImport {
	entries: readonly SessionEntry[];
	events: readonly DomainEvent[];
}

export interface ImportSessionOptions {
	/** Directory the new `<id>.jsonl` file is written to. */
	dir: string;
	/** Also write the event log next to the session. Default: on when the dump carries events. */
	events?: boolean;
}

export interface ImportedSession {
	session: Session;
	entries: number;
	events: number;
}

/** Windows editors write a byte order mark that `JSON.parse` refuses. */
function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The dump as data, with every entry checked the way a session file is checked. */
export function parseImport(text: string, where: string): SessionImport {
	let parsed: unknown;
	try {
		parsed = JSON.parse(withoutBom(text));
	} catch {
		throw new SessionError(`${where} is not JSON`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new SessionError(`${where} is not a session dump`);
	}
	const { entries, events } = parsed as { entries?: unknown; events?: unknown };
	if (!Array.isArray(entries) || entries.length === 0) {
		throw new SessionError(`${where} has no entries`);
	}
	return {
		entries: entries.map((entry, index) => parseEntry(entry, `${where}: entries[${index}]`)),
		events: events === undefined ? [] : parseEvents(events, where),
	};
}

function parseEvents(value: unknown, where: string): DomainEvent[] {
	if (!Array.isArray(value)) throw new SessionError(`${where}: events is not an array`);
	return value.map((event, index) => {
		if (typeof event !== "object" || event === null || Array.isArray(event)) {
			throw new SessionError(`${where}: events[${index}] is not an object`);
		}
		const { type, seq } = event as { type?: unknown; seq?: unknown };
		if (typeof type !== "string" || typeof seq !== "number") {
			throw new SessionError(`${where}: events[${index}] has no type and seq`);
		}
		return event as DomainEvent;
	});
}

/**
 * Root first, then every entry after its parent. A dump that already reads that way keeps the order
 * it was written in, so an imported file looks like the file it came from.
 */
function orderEntries(entries: readonly SessionEntry[]): SessionEntry[] {
	const byId = new Map<string, SessionEntry>();
	for (const entry of entries) {
		if (byId.has(entry.id)) throw new SessionError(`the import has two entries with id ${entry.id}`);
		byId.set(entry.id, entry);
	}

	const roots: SessionEntry[] = [];
	const children = new Map<string, SessionEntry[]>();
	for (const entry of entries) {
		if (entry.parentId === null) {
			roots.push(entry);
			continue;
		}
		if (!byId.has(entry.parentId)) {
			throw new SessionError(`the import entry ${entry.id} names unknown parent ${entry.parentId}`);
		}
		const siblings = children.get(entry.parentId);
		if (siblings === undefined) children.set(entry.parentId, [entry]);
		else siblings.push(entry);
	}
	if (roots.length !== 1) {
		throw new SessionError(roots.length === 0 ? "the import has no root entry" : "the import has more than one root entry");
	}

	const placed = new Set<string>();
	let inOrder = true;
	for (const entry of entries) {
		if (entry.parentId !== null && !placed.has(entry.parentId)) {
			inOrder = false;
			break;
		}
		placed.add(entry.id);
	}
	if (inOrder) return [...entries];

	const ordered: SessionEntry[] = [];
	const queue: SessionEntry[] = [roots[0] as SessionEntry];
	while (queue.length > 0) {
		const entry = queue.shift() as SessionEntry;
		ordered.push(entry);
		queue.push(...(children.get(entry.id) ?? []));
	}
	if (ordered.length !== entries.length) {
		throw new SessionError(`the import has ${entries.length - ordered.length} entries the root never reaches`);
	}
	return ordered;
}

function metaOf(root: SessionEntry): SessionMetaPayload {
	if (root.kind !== "meta") throw new SessionError("the root entry of an import must be meta");
	const payload = root.payload as Partial<SessionMetaPayload> | null;
	if (
		typeof payload?.cwd !== "string" ||
		typeof payload.model?.provider !== "string" ||
		typeof payload.model?.model !== "string"
	) {
		throw new SessionError("the root entry of an import needs a cwd and a model");
	}
	return payload as SessionMetaPayload;
}

/**
 * Write the dump as a new session. Entry ids survive, so compaction summaries keep pointing at the
 * entries they replaced; the event log is rewritten to name the new session.
 */
export async function importSession(dump: SessionImport, options: ImportSessionOptions): Promise<ImportedSession> {
	const entries = orderEntries(dump.entries);
	metaOf(entries[0] as SessionEntry);
	await mkdir(options.dir, { recursive: true });
	const id = randomUUID();
	const file = join(options.dir, `${id}.jsonl`);
	await writeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), "utf8");

	const withEvents = options.events ?? dump.events.length > 0;
	const events = withEvents ? dump.events : [];
	if (events.length > 0) {
		const lines = events.map((event) => `${JSON.stringify({ ...event, sessionId: id })}\n`).join("");
		await writeFile(eventFileFor(file), lines, "utf8");
	}
	const session = await Session.open(file, { events: withEvents });
	return { session, entries: entries.length, events: events.length };
}
