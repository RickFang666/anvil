/**
 * Append-only session tree: every entry names its parent, the file is JSONL, and compaction only
 * ever appends a summary entry, so the original entries stay on disk.
 */

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Message } from "@anvil/llm";
import type {
	DomainEvent,
	ModelRef,
	SessionEntry,
	SessionEntryKind,
	SessionMetaPayload,
	SummaryPayload,
} from "@anvil/protocol";

export class SessionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SessionError";
	}
}

/** A domain event without the envelope fields the session fills in. */
export type SessionEventInit = DomainEvent extends infer Event
	? Event extends DomainEvent
		? Omit<Event, "seq" | "sessionId" | "timestamp">
		: never
	: never;

export interface SessionCreateOptions {
	/** Directory the `<id>.jsonl` file is written to. */
	dir: string;
	cwd: string;
	model: ModelRef;
	title?: string;
}

function newEntryId(): string {
	return randomUUID().replaceAll("-", "").slice(0, 8);
}

function parseEntry(value: unknown, where: string): SessionEntry {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new SessionError(`${where} is not an object`);
	}
	const raw = value as Record<string, unknown>;
	const { id, parentId, kind, payload, timestamp } = raw;
	if (typeof id !== "string" || id.length === 0) throw new SessionError(`${where} has no id`);
	if (parentId !== null && typeof parentId !== "string") {
		throw new SessionError(`${where} has an invalid parentId`);
	}
	if (kind !== "meta" && kind !== "message" && kind !== "summary") {
		throw new SessionError(`${where} has an unknown kind`);
	}
	if (typeof timestamp !== "number") throw new SessionError(`${where} has no timestamp`);
	return { id, parentId, kind, payload, timestamp };
}

export class Session {
	readonly id: string;
	readonly file: string;

	#entries: SessionEntry[] = [];
	#byId = new Map<string, SessionEntry>();
	#leafId: string | null = null;
	#seq = 0;
	#listeners = new Set<(event: DomainEvent) => void>();
	#writes: Promise<void> = Promise.resolve();

	private constructor(id: string, file: string) {
		this.id = id;
		this.file = file;
	}

	static async create(options: SessionCreateOptions): Promise<Session> {
		await mkdir(options.dir, { recursive: true });
		const id = randomUUID();
		const session = new Session(id, join(options.dir, `${id}.jsonl`));
		session.emit({ type: "session.created", cwd: options.cwd, model: options.model });
		await session.#append("meta", {
			cwd: options.cwd,
			model: options.model,
			...(options.title === undefined ? {} : { title: options.title }),
		} satisfies SessionMetaPayload);
		return session;
	}

	static async open(file: string): Promise<Session> {
		const text = await readFile(file, "utf8");
		const session = new Session(basename(file, ".jsonl"), file);
		for (const [index, line] of text.split("\n").entries()) {
			const trimmed = line.trim();
			if (trimmed.length === 0) continue;
			const where = `${file}:${index + 1}`;
			let parsed: unknown;
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				throw new SessionError(`${where} is not JSON`);
			}
			const entry = parseEntry(parsed, where);
			session.#entries.push(entry);
			session.#byId.set(entry.id, entry);
			session.#leafId = entry.id;
			session.#seq++;
		}
		session.#validate();
		return session;
	}

	get entries(): readonly SessionEntry[] {
		return this.#entries;
	}

	/** The entry new appends hang off. */
	get leafId(): string | null {
		return this.#leafId;
	}

	/** The most recent meta entry on the active branch. */
	meta(): SessionMetaPayload {
		for (const entry of this.#path().toReversed()) {
			if (entry.kind === "meta") return entry.payload as SessionMetaPayload;
		}
		throw new SessionError(`${this.file} has no meta entry`);
	}

	appendMessage(message: Message): Promise<SessionEntry<Message>> {
		return this.#append("message", message);
	}

	/**
	 * Compact the active branch: append a summary entry that replaces every message entry before
	 * `firstKeptEntryId` when the session is replayed. Nothing is removed from the file.
	 */
	compact(summary: string, firstKeptEntryId: string): Promise<SessionEntry<SummaryPayload>> {
		const path = this.#path();
		const index = path.findIndex((entry) => entry.id === firstKeptEntryId);
		if (index === -1) throw new SessionError(`entry ${firstKeptEntryId} is not on the active branch`);
		const droppedEntryIds = path
			.slice(0, index)
			.filter((entry) => entry.kind === "message")
			.map((entry) => entry.id);
		return this.#append("summary", { summary, firstKeptEntryId, droppedEntryIds } satisfies SummaryPayload);
	}

	/** The transcript to send to a model: root-to-leaf, with compaction summaries applied. */
	messages(): Message[] {
		const kept: { entryId: string; message: Message }[] = [];
		for (const entry of this.#path()) {
			if (entry.kind === "message") {
				kept.push({ entryId: entry.id, message: entry.payload as Message });
				continue;
			}
			if (entry.kind === "summary") {
				const payload = entry.payload as SummaryPayload;
				const firstKept = kept.findIndex((item) => item.entryId === payload.firstKeptEntryId);
				kept.splice(0, firstKept === -1 ? kept.length : firstKept);
				kept.unshift({
					entryId: entry.id,
					message: {
						role: "user",
						content: `[Compacted context]\n${payload.summary}`,
						timestamp: entry.timestamp,
					},
				});
			}
		}
		return kept.map((item) => item.message);
	}

	subscribe(listener: (event: DomainEvent) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Publish a domain event. Entry events share the sequence, so consumers see one total order. */
	emit(init: SessionEventInit): DomainEvent {
		const event = { ...init, seq: ++this.#seq, sessionId: this.id, timestamp: Date.now() } as DomainEvent;
		for (const listener of this.#listeners) listener(event);
		return event;
	}

	#append<TPayload>(kind: SessionEntryKind, payload: TPayload): Promise<SessionEntry<TPayload>> {
		const entry: SessionEntry<TPayload> = {
			id: newEntryId(),
			parentId: this.#leafId,
			kind,
			payload,
			timestamp: Date.now(),
		};
		this.#entries.push(entry);
		this.#byId.set(entry.id, entry);
		this.#leafId = entry.id;
		const line = `${JSON.stringify(entry)}\n`;
		this.#writes = this.#writes.then(() => appendFile(this.file, line, "utf8"));
		const written = this.#writes.then(() => entry);
		this.emit({ type: "session.entry", entry });
		return written;
	}

	#path(): SessionEntry[] {
		const path: SessionEntry[] = [];
		let id = this.#leafId;
		while (id !== null) {
			const entry = this.#byId.get(id);
			if (entry === undefined) throw new SessionError(`entry ${id} is missing`);
			path.push(entry);
			id = entry.parentId;
		}
		return path.reverse();
	}

	#validate(): void {
		if (this.#entries.length === 0) throw new SessionError(`${this.file} has no entries`);
		const [root] = this.#entries;
		if (root.parentId !== null) throw new SessionError(`${this.file}: the first entry must be a root`);
		if (root.kind !== "meta") throw new SessionError(`${this.file}: the root entry must be meta`);
		const seen = new Set<string>();
		for (const [index, entry] of this.#entries.entries()) {
			if (index > 0) {
				if (entry.parentId === null) throw new SessionError(`${this.file}: entry ${entry.id} is a second root`);
				if (!seen.has(entry.parentId)) {
					throw new SessionError(`${this.file}: entry ${entry.id} names unknown parent ${entry.parentId}`);
				}
			}
			if (seen.has(entry.id)) throw new SessionError(`${this.file}: duplicate entry id ${entry.id}`);
			seen.add(entry.id);
		}
	}
}
