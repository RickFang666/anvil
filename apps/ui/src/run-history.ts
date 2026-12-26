/**
 * The finished runs a workspace remembers across restarts. One small JSON file lives in the
 * session folder (ignored together with it) and keeps the newest finished run of each session, so
 * the thread list still shows done, failed or cancelled after the server starts again.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunStatus, RunSummary } from "./registry.ts";

const HISTORY_FILE = "run-history.json";

/** How many finished runs one workspace remembers at most. */
const MAX_ENTRIES = 100;

/** The file a session folder keeps its finished runs in. */
export function runHistoryFile(sessionDir: string): string {
	return join(sessionDir, HISTORY_FILE);
}

const STATUSES: readonly RunStatus[] = ["done", "error", "cancelled"];

/** Whether a value read from disk is a finished run summary worth keeping. */
function isFinishedRun(value: unknown): value is RunSummary {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.id === "string" &&
		record.id !== "" &&
		typeof record.prompt === "string" &&
		typeof record.startedAt === "number" &&
		typeof record.status === "string" &&
		(STATUSES as readonly string[]).includes(record.status) &&
		(record.sessionId === undefined || typeof record.sessionId === "string")
	);
}

/** The finished runs a workspace remembers, newest first. A missing or broken file reads as none. */
export async function loadRunHistory(sessionDir: string): Promise<RunSummary[]> {
	try {
		const parsed: unknown = JSON.parse(await readFile(runHistoryFile(sessionDir), "utf8"));
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isFinishedRun).slice(0, MAX_ENTRIES);
	} catch {
		return [];
	}
}

async function writeHistory(sessionDir: string, summary: RunSummary): Promise<void> {
	const history = await loadRunHistory(sessionDir);
	// One entry per session: the newest finished run is the one the thread list shows. Runs that
	// never got a session (they failed before one existed) are kept by their own id.
	const next = [
		summary,
		...history.filter(
			(entry) => entry.id !== summary.id && (summary.sessionId === undefined || entry.sessionId !== summary.sessionId),
		),
	].slice(0, MAX_ENTRIES);
	await mkdir(sessionDir, { recursive: true });
	const file = runHistoryFile(sessionDir);
	const temp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
	await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
	await rename(temp, file);
}

// Writes run one after another, so two runs finishing at the same moment never overwrite each other.
let writes: Promise<void> = Promise.resolve();

/** Remembers a finished run of the workspace, replacing that session's previous entry. */
export function rememberRun(sessionDir: string, summary: RunSummary): Promise<void> {
	if (summary.status === "running") return Promise.resolve();
	const write = writes.then(() => writeHistory(sessionDir, summary));
	writes = write.catch(() => undefined);
	return write;
}
