import { create } from "zustand";
import {
	ApiError,
	applyRunEvent,
	conversationFromTranscript,
	emptyConversation,
	type ApplyOnboardingInput,
	type ApprovalScope,
	type Conversation,
	type CreateProjectInput,
	type MessageMode,
	type ModelList,
	type NeedsYouItem,
	type OnboardingView,
	type OutsideAgentChoice,
	type ProjectView,
	type ProjectsView,
	type QueuedMessage,
	type RunEvent,
	type RunSummary,
	type ServerState,
	type SessionSummary,
} from "@anvil-agent/client-api";
import { client } from "./client.ts";
import { messageOf } from "./hooks.ts";

const MODEL_KEY = "anvil.model";
const MODE_KEY = "anvil.permissionMode";
const SIDEBAR_KEY = "anvil.sidebar";
const PANEL_KEY = "anvil.panel";
const TAB_KEY = "anvil.panelTab";
const TABS_KEY = "anvil.tabs";
const QUEUE_FOLLOWUPS_KEY = "anvil.queueFollowUps";
const AGENT_KEY = "anvil.agent";
const ONBOARDING_KEY = "anvil.onboarding.dismissed";
const DEMO_KEY = "anvil.demo.dismissed";

/** How often the client asks what needs the person while the app is open. */
const NEEDS_YOU_POLL_MS = 5_000;

/** How long the stream waits before each reconnect attempt, in order. Three tries at most. */
const RECONNECT_DELAYS = [500, 1500, 4000];

/** What the panel on the right shows. */
export type PanelTab = "changes" | "files" | "usage" | "terminal";

const PANEL_TABS: PanelTab[] = ["changes", "files", "usage", "terminal"];

/** Which page the app shows: the conversation, the gateway console or the automations page. Not persisted. */
export type Page = "chat" | "gateway" | "automations" | "settings";

/** A review comment pinned to one line of a changed file. Kept per session until sent to the agent or cleared. */
export interface DiffAnnotation {
	id: string;
	path: string;
	line: number;
	text: string;
}

/** A thread the next message starts a new thread from: the whole thread, or one message of it. */
export interface ForkFrom {
	sessionId: string;
	entryId?: string;
	title?: string;
}

/** Why switching projects was refused: a run is still active on the server. */
export interface ProjectSwitchBlocked {
	message: string;
}

/** Which step of the first-run flow onboarding opens on. */
export type OnboardingStep = "project" | "executor" | "model";

/** The prompt `Send to agent` puts in the composer for a list of review comments. */
export function annotationsPrompt(annotations: readonly Pick<DiffAnnotation, "path" | "line" | "text">[]): string {
	const lines = annotations.map(
		(annotation) => `- ${annotation.path}:${annotation.line} — ${annotation.text.trim().replace(/\s*\n\s*/g, " ")}`,
	);
	return `Please address these review comments:\n\n${lines.join("\n")}`;
}

/** The annotations of every session but one, without touching the others. */
function withoutSession(
	annotations: Record<string, DiffAnnotation[]>,
	sessionId: string,
): Record<string, DiffAnnotation[]> {
	const next = { ...annotations };
	delete next[sessionId];
	return next;
}

/** A fresh id for a review comment. */
function annotationId(): string {
	return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** What sending a message answered: it reached the run, or why it did not. */
export interface SendResult {
	ok: boolean;
	error?: string;
}

/**
 * What the New thread dialog hands to `startThread`: an optional name, executor and first message.
 * A thread with no first message opens as an empty conversation with the composer ready.
 */
export interface NewThreadInput {
	title?: string;
	prompt?: string;
	/** The outside agent to drive, or undefined for Anvil's own agent. */
	agent?: string;
	model?: string;
	/** Start in a new git worktree on its own branch (Anvil's own agent only). */
	worktree?: boolean;
}

function stored(key: string): string | undefined {
	try {
		const value = window.localStorage.getItem(key);
		return value === null || value === "" ? undefined : value;
	} catch {
		return undefined;
	}
}

function remember(key: string, value: string | undefined): void {
	try {
		if (value === undefined) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch {
		// A browser that refuses storage still works: the choice lasts as long as the page does.
	}
}

function flag(key: string, fallback: boolean): boolean {
	const value = stored(key);
	return value === undefined ? fallback : value === "1";
}

function storedTab(): PanelTab {
	return PANEL_TABS.find((tab) => tab === stored(TAB_KEY)) ?? "changes";
}

/** The tab ids a previous visit left open, in order; malformed or non-string entries are dropped. */
function storedTabs(): string[] {
	const raw = stored(TABS_KEY);
	if (raw === undefined) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const tabs: string[] = [];
		for (const value of parsed) {
			if (typeof value === "string" && value !== "" && !tabs.includes(value)) tabs.push(value);
		}
		return tabs;
	} catch {
		return [];
	}
}

/** Writes the open tabs for the next reload; no tabs removes the entry instead of storing an empty list. */
function rememberTabs(tabs: readonly string[]): void {
	remember(TABS_KEY, tabs.length === 0 ? undefined : JSON.stringify(tabs));
}

/** The tab list with `id` appended when it is not open yet; the same list when it already is. */
function withTab(tabs: string[], id: string): string[] {
	return tabs.includes(id) ? tabs : [...tabs, id];
}

/**
 * An outside agent as newer servers describe it: whether it is configured for this workspace, whether
 * its CLI or ACP adapter is installed, and how to add or install it. Older servers send only the name
 * and description of the agents they configured, so every extra field stays optional.
 */
export type AgentInfo = OutsideAgentChoice & {
	title?: string;
	configured?: boolean;
	installed?: boolean;
	adapterInstalled?: boolean;
	cliInstalled?: boolean;
	install?: string;
	installCommand?: { command: string; args: string[] };
	signIn?: string;
	signInCommand?: { command: string; args: string[] };
	docs?: string;
};

export function agentInfo(choice: OutsideAgentChoice): AgentInfo {
	return choice as AgentInfo;
}

/** Whether an outside agent is ready to run in this workspace. Older servers list only configured agents. */
export function agentConfigured(choice: OutsideAgentChoice): boolean {
	return agentInfo(choice).configured !== false;
}

/** What a resolved install answer says went wrong, when it says so instead of failing the request. */
function installFailureOf(result: unknown): string | undefined {
	if (typeof result !== "object" || result === null) return undefined;
	const record = result as { ok?: unknown; error?: unknown; message?: unknown; output?: unknown };
	const failed = record.ok === false || (typeof record.error === "string" && record.error.trim() !== "");
	if (!failed) return undefined;
	const text =
		typeof record.error === "string" && record.error.trim() !== ""
			? record.error
			: typeof record.message === "string" && record.message.trim() !== ""
				? record.message
				: "Install failed";
	const output = typeof record.output === "string" ? record.output.trim() : "";
	return output === "" ? text : `${text}\n${output}`;
}

/** The executor a session's transcript records, as information only: the next message still uses `agent`. */
export type RecordedExecutor = { kind: "agent"; name: string } | { kind: "anvil" };

function recordedExecutorOf(model: unknown): RecordedExecutor | undefined {
	if (typeof model !== "object" || model === null) return undefined;
	const record = model as { provider?: unknown; model?: unknown };
	if (record.provider === "acp" && typeof record.model === "string" && record.model !== "") {
		return { kind: "agent", name: record.model };
	}
	if (typeof record.provider === "string" && record.provider !== "") return { kind: "anvil" };
	return undefined;
}

/**
 * Keeps the address bar on what is open, so a reload or a link comes back to it: the session and the
 * run being followed. Clearing `run` is explicit — a caller that only names the session drops it.
 */
function syncUrl(sessionId: string | undefined, runId?: string): void {
	const url = new URL(window.location.href);
	if (sessionId === undefined) url.searchParams.delete("session");
	else url.searchParams.set("session", sessionId);
	if (runId === undefined) url.searchParams.delete("run");
	else url.searchParams.set("run", runId);
	window.history.replaceState(null, "", url);
}

/** The needs-you items that still show: finished and failed runs stay until dismissed. */
export function visibleNeedsYou(items: NeedsYouItem[], dismissed: Record<string, true>): NeedsYouItem[] {
	return items.filter((item) => !((item.kind === "finished" || item.kind === "failed") && dismissed[item.id] === true));
}

/**
 * What actually waits for a decision: pending approvals and questions. Finished and failed runs are
 * news for the drawer's "Recently ended" section, never part of the Needs you badge count.
 */
export function actionableNeedsYou(items: NeedsYouItem[], dismissed: Record<string, true>): NeedsYouItem[] {
	return visibleNeedsYou(items, dismissed).filter((item) => item.kind === "approval" || item.kind === "ask");
}

interface ClientState {
	server?: ServerState;
	sessions: SessionSummary[];
	models?: ModelList;
	/** The outside agents the server knows: configured ones, and on newer servers local ones it could add. */
	agents: OutsideAgentChoice[];
	/** The outside agent the next run drives, or undefined for Anvil's own agent. Persisted as the default executor. */
	agent?: string;
	/** The executor the open session's transcript records, shown as information rather than as the next executor. */
	recordedExecutor?: RecordedExecutor;
	/** The projects the server knows, most recently opened first. */
	projects: ProjectView[];
	/** The project sessions and runs belong to. */
	currentProject?: ProjectView;
	/** What the server found on this machine for connecting a model; absent on older servers. */
	onboarding?: OnboardingView;
	/** Whether the person skipped onboarding. Persisted so a reload or a project switch keeps it skipped. */
	onboardingDismissed: boolean;
	/** The step onboarding should open on, when it was reopened from the composer. */
	onboardingStart?: OnboardingStep;
	/** Whether the demo-workspace banner was dismissed. Local to this page. */
	demoDismissed: boolean;
	conversation: Conversation;
	/** Session ids open as tabs, in tab order. Persisted so a reload restores the ones still in the workspace. */
	openTabs: string[];
	/** The run this client follows, while it follows one. Kept after a lost connection so Stop still works. */
	runId?: string;
	/** True while the stream is reconnecting after a drop. */
	reconnecting: boolean;
	/** Follow-up messages waiting for the turn to end, shown as cards above the composer. */
	queued: QueuedMessage[];
	/** The runs the server keeps, as last read; used to show which sessions are working. */
	runs: RunSummary[];
	/** What the server says needs the person: pending approvals and questions, and recently ended runs. */
	needsYou: NeedsYouItem[];
	/** Finished and failed items the person put away. Local to this page. */
	needsYouDismissed: Record<string, true>;
	/** Whether the gateway answers, for the sidebar's status dot. */
	gatewayRunning?: boolean;
	loading: boolean;
	/** What went wrong outside a run, for a banner. */
	notice?: string;
	model?: string;
	permissionMode?: string;
	sidebar: boolean;
	panel: boolean;
	panelTab: PanelTab;
	page: Page;
	/** What is typed in the composer. Shared through the store so review comments and palettes can place text in it. */
	draft: string;
	/** A file the Files tab should open at once (set when a change card's Open is pressed). */
	pendingFile?: { path: string; at: number };
	/** Review comments pinned to changed lines, per session. */
	annotations: Record<string, DiffAnnotation[]>;
	/** The thread the next new run forks from, set by Fork in the header or Branch from here on a row. */
	forkFrom?: ForkFrom;
	/** Whether the next new run starts in its own git worktree (Anvil's own agent only). Reset after a send. */
	worktreeNext: boolean;
	/** Whether Enter queues a follow-up while a run works (Ctrl+Enter steers); false swaps the two. Persisted. */
	queueFollowUps: boolean;
	/** Title the next new thread starts with, when the person named it in the New thread dialog. */
	pendingTitle?: string;
	/** Whether the New thread dialog is open. */
	newThreadOpen: boolean;
	/** Whether the command palette is open. */
	paletteOpen: boolean;
	/** Whether the Needs you inbox is open. */
	needsYouOpen: boolean;
	/** Whether the Add project dialog is open. */
	addProjectOpen: boolean;
	/** Set when Add project was opened from the New thread dialog: adding a project reopens that dialog. */
	newThreadAfterAddProject: boolean;
	/** Bumped when the palette asks for the project switcher to open. */
	projectSwitcherTick: number;
	/** Bumped when the palette asks for the executor picker to open. */
	executorPickerTick: number;
	/** Set when switching projects was refused because a run is still active. */
	projectSwitchBlocked?: ProjectSwitchBlocked;
	bootstrap(): Promise<void>;
	refreshSessions(): Promise<void>;
	refreshRuns(): Promise<void>;
	/** Re-reads the local agents, keeping the picked one when it is still there. */
	refreshAgents(): Promise<void>;
	/** Configures an installed outside agent for this workspace and picks it for the next run. */
	addAgent(name: string): Promise<void>;
	/** Installs a missing agent's CLI or adapter. Throws with the installer's output when it fails. */
	installAgent(name: string): Promise<void>;
	refreshProjects(): Promise<void>;
	/** Switches the server to the project at `path` and starts a fresh session in it. */
	openProject(path: string): Promise<void>;
	/** Creates a new folder under a parent folder and opens it as the active project. */
	createProject(input: CreateProjectInput): Promise<void>;
	/** Switches the server to a recent project and starts a fresh session in it. */
	selectProject(id: string): Promise<void>;
	/** Drops a project from the recent list. Its files are not touched. */
	removeProject(id: string): Promise<void>;
	/** Looks for providers on this machine again. */
	refreshOnboarding(): Promise<void>;
	/** Applies the picked providers and agents; resolves once the workspace serves real models. */
	applyOnboarding(input: ApplyOnboardingInput): Promise<void>;
	dismissOnboarding(): void;
	/** Shows onboarding again, optionally opening on a given step (the composer opens it on the model step). */
	reopenOnboarding(start?: OnboardingStep): void;
	dismissDemo(): void;
	openSession(id: string): Promise<void>;
	newSession(): void;
	/**
	 * Closes the tab. When it was the active one, the tab to its left (or the new last tab) opens, and
	 * with no tabs left a fresh thread starts. A run the tab held keeps going either way.
	 */
	closeTab(id: string): void;
	/** Moves to the next or previous open tab, wrapping around. Does nothing with fewer than two tabs. */
	cycleTab(direction: 1 | -1): void;
	/** Starts a fresh thread in the current project, optionally with a name, executor and first message. */
	startThread(input: NewThreadInput): Promise<SendResult>;
	reload(): Promise<void>;
	send(text: string, mode?: MessageMode): Promise<SendResult>;
	/** Steers a queued follow-up into the run now. */
	sendQueuedNow(id: string): Promise<SendResult>;
	/** Removes a queued follow-up; a server that cannot remove it still hides it locally. */
	removeQueued(id: string): Promise<SendResult>;
	stop(): Promise<void>;
	answerApproval(id: string, decision: "allow" | "deny", scope?: ApprovalScope, comment?: string): Promise<void>;
	answerAsk(id: string, answer?: string): Promise<void>;
	/** Re-reads what needs the person. */
	pollNeedsYou(): Promise<void>;
	/** Re-reads whether the gateway is running. */
	refreshGatewayStatus(): Promise<void>;
	/** Puts a finished or failed item away. */
	dismissNeedsYou(id: string): void;
	/** Opens the session (and run) a needs-you item belongs to. */
	openNeedsYouItem(item: NeedsYouItem): void;
	setModel(model: string | undefined): void;
	setPermissionMode(mode: string | undefined): void;
	setAgent(agent: string | undefined): void;
	toggleSidebar(): void;
	togglePanel(): void;
	setPanelTab(tab: PanelTab): void;
	setPage(page: Page): void;
	dismissNotice(): void;
	/** Replaces the top banner text, or clears it with `undefined`. */
	setNotice(notice: string | undefined): void;
	setDraft(draft: string): void;
	/** Opens a file in the Files tab of the panel, opening the panel when it is closed. */
	openFile(path: string): void;
	/** Clears the pending file once the Files tab has opened it. */
	consumePendingFile(): void;
	addAnnotation(sessionId: string, annotation: { path: string; line: number; text: string }): void;
	removeAnnotation(sessionId: string, id: string): void;
	clearAnnotations(sessionId: string): void;
	/** Turns the session's review comments into a composer draft and clears them. Does not send. */
	sendAnnotations(sessionId: string): void;
	setForkFrom(fork: ForkFrom | undefined): void;
	setWorktreeNext(value: boolean): void;
	setQueueFollowUps(value: boolean): void;
	setPaletteOpen(open: boolean): void;
	setNeedsYouOpen(open: boolean): void;
	setAddProjectOpen(open: boolean): void;
	setNewThreadOpen(open: boolean): void;
	requestProjectSwitcher(): void;
	openExecutorPicker(): void;
	dismissProjectSwitchBlocked(): void;
	/** Opens the thread (and run) that is still working, from the blocked-project banner. */
	openRunningTask(): void;
	/** Stops the run that holds the workspace, from the blocked-project banner. */
	stopRunningTask(): Promise<void>;
	/** Opens a running run by id: its session when it has one, the run's stream otherwise. */
	openRunningRun(runId: string, sessionId?: string): void;
}

/** The stream this client follows, so a second one replaces the first instead of racing it. */
let follower: AbortController | undefined;
let started = false;
let pollTimer: number | undefined;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const onAbort = (): void => {
			window.clearTimeout(timer);
			resolve();
		};
		const timer = window.setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Follows a run's stream. A dropped stream is retried with backoff from the last frame seen, keeping
 * the run id so Stop and answers still reach the run; only a run that ended (or one the server no
 * longer knows) is let go.
 */
async function follow(runId: string, controller: AbortController): Promise<void> {
	let attempt = 0;
	let ended = false;
	let knownSession = useStore.getState().conversation.sessionId;
	const onEvent = (event: RunEvent, seq: number): void => {
		useStore.setState((state) => {
			const conversation = applyRunEvent(state.conversation, event, seq);
			let queued = state.queued;
			if (event.kind === "queue" && event.message.mode === "followUp" && !queued.some((message) => message.id === event.message.id)) {
				queued = [...queued, event.message];
			}
			if (event.kind === "end") queued = [];
			// The first frame after a retry means the stream is back: the Reconnecting notice can go.
			return { conversation, queued, ...(state.reconnecting ? { reconnecting: false } : {}) };
		});
		if (event.kind === "end") ended = true;
		const sessionId = useStore.getState().conversation.sessionId;
		if (sessionId !== undefined && sessionId !== knownSession) {
			knownSession = sessionId;
			syncUrl(sessionId, runId);
			// A fresh thread learns its session id from the run's frames: it joins the tabs as the active one.
			if (follower === controller && !controller.signal.aborted) adoptTab(sessionId);
		}
	};
	for (;;) {
		try {
			await client.followRun(runId, useStore.getState().conversation.lastSeq, onEvent, controller.signal);
			if (controller.signal.aborted) return;
			// A stream that closes on its own without an end frame is a drop too: reconnect from where we got.
			if (ended || useStore.getState().conversation.status !== "running") break;
		} catch (error) {
			if (controller.signal.aborted) return;
			if (error instanceof ApiError && error.status === 404) {
				// The server no longer knows this run: nothing left to follow or stop.
				if (follower === controller) {
					follower = undefined;
					useStore.setState({
						runId: undefined,
						reconnecting: false,
						queued: [],
						notice: "The run is no longer on the server.",
					});
					syncUrl(useStore.getState().conversation.sessionId);
					void useStore.getState().refreshSessions();
					void useStore.getState().refreshRuns();
				}
				return;
			}
		}
		if (controller.signal.aborted) return;
		if (attempt >= RECONNECT_DELAYS.length) {
			// Out of retries: stop following, but keep runId so Stop and answers still reach the run.
			if (follower === controller) {
				follower = undefined;
				useStore.setState({
					reconnecting: false,
					notice: "Lost the connection to the run. You can still stop it, or reload to reconnect.",
				});
				syncUrl(useStore.getState().conversation.sessionId, runId);
			}
			return;
		}
		const delay = RECONNECT_DELAYS[attempt] ?? 0;
		attempt += 1;
		useStore.setState({ reconnecting: true });
		await sleep(delay, controller.signal);
		if (controller.signal.aborted) return;
	}
	if (follower !== controller) return;
	follower = undefined;
	useStore.setState({ runId: undefined, reconnecting: false, queued: [] });
	const sessionId = useStore.getState().conversation.sessionId;
	syncUrl(sessionId);
	void useStore.getState().refreshSessions();
	void useStore.getState().refreshRuns();
	void useStore.getState().pollNeedsYou();
}

/** Starts following a run and puts it in the address bar at once, so a reload comes back to it. */
function attach(runId: string): void {
	follower?.abort();
	const controller = new AbortController();
	follower = controller;
	useStore.setState((state) => ({
		runId,
		reconnecting: false,
		queued: [],
		conversation: { ...state.conversation, status: "running", lastSeq: 0 },
	}));
	syncUrl(useStore.getState().conversation.sessionId, runId);
	void follow(runId, controller);
	void useStore.getState().refreshRuns();
}

function detach(): void {
	follower?.abort();
	follower = undefined;
}

/**
 * Puts a session id the followed run just reported on the tab strip as the active tab: a fresh
 * thread was not in the list yet, and the conversation that now carries the id is the one on screen.
 */
function adoptTab(id: string): void {
	const { openTabs } = useStore.getState();
	const next = withTab(openTabs, id);
	if (next === openTabs) return;
	rememberTabs(next);
	useStore.setState({ openTabs: next });
}

/**
 * The runs of the workspace: the live ones the server holds, over the finished ones it remembered
 * from earlier server runs. Live entries win on the same id, and the newest start comes first.
 */
async function fetchRuns(): Promise<RunSummary[] | undefined> {
	const [live, history] = await Promise.all([optional(() => client.runs()), optional(() => client.runHistory())]);
	if (live === undefined && history === undefined) return undefined;
	const byId = new Map<string, RunSummary>();
	for (const run of history ?? []) byId.set(run.id, run);
	for (const run of live ?? []) byId.set(run.id, run);
	return [...byId.values()].sort((left, right) => right.startedAt - left.startedAt);
}

/** Loads something a server may not serve: a missing route or method reads as "unknown", not a failure. */
function optional<T>(load: () => Promise<T>): Promise<T | undefined> {
	try {
		return load().catch(() => undefined);
	} catch {
		return Promise.resolve(undefined);
	}
}

/** Everything the workspace answers about itself, as one snapshot. */
interface WorkspaceSnapshot {
	server: ServerState;
	sessions: SessionSummary[];
	models?: ModelList;
	agents: OutsideAgentChoice[];
	projects?: ProjectsView;
	onboarding?: OnboardingView;
}

async function fetchWorkspace(previousAgents: OutsideAgentChoice[] = []): Promise<WorkspaceSnapshot> {
	const [server, sessions, models, agentList, projects, onboarding] = await Promise.all([
		client.state(),
		client.sessions(),
		optional(() => client.models()),
		optional(() => client.agents()),
		optional(() => client.projects()),
		optional(() => client.onboarding()),
	]);
	// A failed agent list keeps the ones already known instead of reading as "no agents configured",
	// which would drop the persisted executor.
	return { server, sessions, models, agents: agentList?.agents ?? previousAgents, projects, onboarding };
}

/**
 * What a fresh snapshot changes in the store: the server, its sessions, models and agents, the
 * projects, the onboarding view, and a model and agent that still exist in the workspace.
 */
function workspacePatch(snapshot: WorkspaceSnapshot, state: ClientState): Partial<ClientState> {
	const { server, sessions, models, agents, projects, onboarding } = snapshot;
	const model =
		models === undefined
			? (state.model ?? server.model)
			: state.model !== undefined && models.models.some((choice) => choice.id === state.model)
				? state.model
				: models.default;
	const keepAgent = state.agent !== undefined && agents.some((choice) => choice.name === state.agent && agentConfigured(choice));
	if (state.agent !== undefined && !keepAgent) remember(AGENT_KEY, undefined);
	// Once the workspace snapshot is in, tabs whose session is gone are dropped (and forgotten for the
	// next reload); the conversation on screen stays even when the list is behind it.
	const known = new Set(sessions.map((session) => session.id));
	const active = state.conversation.sessionId;
	const openTabs = state.openTabs.filter((id) => known.has(id) || id === active);
	const tabsPruned = openTabs.length !== state.openTabs.length;
	if (tabsPruned) rememberTabs(openTabs);
	return {
		server,
		sessions,
		agents,
		...(tabsPruned ? { openTabs } : {}),
		...(models === undefined ? {} : { models }),
		...(projects === undefined ? {} : { projects: projects.projects, currentProject: projects.current }),
		...(onboarding === undefined ? {} : { onboarding, gatewayRunning: onboarding.gateway.running }),
		model,
		permissionMode: state.permissionMode ?? server.permissionMode,
		...(state.agent !== undefined && !keepAgent ? { agent: undefined } : {}),
	};
}

/**
 * Follows the project the server just switched to: the old conversation is let go at once, so no
 * stale session or run lingers while the new project's state, sessions, models and agents load.
 * The picked executor and the skipped-onboarding choice carry over.
 */
async function enterProject(project: ProjectView, projects: ProjectView[]): Promise<void> {
	detach();
	syncUrl(undefined);
	// Tabs belong to the project being left: the next project starts with none, on screen and on disk.
	rememberTabs([]);
	useStore.setState({
		projects,
		currentProject: project,
		openTabs: [],
		conversation: emptyConversation(),
		runId: undefined,
		reconnecting: false,
		queued: [],
		recordedExecutor: undefined,
		loading: false,
		notice: undefined,
		forkFrom: undefined,
		worktreeNext: false,
		pendingTitle: undefined,
		newThreadAfterAddProject: false,
		projectSwitchBlocked: undefined,
		needsYouOpen: false,
	});
	try {
		const snapshot = await fetchWorkspace(useStore.getState().agents);
		useStore.setState({ ...workspacePatch(snapshot, useStore.getState()), loading: false });
	} catch (error) {
		useStore.setState({ notice: messageOf(error) });
	}
}

export const useStore = create<ClientState>((set, get) => ({
	sessions: [],
	agents: [],
	projects: [],
	onboardingDismissed: flag(ONBOARDING_KEY, false),
	demoDismissed: flag(DEMO_KEY, false),
	openTabs: storedTabs(),
	conversation: emptyConversation(),
	reconnecting: false,
	queued: [],
	runs: [],
	needsYou: [],
	needsYouDismissed: {},
	loading: true,
	sidebar: flag(SIDEBAR_KEY, true),
	panel: flag(PANEL_KEY, false),
	panelTab: storedTab(),
	page: "chat",
	draft: "",
	annotations: {},
	worktreeNext: false,
	queueFollowUps: flag(QUEUE_FOLLOWUPS_KEY, true),
	paletteOpen: false,
	needsYouOpen: false,
	addProjectOpen: false,
	newThreadOpen: false,
	newThreadAfterAddProject: false,
	projectSwitcherTick: 0,
	executorPickerTick: 0,
	...(stored(MODEL_KEY) === undefined ? {} : { model: stored(MODEL_KEY) }),
	...(stored(MODE_KEY) === undefined ? {} : { permissionMode: stored(MODE_KEY) }),
	...(stored(AGENT_KEY) === undefined ? {} : { agent: stored(AGENT_KEY) }),

	async bootstrap() {
		if (started) return;
		started = true;
		let snapshot: WorkspaceSnapshot;
		try {
			snapshot = await fetchWorkspace(get().agents);
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
			return;
		}
		set({ ...workspacePatch(snapshot, get()), loading: false });
		const params = new URLSearchParams(window.location.search);
		const session = params.get("session");
		const run = params.get("run");
		if (session !== null && session !== "") {
			await get().openSession(session);
		} else if (run !== null && run !== "") {
			attach(run);
		} else {
			// A reload with no address lands back on a run that is still working, when there is one.
			const runs = await fetchRuns();
			if (runs !== undefined) {
				set({ runs });
				const latest = runs.find((entry) => entry.status === "running");
				if (latest !== undefined) {
					if (latest.sessionId !== undefined) await get().openSession(latest.sessionId);
					else attach(latest.id);
				}
			}
		}
		if (pollTimer === undefined) {
			pollTimer = window.setInterval(() => {
				void get().pollNeedsYou();
				void get().refreshRuns();
				void get().refreshGatewayStatus();
			}, NEEDS_YOU_POLL_MS);
		}
		void get().pollNeedsYou();
	},

	async refreshSessions() {
		try {
			set({ sessions: await client.sessions() });
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async refreshRuns() {
		const runs = await fetchRuns();
		if (runs === undefined) return;
		set({ runs });
	},

	async pollNeedsYou() {
		const view = await optional(() => client.needsYou());
		if (view === undefined) return;
		set({ needsYou: Array.isArray(view.items) ? view.items : [] });
	},

	async refreshGatewayStatus() {
		const config = await optional(() => client.gatewayConfig());
		if (config === undefined) return;
		set({ gatewayRunning: config.running });
	},

	dismissNeedsYou(id) {
		set((state) => ({ needsYouDismissed: { ...state.needsYouDismissed, [id]: true } }));
	},

	openNeedsYouItem(item) {
		set({ page: "chat" });
		if (item.sessionId !== undefined) {
			void get().openSession(item.sessionId);
			return;
		}
		attach(item.runId);
	},

	async refreshAgents() {
		const list = await optional(() => client.agents());
		if (list === undefined) return;
		set((state) => {
			const agents = list.agents;
			const keep = state.agent !== undefined && agents.some((choice) => choice.name === state.agent && agentConfigured(choice));
			if (state.agent !== undefined && !keep) remember(AGENT_KEY, undefined);
			return { agents, ...(state.agent !== undefined && !keep ? { agent: undefined } : {}) };
		});
	},

	async addAgent(name) {
		await client.addAgent(name);
		const list = await optional(() => client.agents());
		remember(AGENT_KEY, name);
		set({ ...(list === undefined ? {} : { agents: list.agents }), agent: name });
	},

	async installAgent(name) {
		const result: unknown = await client.installAgent(name);
		const list = await optional(() => client.agents());
		if (list !== undefined) {
			set((state) => {
				const agents = list.agents;
				const keep = state.agent !== undefined && agents.some((choice) => choice.name === state.agent && agentConfigured(choice));
				if (state.agent !== undefined && !keep) remember(AGENT_KEY, undefined);
				return { agents, ...(state.agent !== undefined && !keep ? { agent: undefined } : {}) };
			});
		}
		const failure = installFailureOf(result);
		if (failure !== undefined) throw new Error(failure);
	},

	async refreshProjects() {
		try {
			const view = await client.projects();
			set({ projects: view.projects, currentProject: view.current });
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async openProject(path) {
		try {
			const { project, projects } = await client.openProject(path);
			await enterProject(project, projects);
		} catch (error) {
			// A run still working holds the workspace: the app shows a banner with ways out, not just the popover.
			if (error instanceof ApiError && error.status === 409) {
				set({ projectSwitchBlocked: { message: messageOf(error) } });
			}
			throw error;
		}
	},

	async createProject(input) {
		try {
			const { project, projects } = await client.createProject(input);
			await enterProject(project, projects);
		} catch (error) {
			const message = messageOf(error);
			if (error instanceof ApiError && error.status === 409 && /run is still active/i.test(message)) {
				set({ projectSwitchBlocked: { message } });
			}
			throw error;
		}
	},

	async selectProject(id) {
		try {
			const { project, projects } = await client.selectProject(id);
			await enterProject(project, projects);
		} catch (error) {
			if (error instanceof ApiError && error.status === 409) {
				set({ projectSwitchBlocked: { message: messageOf(error) } });
			}
			throw error;
		}
	},

	async removeProject(id) {
		const result = await client.removeProject(id);
		set((state) => ({
			projects: result.projects,
			currentProject: result.projects.find((project) => project.isCurrent) ?? state.currentProject,
		}));
	},

	async refreshOnboarding() {
		set({ onboarding: await client.onboarding() });
	},

	async applyOnboarding(input) {
		const result = await client.applyOnboarding(input);
		let snapshot: WorkspaceSnapshot | undefined;
		try {
			snapshot = await fetchWorkspace(get().agents);
		} catch {
			snapshot = undefined;
		}
		const patch = snapshot === undefined ? {} : workspacePatch(snapshot, get());
		remember(MODEL_KEY, result.model);
		remember(ONBOARDING_KEY, undefined);
		// The chosen model wins over whatever default the refreshed workspace reports.
		set({
			...patch,
			onboarding: snapshot?.onboarding ?? result.onboarding,
			model: result.model,
			onboardingDismissed: false,
			onboardingStart: undefined,
		});
	},

	dismissOnboarding() {
		remember(ONBOARDING_KEY, "1");
		set({ onboardingDismissed: true, onboardingStart: undefined });
	},

	reopenOnboarding(start) {
		remember(ONBOARDING_KEY, undefined);
		set({ onboardingDismissed: false, ...(start === undefined ? {} : { onboardingStart: start }) });
		void get()
			.refreshOnboarding()
			.catch(() => undefined);
	},

	dismissDemo() {
		remember(DEMO_KEY, "1");
		set({ demoDismissed: true });
	},

	async openSession(id) {
		if (id === "") {
			get().newSession();
			return;
		}
		// Opening a thread keeps it open as a tab: appended at the end the first time, active from now on.
		const tabs = get().openTabs;
		const openTabs = withTab(tabs, id);
		if (openTabs !== tabs) rememberTabs(openTabs);
		detach();
		set({
			openTabs,
			loading: true,
			notice: undefined,
			runId: undefined,
			reconnecting: false,
			queued: [],
			recordedExecutor: undefined,
			// The old rows go at once: the timeline shows a loading state, never the last session's rows under a new title.
			conversation: emptyConversation(),
			forkFrom: undefined,
			worktreeNext: false,
			pendingTitle: undefined,
			projectSwitchBlocked: undefined,
		});
		try {
			const runs = (await fetchRuns()) ?? [];
			const running = runs.find((run) => run.status === "running" && run.sessionId === id);
			const transcript = await client.sessionTranscript(id);
			const recorded = recordedExecutorOf(transcript.model);
			// A session an outside agent recorded reopens with that agent chosen, when it is still configured;
			// otherwise the user's own executor choice stays, and the transcript's executor is shown as information.
			const selectable =
				recorded?.kind === "agent" && get().agents.some((choice) => choice.name === recorded.name && agentConfigured(choice))
					? recorded.name
					: undefined;
			if (selectable !== undefined) remember(AGENT_KEY, selectable);
			set({
				runs,
				conversation: conversationFromTranscript(transcript, running === undefined ? {} : { before: running.startedAt }),
				recordedExecutor: recorded,
				loading: false,
				...(selectable === undefined ? {} : { agent: selectable }),
			});
			syncUrl(id);
			if (running !== undefined) attach(running.id);
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
		}
	},

	newSession() {
		detach();
		set({
			conversation: emptyConversation(),
			runId: undefined,
			reconnecting: false,
			queued: [],
			recordedExecutor: undefined,
			notice: undefined,
			loading: false,
			// A fork picked before "New thread" stays: the new thread is where its prompt is sent.
			worktreeNext: false,
			pendingTitle: undefined,
			projectSwitchBlocked: undefined,
		});
		syncUrl(undefined);
	},

	closeTab(id) {
		const state = get();
		const index = state.openTabs.indexOf(id);
		if (index === -1) return;
		const openTabs = state.openTabs.filter((tab) => tab !== id);
		rememberTabs(openTabs);
		set({ openTabs });
		// Closing a tab that is not the open one only takes it off the strip; a run it holds keeps going.
		if (state.conversation.sessionId !== id) return;
		if (openTabs.length === 0) {
			get().newSession();
			return;
		}
		// The tab to the left takes over; closing the first tab falls to the new last one.
		const neighbor = index > 0 ? openTabs[index - 1] : openTabs[openTabs.length - 1];
		if (neighbor !== undefined) void get().openSession(neighbor);
	},

	cycleTab(direction) {
		const state = get();
		const { openTabs } = state;
		if (openTabs.length < 2) return;
		const active = state.conversation.sessionId;
		const index = active === undefined ? -1 : openTabs.indexOf(active);
		const next =
			index === -1
				? openTabs[direction === 1 ? 0 : openTabs.length - 1]
				: openTabs[(index + direction + openTabs.length) % openTabs.length];
		if (next === undefined || next === active) return;
		set({ page: "chat" });
		void get().openSession(next);
	},

	async startThread(input) {
		detach();
		const agent = input.agent;
		// A worktree is a git branch of its own, which only Anvil's own agent can work in.
		const worktree = input.worktree === true && agent === undefined;
		set({
			conversation: emptyConversation(),
			runId: undefined,
			reconnecting: false,
			queued: [],
			recordedExecutor: undefined,
			notice: undefined,
			loading: false,
			forkFrom: undefined,
			projectSwitchBlocked: undefined,
			agent,
			...(input.model === undefined ? {} : { model: input.model }),
			worktreeNext: worktree,
			pendingTitle: input.title?.trim() || undefined,
		});
		syncUrl(undefined);
		const prompt = input.prompt?.trim() ?? "";
		if (prompt === "") return { ok: true };
		// send() reads the picked executor, worktree flag and title from the state just set.
		return get().send(prompt);
	},

	async reload() {
		const sessionId = get().conversation.sessionId;
		if (sessionId === undefined) {
			set({ conversation: emptyConversation(), notice: undefined });
			return;
		}
		await get().openSession(sessionId);
	},

	async send(text, mode) {
		const trimmed = text.trim();
		if (trimmed === "") return { ok: true };
		const state = get();
		set({ notice: undefined });
		if (state.runId !== undefined) {
			const sendMode = mode ?? "steer";
			try {
				const ack = await client.sendMessage(state.runId, trimmed, sendMode);
				if (sendMode === "followUp" && ack !== null && typeof ack === "object" && typeof ack.id === "string") {
					const message: QueuedMessage = { id: ack.id, text: trimmed, mode: "followUp" };
					set((current) =>
						current.queued.some((entry) => entry.id === message.id) ? {} : { queued: [...current.queued, message] },
					);
				}
				return { ok: true };
			} catch (error) {
				return { ok: false, error: messageOf(error) };
			}
		}
		try {
			// An outside agent takes over the open session's transcript when one is named, so switching
			// agents mid-session hands the conversation to the newly picked agent.
			// A fork starts a new thread from the picked one (or one of its messages) instead of resuming it.
			const fork = state.forkFrom;
			const resume =
				fork !== undefined || state.conversation.sessionId === undefined
					? {}
					: { resume: state.conversation.sessionId };
			// A worktree is a git branch of its own, which only Anvil's own agent can work in.
			const worktree = state.worktreeNext && state.agent === undefined ? { worktree: true } : {};
			// A name typed in the New thread dialog titles the thread only when it starts fresh.
			const title = fork === undefined && state.conversation.sessionId === undefined ? state.pendingTitle : undefined;
			const { runId } = await client.startRun({
				prompt: trimmed,
				...(title === undefined ? {} : { title }),
				...(state.agent === undefined
					? state.model === undefined
						? {}
						: { model: state.model }
					: { agent: state.agent }),
				...resume,
				...(fork === undefined
					? {}
					: { fork: fork.sessionId, ...(fork.entryId === undefined ? {} : { forkEntry: fork.entryId }) }),
				...worktree,
				...(state.permissionMode === undefined ? {} : { permissionMode: state.permissionMode }),
			});
			if (fork !== undefined || state.worktreeNext || title !== undefined) {
				set({
					...(fork === undefined ? {} : { forkFrom: undefined }),
					...(state.worktreeNext ? { worktreeNext: false } : {}),
					...(title === undefined ? {} : { pendingTitle: undefined }),
				});
			}
			attach(runId);
			return { ok: true };
		} catch (error) {
			// A session another run holds is not refused: the client joins the run that holds it.
			const running =
				error instanceof ApiError && error.status === 409
					? (error.body as { runningRunId?: unknown } | undefined)?.runningRunId
					: undefined;
			if (typeof running === "string" && state.conversation.sessionId !== undefined) {
				await get().openSession(state.conversation.sessionId);
			}
			return { ok: false, error: messageOf(error) };
		}
	},

	async sendQueuedNow(id) {
		const state = get();
		const message = state.queued.find((entry) => entry.id === id);
		if (message === undefined) return { ok: true };
		const hide = (): void => {
			set((current) => ({ queued: current.queued.filter((entry) => entry.id !== id) }));
		};
		const runId = state.runId;
		if (runId === undefined) {
			hide();
			return { ok: true };
		}
		try {
			await client.sendMessage(runId, message.text, "steer");
			hide();
			return { ok: true };
		} catch (error) {
			return { ok: false, error: messageOf(error) };
		}
	},

	async removeQueued(id) {
		const state = get();
		const hide = (): void => {
			set((current) => ({ queued: current.queued.filter((entry) => entry.id !== id) }));
		};
		const runId = state.runId;
		if (runId === undefined) {
			hide();
			return { ok: true };
		}
		try {
			await client.removeQueuedMessage(runId, id);
			hide();
			return { ok: true };
		} catch (error) {
			// A server that cannot remove a queued message still lets the client put it away locally.
			if (error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)) {
				hide();
				return { ok: true };
			}
			return { ok: false, error: messageOf(error) };
		}
	},

	async stop() {
		const runId = get().runId;
		if (runId === undefined) return;
		try {
			await client.cancelRun(runId);
		} catch (error) {
			set({ notice: messageOf(error) });
			return;
		}
		if (follower === undefined) {
			// Not following the stream, so the end frame will not arrive: let the run go once the server says it stopped.
			await get().refreshRuns();
			const stillRunning = get().runs.some((run) => run.id === runId && run.status === "running");
			if (!stillRunning && get().runId === runId) {
				set((state) => ({
					runId: undefined,
					queued: [],
					reconnecting: false,
					conversation:
						state.conversation.status === "running" ? { ...state.conversation, status: "cancelled" } : state.conversation,
				}));
				syncUrl(get().conversation.sessionId);
				void get().refreshSessions();
			}
		}
	},

	async answerApproval(id, decision, scope, comment) {
		const runId = get().runId;
		if (runId === undefined) return;
		try {
			await client.answerApproval(runId, id, decision, {
				...(scope === undefined ? {} : { scope }),
				...(comment === undefined || comment === "" ? {} : { comment }),
			});
			void get().pollNeedsYou();
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async answerAsk(id, answer) {
		const runId = get().runId;
		if (runId === undefined) return;
		try {
			await client.answerAsk(runId, id, answer);
			void get().pollNeedsYou();
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	setModel(model) {
		remember(MODEL_KEY, model);
		set({ model });
	},

	setPermissionMode(mode) {
		remember(MODE_KEY, mode);
		set({ permissionMode: mode });
	},

	setAgent(agent) {
		const next =
			agent !== undefined && get().agents.some((choice) => choice.name === agent && agentConfigured(choice))
				? agent
				: undefined;
		remember(AGENT_KEY, next);
		set({ agent: next });
	},

	toggleSidebar() {
		set((state) => {
			const sidebar = !state.sidebar;
			remember(SIDEBAR_KEY, sidebar ? "1" : "0");
			return { sidebar };
		});
	},

	togglePanel() {
		set((state) => {
			const panel = !state.panel;
			remember(PANEL_KEY, panel ? "1" : "0");
			return { panel };
		});
	},

	setPanelTab(panelTab) {
		remember(TAB_KEY, panelTab);
		set({ panelTab });
	},

	setPage(page) {
		set({ page });
	},

	dismissNotice() {
		set({ notice: undefined });
	},

	setNotice(notice) {
		set({ notice });
	},

	setDraft(draft) {
		set({ draft });
	},

	openFile(path) {
		remember(PANEL_KEY, "1");
		remember(TAB_KEY, "files");
		set({ panel: true, panelTab: "files", pendingFile: { path, at: Date.now() } });
	},

	consumePendingFile() {
		set({ pendingFile: undefined });
	},

	addAnnotation(sessionId, annotation) {
		const text = annotation.text.trim();
		if (text === "") return;
		const entry: DiffAnnotation = { id: annotationId(), path: annotation.path, line: annotation.line, text };
		set((state) => ({
			annotations: { ...state.annotations, [sessionId]: [...(state.annotations[sessionId] ?? []), entry] },
		}));
	},

	removeAnnotation(sessionId, id) {
		set((state) => {
			const current = state.annotations[sessionId];
			if (current === undefined) return {};
			const left = current.filter((annotation) => annotation.id !== id);
			return { annotations: left.length === 0 ? withoutSession(state.annotations, sessionId) : { ...state.annotations, [sessionId]: left } };
		});
	},

	clearAnnotations(sessionId) {
		set((state) => (state.annotations[sessionId] === undefined ? {} : { annotations: withoutSession(state.annotations, sessionId) }));
	},

	sendAnnotations(sessionId) {
		const annotations = get().annotations[sessionId] ?? [];
		if (annotations.length === 0) return;
		const prompt = annotationsPrompt(annotations);
		const current = get().draft;
		const draft = current.trim() === "" ? prompt : `${current.replace(/\s+$/, "")}\n\n${prompt}`;
		set((state) => ({ draft, annotations: withoutSession(state.annotations, sessionId) }));
	},

	setForkFrom(fork) {
		set({ forkFrom: fork });
	},

	setWorktreeNext(value) {
		set({ worktreeNext: value });
	},

	setQueueFollowUps(value) {
		remember(QUEUE_FOLLOWUPS_KEY, value ? "1" : "0");
		set({ queueFollowUps: value });
	},

	setPaletteOpen(open) {
		set({ paletteOpen: open });
	},

	setNeedsYouOpen(open) {
		set({ needsYouOpen: open });
	},

	setAddProjectOpen(open) {
		set({ addProjectOpen: open });
	},

	setNewThreadOpen(open) {
		set({ newThreadOpen: open });
	},

	requestProjectSwitcher() {
		remember(SIDEBAR_KEY, "1");
		set((state) => ({ sidebar: true, projectSwitcherTick: state.projectSwitcherTick + 1 }));
	},

	openExecutorPicker() {
		set((state) => ({ executorPickerTick: state.executorPickerTick + 1 }));
	},

	dismissProjectSwitchBlocked() {
		set({ projectSwitchBlocked: undefined });
	},

	openRunningRun(runId, sessionId) {
		set({ page: "chat", projectSwitchBlocked: undefined });
		if (sessionId !== undefined) {
			void get().openSession(sessionId);
			return;
		}
		attach(runId);
	},

	openRunningTask() {
		const state = get();
		const active = state.runs.find((run) => run.status === "running");
		const runId = state.runId ?? active?.id;
		if (runId === undefined) {
			set({ projectSwitchBlocked: undefined });
			return;
		}
		const sessionId = state.runId !== undefined ? state.conversation.sessionId : active?.sessionId;
		state.openRunningRun(runId, sessionId);
	},

	async stopRunningTask() {
		const state = get();
		const active = state.runs.find((run) => run.status === "running");
		if (state.runId !== undefined) {
			await get().stop();
		} else if (active !== undefined) {
			try {
				await client.cancelRun(active.id);
			} catch (error) {
				set({ notice: messageOf(error) });
				return;
			}
		}
		await get().refreshRuns();
		if (!get().runs.some((run) => run.status === "running")) set({ projectSwitchBlocked: undefined });
	},
}));
