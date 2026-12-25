/**
 * Append-only session tree: every entry names its parent, the file is JSONL, and compaction only
 * ever appends a summary entry, so the original entries stay on disk. Domain events are published
 * to subscribers and, when the session asks for it, appended to a sibling `.events.jsonl` file.
 */

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Message, ToolResultMessage } from "@anvil-agent/llm";
import type {
	DomainEvent,
	ModelRef,
	SessionEntry,
	SessionEntryKind,
	SessionMetaPayload,
	SummaryPayload,
} from "@anvil-agent/protocol";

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
	/** Also append every domain event to `<id>.events.jsonl`. */
	events?: boolean;
}

export interface SessionOpenOptions {
	/** Also append every domain event to `<id>.events.jsonl`, continuing the existing sequence. */
	events?: boolean;
}

export interface SessionForkOptions {
	/** Directory for the new file. Default: the source's directory. */
	dir?: string;
	/** Branch point. Default: the source's active leaf. */
	entryId?: string;
	title?: string;
	events?: boolean;
}

/** `<id>.jsonl` becomes `<id>.events.jsonl`. */
export function eventFileFor(sessionFile: string): string {
	return sessionFile.endsWith(".jsonl")
		? `${sessionFile.slice(0, -".jsonl".length)}.events.jsonl`
		: `${sessionFile}.events.jsonl`;
}

function newEntryId(): string {
	return randomUUID().replaceAll("-", "").slice(0, 8);
}

/** Assistant turns that never finished: replaying them would show the model a turn it cannot continue. */
const UNFINISHED = new Set(["aborted", "error", "deferred"]);

/**
 * The transcript a provider accepts after a resume. An assistant turn that never finished
 * contributes nothing, and a tool call the session never answered gets a synthetic error result:
 * the run never re-executes it, and no provider sees a tool call without its result.
 */
function replayable(messages: Message[]): Message[] {
	const abandoned = new Set<string>();
	for (const message of messages) {
		if (message.role !== "assistant" || !UNFINISHED.has(message.stopReason)) continue;
		for (const part of message.content) {
			if (part.type === "toolCall") abandoned.add(part.id);
		}
	}

	const replayed: Message[] = [];
	for (const [index, message] of messages.entries()) {
		if (message.role === "toolResult") {
			if (!abandoned.has(message.toolCallId)) replayed.push(message);
			continue;
		}
		if (message.role !== "assistant") {
			replayed.push(message);
			continue;
		}
		if (UNFINISHED.has(message.stopReason)) continue;

		replayed.push(message);
		const calls = message.content.filter((part) => part.type === "toolCall");
		if (calls.length === 0) continue;
		const answered = new Set<string>();
		for (let next = index + 1; next < messages.length && messages[next].role === "toolResult"; next++) {
			answered.add((messages[next] as ToolResultMessage).toolCallId);
		}
		for (const call of calls) {
			if (answered.has(call.id)) continue;
			replayed.push({
				role: "toolResult",
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: "text", text: "The session ended before this tool call returned a result. It was not run again." }],
				details: { reason: "missing_result" },
				isError: true,
				timestamp: message.timestamp,
			});
		}
	}
	return replayed;
}

export function parseEntry(value: unknown, where: string): SessionEntry {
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
	#eventsFile: string | undefined;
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
		if (options.events === true) session.#eventsFile = eventFileFor(session.file);
		session.emit({ type: "session.created", cwd: options.cwd, model: options.model });
		await session.#append("meta", {
			cwd: options.cwd,
			model: options.model,
			...(options.title === undefined ? {} : { title: options.title }),
		} satisfies SessionMetaPayload);
		return session;
	}

	static async open(file: string, options: SessionOpenOptions = {}): Promise<Session> {
		const session = Session.parse(await readFile(file, "utf8"), file);
		if (options.events === true) {
			session.#eventsFile = eventFileFor(file);
			await session.#restoreEventSeq();
		}
		return session;
	}

	/** A session from the text of its file, however that text was read. */
	static parse(text: string, file: string): Session {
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

	/**
	 * A new session that continues `source` from `entryId` (default: its active leaf). The branch is
	 * copied with its entry ids intact, so compaction summaries keep pointing at the right entries;
	 * the new root records where the fork came from.
	 */
	static async fork(source: Session, options: SessionForkOptions = {}): Promise<Session> {
		const branch = source.branch(options.entryId);
		const dir = options.dir ?? dirname(source.file);
		await mkdir(dir, { recursive: true });
		const id = randomUUID();
		const file = join(dir, `${id}.jsonl`);
		const forked = new Session(id, file);

		const taken = new Set(branch.map((entry) => entry.id));
		let rootId = newEntryId();
		while (taken.has(rootId)) rootId = newEntryId();

		// The fork's own root replaces every meta entry it inherits, so `meta()` answers with the fork.
		const replaced = new Map(branch.filter((entry) => entry.kind === "meta").map((entry) => [entry.id, rootId]));
		const inherited = branch
			.filter((entry) => entry.kind !== "meta")
			.map((entry) => {
				const parentId = entry.parentId === null ? rootId : (replaced.get(entry.parentId) ?? entry.parentId);
				return parentId === entry.parentId ? entry : { ...entry, parentId };
			});

		const meta = source.meta();
		const root: SessionEntry<SessionMetaPayload> = {
			id: rootId,
			parentId: null,
			kind: "meta",
			payload: {
				...meta,
				...(options.title === undefined ? {} : { title: options.title }),
				forkedFrom: { sessionId: source.id, entryId: options.entryId ?? source.leafId },
			},
			timestamp: Date.now(),
		};
		const entries = [root, ...inherited];
		await writeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), "utf8");

		for (const entry of entries) {
			forked.#entries.push(entry);
			forked.#byId.set(entry.id, entry);
			forked.#leafId = entry.id;
			forked.#seq++;
		}
		if (options.events === true) forked.#eventsFile = eventFileFor(file);
		forked.emit({ type: "session.forked", from: source.id, entryId: options.entryId ?? source.leafId });
		return forked;
	}

	get entries(): readonly SessionEntry[] {
		return this.#entries;
	}

	/** The entry new appends hang off. */
	get leafId(): string | null {
		return this.#leafId;
	}

	/** The event log next to this session, when the session writes one. */
	get eventsFile(): string | undefined {
		return this.#eventsFile;
	}

	/** Entries from the root to `entryId`, or to the active leaf when no entry is named. */
	branch(entryId?: string): SessionEntry[] {
		if (entryId !== undefined && !this.#byId.has(entryId)) {
			throw new SessionError(`entry ${entryId} is not in ${this.file}`);
		}
		const path: SessionEntry[] = [];
		let id = entryId ?? this.#leafId;
		while (id !== null) {
			const entry = this.#byId.get(id);
			if (entry === undefined) throw new SessionError(`entry ${id} is missing`);
			path.push(entry);
			id = entry.parentId;
		}
		return path.reverse();
	}

	/** The most recent meta entry on the active branch. */
	meta(): SessionMetaPayload {
		for (const entry of this.branch().toReversed()) {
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
		const path = this.branch();
		const index = path.findIndex((entry) => entry.id === firstKeptEntryId);
		if (index === -1) throw new SessionError(`entry ${firstKeptEntryId} is not on the active branch`);
		const droppedEntryIds = path
			.slice(0, index)
			.filter((entry) => entry.kind === "message")
			.map((entry) => entry.id);
		return this.#append("summary", { summary, firstKeptEntryId, droppedEntryIds } satisfies SummaryPayload);
	}

	/**
	 * The branch as the model sees it: root-to-leaf with compaction summaries applied, each message
	 * carrying the id of the entry it came from. `entryId` names another leaf than the active one.
	 */
	transcript(entryId?: string): { entryId: string; message: Message }[] {
		const kept: { entryId: string; message: Message }[] = [];
		for (const entry of this.branch(entryId)) {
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
		return kept;
	}

	/** The transcript to send to a model: root-to-leaf, with compaction summaries applied. */
	messages(entryId?: string): Message[] {
		return replayable(this.transcript(entryId).map((item) => item.message));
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
		this.#recordEvent(event);
		for (const listener of this.#listeners) listener(event);
		return event;
	}

	/** Resolves once every queued write has landed. */
	async flush(): Promise<void> {
		await this.#writes;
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

	/** Event writes are best effort: a full disk must not take a run down mid-turn. */
	#recordEvent(event: DomainEvent): void {
		const file = this.#eventsFile;
		if (file === undefined) return;
		const line = `${JSON.stringify(event)}\n`;
		this.#writes = this.#writes.then(() => appendFile(file, line, "utf8")).catch(() => undefined);
	}

	async #restoreEventSeq(): Promise<void> {
		const file = this.#eventsFile;
		if (file === undefined) return;
		let text: string;
		try {
			text = await readFile(file, "utf8");
		} catch {
			return;
		}
		const lines = text.split("\n");
		let lastLine = -1;
		let lastKept = -1;
		for (const [index, line] of lines.entries()) {
			const trimmed = line.trim();
			if (trimmed.length === 0) continue;
			lastLine = index;
			try {
				const { seq } = JSON.parse(trimmed) as { seq?: unknown };
				if (typeof seq === "number" && seq > this.#seq) this.#seq = seq;
				lastKept = index;
			} catch {
				// A crash can tear the line being written; earlier corruption stays on disk untouched.
			}
		}
		if (lastKept === lastLine && text.endsWith("\n")) return;
		// Without this, the next append lands on the torn line and takes the new event down with it.
		const head = lines.slice(0, lastKept + 1).join("\n");
		await writeFile(file, head.length === 0 ? "" : `${head}\n`, "utf8");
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
