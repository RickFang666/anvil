import { create } from "zustand";
import {
	ApiError,
	applyRunEvent,
	conversationFromTranscript,
	emptyConversation,
	type ApplyOnboardingInput,
	type ApprovalScope,
	type Conversation,
	type MessageMode,
	type ModelList,
	type OnboardingView,
	type OutsideAgentChoice,
	type ProjectView,
	type ProjectsView,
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
const VIEW_KEY = "anvil.view";

/** What the panel on the right shows. */
export type PanelTab = "changes" | "files" | "usage";

const PANEL_TABS: PanelTab[] = ["changes", "files", "usage"];

/** Which area the app shows: the conversation, or the gateway console. */
export type View = "chat" | "gateway";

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

function storedView(): View {
	return stored(VIEW_KEY) === "gateway" ? "gateway" : "chat";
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
	cliInstalled?: boolean;
	install?: string;
	installCommand?: { command: string; args: string[] };
	signIn?: string;
	signInCommand?: { command: string; args: string[] };
};

export function agentInfo(choice: OutsideAgentChoice): AgentInfo {
	return choice as AgentInfo;
}

/** Whether an outside agent is ready to run in this workspace. Older servers list only configured agents. */
function agentConfigured(choice: OutsideAgentChoice): boolean {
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

/** The outside agent a session was recorded with, when it is one this workspace still configures. */
function outsideAgentOf(model: unknown, agents: OutsideAgentChoice[]): string | undefined {
	if (typeof model !== "object" || model === null) return undefined;
	const record = model as { provider?: unknown; model?: unknown };
	if (record.provider !== "acp" || typeof record.model !== "string") return undefined;
	return agents.some((choice) => choice.name === record.model && agentConfigured(choice)) ? record.model : undefined;
}

/** Keeps the address bar on the session that is open, so a reload or a link comes back to it. */
function syncUrl(sessionId: string | undefined): void {
	const url = new URL(window.location.href);
	if (sessionId === undefined) url.searchParams.delete("session");
	else url.searchParams.set("session", sessionId);
	url.searchParams.delete("run");
	window.history.replaceState(null, "", url);
}

interface ClientState {
	server?: ServerState;
	sessions: SessionSummary[];
	models?: ModelList;
	/** The outside agents the server knows: configured ones, and on newer servers local ones it could add. */
	agents: OutsideAgentChoice[];
	/** The outside agent the next run drives, or undefined for Anvil's own agent. */
	agent?: string;
	/** The projects the server knows, most recently opened first. */
	projects: ProjectView[];
	/** The project sessions and runs belong to. */
	currentProject?: ProjectView;
	/** What the server found on this machine for connecting a model; absent on older servers. */
	onboarding?: OnboardingView;
	/** Whether the person skipped onboarding for now. Local to this page. */
	onboardingDismissed: boolean;
	/** Whether the demo-workspace banner was dismissed. Local to this page. */
	demoDismissed: boolean;
	conversation: Conversation;
	/** The run this client follows, while it follows one. */
	runId?: string;
	loading: boolean;
	/** What went wrong outside a run, for a banner. */
	notice?: string;
	model?: string;
	permissionMode?: string;
	sidebar: boolean;
	panel: boolean;
	panelTab: PanelTab;
	view: View;
	bootstrap(): Promise<void>;
	refreshSessions(): Promise<void>;
	/** Re-reads the local agents, keeping the picked one when it is still there. */
	refreshAgents(): Promise<void>;
	/** Configures an installed outside agent for this workspace and picks it for the next run. */
	addAgent(name: string): Promise<void>;
	/** Installs a missing agent's CLI or adapter. Throws with the installer's output when it fails. */
	installAgent(name: string): Promise<void>;
	refreshProjects(): Promise<void>;
	/** Switches the server to the project at `path` and starts a fresh session in it. */
	openProject(path: string): Promise<void>;
	/** Switches the server to a recent project and starts a fresh session in it. */
	selectProject(id: string): Promise<void>;
	/** Drops a project from the recent list. Its files are not touched. */
	removeProject(id: string): Promise<void>;
	/** Looks for providers on this machine again. */
	refreshOnboarding(): Promise<void>;
	/** Applies the picked providers and agents; resolves once the workspace serves real models. */
	applyOnboarding(input: ApplyOnboardingInput): Promise<void>;
	dismissOnboarding(): void;
	dismissDemo(): void;
	openSession(id: string): Promise<void>;
	newSession(): void;
	reload(): Promise<void>;
	send(text: string, mode?: MessageMode): Promise<void>;
	stop(): Promise<void>;
	answerApproval(id: string, decision: "allow" | "deny", scope?: ApprovalScope, comment?: string): Promise<void>;
	answerAsk(id: string, answer?: string): Promise<void>;
	setModel(model: string | undefined): void;
	setPermissionMode(mode: string | undefined): void;
	setAgent(agent: string | undefined): void;
	toggleSidebar(): void;
	togglePanel(): void;
	setPanelTab(tab: PanelTab): void;
	setView(view: View): void;
	dismissNotice(): void;
}

/** The stream this client follows, so a second one replaces the first instead of racing it. */
let follower: AbortController | undefined;
let started = false;

async function follow(runId: string, controller: AbortController): Promise<void> {
	try {
		await client.followRun(
			runId,
			0,
			(event, seq) => {
				useStore.setState((state) => ({ conversation: applyRunEvent(state.conversation, event, seq) }));
			},
			controller.signal,
		);
	} catch (error) {
		if (!controller.signal.aborted) useStore.setState({ notice: messageOf(error) });
	}
	if (follower !== controller) return;
	follower = undefined;
	const sessionId = useStore.getState().conversation.sessionId;
	useStore.setState({ runId: undefined });
	syncUrl(sessionId);
	void useStore.getState().refreshSessions();
}

function attach(runId: string): void {
	follower?.abort();
	const controller = new AbortController();
	follower = controller;
	useStore.setState((state) => ({
		runId,
		conversation: { ...state.conversation, status: "running", lastSeq: 0 },
	}));
	void follow(runId, controller);
}

function detach(): void {
	follower?.abort();
	follower = undefined;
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

async function fetchWorkspace(): Promise<WorkspaceSnapshot> {
	const [server, sessions, models, agentList, projects, onboarding] = await Promise.all([
		client.state(),
		client.sessions(),
		optional(() => client.models()),
		optional(() => client.agents()),
		optional(() => client.projects()),
		optional(() => client.onboarding()),
	]);
	return { server, sessions, models, agents: agentList?.agents ?? [], projects, onboarding };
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
	return {
		server,
		sessions,
		agents,
		...(models === undefined ? {} : { models }),
		...(projects === undefined ? {} : { projects: projects.projects, currentProject: projects.current }),
		...(onboarding === undefined ? {} : { onboarding }),
		model,
		permissionMode: state.permissionMode ?? server.permissionMode,
		...(state.agent !== undefined && !agents.some((choice) => choice.name === state.agent && agentConfigured(choice))
			? { agent: undefined }
			: {}),
	};
}

/**
 * Follows the project the server just switched to: the old conversation is let go at once, so no
 * stale session or run lingers while the new project's state, sessions, models and agents load.
 */
async function enterProject(project: ProjectView, projects: ProjectView[]): Promise<void> {
	detach();
	syncUrl(undefined);
	useStore.setState({
		projects,
		currentProject: project,
		conversation: emptyConversation(),
		runId: undefined,
		loading: false,
		notice: undefined,
		agent: undefined,
		onboardingDismissed: false,
	});
	try {
		const snapshot = await fetchWorkspace();
		useStore.setState({ ...workspacePatch(snapshot, useStore.getState()), loading: false });
	} catch (error) {
		useStore.setState({ notice: messageOf(error) });
	}
}

export const useStore = create<ClientState>((set, get) => ({
	sessions: [],
	agents: [],
	projects: [],
	onboardingDismissed: false,
	demoDismissed: false,
	conversation: emptyConversation(),
	loading: true,
	sidebar: flag(SIDEBAR_KEY, true),
	panel: flag(PANEL_KEY, false),
	panelTab: storedTab(),
	view: storedView(),
	...(stored(MODEL_KEY) === undefined ? {} : { model: stored(MODEL_KEY) }),
	...(stored(MODE_KEY) === undefined ? {} : { permissionMode: stored(MODE_KEY) }),

	async bootstrap() {
		if (started) return;
		started = true;
		let snapshot: WorkspaceSnapshot;
		try {
			snapshot = await fetchWorkspace();
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
			return;
		}
		set({ ...workspacePatch(snapshot, get()), loading: false });
		const params = new URLSearchParams(window.location.search);
		const session = params.get("session");
		const run = params.get("run");
		if (session !== null && session !== "") await get().openSession(session);
		else if (run !== null && run !== "") attach(run);
	},

	async refreshSessions() {
		try {
			set({ sessions: await client.sessions() });
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async refreshAgents() {
		const list = await optional(() => client.agents());
		if (list === undefined) return;
		set((state) => {
			const agents = list.agents;
			const keep = state.agent !== undefined && agents.some((choice) => choice.name === state.agent);
			return { agents, ...(state.agent !== undefined && !keep ? { agent: undefined } : {}) };
		});
	},

	async addAgent(name) {
		await client.addAgent(name);
		const list = await optional(() => client.agents());
		set({ ...(list === undefined ? {} : { agents: list.agents }), agent: name });
	},

	async installAgent(name) {
		const result: unknown = await client.installAgent(name);
		const list = await optional(() => client.agents());
		if (list !== undefined) {
			set((state) => {
				const agents = list.agents;
				const keep = state.agent !== undefined && agents.some((choice) => choice.name === state.agent);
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
		const { project, projects } = await client.openProject(path);
		await enterProject(project, projects);
	},

	async selectProject(id) {
		const { project, projects } = await client.selectProject(id);
		await enterProject(project, projects);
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
			snapshot = await fetchWorkspace();
		} catch {
			snapshot = undefined;
		}
		const patch = snapshot === undefined ? {} : workspacePatch(snapshot, get());
		remember(MODEL_KEY, result.model);
		// The chosen model wins over whatever default the refreshed workspace reports.
		set({
			...patch,
			onboarding: snapshot?.onboarding ?? result.onboarding,
			model: result.model,
			onboardingDismissed: false,
		});
	},

	dismissOnboarding() {
		set({ onboardingDismissed: true });
	},

	dismissDemo() {
		set({ demoDismissed: true });
	},

	async openSession(id) {
		if (id === "") {
			get().newSession();
			return;
		}
		detach();
		set({ loading: true, notice: undefined, runId: undefined });
		try {
			const runs = await client.runs();
			const running = runs.find((run) => run.status === "running" && run.sessionId === id);
			const transcript = await client.sessionTranscript(id);
			set({
				conversation: conversationFromTranscript(transcript, running === undefined ? {} : { before: running.startedAt }),
				// A session an outside agent recorded reopens with that agent chosen, when it still exists.
				agent: outsideAgentOf(transcript.model, get().agents),
				loading: false,
			});
			syncUrl(id);
			if (running !== undefined) attach(running.id);
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
		}
	},

	newSession() {
		detach();
		set({ conversation: emptyConversation(), runId: undefined, notice: undefined, loading: false, agent: undefined });
		syncUrl(undefined);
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
		if (trimmed === "") return;
		const state = get();
		set({ notice: undefined });
		if (state.runId !== undefined) {
			try {
				await client.sendMessage(state.runId, trimmed, mode ?? "steer");
			} catch (error) {
				set({ notice: messageOf(error) });
			}
			return;
		}
		try {
			// An outside agent takes over the open session's transcript when one is named, so switching
			// agents mid-session hands the conversation to the newly picked agent.
			const resume = state.conversation.sessionId === undefined ? {} : { resume: state.conversation.sessionId };
			const { runId } = await client.startRun({
				prompt: trimmed,
				...(state.agent === undefined
					? state.model === undefined
						? {}
						: { model: state.model }
					: { agent: state.agent }),
				...resume,
				...(state.permissionMode === undefined ? {} : { permissionMode: state.permissionMode }),
			});
			attach(runId);
		} catch (error) {
			// A session another run holds is not refused: the client joins the run that holds it.
			const running =
				error instanceof ApiError && error.status === 409
					? (error.body as { runningRunId?: unknown } | undefined)?.runningRunId
					: undefined;
			if (typeof running === "string" && state.conversation.sessionId !== undefined) {
				await get().openSession(state.conversation.sessionId);
				return;
			}
			set({ notice: messageOf(error) });
		}
	},

	async stop() {
		const runId = get().runId;
		if (runId === undefined) return;
		try {
			await client.cancelRun(runId);
		} catch (error) {
			set({ notice: messageOf(error) });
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
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async answerAsk(id, answer) {
		const runId = get().runId;
		if (runId === undefined) return;
		try {
			await client.answerAsk(runId, id, answer);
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

	setView(view) {
		remember(VIEW_KEY, view);
		set({ view });
	},

	dismissNotice() {
		set({ notice: undefined });
	},
}));
