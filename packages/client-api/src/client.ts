/**
 * Every route of the control API, as one method of the client: what it asks for, what it sends and
 * what it reads back.
 */

import { parseRunEvent, type RunEvent } from "./events.ts";
import type { Transport } from "./transport.ts";
import type {
	Ack,
	Checkpoint,
	CheckpointDiff,
	Delegations,
	DirListing,
	FileText,
	JobLog,
	JobRecord,
	JobView,
	RunStarted,
	RunSummary,
	Schedule,
	ServerState,
	SessionMatch,
	SessionSummary,
	StartRun,
	TodoItem,
	TranscriptUsage,
	Undone,
} from "./types.ts";

/** What a path segment or a query value may be in a URL as it is; every other byte is percent-encoded. */
function segment(value: string): string {
	return encodeURIComponent(value);
}

export interface ControlClient {
	/** What the server is: its workspace, the model and the mode a run starts with, and its sessions. */
	state(signal?: AbortSignal): Promise<ServerState>;
	/** Starts a run and answers with the id to follow it by. */
	startRun(input: StartRun, signal?: AbortSignal): Promise<RunStarted>;
	/** The runs the server keeps, newest first. */
	runs(signal?: AbortSignal): Promise<RunSummary[]>;
	run(id: string, signal?: AbortSignal): Promise<RunSummary>;
	/** Follows a run from `since` on: every frame after the sequence it names, until the run ends. */
	followRun(id: string, since: number, onEvent: (event: RunEvent, seq: number) => void, signal: AbortSignal): Promise<void>;
	cancelRun(id: string, signal?: AbortSignal): Promise<Ack>;
	answerApproval(run: string, approval: string, decision: "allow" | "deny", signal?: AbortSignal): Promise<Ack>;
	/** Answers a question a run asked. No answer is an answer of its own: the run goes on without one. */
	answerAsk(run: string, question: string, answer?: string, signal?: AbortSignal): Promise<Ack>;
	/** The sessions on disk, newest first. */
	sessions(signal?: AbortSignal): Promise<SessionSummary[]>;
	/** The entries of the sessions that hold `query`. */
	searchSessions(query: string, signal?: AbortSignal): Promise<SessionMatch[]>;
	/** Follows the events a session keeps appending, from the index `since` on. */
	followSession(id: string, since: number, onEvent: (event: unknown, index: number) => void, signal: AbortSignal): Promise<void>;
	sessionTodos(id: string, signal?: AbortSignal): Promise<TodoItem[]>;
	sessionDelegations(id: string, signal?: AbortSignal): Promise<Delegations>;
	/** What a session's transcript spent, or nothing when it holds no answer yet. */
	sessionUsage(id: string, signal?: AbortSignal): Promise<TranscriptUsage | null>;
	/** What a session's writes and edits recorded, oldest first. */
	checkpoints(session: string, signal?: AbortSignal): Promise<Checkpoint[]>;
	/** What a session changed in every file it touched, from before its first checkpoint to now. */
	checkpointDiffs(session: string, signal?: AbortSignal): Promise<CheckpointDiff[]>;
	/** Puts a file back the way it was: the newest checkpoint of the session, or the one named. */
	undoCheckpoint(session: string, id?: string, signal?: AbortSignal): Promise<Undone>;
	/** One directory of the workspace. */
	files(path: string, signal?: AbortSignal): Promise<DirListing>;
	/** One text file of the workspace. */
	file(path: string, signal?: AbortSignal): Promise<FileText>;
	/** The jobs of the workspace, newest first. */
	jobs(signal?: AbortSignal): Promise<JobView[]>;
	job(id: string, signal?: AbortSignal): Promise<JobView>;
	jobLog(id: string, signal?: AbortSignal): Promise<JobLog>;
	cancelJob(id: string, signal?: AbortSignal): Promise<JobRecord>;
	/** The schedule of the workspace, with what runs and when it runs next. */
	schedule(signal?: AbortSignal): Promise<Schedule>;
	gatewayHealth(signal?: AbortSignal): Promise<unknown>;
	gatewayModels(signal?: AbortSignal): Promise<unknown>;
	gatewayUsage(signal?: AbortSignal): Promise<unknown>;
	gatewayPool(signal?: AbortSignal): Promise<unknown>;
	/** Refreshes the key of one pooled account, or of all of them. */
	refreshPool(id?: string, signal?: AbortSignal): Promise<unknown>;
}

/** The control API as one object, over whatever transport reaches the server. */
export function createClient(transport: Transport): ControlClient {
	const get = <T>(path: string, signal?: AbortSignal): Promise<T> => transport.json("GET", path, undefined, signal) as Promise<T>;
	const post = <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => transport.json("POST", path, body, signal) as Promise<T>;

	return {
		state: (signal) => get("/api/state", signal),
		startRun: (input, signal) => post("/api/runs", input, signal),
		runs: (signal) => get("/api/runs", signal),
		run: (id, signal) => get(`/api/runs/${segment(id)}`, signal),
		followRun: async (id, since, onEvent, signal) => {
			await transport.stream(`/api/runs/${segment(id)}/stream`, since, (frame) => {
				onEvent(parseRunEvent(frame.event, frame.data), frame.id);
			}, signal);
		},
		cancelRun: (id, signal) => post(`/api/runs/${segment(id)}/cancel`, undefined, signal),
		answerApproval: (run, approval, decision, signal) =>
			post(`/api/runs/${segment(run)}/approvals/${segment(approval)}`, { decision }, signal),
		answerAsk: (run, question, answer, signal) =>
			post(`/api/runs/${segment(run)}/asks/${segment(question)}`, answer === undefined ? {} : { answer }, signal),
		sessions: (signal) => get("/api/sessions", signal),
		searchSessions: (query, signal) => get(`/api/sessions?q=${segment(query)}`, signal),
		followSession: async (id, since, onEvent, signal) => {
			await transport.stream(`/api/sessions/${segment(id)}/tail`, since, (frame) => {
				onEvent(JSON.parse(frame.data), frame.id);
			}, signal);
		},
		sessionTodos: (id, signal) => get(`/api/sessions/${segment(id)}/todos`, signal),
		sessionDelegations: (id, signal) => get(`/api/sessions/${segment(id)}/delegations`, signal),
		sessionUsage: (id, signal) => get(`/api/sessions/${segment(id)}/usage`, signal),
		checkpoints: (session, signal) => get(`/api/checkpoints?session=${segment(session)}`, signal),
		checkpointDiffs: (session, signal) => get(`/api/checkpoints/diff?session=${segment(session)}`, signal),
		undoCheckpoint: (session, id, signal) =>
			post("/api/checkpoints/undo", id === undefined ? { session } : { session, id }, signal),
		files: (path, signal) => get(`/api/files?path=${segment(path)}`, signal),
		file: (path, signal) => get(`/api/file?path=${segment(path)}`, signal),
		jobs: (signal) => get("/api/jobs", signal),
		job: (id, signal) => get(`/api/jobs/${segment(id)}`, signal),
		jobLog: (id, signal) => get(`/api/jobs/${segment(id)}/log`, signal),
		cancelJob: (id, signal) => post(`/api/jobs/${segment(id)}/cancel`, undefined, signal),
		schedule: (signal) => get("/api/schedule", signal),
		gatewayHealth: (signal) => get("/api/gateway/health", signal),
		gatewayModels: (signal) => get("/api/gateway/models", signal),
		gatewayUsage: (signal) => get("/api/gateway/usage", signal),
		gatewayPool: (signal) => get("/api/gateway/pool", signal),
		refreshPool: (id, signal) => post("/api/gateway/pool/refresh", id === undefined ? {} : { id }, signal),
	};
}
