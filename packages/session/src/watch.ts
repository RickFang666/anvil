/**
 * Following a session file while another process appends to it: the delegations of a run, as each
 * one starts and as each one ends. A run writes one line at a time, so the line being written is
 * never read as a session entry.
 */

import { readFile } from "node:fs/promises";
import { delegationCalls, listDelegations, type DelegationRecord, type PendingDelegation } from "./delegations.ts";
import { Session } from "./session.ts";

export interface DelegationWatchOptions {
	/** How often the file is read again, in milliseconds. Default: 500. */
	intervalMs?: number;
	/** Stop watching. */
	signal?: AbortSignal;
	/** Called once for each delegation, when its call reaches the file. */
	onStart?: (call: PendingDelegation) => void;
	/** Called once for each delegation, when its result reaches the file. */
	onEnd?: (record: DelegationRecord) => void;
}

const DEFAULT_INTERVAL_MS = 500;

/** Everything up to the last newline: the line a writer is in the middle of is not JSON yet. */
function wholeLines(text: string): string {
	const end = text.lastIndexOf("\n");
	return end === -1 ? "" : text.slice(0, end + 1);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", wake);
			resolve();
		}, ms);
		const wake = (): void => {
			clearTimeout(timer);
			resolve();
		};
		signal?.addEventListener("abort", wake, { once: true });
	});
}

/**
 * Read `file` again and again until the signal aborts, reporting every delegation once: when its
 * call appears and when its result does. A file that is missing, torn or not a session yet is read
 * again on the next round rather than failing the watch.
 */
export async function watchDelegations(file: string, options: DelegationWatchOptions = {}): Promise<void> {
	const started = new Set<string>();
	const ended = new Set<string>();
	const { signal } = options;
	while (signal?.aborted !== true) {
		let text = "";
		try {
			text = await readFile(file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		try {
			const transcript = Session.parse(wholeLines(text), file).transcript();
			for (const call of delegationCalls(transcript)) {
				if (started.has(call.toolCallId)) continue;
				started.add(call.toolCallId);
				options.onStart?.(call);
			}
			for (const record of listDelegations(transcript)) {
				if (ended.has(record.toolCallId)) continue;
				ended.add(record.toolCallId);
				options.onEnd?.(record);
			}
		} catch {
			// The file is not a session yet, or a writer is between two lines; the next round reads it again.
		}
		await sleep(options.intervalMs ?? DEFAULT_INTERVAL_MS, signal);
	}
}
