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
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "@anvil-agent/agent-core";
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
import { RunRegistry } from "./registry.ts";
import { handleCheckpoints } from "./routes/checkpoints.ts";
import type { ApiContext } from "./routes/context.ts";
import { handleFiles } from "./routes/files.ts";
import { handleGateway } from "./routes/gateway.ts";
import { handleJobs } from "./routes/jobs.ts";
import { handleModels } from "./routes/models.ts";
import { handleRuns } from "./routes/runs.ts";
import { handleSessions } from "./routes/sessions.ts";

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
}

export interface UiServer {
	url: string;
	port: number;
	/** True when the client is served under `/app/`. */
	client: boolean;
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

/** Starts the UI server. The returned `close` cancels every run still in flight. */
export async function startUi(options: UiOptions): Promise<UiServer> {
	const { run } = options;
	const cwd = resolve(run.cwd);
	const sessionDir = run.sessionDir ?? join(cwd, ".anvil", "sessions");
	const pending = new Map<string, (decision: ApprovalDecision) => void>();
	const registry = new RunRegistry();
	const ctx: ApiContext = {
		cwd,
		sessionDir,
		workspace: createWorkspace(cwd),
		run,
		registry,
		sessionApprovals: new Map(),
		...(options.logger === undefined ? {} : { logger: options.logger }),
	};

	const host = options.host ?? "127.0.0.1";
	const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
	if (!loopback && options.token === undefined) {
		throw new Error(`a token is required when the UI is not bound to loopback (host ${host})`);
	}
	const origins = new Set<string>();

	const authorize = (req: IncomingMessage, url: URL): void => {
		const token = options.token;
		const header = req.headers.authorization;
		const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
		const presented = bearer ?? url.searchParams.get("token") ?? undefined;
		const trusted = token !== undefined && presented !== undefined && sameToken(presented, token);
		if (token !== undefined && !trusted) throw new HttpError(401, "a token is required");
		const origin = req.headers.origin;
		if (origin !== undefined && !trusted && !origins.has(origin)) {
			throw new HttpError(403, "a request from another origin is refused");
		}
	};

	const sessionView = async (id: string): Promise<Record<string, unknown>> => {
		const file = await resolveSessionFile(sessionDir, id);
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
				...run,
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

		authorize(req, url);

		if (clientDir === undefined) {
			if (req.method === "GET" && path === "/") return asset(res, "text/html; charset=utf-8", PAGE_HTML);
			if (req.method === "GET" && path === "/app.css") return asset(res, "text/css; charset=utf-8", APP_CSS);
			if (req.method === "GET" && path === "/app.js") return asset(res, "text/javascript; charset=utf-8", APP_JS);
		}

		if (req.method === "GET" && path === "/api/state") {
			return json(res, 200, {
				cwd,
				model: run.model,
				permissionMode: run.permissionMode ?? "full-access",
				permissionModes: PERMISSION_MODES,
				sessions: await listSessions(sessionDir),
			});
		}

		if (await handleRuns(ctx, req, res, url)) return;
		if (await handleSessions(ctx, req, res, url)) return;
		if (await handleCheckpoints(ctx, req, res, url)) return;
		if (await handleGateway(ctx, req, res, url)) return;
		if (await handleFiles(ctx, req, res, url)) return;
		if (await handleJobs(ctx, req, res, url)) return;
		if (await handleModels(ctx, req, res, url)) return;

		const session = /^\/api\/sessions\/([^/]+)(\/events)?$/.exec(path);
		if (req.method === "GET" && session !== null) {
			const id = decodeId(session[1] ?? "");
			if (session[2] === undefined) return json(res, 200, await sessionView(id));
			const file = await resolveSessionFile(sessionDir, id);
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
	return {
		url,
		port,
		client: clientDir !== undefined,
		close: () =>
			new Promise<void>((closed, failed) => {
				for (const settle of pending.values()) settle("deny");
				pending.clear();
				registry.close();
				server.closeAllConnections();
				server.close((error) => (error === undefined ? closed() : failed(error)));
			}),
	};
}
