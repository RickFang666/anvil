/**
 * The runs the control API starts and keeps. Every frame a run produces is numbered and buffered, so
 * a client can attach late, replay what it missed, and answer an approval or a question while the
 * run waits for it.
 */

import { randomUUID } from "node:crypto";
import type { Agent, AgentMessage } from "@anvil-agent/agent-core";
import type { AskRequest } from "@anvil-agent/ask";
import type { ApprovalDecision } from "@anvil-agent/policy";
import { rememberRun } from "./run-history.ts";

export type RunStatus = "running" | "done" | "error" | "cancelled";

/** The session worktree a run works in, when the run asked for one: `worktree: true` on `POST /api/runs`. */
export interface RunWorktree {
	name: string;
	path: string;
	branch: string;
}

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
	/** The worktree the run worked in, when it was started with `worktree: true`. */
	worktree?: RunWorktree;
	/** The oldest sequence still buffered, and the newest one the run produced. */
	firstSeq: number;
	lastSeq: number;
	/** The newest sequence the buffer dropped, or 0 when it dropped none. */
	droppedThrough: number;
}

/** A message queued on a running run's agent, kept so it can be listed or taken back before it is sent. */
export interface QueuedMessage {
	id: string;
	text: string;
	mode: "steer" | "followUp";
	/** The message object handed to the agent's queue: what identifies it when the agent takes it in. */
	message: AgentMessage;
	at: number;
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
	worktree?: RunWorktree;
	frames: RunFrame[];
	bytes: number;
	nextSeq: number;
	droppedThrough: number;
	controller: AbortController;
	subscribers: Set<(frame: RunFrame) => void>;
	/** The agent of the run, once it exists: what a message sent mid-run is queued on. */
	agent?: Agent;
	approvals: Map<string, { settle: (decision: ApprovalDecision) => void; tool: string; effect: string; at: number }>;
	asks: Map<string, { request: AskRequest; settle: (answer: string | undefined) => void; at: number }>;
	/** Messages queued on the agent and not yet taken in by it, in the order they were sent. */
	queued: Map<string, QueuedMessage>;
}

export interface NewRun {
	prompt: string;
	model?: string;
	permissionMode?: string;
	/** The session the run continues, when the request named one. */
	sessionId?: string;
	/** The worktree the run works in, when the request asked for one. */
	worktree?: RunWorktree;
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

export interface RunRegistryOptions {
	/**
	 * The session folder that keeps finished runs across restarts. Asked for at finish time, so a
	 * project switch that moves the folder is followed without rebuilding the callback.
	 */
	historyDir?: () => string;
}

export class RunRegistry {
	readonly #runs = new Map<string, RunRecord>();
	readonly #bySession = new Map<string, string>();
	readonly #historyDir: (() => string) | undefined;

	constructor(options: RunRegistryOptions = {}) {
		this.#historyDir = options.historyDir;
	}

	create(input: NewRun): RunRecord {
		const record: RunRecord = {
			id: randomUUID(),
			prompt: input.prompt,
			...(input.model === undefined ? {} : { model: input.model }),
			...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
			...(input.worktree === undefined ? {} : { worktree: input.worktree }),
			status: "running",
			startedAt: Date.now(),
			frames: [],
			bytes: 0,
			nextSeq: 1,
			droppedThrough: 0,
			controller: new AbortController(),
			subscribers: new Set(),
			approvals: new Map(),
			asks: new Map(),
			queued: new Map(),
		};
		this.#runs.set(record.id, record);
		if (input.sessionId !== undefined) this.bind(record, input.sessionId);
		return record;
	}

	get(id: string): RunRecord | undefined {
		return this.#runs.get(id);
	}

	/** The run that holds a session while it works, if one does. */
	busy(sessionId: string): RunRecord | undefined {
		const id = this.#bySession.get(sessionId);
		if (id === undefined) return undefined;
		const record = this.#runs.get(id);
		if (record === undefined || record.status !== "running") {
			this.#bySession.delete(sessionId);
			return undefined;
		}
		return record;
	}

	/** Names the session a run works on, so a second run on it is refused while this one holds it. */
	bind(record: RunRecord, sessionId: string): void {
		record.sessionId = sessionId;
		if (record.status === "running") this.#bySession.set(sessionId, record.id);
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
			...(record.worktree === undefined ? {} : { worktree: record.worktree }),
			firstSeq: record.frames[0]?.seq ?? record.nextSeq,
			lastSeq: record.nextSeq - 1,
			droppedThrough: record.droppedThrough,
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
			record.droppedThrough = dropped.seq;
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
		if (record.sessionId !== undefined && this.#bySession.get(record.sessionId) === record.id) {
			this.#bySession.delete(record.sessionId);
		}
		record.agent = undefined;
		this.push(record, "end", {
			status,
			...(info.sessionId === undefined ? {} : { sessionId: info.sessionId }),
			...(info.error === undefined ? {} : { error: info.error }),
		});
		this.settle(record);
		// Remember the finished run, so its thread still reads done, failed or cancelled after a restart.
		const dir = this.#historyDir?.();
		if (dir !== undefined) void rememberRun(dir, this.summary(record)).catch(() => undefined);
	}

	/** Remembers a message queued on the run's agent, so it can be taken back until the agent takes it in. */
	enqueue(record: RunRecord, queued: QueuedMessage): void {
		record.queued.set(queued.id, queued);
	}

	/** Forgets a queued message once the agent has taken it in, recognised by the message object itself. */
	consumed(record: RunRecord, message: AgentMessage): void {
		for (const [id, queued] of record.queued) {
			if (queued.message === message) {
				record.queued.delete(id);
				return;
			}
		}
	}

	/**
	 * Takes a queued message back out of the run's agent before it is sent: the agent's steering and
	 * follow-up queues are rebuilt from the messages still waiting, in the order they were queued.
	 * False when no message with that id is waiting (already sent, taken back, or never queued).
	 */
	removeQueued(record: RunRecord, id: string): boolean {
		const queued = record.queued.get(id);
		if (queued === undefined) return false;
		record.queued.delete(id);
		const agent = record.agent;
		if (agent !== undefined) {
			const remaining = [...record.queued.values()];
			agent.clearAllQueues();
			for (const entry of remaining) {
				if (entry.mode === "steer") agent.steer(entry.message);
				else agent.followUp(entry.message);
			}
		}
		return true;
	}

	/** Refuses every approval and drops every question the run is still waiting on. */
	settle(record: RunRecord): void {
		for (const { settle } of record.approvals.values()) settle("deny");
		record.approvals.clear();
		for (const { settle } of record.asks.values()) settle(undefined);
		record.asks.clear();
		record.queued.clear();
	}

	/** Stops every run this registry holds. */
	close(): void {
		for (const record of this.#runs.values()) {
			record.controller.abort();
			this.settle(record);
		}
	}
}
