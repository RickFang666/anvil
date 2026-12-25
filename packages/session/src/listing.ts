/** Finding and summarising session files. */

import { access, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { ModelRef, SessionMetaPayload } from "@anvil-agent/protocol";
import { Session, SessionError } from "./session.ts";

export interface SessionSummary {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model: ModelRef;
	entries: number;
	messages: number;
	/** Timestamp of the newest entry. */
	updatedAt: number;
	forkedFrom?: { sessionId: string; entryId: string | null };
}

/**
 * Newest first. A file that does not parse is skipped: a broken session must not hide the rest.
 * Two sessions written in the same millisecond tie on their newest entry, so the order falls back
 * to when each file was last written and then to the id, which keeps it the same on every machine.
 */
export async function listSessions(dir: string): Promise<SessionSummary[]> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}

	const found: { summary: SessionSummary; writtenAt: number }[] = [];
	for (const name of names) {
		if (!name.endsWith(".jsonl") || name.endsWith(".events.jsonl")) continue;
		const file = join(dir, name);
		try {
			const session = await Session.open(file);
			const meta = session.meta();
			const root = session.entries[0]?.payload as SessionMetaPayload | undefined;
			const last = session.entries.at(-1);
			found.push({
				summary: {
					id: session.id,
					file,
					...(meta.title === undefined ? {} : { title: meta.title }),
					cwd: meta.cwd,
					model: meta.model,
					entries: session.entries.length,
					messages: session.entries.filter((entry) => entry.kind === "message").length,
					updatedAt: last?.timestamp ?? 0,
					...(root?.forkedFrom === undefined ? {} : { forkedFrom: root.forkedFrom }),
				},
				writtenAt: (await stat(file)).mtimeMs,
			});
		} catch {
			continue;
		}
	}
	return found
		.sort(
			(left, right) =>
				right.summary.updatedAt - left.summary.updatedAt ||
				right.writtenAt - left.writtenAt ||
				(left.summary.id < right.summary.id ? 1 : left.summary.id > right.summary.id ? -1 : 0),
		)
		.map((entry) => entry.summary);
}

/** Accepts a path to a session file or an id inside `dir`. */
export async function resolveSessionFile(dir: string, target: string): Promise<string> {
	const candidates = isAbsolute(target) || target.includes("/") || target.includes("\\")
		? [resolve(target)]
		: [resolve(target), join(dir, `${target}.jsonl`)];
	for (const candidate of candidates) {
		try {
			await access(candidate);
			return candidate;
		} catch {
			continue;
		}
	}
	throw new SessionError(`no session "${target}" (looked for ${candidates.join(" and ")})`);
}
