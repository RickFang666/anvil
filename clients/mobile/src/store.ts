import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import {
	ApiError,
	applyRunEvent,
	conversationFromTranscript,
	createClient,
	emptyConversation,
	type ApprovalScope,
	type ControlClient,
	type Conversation,
	type GatewayPoolView,
	type GatewayUsageView,
	type MessageMode,
	type ModelList,
	type ServerState,
	type SessionMatch,
	type SessionSummary,
} from "@anvil-agent/client-api";
import { messageOf } from "./format.ts";
import { claimPairing, type PairClaim } from "./pairing.ts";
import { mobileTransport } from "./transport.ts";

const CONNECTION_KEY = "anvil.mobile.connection";
const MODEL_KEY = "anvil.mobile.model";
const MODE_KEY = "anvil.mobile.permissionMode";

/** Where the phone reaches a server, as the Connect screen asks for it. */
export interface Connection {
	base: string;
	token?: string;
	/** The name this phone was paired under; absent for a connection that only carries a token. */
	deviceName?: string;
}

/** What the Gateway screen shows: what answered, and what did not. */
export interface GatewaySnapshot {
	health?: unknown;
	healthError?: string;
	pool?: GatewayPoolView;
	poolError?: string;
	usage?: GatewayUsageView;
	usageError?: string;
}

/** A server address as a URL: `http://` when no scheme was typed, and no trailing slash. */
export function normalizeBase(input: string): string {
	const trimmed = input.trim();
	if (trimmed === "") return "";
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
	return withScheme.replace(/\/+$/, "");
}

function parseConnection(raw: string): Connection | undefined {
	try {
		const value: unknown = JSON.parse(raw);
		if (typeof value !== "object" || value === null) return undefined;
		const base = (value as { base?: unknown }).base;
		const token = (value as { token?: unknown }).token;
		const deviceName = (value as { deviceName?: unknown }).deviceName;
		if (typeof base !== "string" || base === "") return undefined;
		return {
			base,
			...(typeof token === "string" && token !== "" ? { token } : {}),
			...(typeof deviceName === "string" && deviceName !== "" ? { deviceName } : {}),
		};
	} catch {
		return undefined;
	}
}

function remember(key: string, value: string | undefined): void {
	const write = value === undefined ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, value);
	void write.catch(() => undefined);
}

/** The run another request holds, when the server refused a start with 409. */
function runningRunOf(error: unknown): string | undefined {
	if (!(error instanceof ApiError) || error.status !== 409) return undefined;
	const body = error.body as { runningRunId?: unknown } | null | undefined;
	return typeof body?.runningRunId === "string" ? body.runningRunId : undefined;
}

function clientFor(connection: Connection): ControlClient {
	return createClient(
		mobileTransport({ base: connection.base, ...(connection.token === undefined ? {} : { token: connection.token }) }),
	);
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How many times a dropped run stream is rejoined before the client gives up and says so. */
const FOLLOW_RETRIES = 5;

interface MobileState {
	/** Whether the connection remembered in storage has been read. */
	hydrated: boolean;
	connection?: Connection;
	connecting: boolean;
	/** True while the remembered connection is being retried on start, before the Connect screen shows. */
	reconnecting: boolean;
	connectError?: string;
	server?: ServerState;
	sessions: SessionSummary[];
	models?: ModelList;
	conversation: Conversation;
	/** The run this client follows, while it follows one. */
	runId?: string;
	/** Loading a session's transcript. */
	loading: boolean;
	/** What went wrong outside a run, for a banner. */
	notice?: string;
	model?: string;
	permissionMode?: string;
	hydrate(): Promise<void>;
	connect(base: string, token?: string): Promise<boolean>;
	/** Claims a pairing code for a device token, tests it against /api/state, and remembers the connection. */
	pair(base: string, code: string, name?: string): Promise<boolean>;
	clearConnectError(): void;
	disconnect(): Promise<void>;
	refreshSessions(): Promise<void>;
	refreshModels(): Promise<void>;
	openSession(id: string): Promise<void>;
	newSession(): void;
	reload(): Promise<void>;
	send(text: string, mode?: MessageMode): Promise<void>;
	stop(): Promise<void>;
	answerApproval(id: string, decision: "allow" | "deny", scope?: ApprovalScope, comment?: string): Promise<void>;
	answerAsk(id: string, answer?: string): Promise<void>;
	searchSessions(query: string, signal?: AbortSignal): Promise<SessionMatch[]>;
	gatewaySnapshot(signal?: AbortSignal): Promise<GatewaySnapshot | undefined>;
	setModel(model: string | undefined): void;
	setPermissionMode(mode: string | undefined): void;
	dismissNotice(): void;
}

/** The client of the current connection, rebuilt whenever another server is connected. */
let client: ControlClient | undefined;
/** The stream this client follows, so a second one replaces the first instead of racing it. */
let follower: AbortController | undefined;

async function follow(runId: string, controller: AbortController): Promise<void> {
	const current = client;
	if (current === undefined) return;
	let failures = 0;
	while (!controller.signal.aborted && client === current) {
		try {
			// The frames the conversation already holds are skipped, so a rejoin loses nothing.
			const since = useStore.getState().conversation.lastSeq;
			await current.followRun(
				runId,
				since,
				(event, seq) => {
					useStore.setState((state) => ({ conversation: applyRunEvent(state.conversation, event, seq) }));
				},
				controller.signal,
			);
			break;
		} catch (error) {
			if (controller.signal.aborted) return;
			// A refusal (an unknown run, a bad token) will not get better by asking again.
			if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
				useStore.setState({ notice: messageOf(error) });
				break;
			}
			failures += 1;
			if (failures >= FOLLOW_RETRIES) {
				useStore.setState({ notice: messageOf(error) });
				break;
			}
			// A phone loses its network in pockets and elevators; rejoin from the last frame seen.
			await delay(Math.min(1000 * 2 ** (failures - 1), 8000));
		}
	}
	if (follower !== controller) return;
	follower = undefined;
	// A stream can close without its end frame (a restarted server); the run's record says how it ended.
	if (useStore.getState().conversation.status === "running") {
		try {
			const summary = await current.run(runId);
			if (summary.status !== "running") {
				useStore.setState((state) => ({
					conversation: {
						...state.conversation,
						status: summary.status,
						...(summary.sessionId === undefined ? {} : { sessionId: summary.sessionId }),
						...(summary.error === undefined ? {} : { error: summary.error }),
					},
				}));
			}
		} catch {
			// Leave the conversation as the frames left it.
		}
	}
	useStore.setState({ runId: undefined });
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

/** Reads the server's state, sessions and models into the store; the state call is the connection test. */
async function loadServer(next: ControlClient): Promise<void> {
	const server = await next.state();
	const [sessions, models] = await Promise.all([next.sessions(), next.models().catch(() => undefined)]);
	useStore.setState((state) => ({
		server,
		sessions,
		models,
		model: state.model ?? models?.default ?? server.model,
		permissionMode: state.permissionMode ?? server.permissionMode,
		conversation: emptyConversation(),
		runId: undefined,
		loading: false,
		notice: undefined,
	}));
}

export const useStore = create<MobileState>((set, get) => ({
	hydrated: false,
	connecting: false,
	reconnecting: false,
	sessions: [],
	conversation: emptyConversation(),
	loading: false,

	async hydrate() {
		if (get().hydrated) return;
		let connection: Connection | undefined;
		let model: string | undefined;
		let permissionMode: string | undefined;
		try {
			const [raw, storedModel, storedMode] = await Promise.all([
				AsyncStorage.getItem(CONNECTION_KEY),
				AsyncStorage.getItem(MODEL_KEY),
				AsyncStorage.getItem(MODE_KEY),
			]);
			if (raw !== null && raw !== "") connection = parseConnection(raw);
			model = storedModel === null || storedModel === "" ? undefined : storedModel;
			permissionMode = storedMode === null || storedMode === "" ? undefined : storedMode;
		} catch {
			// Storage the phone refuses still leaves a working app: the connection is asked for again.
		}
		set({
			hydrated: true,
			...(model === undefined ? {} : { model }),
			...(permissionMode === undefined ? {} : { permissionMode }),
		});
		if (connection === undefined) return;
		const next = clientFor(connection);
		client = next;
		set({ connection, connecting: true, reconnecting: true, connectError: undefined });
		try {
			await loadServer(next);
			set({ connecting: false, reconnecting: false });
		} catch (error) {
			// Keep the remembered connection so the Connect screen comes prefilled, and say what failed.
			client = undefined;
			set({ connecting: false, reconnecting: false, connectError: messageOf(error) });
		}
	},

	async connect(baseInput, tokenInput) {
		const base = normalizeBase(baseInput);
		if (base === "") {
			set({ connectError: "Enter the server's address, for example http://192.168.1.10:8788" });
			return false;
		}
		const token = tokenInput === undefined ? undefined : tokenInput.trim();
		const connection: Connection = { base, ...(token === undefined || token === "" ? {} : { token }) };
		const next = clientFor(connection);
		set({ connecting: true, connectError: undefined });
		try {
			await loadServer(next);
		} catch (error) {
			set({ connecting: false, connectError: messageOf(error) });
			return false;
		}
		detach();
		client = next;
		try {
			await AsyncStorage.setItem(CONNECTION_KEY, JSON.stringify(connection));
		} catch {
			// The connection still lasts as long as the app does.
		}
		set({ connection, connecting: false, connectError: undefined });
		return true;
	},

	async pair(baseInput, codeInput, nameInput) {
		const base = normalizeBase(baseInput);
		if (base === "") {
			set({ connectError: "Enter the server's address, for example http://192.168.1.10:8788" });
			return false;
		}
		const code = codeInput.trim();
		if (code === "") {
			set({ connectError: "Enter the pairing code shown by `anvil ui --pair`, for example ABCD-EFGH" });
			return false;
		}
		const name = (nameInput ?? "").trim();
		set({ connecting: true, connectError: undefined });
		let claim: PairClaim;
		try {
			claim = await claimPairing(base, code, name === "" ? "Phone" : name);
		} catch (error) {
			set({ connecting: false, connectError: messageOf(error) });
			return false;
		}
		const connection: Connection = { base, token: claim.token, deviceName: claim.device.name };
		const next = clientFor(connection);
		try {
			// The device token is tested the way a typed token is: /api/state must answer before it is kept.
			await loadServer(next);
		} catch (error) {
			set({ connecting: false, connectError: messageOf(error) });
			return false;
		}
		detach();
		client = next;
		try {
			await AsyncStorage.setItem(CONNECTION_KEY, JSON.stringify(connection));
		} catch {
			// The connection still lasts as long as the app does.
		}
		set({ connection, connecting: false, connectError: undefined });
		return true;
	},

	clearConnectError() {
		set({ connectError: undefined });
	},

	async disconnect() {
		detach();
		client = undefined;
		try {
			await AsyncStorage.removeItem(CONNECTION_KEY);
		} catch {
			// Nothing remembered is nothing to forget.
		}
		set({
			connection: undefined,
			server: undefined,
			sessions: [],
			models: undefined,
			conversation: emptyConversation(),
			runId: undefined,
			loading: false,
			notice: undefined,
			connectError: undefined,
			connecting: false,
			reconnecting: false,
		});
	},

	async refreshSessions() {
		const current = client;
		if (current === undefined) return;
		try {
			set({ sessions: await current.sessions() });
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async refreshModels() {
		const current = client;
		if (current === undefined) return;
		try {
			const models = await current.models();
			set((state) => ({ models, model: state.model ?? models.default ?? state.server?.model }));
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async openSession(id) {
		if (id === "") {
			get().newSession();
			return;
		}
		const current = client;
		if (current === undefined) return;
		detach();
		set({ loading: true, notice: undefined, runId: undefined, conversation: emptyConversation() });
		try {
			const runs = await current.runs();
			const running = runs.find((run) => run.status === "running" && run.sessionId === id);
			const transcript = await current.sessionTranscript(id);
			// Another session was opened, or the phone disconnected, while the transcript was on its way.
			if (client !== current) return;
			set({
				conversation: conversationFromTranscript(transcript, running === undefined ? {} : { before: running.startedAt }),
				loading: false,
			});
			if (running !== undefined) attach(running.id);
		} catch (error) {
			set({ loading: false, notice: messageOf(error) });
		}
	},

	newSession() {
		detach();
		set({ conversation: emptyConversation(), runId: undefined, notice: undefined, loading: false });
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
		const current = client;
		if (current === undefined) return;
		const state = get();
		set({ notice: undefined });
		if (state.runId !== undefined) {
			try {
				await current.sendMessage(state.runId, trimmed, mode ?? "steer");
			} catch (error) {
				set({ notice: messageOf(error) });
			}
			return;
		}
		try {
			const { runId } = await current.startRun({
				prompt: trimmed,
				...(state.conversation.sessionId === undefined ? {} : { resume: state.conversation.sessionId }),
				...(state.model === undefined ? {} : { model: state.model }),
				...(state.permissionMode === undefined ? {} : { permissionMode: state.permissionMode }),
			});
			attach(runId);
		} catch (error) {
			// A session another run holds is not refused: the client joins the run that holds it.
			const running = runningRunOf(error);
			if (running !== undefined && state.conversation.sessionId !== undefined) {
				await get().openSession(state.conversation.sessionId);
				return;
			}
			set({ notice: messageOf(error) });
		}
	},

	async stop() {
		const runId = get().runId;
		const current = client;
		if (runId === undefined || current === undefined) return;
		try {
			await current.cancelRun(runId);
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async answerApproval(id, decision, scope, comment) {
		const runId = get().runId;
		const current = client;
		if (runId === undefined || current === undefined) return;
		try {
			await current.answerApproval(runId, id, decision, {
				...(scope === undefined ? {} : { scope }),
				...(comment === undefined || comment === "" ? {} : { comment }),
			});
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async answerAsk(id, answer) {
		const runId = get().runId;
		const current = client;
		if (runId === undefined || current === undefined) return;
		try {
			await current.answerAsk(runId, id, answer);
		} catch (error) {
			set({ notice: messageOf(error) });
		}
	},

	async searchSessions(query, signal) {
		const current = client;
		if (current === undefined || query.trim() === "") return [];
		return current.searchSessions(query.trim(), signal);
	},

	async gatewaySnapshot(signal) {
		const current = client;
		if (current === undefined) return undefined;
		const [health, pool, usage] = await Promise.allSettled([
			current.gatewayHealth(signal),
			current.gatewayPool(signal),
			current.gatewayUsage(signal),
		]);
		return {
			...(health.status === "fulfilled" ? { health: health.value } : { healthError: messageOf(health.reason) }),
			...(pool.status === "fulfilled" ? { pool: pool.value } : { poolError: messageOf(pool.reason) }),
			...(usage.status === "fulfilled" ? { usage: usage.value } : { usageError: messageOf(usage.reason) }),
		};
	},

	setModel(model) {
		remember(MODEL_KEY, model);
		set({ model });
	},

	setPermissionMode(mode) {
		remember(MODE_KEY, mode);
		set({ permissionMode: mode });
	},

	dismissNotice() {
		set({ notice: undefined });
	},
}));
