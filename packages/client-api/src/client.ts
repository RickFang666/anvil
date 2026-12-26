/**
 * Every route of the control API, as one method of the client: what it asks for, what it sends and
 * what it reads back.
 */

import { parseRunEvent, type RunEvent } from "./events.ts";
import type { Transport } from "./transport.ts";
import type {
	Ack,
	ApplyOnboardingInput,
	ApplyOnboardingResult,
	ApprovalAnswer,
	Checkpoint,
	CheckpointDiff,
	CreateProjectInput,
	Delegations,
	DirListing,
	FileText,
	GatewayAgentsView,
	GitCommitResult,
	GitDiffResult,
	CommitMessageSuggestion,
	GitPrInput,
	GitPrResult,
	GitPushResult,
	GitStatus,
	GatewayConfigInput,
	GatewayConfigSaveResult,
	GatewayConfigView,
	GatewayPoolRefreshResult,
	GatewayPoolView,
	GatewayReloadResult,
	GatewayUsageView,
	JobLog,
	JobRecord,
	JobView,
	ModelList,
	NeedsYouView,
	OnboardingView,
	OutsideAgentChoice,
	ProjectCreated,
	ProjectView,
	ProjectsView,
	QueuedMessageAck,
	MessageMode,
	RestoreAgentResult,
	RouteAgentResult,
	RunStarted,
	RunSummary,
	Schedule,
	ScheduleInput,
	ServerState,
	SessionMatch,
	SessionRenamed,
	SessionSummary,
	SessionTranscript,
	StartRun,
	TerminalRunInput,
	TerminalRunResult,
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
	/** The outside agents the workspace configured, which `startRun` may name with `agent`. */
	agents(signal?: AbortSignal): Promise<{ agents: OutsideAgentChoice[] }>;
	/** Adds a known outside agent to the project's configuration. */
	addAgent(name: string, signal?: AbortSignal): Promise<{ ok: true; agents: OutsideAgentChoice[] }>;
	/** Installs a known outside agent's CLI. */
	installAgent(name: string, signal?: AbortSignal): Promise<{ ok: boolean; output?: string }>;
	/** The projects the UI knows and which one is active. */
	projects(signal?: AbortSignal): Promise<ProjectsView>;
	/** Registers a directory as a project and switches the workspace to it. */
	openProject(path: string, signal?: AbortSignal): Promise<{ project: ProjectView; projects: ProjectView[] }>;
	/** Creates a new folder under a parent folder (a git repository unless `git` is false) and opens it as the active project. */
	createProject(input: CreateProjectInput, signal?: AbortSignal): Promise<ProjectCreated>;
	/** Switches the workspace to a project already in the registry. */
	selectProject(id: string, signal?: AbortSignal): Promise<{ project: ProjectView; projects: ProjectView[] }>;
	/** Forgets a project that is not the active one. */
	removeProject(id: string, signal?: AbortSignal): Promise<{ ok: true; projects: ProjectView[] }>;
	/** What onboarding shows: locally found providers, known agents, the gateway and the active project. */
	onboarding(signal?: AbortSignal): Promise<OnboardingView>;
	/** Writes the chosen providers and agents into the project and starts or reloads the gateway. */
	applyOnboarding(input: ApplyOnboardingInput, signal?: AbortSignal): Promise<ApplyOnboardingResult>;
	/** The runs the server keeps, newest first. */
	runs(signal?: AbortSignal): Promise<RunSummary[]>;
	/** Finished runs the workspace remembers from earlier server runs, newest first. */
	runHistory(signal?: AbortSignal): Promise<RunSummary[]>;
	/** Everything waiting for the person: pending approvals and questions, and runs that just ended. */
	needsYou(signal?: AbortSignal): Promise<NeedsYouView>;
	run(id: string, signal?: AbortSignal): Promise<RunSummary>;
	/** Follows a run from `since` on: every frame after the sequence it names, until the run ends. */
	followRun(id: string, since: number, onEvent: (event: RunEvent, seq: number) => void, signal: AbortSignal): Promise<void>;
	cancelRun(id: string, signal?: AbortSignal): Promise<Ack>;
	/** Queues a message on a run that is at work: `steer` turns the run, `followUp` waits for the turn it is in. */
	sendMessage(run: string, text: string, mode?: MessageMode, signal?: AbortSignal): Promise<QueuedMessageAck>;
	/** Removes a follow-up message that is still queued on a run, when the server supports it. */
	removeQueuedMessage(run: string, message: string, signal?: AbortSignal): Promise<Ack>;
	answerApproval(
		run: string,
		approval: string,
		decision: "allow" | "deny",
		answer?: ApprovalAnswer,
		signal?: AbortSignal,
	): Promise<Ack>;
	/** Answers a question a run asked. No answer is an answer of its own: the run goes on without one. */
	answerAsk(run: string, question: string, answer?: string, signal?: AbortSignal): Promise<Ack>;
	/** The sessions on disk, newest first. */
	sessions(signal?: AbortSignal): Promise<SessionSummary[]>;
	/** Gives a session a new title and answers with the session as the list now shows it. */
	renameSession(id: string, title: string, signal?: AbortSignal): Promise<SessionRenamed>;
	/** The entries of the sessions that hold `query`. */
	searchSessions(query: string, signal?: AbortSignal): Promise<SessionMatch[]>;
	/** The branch of a session, from its root to the entry named, or to its leaf. */
	sessionTranscript(id: string, entry?: string, signal?: AbortSignal): Promise<SessionTranscript>;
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
	/** Adds an entry to the schedule and answers with the whole schedule. */
	scheduleAdd(entry: ScheduleInput, signal?: AbortSignal): Promise<Schedule>;
	/** Removes an entry of the schedule and answers with the whole schedule. */
	scheduleRemove(id: string, signal?: AbortSignal): Promise<Schedule>;
	/** Switches an entry of the schedule on or off and answers with the whole schedule. */
	scheduleSetEnabled(id: string, enabled: boolean, signal?: AbortSignal): Promise<Schedule>;
	/** The git status of the workspace, or of the session's directory (its worktree) when named. */
	gitStatus(session?: string, signal?: AbortSignal): Promise<GitStatus>;
	/** Every uncommitted change with its unified patch, for the workspace or the session named. */
	gitDiff(session?: string, signal?: AbortSignal): Promise<GitDiffResult>;
	/** Stages everything in the session's directory and commits it with `message`. */
	gitCommit(message: string, session?: string, signal?: AbortSignal): Promise<GitCommitResult>;
	/** Pushes the session's branch to origin. */
	gitPush(session?: string, signal?: AbortSignal): Promise<GitPushResult>;
	/** Opens a pull request for the session's branch with `gh`, or answers with the command to run by hand. */
	gitPr(input: GitPrInput, signal?: AbortSignal): Promise<GitPrResult>;
	/** Drafts a commit message from the session's uncommitted changes with the workspace's model. */
	suggestCommitMessage(session?: string, signal?: AbortSignal): Promise<CommitMessageSuggestion>;
	/** Runs one command in the session's directory (its worktree), or the workspace's when no session is named. */
	runTerminal(input: TerminalRunInput, signal?: AbortSignal): Promise<TerminalRunResult>;
	/** The models a run may name: what the gateway serves, or the one the server was started with. */
	models(signal?: AbortSignal): Promise<ModelList>;
	gatewayHealth(signal?: AbortSignal): Promise<unknown>;
	gatewayModels(signal?: AbortSignal): Promise<unknown>;
	gatewayUsage(signal?: AbortSignal): Promise<GatewayUsageView>;
	gatewayPool(signal?: AbortSignal): Promise<GatewayPoolView>;
	/** Refreshes the key of one pooled account, or of all of them. */
	refreshPool(id?: string, signal?: AbortSignal): Promise<GatewayPoolRefreshResult>;
	/** The gateway's config file as the console shows it, with provider presets and whether it is running. */
	gatewayConfig(signal?: AbortSignal): Promise<GatewayConfigView>;
	/** Saves the gateway config file, applying it live when the gateway is running. */
	saveGatewayConfig(input: GatewayConfigInput, signal?: AbortSignal): Promise<GatewayConfigSaveResult>;
	/** The agents that can be routed through the gateway, whether each is routed, and the models it serves. */
	gatewayAgents(signal?: AbortSignal): Promise<GatewayAgentsView>;
	/** Points one agent's own configuration at the gateway with the given model. */
	routeGatewayAgent(name: string, model: string, signal?: AbortSignal): Promise<RouteAgentResult>;
	/** Puts back what a route changed in one agent's configuration. */
	restoreGatewayAgent(name: string, signal?: AbortSignal): Promise<RestoreAgentResult>;
	/** Asks the running gateway to re-read its config file. */
	reloadGateway(signal?: AbortSignal): Promise<GatewayReloadResult>;
}

/** The control API as one object, over whatever transport reaches the server. */
export function createClient(transport: Transport): ControlClient {
	const get = <T>(path: string, signal?: AbortSignal): Promise<T> => transport.json("GET", path, undefined, signal) as Promise<T>;
	const post = <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => transport.json("POST", path, body, signal) as Promise<T>;
	const put = <T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> => transport.json("PUT", path, body, signal) as Promise<T>;

	return {
		state: (signal) => get("/api/state", signal),
		startRun: (input, signal) => post("/api/runs", input, signal),
		agents: (signal) => get("/api/agents", signal),
		addAgent: (name, signal) => post("/api/agents/add", { name }, signal),
		installAgent: (name, signal) => post("/api/agents/install", { name }, signal),
		projects: (signal) => get("/api/projects", signal),
		openProject: (path, signal) => post("/api/projects", { path }, signal),
		createProject: (input, signal) => post("/api/projects/create", input, signal),
		selectProject: (id, signal) => post("/api/projects/select", { id }, signal),
		removeProject: (id, signal) =>
			transport.json("DELETE", `/api/projects/${segment(id)}`, undefined, signal) as Promise<{
				ok: true;
				projects: ProjectView[];
			}>,
		onboarding: (signal) => get("/api/onboarding", signal),
		applyOnboarding: (input, signal) => post("/api/onboarding/apply", input, signal),
		runs: (signal) => get("/api/runs", signal),
		runHistory: (signal) => get("/api/runs/history", signal),
		needsYou: (signal) => get("/api/needs-you", signal),
		run: (id, signal) => get(`/api/runs/${segment(id)}`, signal),
		followRun: async (id, since, onEvent, signal) => {
			await transport.stream(`/api/runs/${segment(id)}/stream`, since, (frame) => {
				onEvent(parseRunEvent(frame.event, frame.data), frame.id);
			}, signal);
		},
		cancelRun: (id, signal) => post(`/api/runs/${segment(id)}/cancel`, undefined, signal),
		sendMessage: (run, text, mode, signal) =>
			post(`/api/runs/${segment(run)}/messages`, mode === undefined ? { text } : { text, mode }, signal),
		removeQueuedMessage: (run, message, signal) =>
			transport.json("DELETE", `/api/runs/${segment(run)}/queue/${segment(message)}`, undefined, signal) as Promise<Ack>,
		answerApproval: (run, approval, decision, answer, signal) =>
			post(
				`/api/runs/${segment(run)}/approvals/${segment(approval)}`,
				{
					decision,
					...(answer?.scope === undefined ? {} : { scope: answer.scope }),
					...(answer?.comment === undefined ? {} : { comment: answer.comment }),
				},
				signal,
			),
		answerAsk: (run, question, answer, signal) =>
			post(`/api/runs/${segment(run)}/asks/${segment(question)}`, answer === undefined ? {} : { answer }, signal),
		sessions: (signal) => get("/api/sessions", signal),
		// The transport sends a JSON body with POST and PUT only, so this names the POST alias of the rename route.
		renameSession: (id, title, signal) => post(`/api/sessions/${segment(id)}/rename`, { title }, signal),
		searchSessions: (query, signal) => get(`/api/sessions?q=${segment(query)}`, signal),
		sessionTranscript: (id, entry, signal) =>
			get(`/api/sessions/${segment(id)}/transcript${entry === undefined ? "" : `?entry=${segment(entry)}`}`, signal),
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
		scheduleAdd: (entry, signal) => post("/api/schedule", entry, signal),
		scheduleRemove: (id, signal) =>
			transport.json("DELETE", `/api/schedule/${segment(id)}`, undefined, signal) as Promise<Schedule>,
		scheduleSetEnabled: (id, enabled, signal) => post(`/api/schedule/${segment(id)}/enabled`, { enabled }, signal),
		gitStatus: (session, signal) =>
			get(session === undefined ? "/api/git/status" : `/api/git/status?session=${segment(session)}`, signal),
		gitDiff: (session, signal) =>
			get(session === undefined ? "/api/git/diff" : `/api/git/diff?session=${segment(session)}`, signal),
		gitCommit: (message, session, signal) =>
			post("/api/git/commit", session === undefined ? { message } : { message, session }, signal),
		gitPush: (session, signal) => post("/api/git/push", session === undefined ? {} : { session }, signal),
		gitPr: (input, signal) =>
			post(
				"/api/git/pr",
				{
					...(input.title === undefined ? {} : { title: input.title }),
					...(input.body === undefined ? {} : { body: input.body }),
					...(input.base === undefined ? {} : { base: input.base }),
					...(input.draft === undefined ? {} : { draft: input.draft }),
					...(input.session === undefined ? {} : { session: input.session }),
				},
				signal,
			),
		suggestCommitMessage: (session, signal) =>
			post("/api/git/commit-message", session === undefined ? {} : { session }, signal),
		runTerminal: (input, signal) =>
			post(
				"/api/terminal/run",
				{
					command: input.command,
					...(input.session === undefined ? {} : { session: input.session }),
					...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
				},
				signal,
			),
		models: (signal) => get("/api/models", signal),
		gatewayHealth: (signal) => get("/api/gateway/health", signal),
		gatewayModels: (signal) => get("/api/gateway/models", signal),
		gatewayUsage: (signal) => get("/api/gateway/usage", signal),
		gatewayPool: (signal) => get("/api/gateway/pool", signal),
		refreshPool: (id, signal) => post("/api/gateway/pool/refresh", id === undefined ? {} : { id }, signal),
		gatewayConfig: (signal) => get("/api/gateway/config", signal),
		saveGatewayConfig: (input, signal) => put("/api/gateway/config", input, signal),
		gatewayAgents: (signal) => get("/api/gateway/agents", signal),
		routeGatewayAgent: (name, model, signal) => post(`/api/gateway/agents/${segment(name)}/route`, { model }, signal),
		restoreGatewayAgent: (name, signal) => post(`/api/gateway/agents/${segment(name)}/restore`, undefined, signal),
		reloadGateway: (signal) => post("/api/gateway/reload", undefined, signal),
	};
}
