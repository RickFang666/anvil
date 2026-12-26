import { create } from "zustand";
import {
	ApiError,
	applyRunEvent,
	conversationFromTranscript,
	emptyConversation,
	type ApprovalScope,
	type Conversation,
	type MessageMode,
	type ModelList,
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

/** What the panel on the right shows. */
export type PanelTab = "changes" | "files" | "usage";

const PANEL_TABS: PanelTab[] = ["changes", "files", "usage"];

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
	bootstrap(): Promise<void>;
	refreshSessions(): Promise<void>;
	openSession(id: string): Promise<void>;
	newSession(): void;
	reload(): Promise<void>;
	send(text: string, mode?: MessageMode): Promise<void>;
	stop(): Promise<void>;
	answerApproval(id: string, decision: "allow" | "deny", scope?: ApprovalScope, comment?: string): Promise<void>;
	answerAsk(id: string, answer?: string): Promise<void>;
	setModel(model: string | undefined): void;
	setPermissionMode(mode: string | undefined): void;
	toggleSidebar(): void;
	togglePanel(): void;
	setPanelTab(tab: PanelTab): void;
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

export const useStore = create<ClientState>((set, get) => ({
	sessions: [],
	conversation: emptyConversation(),
	loading: true,
	sidebar: flag(SIDEBAR_KEY, true),
	panel: flag(PANEL_KEY, false),
	panelTab: storedTab(),
	...(stored(MODEL_KEY) === undefined ? {} : { model: stored(MODEL_KEY) }),
	...(stored(MODE_KEY) === undefined ? {} : { permissionMode: stored(MODE_KEY) }),

	async bootstrap() {
		if (started) return;
		started = true;
		try {
			const [server, sessions, models] = await Promise.all([
				client.state(),
				client.sessions(),
				client.models().catch(() => undefined),
			]);
			set((state) => ({
				server,
				sessions,
				...(models === undefined ? {} : { models }),
				model: state.model ?? models?.default ?? server.model,
				permissionMode: state.permissionMode ?? server.permissionMode,
				loading: false,
			}));
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
			return;
		}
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
		set({ conversation: emptyConversation(), runId: undefined, notice: undefined, loading: false });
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
			const { runId } = await client.startRun({
				prompt: trimmed,
				...(state.conversation.sessionId === undefined ? {} : { resume: state.conversation.sessionId }),
				...(state.model === undefined ? {} : { model: state.model }),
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

	dismissNotice() {
		set({ notice: undefined });
	},
}));
