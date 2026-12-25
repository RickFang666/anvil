/**
 * A local web UI in front of the kernel: one page, a small JSON API, and a run streamed as
 * server-sent events. It binds to the loopback interface, only opens a session whose id looks like
 * one, reads a request body up to a fixed limit, and cancels a run when the browser goes away.
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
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
import { APP_CSS, APP_JS, PAGE_HTML } from "./page.ts";

/** Everything a run needs except the prompt; a request may still name a model and a permission mode. */
export type UiRunOptions = Omit<
	RunOptions,
	"prompt" | "resume" | "onTextDelta" | "onEvent" | "onDomainEvent" | "onApproval" | "signal"
>;

export interface UiOptions {
	/** What every run this UI starts uses, unless the request overrides the model or the mode. */
	run: UiRunOptions;
	/** Default: 8788. */
	port?: number;
	/** Default: 127.0.0.1. */
	host?: string;
	logger?: (message: string) => void;
}

export interface UiServer {
	url: string;
	port: number;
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

const SESSION_ID = /^[A-Za-z0-9-]+$/;
const BODY_LIMIT = 1_000_000;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

class HttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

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

function decodeId(raw: string): string {
	let id: string;
	try {
		id = decodeURIComponent(raw);
	} catch {
		throw new HttpError(400, "not a session id");
	}
	if (!SESSION_ID.test(id)) throw new HttpError(400, "not a session id");
	return id;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = chunk as Buffer;
		size += buffer.length;
		if (size > BODY_LIMIT) throw new HttpError(413, "the request body is too large");
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks).toString("utf-8");
	if (text.trim().length === 0) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new HttpError(400, "the request body is not JSON");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new HttpError(400, "the request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

function json(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(JSON.stringify(body));
}

function asset(res: ServerResponse, contentType: string, body: string): void {
	res.writeHead(200, {
		"content-type": contentType,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
		"content-security-policy": CSP,
		"referrer-policy": "no-referrer",
	});
	res.end(body);
}

/** Starts the UI server. The returned `close` cancels every run still in flight. */
export async function startUi(options: UiOptions): Promise<UiServer> {
	const { run } = options;
	const sessionDir = run.sessionDir ?? join(resolve(run.cwd), ".anvil", "sessions");
	const pending = new Map<string, (decision: ApprovalDecision) => void>();

	const send = (res: ServerResponse, event: string, data: unknown): void => {
		let payload: string;
		try {
			payload = JSON.stringify(data ?? null);
		} catch {
			payload = JSON.stringify({ unserializable: true });
		}
		res.write(`event: ${event}\ndata: ${payload}\n\n`);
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
		if (resume !== undefined && (typeof resume !== "string" || !SESSION_ID.test(resume))) {
			throw new HttpError(400, "resume must be a session id");
		}

		res.writeHead(200, {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-store, no-transform",
			connection: "keep-alive",
			"x-accel-buffering": "no",
		});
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

	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const url = new URL(req.url ?? "/", "http://localhost");
		const path = url.pathname;

		if (req.method === "GET" && path === "/") return asset(res, "text/html; charset=utf-8", PAGE_HTML);
		if (req.method === "GET" && path === "/app.css") return asset(res, "text/css; charset=utf-8", APP_CSS);
		if (req.method === "GET" && path === "/app.js") return asset(res, "text/javascript; charset=utf-8", APP_JS);

		if (req.method === "GET" && path === "/api/state") {
			return json(res, 200, {
				cwd: resolve(run.cwd),
				model: run.model,
				permissionMode: run.permissionMode ?? "full-access",
				permissionModes: PERMISSION_MODES,
				sessions: await listSessions(sessionDir),
			});
		}
		if (req.method === "GET" && path === "/api/sessions") {
			return json(res, 200, await listSessions(sessionDir));
		}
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

	const host = options.host ?? "127.0.0.1";
	await new Promise<void>((listening, failed) => {
		server.once("error", failed);
		server.listen(options.port ?? 8788, host, () => listening());
	});
	const { port } = server.address() as AddressInfo;
	const url = `http://${host}:${port}`;
	options.logger?.(`listening on ${url}`);
	return {
		url,
		port,
		close: () =>
			new Promise<void>((closed, failed) => {
				for (const settle of pending.values()) settle("deny");
				pending.clear();
				server.closeAllConnections();
				server.close((error) => (error === undefined ? closed() : failed(error)));
			}),
	};
}
