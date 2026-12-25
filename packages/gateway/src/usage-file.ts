/**
 * The usage ledger on disk: one JSON line per upstream attempt, appended as it happens, so what a
 * gateway spent survives a restart. The first line remembers when counting started. A line a crash
 * left half-written is skipped when the file is read back.
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isUpstreamProtocol } from "@anvil-agent/llm";
import { UsageLedger, type UsageRecord } from "./usage.ts";

export interface UsageFileOptions {
	/** Called when a record cannot be written. The ledger keeps counting in memory. */
	onError?: (error: unknown) => void;
	/** Called with every record the file already held, as it is replayed into the ledger. */
	onReplay?: (record: UsageRecord) => void;
}

export interface UsageFile {
	/** Counts every attempt and appends each one to the file. */
	ledger: UsageLedger;
	/** Resolves once every record counted so far has reached the disk. */
	close(): Promise<void>;
}

export interface UsageFileContents {
	/** When counting started, when the file says so. */
	since?: number;
	/** Every attempt the file holds, oldest first. */
	records: UsageRecord[];
}

function isCount(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isStartLine(value: unknown): value is { kind: "start"; since: number } {
	if (typeof value !== "object" || value === null) return false;
	const line = value as Record<string, unknown>;
	return line.kind === "start" && isCount(line.since);
}

function isUsageRecord(value: unknown): value is UsageRecord {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	if (!isCount(record.at)) return false;
	if (typeof record.accountId !== "string" || typeof record.provider !== "string") return false;
	if (typeof record.protocol !== "string" || !isUpstreamProtocol(record.protocol)) return false;
	if (typeof record.model !== "string") return false;
	if (record.outcome !== "request" && record.outcome !== "failure") return false;
	const usage = record.usage;
	if (usage === undefined) return true;
	if (typeof usage !== "object" || usage === null) return false;
	const tokens = usage as Record<string, unknown>;
	return isCount(tokens.inputTokens) && isCount(tokens.outputTokens) && isCount(tokens.totalTokens);
}

/** What a usage file holds. Unreadable lines are left out. */
export function parseUsageFile(text: string): UsageFileContents {
	const contents: UsageFileContents = { records: [] };
	const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	for (const line of body.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (isStartLine(parsed)) {
				contents.since ??= parsed.since;
			} else if (isUsageRecord(parsed)) {
				contents.records.push(parsed);
			}
		} catch {
			// A torn line costs one attempt, not the whole ledger.
		}
	}
	return contents;
}

/** Every attempt a usage file holds, oldest first. */
export function parseUsageRecords(text: string): UsageRecord[] {
	return parseUsageFile(text).records;
}

/**
 * Open the ledger at `path`: replay what the file already holds, then append every attempt from
 * here on. The directory is created when it is missing, and a file that does not say when counting
 * started gets that line first.
 */
export async function openUsageFile(path: string, options: UsageFileOptions = {}): Promise<UsageFile> {
	await mkdir(dirname(path), { recursive: true });
	let text = "";
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const contents = parseUsageFile(text);
	const startedAt = contents.since ?? Date.now();
	let queue: Promise<void> = Promise.resolve();
	const write = (line: string): void => {
		queue = queue.then(() => appendFile(path, `${line}\n`, "utf8")).catch((error: unknown) => options.onError?.(error));
	};
	const ledger = new UsageLedger({
		since: startedAt,
		onRecord: (record) => write(JSON.stringify(record)),
	});
	if (contents.since === undefined) write(JSON.stringify({ kind: "start", since: startedAt }));
	for (const record of contents.records) {
		ledger.apply(record);
		options.onReplay?.(record);
	}
	return { ledger, close: () => queue };
}
