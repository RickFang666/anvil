/**
 * What the control API of `anvil ui` sends and takes, as a client reads it.
 */

/** How a run ended, or that it has not. */
export type RunStatus = "running" | "done" | "error" | "cancelled";

/** What the server is: the workspace it runs in, what a run starts with, and the sessions it keeps. */
export interface ServerState {
	cwd: string;
	model: string;
	permissionMode: string;
	permissionModes: string[];
	sessions: SessionSummary[];
}

/** One run the server keeps: what it was asked, how it stands and which frames it still holds. */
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
	/** The newest sequence the buffer dropped, or 0 when it dropped none. */
	droppedThrough: number;
}

/** The answer to a run that was started: the id to follow it by. */
export interface RunStarted {
	runId: string;
}

/** An image a run is given: base64 bytes and the type they are. */
export interface ImageInput {
	type: "image";
	data: string;
	mimeType: string;
}

/** What a run is started with. Only the prompt is required. */
export interface StartRun {
	prompt: string;
	resume?: string;
	fork?: string;
	forkEntry?: string;
	model?: string;
	permissionMode?: string;
	images?: ImageInput[];
}

/** A tool call the run asks to have approved. */
export interface Approval {
	id: string;
	tool: string;
	effect?: string;
	mode?: string;
	params?: unknown;
}

/** A question the run asks the person at the client. */
export interface Ask {
	id: string;
	question: string;
	choices?: string[];
}

/** How far an answer to an approval reaches: this one call, or every later call of the same session. */
export type ApprovalScope = "once" | "session";

/** What an answer to an approval may carry beyond the decision itself. */
export interface ApprovalAnswer {
	scope?: ApprovalScope;
	comment?: string;
}

/** How an approval was settled, and by whom: the person, or a session that already allowed the call. */
export interface ApprovalResolution {
	id: string;
	decision: "allow" | "deny";
	scope: ApprovalScope;
	comment?: string;
	auto?: boolean;
}

/** What a message sent while a run works does: turn the run, or wait for the turn it is in to end. */
export type MessageMode = "steer" | "followUp";

/** A message a client sent while a run was at work, as the frames of the run tell it back. */
export interface QueuedMessage {
	id: string;
	text: string;
	mode: MessageMode;
}

/** What the server answered a queued message with. */
export interface QueuedMessageAck {
	id: string;
	mode: MessageMode;
}

/** The frames a run no longer holds, as it tells a client that asked for them. */
export interface FrameGap {
	from: number;
	to: number;
}

/** One node of a session's tree, as the transcript route sends it. */
export interface TranscriptEntry {
	id: string;
	parentId: string | null;
	kind: "meta" | "message" | "summary";
	payload: unknown;
	timestamp: number;
}

/** The branch of a session a client asked for: every entry from the root to the one it named, or to the leaf. */
export interface SessionTranscript {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model: unknown;
	leafId: string | null;
	entries: TranscriptEntry[];
}

/** One model a run may name. */
export interface ModelChoice {
	id: string;
	provider: string;
	ownedBy: string;
}

/** The models a run may name: what the gateway serves, or the one the server was started with. */
export interface ModelList {
	default: string;
	source: "gateway" | "configured";
	models: ModelChoice[];
}

/** A session on disk, as the list of them shows it. */
export interface SessionSummary {
	id: string;
	file: string;
	title?: string;
	cwd: string;
	model?: unknown;
	entries: number;
	messages: number;
	updatedAt: number;
}

/** One entry of a session that a search found. */
export interface SessionMatch {
	sessionId: string;
	file: string;
	title?: string;
	entryId: string;
	role: string;
	timestamp: number;
	snippet: string;
}

/** An item of the todo list a session holds. */
export interface TodoItem {
	content: string;
	status: string;
}

/** What a transcript spent. */
export interface TranscriptUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
	cost: number;
}

/** The delegations of a session: the ones that came back and the ones still at work. */
export interface Delegations {
	records: unknown[];
	pending: unknown[];
}

/** A file a tool changed, as it was before the change. */
export interface Checkpoint {
	id: string;
	tool: string;
	path: string;
	createdAt: number;
	existed: boolean;
}

/** What a session changed in one file, from before its first checkpoint to now. */
export interface CheckpointDiff {
	path: string;
	tool: string;
	patch: string;
	added: number;
	removed: number;
	created: boolean;
	deleted: boolean;
}

/** The checkpoint an undo put back. */
export interface Undone {
	undone: Checkpoint;
}

/** An entry of a directory of the workspace. */
export interface DirEntry {
	name: string;
	kind: "dir" | "file" | "other";
	size?: number;
	mtime?: number;
}

/** One directory of the workspace. */
export interface DirListing {
	path: string;
	entries: DirEntry[];
	truncated: boolean;
}

/** One text file of the workspace. */
export interface FileText {
	path: string;
	text: string;
	size: number;
	mtime: number;
}

/** A job as the workspace recorded it. */
export interface JobRecord {
	id: string;
	prompt: string;
	cwd: string;
	pid: number;
	startedAt: string;
	endedAt?: string;
	status: string;
	exitCode?: number;
	sessionId?: string;
	sessionFile?: string;
	error?: string;
}

/**
 * A job the workspace left running, or that ended: whether its process is still there, and where
 * its output went.
 */
export interface JobView extends JobRecord {
	alive: boolean;
	log: string;
}

/** The tail of a job's output. */
export interface JobLog {
	log: string;
	truncated: boolean;
}

/** One entry of a project's schedule, with whether it runs and when it runs next. */
export interface ScheduleEntry {
	id: string;
	enabled: boolean;
	nextRunAt: string;
	[key: string]: unknown;
}

/** A project's schedule. */
export interface Schedule {
	entries: ScheduleEntry[];
}

/** The `{ ok: true }` a request that changes nothing answers with. */
export interface Ack {
	ok?: boolean;
}
