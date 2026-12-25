/** The event log that sits next to a session file: one domain event per line, in emission order. */

import { readFile } from "node:fs/promises";
import type { DomainEvent } from "@anvil-agent/protocol";
import { SessionError, eventFileFor } from "./session.ts";

export { eventFileFor };

export async function readEvents(file: string): Promise<DomainEvent[]> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}

	const lines = text.split("\n");
	let lastLine = -1;
	for (const [index, line] of lines.entries()) {
		if (line.trim().length > 0) lastLine = index;
	}

	const events: DomainEvent[] = [];
	for (const [index, line] of lines.entries()) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			events.push(JSON.parse(trimmed) as DomainEvent);
		} catch {
			// A crash can tear the line being written; anything earlier is real corruption.
			if (index === lastLine) break;
			throw new SessionError(`${file}:${index + 1} is not JSON`);
		}
	}
	return events;
}
