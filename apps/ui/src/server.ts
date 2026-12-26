/**
 * A local web UI in front of the kernel: one page, a JSON API, and a run streamed as server-sent
 * events. It binds to the loopback interface, only opens a session whose id looks like one, reads a
 * request body up to a fixed limit, and cancels a run when the browser goes away. The control API
 * under `/api` is what a desktop or a phone drives, so it wants a token as soon as it leaves
 * loopback, and it serves the client's own files under `/app/`: the ones it is given, or the ones
 * the package ships.
 */

import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@anvil-agent/agent-core";
import { loadGatewayFile, parseGatewayFile, startGateway, type GatewayFile } from "@anvil-agent/gateway";
import type { Message } from "@anvil-agent/llm";
import {
	type ApprovalDecision,
	type ApprovalRequest,
	isPermissionMode,
	PERMISSION_MODES,
	type PermissionMode,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt, type RunOptions } from "@anvil-agent/server";
import { eventFileFor, listSessions, readEvents, resolveSessionFile, Session, SessionError } from "@anvil-agent/session";
import { createWorkspace } from "@anvil-agent/tools";
import { asset, decodeId, HttpError, json, readJson, send, sseHead } from "./http.ts";
import { APP_CSS, APP_JS, PAGE_HTML } from "./page.ts";
import { Pairing } from "./pairing.ts";
import { RunRegistry } from "./registry.ts";
import { handleAgents } from "./routes/agents.ts";
import { handleCheckpoints } from "./routes/checkpoints.ts";
import type { ApiContext, GatewayControl } from "./routes/context.ts";
import { handleFiles } from "./routes/files.ts";
import { handleGateway } from "./routes/gateway.ts";
import { handleGatewayConfig } from "./routes/gateway-config.ts";
import { handleGit } from "./routes/git.ts";
import { handleJobs } from "./routes/jobs.ts";
import { handleModels } from "./routes/models.ts";
import { handleNeedsYou } from "./routes/needs-you.ts";
import { handleOnboarding } from "./routes/onboarding.ts";
import { handlePair, handlePairPublic } from "./routes/pair.ts";
import { handleProjects, Projects } from "./routes/projects.ts";
import { handleRuns } from "./routes/runs.ts";
import { handleSchedule } from "./routes/schedule.ts";
import { handleSessions } from "./routes/sessions.ts";
import { handleTerminal } from "./routes/terminal.ts";

/** Everything a run needs except the prompt; a request may still name a model and a permission mode. */
export type UiRunOptions = Omit<
	RunOptions,
	"prompt" | "resume" | "onTextDelta" | "onEvent" | "onDomainEvent" | "onApproval" | "onAgent" | "signal"
>;

export interface UiOptions {
	/** What every run this UI starts uses, unless the request overrides the model or the mode. */
	run: UiRunOptions;
	/** Default: 8788. */
	port?: number;
	/** Default: 127.0.0.1. Anything else needs a token. */
	host?: string;
	logger?: (message: string) => void;
	/**
	 * The client served under `/app/`: the directory named here, or the one this package ships.
	 * `bundled: false` serves the built-in page instead, for a build that carries no client.
	 */
	assets?: { dir?: string; bundled?: boolean };
	/** What every request must carry, as `Authorization: Bearer <token>` or `?token=<token>`. */
	token?: string;
	/**
	 * Remote pairing: a short single-use code traded for a token of the device's own. When on, a
	 * non-loopback host no longer needs `token`, but every API route still wants a static token or a
	 * paired device's token. `ttlMs` defaults to 5 minutes; `now` is the clock the code reads.
	 */
	pair?: boolean | { ttlMs?: number; now?: () => number };
	/** Where paired devices are remembered. Default: `<cwd>/.anvil/devices.json`. */
	devicesFile?: string;
	/** The home directory agent route and restore read and write under. Default: `os.homedir()`. */
	home?: string;
	/** True when the UI runs in demo mode with a built-in mock model; `/api/state` tells the client. */
	demo?: boolean;
	/**
	 * Start a gateway in-process from the active project's `.anvil/gateway.json` when `run.gatewayUrl`
	 * is set, `run.provider` is not, and nothing answers at that URL yet. Default: true.
	 */
	autoGateway?: boolean;
}

export interface UiServer {
	url: string;
	port: number;
	/** True when the client is served under `/app/`. */
	client: boolean;
	/** The first pairing code, when pairing is on: what the CLI prints for a device to type. */
	pair?: { code: string; expiresAt: number };
	close(): Promise<void>;
}

export interface UiToolCall {
	id: string;
	name: string;
	args: unknown;
}

/** One transcript message, flattened for the page. */
export interface UiMessage {
	role: Message["role"];
	text: string;
	timestamp: number;
	toolCalls?: UiToolCall[];
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	details?: unknown;
	error?: string;
}

const ASSET_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".txt": "text/plain; charset=utf-8",
};

function toUiMessage(message: Message): UiMessage {
	if (message.role === "user") {
		const text =
			typeof message.content === "string"
				? message.content
				: message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("");
		return { role: "user", text, timestamp: message.timestamp };
	}
	if (message.role === "assistant") {
		const toolCalls = message.content
			.filter((part) => part.type === "toolCall")
			.map((part) => ({ id: part.id, name: part.name, args: part.arguments }));
		return {
			role: "assistant",
			text: message.content
				.map((part) => (part.type === "text" ? part.text : part.type === "thinking" ? part.thinking : ""))
				.join(""),
			timestamp: message.timestamp,
			...(toolCalls.length === 0 ? {} : { toolCalls }),
			...(message.errorMessage === undefined ? {} : { error: message.errorMessage }),
		};
	}
	if (message.role === "toolResult") {
		return {
			role: "toolResult",
			text: message.content.map((part) => (part.type === "text" ? part.text : "[image]")).join(""),
			timestamp: message.timestamp,
			toolCallId: message.toolCallId,
			toolName: message.toolName,
			isError: message.isError,
			...(message.details === undefined ? {} : { details: message.details }),
		};
	}
	const text =
		typeof message.content === "string" ? message.content : message.content.map((part) => part.text).join("");
	return { role: "system", text, timestamp: message.timestamp };
}

function sameToken(left: string, right: string): boolean {
	const presented = Buffer.from(left);
	const expected = Buffer.from(right);
	return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/** The client this package ships: beside the sources, or above the built ones. */
function bundledClient(): string | undefined {
	const here = dirname(fileURLToPath(import.meta.url));
	for (const dir of [join(here, "..", "client"), join(here, "..", "..", "client")]) {
		if (existsSync(join(dir, "index.html"))) return dir;
	}
	return undefined;
}

async function serveAsset(res: ServerResponse, dir: string, requestPath: string): Promise<void> {
	let decoded: string;
	try {
		decoded = decodeURIComponent(requestPath);
	} catch {
		throw new HttpError(400, "not a path");
	}
	if (decoded.includes("\0")) throw new HttpError(400, "not a path");
	const root = resolve(dir);
	const name = decoded.length === 0 || decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
	const target = resolve(root, name);
	if (target !== root && !target.startsWith(root + sep)) throw new HttpError(403, "outside the asset directory");
	let body: Buffer;
	try {
		body = await readFile(target);
	} catch {
		throw new HttpError(404, `no asset ${name}`);
	}
	asset(res, ASSET_TYPES[extname(target).toLowerCase()] ?? "application/octet-stream", body);
}

const GATEWAY_PROBE_TIMEOUT_MS = 500;
const GATEWAY_RELOAD_TIMEOUT_MS = 5_000;
const DEFAULT_GATEWAY_PORT = 8787;
const DEFAULT_GATEWAY_COOLDOWN_SECONDS = 30;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Whether a gateway answers its health route at `base`; a closed port or anything else is simply false. */
async function gatewayAnswers(base: string): Promise<boolean> {
	try {
		const response = await fetch(`${base.replace(/\/+$/, "")}/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(GATEWAY_PROBE_TIMEOUT_MS),
		});
		if (!response.ok) return false;
		const payload = (await response.json()) as { ok?: unknown };
		return payload.ok === true;
	} catch {
		return false;
	}
}

async function fileExists(file: string): Promise<boolean> {
	try {
		return (await stat(file)).isFile();
	} catch {
		return false;
	}
}

/** The host and port a gateway URL names; a URL without a port means the gateway's default 8787. */
function gatewayAddressOf(base: string): { host: string; port: number } {
	const url = new URL(base);
	return {
		host: url.hostname.replace(/^\[|\]$/g, "") || "127.0.0.1",
		port: url.port.length > 0 ? Number(url.port) : DEFAULT_GATEWAY_PORT,
	};
}

/** Starts the UI server. The returned `close` cancels every run still in flight. */
export async function startUi(options: UiOptions): Promise<UiServer> {
	const { run } = options;
	const cwd = resolve(run.cwd);
	const fixedSessionDir = run.sessionDir;
	const sessionDir = fixedSessionDir ?? join(cwd, ".anvil", "sessions");
	const pending = new Map<string, (decision: ApprovalDecision) => void>();
	const ctx: ApiContext = {
		cwd,
		sessionDir,
		workspace: createWorkspace(cwd),
		// A copy, so onboarding may retune the model, gateway and provider of the runs this server starts.
		run: { ...run, cwd },
		registry: new RunRegistry({ historyDir: () => ctx.sessionDir }),
		sessionApprovals: new Map(),
		...(options.home === undefined ? {} : { home: options.home }),
		...(options.demo === true ? { demo: true } : {}),
		...(options.logger === undefined ? {} : { logger: options.logger }),
	};
	const log = (message: string): void => options.logger?.(message);

	// The in-process gateway this UI may start from `<cwd>/.anvil/gateway.json`, and the URL it serves.
	type AutoGateway = Awaited<ReturnType<typeof startGateway>>;
	let autoGateway: AutoGateway | undefined;
	const gatewayBase = (): string | undefined => ctx.run.gatewayUrl?.replace(/\/+$/, "");
	const gatewayFile = (): string => join(ctx.cwd, ".anvil", "gateway.json");

	const stopAutoGateway = async (): Promise<void> => {
		const current = autoGateway;
		autoGateway = undefined;
		if (current === undefined) return;
		current.server.closeAllConnections();
		if (current.server.listening) {
			await new Promise<void>((closed) => current.server.close(() => closed()));
		}
		await current.usage?.close().catch(() => undefined);
	};

	/** Starts a gateway from the active project's gateway.json; a bad file or a taken port is a warning, not a failure. */
	const startGatewayFromFile = async (): Promise<void> => {
		const base = gatewayBase();
		if (base === undefined || autoGateway !== undefined) return;
		const file = gatewayFile();
		let text: string;
		try {
			text = await readFile(file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`could not read ${file}: ${errorMessage(error)}`);
			return;
		}
		try {
			const parsed: GatewayFile = parseGatewayFile(text);
			const { host, port } = gatewayAddressOf(base);
			const dir = ctx.cwd;
			const started = await startGateway({
				port,
				host,
				accounts: parsed.accounts,
				strategy: parsed.route ?? "order",
				cooldownMs: (parsed.cooldownSeconds ?? DEFAULT_GATEWAY_COOLDOWN_SECONDS) * 1000,
				groups: parsed.groups ?? {},
				usageFile: join(dir, ".anvil", "gateway-usage.jsonl"),
				tokensFile: join(dir, ".anvil", "gateway-tokens.json"),
				logger: (message) => log(`gateway: ${message}`),
				reload: async () => {
					const next = await loadGatewayFile(file);
					return {
						accounts: next.accounts,
						strategy: next.route ?? "order",
						cooldownMs: (next.cooldownSeconds ?? DEFAULT_GATEWAY_COOLDOWN_SECONDS) * 1000,
						groups: next.groups ?? {},
					};
				},
			});
			autoGateway = started;
			log(`started a gateway from .anvil/gateway.json at ${started.url}`);
		} catch (error) {
			log(`could not start a gateway from .anvil/gateway.json: ${errorMessage(error)}`);
		}
	};

	/** Starts the in-process gateway when nothing answers at the URL yet and the project has a gateway file. */
	const ensureAutoGateway = async (): Promise<void> => {
		if (options.autoGateway === false || autoGateway !== undefined) return;
		if (ctx.run.provider !== undefined) return;
		const base = gatewayBase();
		if (base === undefined) return;
		if (!(await fileExists(gatewayFile()))) return;
		if (await gatewayAnswers(base)) return;
		await startGatewayFromFile();
	};

	/** After a project switch: the old project's gateway stops, and the new project's starts if it has one. */
	const followProject = async (): Promise<void> => {
		await stopAutoGateway();
		await ensureAutoGateway();
	};

	/** After an edit to gateway.json: reload a gateway that answers, or start the in-process one. */
	const reloadGateway = async (): Promise<void> => {
		const base = gatewayBase();
		if (base === undefined) return;
		if (autoGateway !== undefined || (await gatewayAnswers(base))) {
			try {
				const response = await fetch(`${base}/admin/reload`, {
					method: "POST",
					headers: { accept: "application/json" },
					signal: AbortSignal.timeout(GATEWAY_RELOAD_TIMEOUT_MS),
				});
				if (!response.ok) {
					const text = await response.text().catch(() => "");
					log(`the gateway did not reload: HTTP ${response.status}${text.length === 0 ? "" : ` ${text.slice(0, 200)}`}`);
				}
			} catch (error) {
				log(`the gateway did not reload: ${errorMessage(error)}`);
			}
			return;
		}
		await ensureAutoGateway();
	};

	const gatewayControl: GatewayControl = {
		get auto() {
			return autoGateway !== undefined;
		},
		running: async () => {
			const base = gatewayBase();
			return base !== undefined && (await gatewayAnswers(base));
		},
		reload: reloadGateway,
	};
	ctx.gateway = gatewayControl;

	// Projects: the registry lives under the home the UI was given, or the user's own home. Under a
	// test runner a UI started without a home keeps its registry in memory, so temp workspaces never
	// accumulate in a developer's real ~/.anvil/projects.json.
	const home = options.home ?? homedir();
	const underTest = process.env.VITEST !== undefined || process.env.NODE_ENV === "test";
	const projects = new Projects(ctx, {
		home,
		persist: options.home !== undefined || !underTest,
		fixedSessionDir: fixedSessionDir !== undefined,
		hooks: { switched: followProject },
	});
	ctx.projects = projects;
	await projects.init(cwd);
	await ensureAutoGateway();

	const host = options.host ?? "127.0.0.1";
	const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
	const pairing =
		options.pair === undefined || options.pair === false
			? undefined
			: new Pairing({
					devicesFile: options.devicesFile ?? join(cwd, ".anvil", "devices.json"),
					...(typeof options.pair === "object" ? options.pair : {}),
					...(options.logger === undefined ? {} : { logger: options.logger }),
				});
	if (pairing !== undefined) await pairing.load();
	if (!loopback && options.token === undefined && pairing === undefined) {
		throw new Error(`a token is required when the UI is not bound to loopback (host ${host})`);
	}
	const origins = new Set<string>();

	const authorize = (req: IncomingMessage, url: URL): void => {
		const token = options.token;
		const header = req.headers.authorization;
		const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
		const presented = bearer ?? url.searchParams.get("token") ?? undefined;
		const staticTrusted = token !== undefined && presented !== undefined && sameToken(presented, token);
		// A paired device's token is accepted wherever the static token is; pairing on its own still
		// wants one of the two on every route behind the gate.
		const deviceTrusted =
			!staticTrusted && pairing !== undefined && presented !== undefined && pairing.verifyToken(presented) !== undefined;
		const trusted = staticTrusted || deviceTrusted;
		if ((token !== undefined || pairing !== undefined) && !trusted) {
			throw new HttpError(
				401,
				pairing !== undefined && token === undefined
					? "a device token is required; pair this client with a code first"
					: "a token is required",
			);
		}
		const origin = req.headers.origin;
		if (origin !== undefined && !trusted && !origins.has(origin)) {
			throw new HttpError(403, "a request from another origin is refused");
		}
	};

	const sessionView = async (id: string): Promise<Record<string, unknown>> => {
		const file = await resolveSessionFile(ctx.sessionDir, id);
		const session = await Session.open(file);
		const meta = session.meta();
		return {
			id: session.id,
			file,
			...(meta.title === undefined ? {} : { title: meta.title }),
			cwd: meta.cwd,
			model: meta.model,
			messages: session.transcript().map((entry) => toUiMessage(entry.message)),
		};
	};

	const streamRun = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const body = await readJson(req);
		const prompt = body.prompt;
		if (typeof prompt !== "string" || prompt.trim().length === 0) {
			throw new HttpError(400, "prompt is required");
		}
		const model = body.model;
		if (model !== undefined && (typeof model !== "string" || model.length === 0)) {
			throw new HttpError(400, "model must be a string");
		}
		const mode = body.permissionMode;
		if (mode !== undefined && (typeof mode !== "string" || !isPermissionMode(mode))) {
			throw new HttpError(400, `permissionMode must be one of ${PERMISSION_MODES.join(", ")}`);
		}
		const resume = body.resume;
		if (resume !== undefined && (typeof resume !== "string" || !/^[A-Za-z0-9-]+$/.test(resume))) {
			throw new HttpError(400, "resume must be a session id");
		}

		sseHead(res);
		const controller = new AbortController();
		let finished = false;
		res.on("close", () => {
			if (!finished) controller.abort();
		});

		// An approval the page never answers must not hang the run: it is refused when the run ends.
		const waiting = new Set<string>();
		const approve = async (request: ApprovalRequest): Promise<ApprovalDecision> => {
			const id = randomUUID();
			waiting.add(id);
			send(res, "approval", {
				id,
				tool: request.tool,
				effect: request.effect,
				mode: request.mode,
				params: request.params,
			});
			try {
				return await new Promise<ApprovalDecision>((settle) => pending.set(id, settle));
			} finally {
				pending.delete(id);
				waiting.delete(id);
			}
		};

		try {
			const result = await runPrompt({
				...ctx.run,
				prompt,
				...(resume === undefined ? {} : { resume }),
				...(model === undefined ? {} : { model }),
				...(mode === undefined ? {} : { permissionMode: mode as PermissionMode }),
				signal: controller.signal,
				onApproval: approve,
				onTextDelta: (delta) => send(res, "text", { delta }),
				onEvent: (event: AgentEvent) => {
					if (event.type === "tool_execution_start") {
						send(res, "tool", {
							phase: "start",
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							args: event.args,
						});
					}
					if (event.type === "tool_execution_end") {
						send(res, "tool", {
							phase: "end",
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							result: event.result,
							isError: event.isError,
							...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
						});
					}
				},
				onDomainEvent: (event: DomainEvent) => send(res, "domain", event),
			});
			send(res, "result", result);
		} catch (error) {
			send(res, "error", { message: error instanceof Error ? error.message : String(error) });
		} finally {
			finished = true;
			for (const id of waiting) pending.get(id)?.("deny");
			res.end();
		}
	};

	const clientDir = options.assets?.bundled === false ? undefined : (options.assets?.dir ?? bundledClient());

	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const path = url.pathname;

		// The client's own files are what a browser loads before it can carry a token, and they hold no
		// workspace data: every route under /api still wants one.
		if (clientDir !== undefined && req.method === "GET" && (path === "/app" || path.startsWith("/app/"))) {
			return await serveAsset(res, clientDir, path.slice("/app".length));
		}

		// A browser that opens the UI lands on the client, and the token it was given travels with it.
		if (clientDir !== undefined && req.method === "GET" && path === "/") {
			res.writeHead(302, { location: `/app/${url.search}` });
			res.end();
			return;
		}

		// Pairing status and the claim that trades a code for a device token happen before a client
		// has a credential; every other route sits behind the auth gate.
		if (await handlePairPublic(pairing, req, res, url)) return;

		authorize(req, url);

		if (clientDir === undefined) {
			if (req.method === "GET" && path === "/") return asset(res, "text/html; charset=utf-8", PAGE_HTML);
			if (req.method === "GET" && path === "/app.css") return asset(res, "text/css; charset=utf-8", APP_CSS);
			if (req.method === "GET" && path === "/app.js") return asset(res, "text/javascript; charset=utf-8", APP_JS);
		}

		if (req.method === "GET" && path === "/api/state") {
			const current = ctx.projects?.currentView();
			return json(res, 200, {
				cwd: ctx.cwd,
				model: ctx.run.model,
				permissionMode: ctx.run.permissionMode ?? "full-access",
				permissionModes: PERMISSION_MODES,
				sessions: await listSessions(ctx.sessionDir),
				...(current === undefined ? {} : { project: { id: current.id, name: current.name, path: current.path } }),
				...(options.demo === true ? { demo: true } : {}),
			});
		}

		if (await handlePair(pairing, req, res, url)) return;
		if (handleNeedsYou(ctx, req, res, url)) return;
		if (await handleRuns(ctx, req, res, url)) return;
		if (await handleAgents(ctx, req, res, url)) return;
		if (await handleSessions(ctx, req, res, url)) return;
		if (await handleCheckpoints(ctx, req, res, url)) return;
		if (await handleGit(ctx, req, res, url)) return;
		if (await handleTerminal(ctx, req, res, url)) return;
		if (await handleGatewayConfig(ctx, req, res, url)) return;
		if (await handleGateway(ctx, req, res, url)) return;
		if (await handleFiles(ctx, req, res, url)) return;
		if (await handleSchedule(ctx, req, res, url)) return;
		if (await handleJobs(ctx, req, res, url)) return;
		if (await handleModels(ctx, req, res, url)) return;
		if (await handleProjects(ctx, req, res, url)) return;
		if (await handleOnboarding(ctx, req, res, url)) return;

		const session = /^\/api\/sessions\/([^/]+)(\/events)?$/.exec(path);
		if (req.method === "GET" && session !== null) {
			const id = decodeId(session[1] ?? "");
			if (session[2] === undefined) return json(res, 200, await sessionView(id));
			const file = await resolveSessionFile(ctx.sessionDir, id);
			return json(res, 200, await readEvents(eventFileFor(file)));
		}
		if (req.method === "POST" && path === "/api/run") return await streamRun(req, res);

		const approval = /^\/api\/approvals\/([^/]+)$/.exec(path);
		if (req.method === "POST" && approval !== null) {
			const id = decodeId(approval[1] ?? "");
			const body = await readJson(req);
			const decision = body.decision;
			if (decision !== "allow" && decision !== "deny") {
				throw new HttpError(400, "decision must be allow or deny");
			}
			const settle = pending.get(id);
			if (settle === undefined) throw new HttpError(404, "no approval is waiting for that id");
			settle(decision);
			return json(res, 200, { ok: true });
		}

		throw new HttpError(404, `no route for ${req.method ?? "GET"} ${path}`);
	};

	const server: Server = createServer((req, res) => {
		void handle(req, res).catch((error: unknown) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			const status =
				error instanceof HttpError ? error.status : error instanceof SessionError ? 404 : 500;
			const message = error instanceof Error ? error.message : String(error);
			if (status === 500) options.logger?.(`error: ${message}`);
			json(res, status, { error: message });
		});
	});

	await new Promise<void>((listening, failed) => {
		server.once("error", failed);
		server.listen(options.port ?? 8788, host, () => listening());
	});
	const { port } = server.address() as AddressInfo;
	origins.add(`http://${host}:${port}`);
	if (loopback) {
		for (const name of ["localhost", "127.0.0.1", "[::1]"]) origins.add(`http://${name}:${port}`);
	}
	const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
	options.logger?.(`listening on ${url}`);
	const pair = pairing?.mintCode();
	return {
		url,
		port,
		client: clientDir !== undefined,
		...(pair === undefined ? {} : { pair }),
		close: async () => {
			for (const settle of pending.values()) settle("deny");
			pending.clear();
			ctx.registry.close();
			await stopAutoGateway();
			server.closeAllConnections();
			try {
				await new Promise<void>((closed, failed) => {
					server.close((error) => (error === undefined ? closed() : failed(error)));
				});
			} finally {
				await pairing?.close();
			}
		},
	};
}
