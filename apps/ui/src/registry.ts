/**
 * The runs the control API starts and keeps. Every frame a run produces is numbered and buffered, so
 * a client can attach late, replay what it missed, and answer an approval or a question while the
 * run waits for it.
 */

import { randomUUID } from "node:crypto";
import type { AskRequest } from "@anvil-agent/ask";
import type { ApprovalDecision } from "@anvil-agent/policy";

export type RunStatus = "running" | "done" | "error" | "cancelled";

export interface RunFrame {
	seq: number;
	event: string;
	data: unknown;
}

export interface RunSummary {
	id: string;
	prompt: string;
	status: RunStatus;
	startedAt: number;
	endedAt?: number;
	sessionId?: string;
	model?: string;
	permissionMode?: string;
	error?: string;
	/** The oldest sequence still buffered, and the newest one the run produced. */
	firstSeq: number;
	lastSeq: number;
}

export interface RunRecord {
	id: string;
	prompt: string;
	model?: string;
	permissionMode?: string;
	status: RunStatus;
	startedAt: number;
	endedAt?: number;
	sessionId?: string;
	error?: string;
	frames: RunFrame[];
	bytes: number;
	nextSeq: number;
	controller: AbortController;
	subscribers: Set<(frame: RunFrame) => void>;
	approvals: Map<string, (decision: ApprovalDecision) => void>;
	asks: Map<string, { request: AskRequest; settle: (answer: string | undefined) => void }>;
}

export interface NewRun {
	prompt: string;
	model?: string;
	permissionMode?: string;
}

/** A client that attaches to a run keeps at most this much of what it missed. */
const MAX_FRAMES = 2_000;
const MAX_BYTES = 4_000_000;

function sizeOf(frame: RunFrame): number {
	try {
		return JSON.stringify(frame.data ?? null).length;
	} catch {
		return 0;
	}
}

export class RunRegistry {
	readonly #runs = new Map<string, RunRecord>();

	create(input: NewRun): RunRecord {
		const record: RunRecord = {
			id: randomUUID(),
			prompt: input.prompt,
			...(input.model === undefined ? {} : { model: input.model }),
			...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
			status: "running",
			startedAt: Date.now(),
			frames: [],
			bytes: 0,
			nextSeq: 1,
			controller: new AbortController(),
			subscribers: new Set(),
			approvals: new Map(),
			asks: new Map(),
		};
		this.#runs.set(record.id, record);
		return record;
	}

	get(id: string): RunRecord | undefined {
		return this.#runs.get(id);
	}

	/** Newest first. */
	list(): RunSummary[] {
		return [...this.#runs.values()].map((record) => this.summary(record)).sort((left, right) => right.startedAt - left.startedAt);
	}

	summary(record: RunRecord): RunSummary {
		return {
			id: record.id,
			prompt: record.prompt,
			status: record.status,
			startedAt: record.startedAt,
			...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
			...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
			...(record.model === undefined ? {} : { model: record.model }),
			...(record.permissionMode === undefined ? {} : { permissionMode: record.permissionMode }),
			...(record.error === undefined ? {} : { error: record.error }),
			firstSeq: record.frames[0]?.seq ?? record.nextSeq,
			lastSeq: record.nextSeq - 1,
		};
	}

	push(record: RunRecord, event: string, data: unknown): RunFrame {
		const frame: RunFrame = { seq: record.nextSeq++, event, data };
		record.frames.push(frame);
		record.bytes += sizeOf(frame);
		while (record.frames.length > MAX_FRAMES || record.bytes > MAX_BYTES) {
			const dropped = record.frames.shift();
			if (dropped === undefined) break;
			record.bytes -= sizeOf(dropped);
		}
		for (const subscriber of record.subscribers) subscriber(frame);
		return frame;
	}

	subscribe(record: RunRecord, listener: (frame: RunFrame) => void): () => void {
		record.subscribers.add(listener);
		return () => {
			record.subscribers.delete(listener);
		};
	}

	finish(
		record: RunRecord,
		status: Exclude<RunStatus, "running">,
		info: { sessionId?: string; error?: string } = {},
	): void {
		record.status = status;
		record.endedAt = Date.now();
		if (info.sessionId !== undefined) record.sessionId = info.sessionId;
		if (info.error !== undefined) record.error = info.error;
		this.push(record, "end", {
			status,
			...(info.sessionId === undefined ? {} : { sessionId: info.sessionId }),
			...(info.error === undefined ? {} : { error: info.error }),
		});
		this.settle(record);
	}

	/** Refuses every approval and drops every question the run is still waiting on. */
	settle(record: RunRecord): void {
		for (const settle of record.approvals.values()) settle("deny");
		record.approvals.clear();
		for (const { settle } of record.asks.values()) settle(undefined);
		record.asks.clear();
	}

	/** Stops every run this registry holds. */
	close(): void {
		for (const record of this.#runs.values()) {
			record.controller.abort();
			this.settle(record);
		}
	}
}
