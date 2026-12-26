/**
 * The runs of the control API: a client starts one, joins the frames it produces as server-sent
 * events, and answers the approvals and the questions that hold it up.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentEvent } from "@anvil-agent/agent-core";
import { parseAnswer, type AskRequest } from "@anvil-agent/ask";
import type { ImageContent, UserMessage } from "@anvil-agent/llm";
import {
	type ApprovalDecision,
	type ApprovalRequest,
	isPermissionMode,
	PERMISSION_MODES,
	type PermissionMode,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";
import { decodeId, HttpError, ID, json, readJson, send, sendFrame, sseHead } from "../http.ts";
import type { RunFrame, RunRecord } from "../registry.ts";
import type { ApiContext } from "./context.ts";

const HEARTBEAT_MS = 15_000;

interface StartInput {
	prompt: string;
	resume?: string;
	fork?: string;
	forkEntry?: string;
	model?: string;
	permissionMode?: PermissionMode;
	images?: ImageContent[];
}

export async function handleRuns(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/runs") {
		if (req.method === "POST") {
			await start(ctx, req, res);
			return true;
		}
		if (req.method === "GET") {
			json(res, 200, ctx.registry.list());
			return true;
		}
		return false;
	}

	const match = /^\/api\/runs\/([^/]+)(?:\/(stream|cancel|messages|approvals\/[^/]+|asks\/[^/]+))?$/.exec(path);
	if (match === null) return false;
	const id = decodeId(match[1] ?? "");
	const rest = match[2];
	const record = ctx.registry.get(id);
	if (record === undefined) throw new HttpError(404, `no run ${id}`);

	if (rest === undefined) {
		if (req.method !== "GET") return false;
		json(res, 200, ctx.registry.summary(record));
		return true;
	}
	if (rest === "stream") {
		if (req.method !== "GET") return false;
		stream(ctx, record, res, url);
		return true;
	}
	if (rest === "cancel") {
		if (req.method !== "POST") return false;
		if (record.status !== "running") throw new HttpError(409, `run ${id} already ended as ${record.status}`);
		record.controller.abort();
		json(res, 200, { ok: true });
		return true;
	}
	if (rest === "messages") {
		if (req.method !== "POST") return false;
		if (record.status !== "running") throw new HttpError(409, `run ${id} already ended as ${record.status}`);
		const body = await readJson(req);
		const text = body.text;
		if (typeof text !== "string" || text.trim().length === 0) throw new HttpError(400, "text is required");
		const mode = body.mode === undefined ? "steer" : body.mode;
		if (mode !== "steer" && mode !== "followUp") throw new HttpError(400, "mode must be steer or followUp");
		const agent = record.agent;
		if (agent === undefined) throw new HttpError(409, "the run has not started its agent yet");
		const message: UserMessage = { role: "user", content: text, timestamp: Date.now() };
		if (mode === "steer") agent.steer(message);
		else agent.followUp(message);
		const messageId = randomUUID();
		ctx.registry.push(record, "queue", { id: messageId, text, mode });
		json(res, 202, { id: messageId, mode });
		return true;
	}
	if (rest.startsWith("approvals/")) {
		if (req.method !== "POST") return false;
		const approvalId = decodeId(rest.slice("approvals/".length));
		const body = await readJson(req);
		const decision = body.decision;
		if (decision !== "allow" && decision !== "deny") throw new HttpError(400, "decision must be allow or deny");
		const scope = body.scope === undefined ? "once" : body.scope;
		if (scope !== "once" && scope !== "session") throw new HttpError(400, "scope must be once or session");
		const comment = optionalText(body.comment, "comment");
		const waiting = record.approvals.get(approvalId);
		if (waiting === undefined) throw new HttpError(404, "no approval is waiting for that id");
		record.approvals.delete(approvalId);
		if (decision === "allow" && scope === "session" && record.sessionId !== undefined) {
			const allowed = ctx.sessionApprovals.get(record.sessionId) ?? new Set<string>();
			allowed.add(`${waiting.tool}:${waiting.effect}`);
			ctx.sessionApprovals.set(record.sessionId, allowed);
		}
		waiting.settle(decision);
		ctx.registry.push(record, "approval-resolved", {
			id: approvalId,
			decision,
			scope,
			...(comment === undefined ? {} : { comment }),
		});
		json(res, 200, { ok: true });
		return true;
	}
	if (rest.startsWith("asks/")) {
		if (req.method !== "POST") return false;
		const questionId = decodeId(rest.slice("asks/".length));
		const body = await readJson(req);
		const answer = body.answer;
		if (answer !== undefined && typeof answer !== "string") throw new HttpError(400, "answer must be a string");
		const waiting = record.asks.get(questionId);
		if (waiting === undefined) throw new HttpError(404, "no question is waiting for that id");
		waiting.settle(answer === undefined ? undefined : parseAnswer(waiting.request, answer));
		json(res, 200, { ok: true });
		return true;
	}
	return false;
}

async function start(ctx: ApiContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await readJson(req);
	const prompt = body.prompt;
	if (typeof prompt !== "string" || prompt.trim().length === 0) throw new HttpError(400, "prompt is required");
	const resume = optionalId(body.resume, "resume");
	const fork = optionalId(body.fork, "fork");
	if (resume !== undefined && fork !== undefined) {
		throw new HttpError(400, "resume and fork cannot be combined: resume continues a session, fork starts a new one");
	}
	const forkEntry = optionalText(body.forkEntry, "forkEntry");
	const model = optionalText(body.model, "model");
	const mode = body.permissionMode;
	if (mode !== undefined && (typeof mode !== "string" || !isPermissionMode(mode))) {
		throw new HttpError(400, `permissionMode must be one of ${PERMISSION_MODES.join(", ")}`);
	}
	const images = imagesOf(body.images);
	const permissionMode = mode as PermissionMode | undefined;

	if (resume !== undefined) {
		const busy = ctx.registry.busy(resume);
		if (busy !== undefined) {
			json(res, 409, { error: `session ${resume} is already running`, runningRunId: busy.id });
			return;
		}
	}

	const record = ctx.registry.create({
		prompt,
		...(model === undefined ? {} : { model }),
		...(permissionMode === undefined ? {} : { permissionMode }),
		...(resume === undefined ? {} : { sessionId: resume }),
	});
	void execute(ctx, record, {
		prompt,
		...(resume === undefined ? {} : { resume }),
		...(fork === undefined ? {} : { fork }),
		...(forkEntry === undefined ? {} : { forkEntry }),
		...(model === undefined ? {} : { model }),
		...(permissionMode === undefined ? {} : { permissionMode }),
		...(images === undefined ? {} : { images }),
	});
	json(res, 201, { runId: record.id });
}

async function execute(ctx: ApiContext, record: RunRecord, input: StartInput): Promise<void> {
	const push = (event: string, data: unknown): void => {
		ctx.registry.push(record, event, data);
	};
	const approve = async (request: ApprovalRequest): Promise<ApprovalDecision> => {
		const id = randomUUID();
		push("approval", { id, tool: request.tool, effect: request.effect, mode: request.mode, params: request.params });
		const sessionId = record.sessionId;
		if (sessionId !== undefined && ctx.sessionApprovals.get(sessionId)?.has(`${request.tool}:${request.effect}`) === true) {
			push("approval-resolved", { id, decision: "allow", scope: "session", auto: true });
			return "allow";
		}
		try {
			return await new Promise<ApprovalDecision>((settle) => {
				record.approvals.set(id, { settle, tool: request.tool, effect: request.effect });
			});
		} finally {
			record.approvals.delete(id);
		}
	};
	const ask = async (request: AskRequest): Promise<string | undefined> => {
		const id = randomUUID();
		push("ask", {
			id,
			question: request.question,
			...(request.choices === undefined ? {} : { choices: request.choices }),
		});
		try {
			return await new Promise<string | undefined>((settle) => record.asks.set(id, { request, settle }));
		} finally {
			record.asks.delete(id);
		}
	};

	// The request decides where the run starts from and who answers it, never the options the server was started with.
	const { fork: _fork, forkEntry: _forkEntry, onAsk: _onAsk, ...base } = ctx.run;
	try {
		const result = await runPrompt({
			...base,
			prompt: input.prompt,
			...(input.resume === undefined ? {} : { resume: input.resume }),
			...(input.fork === undefined ? {} : { fork: input.fork }),
			...(input.forkEntry === undefined ? {} : { forkEntry: input.forkEntry }),
			...(input.model === undefined ? {} : { model: input.model }),
			...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
			...(input.images === undefined ? {} : { images: input.images }),
			signal: record.controller.signal,
			onApproval: approve,
			onAsk: ask,
			onAgent: (agent) => {
				record.agent = agent;
			},
			onTextDelta: (delta) => push("text", { delta }),
			onEvent: (event: AgentEvent) => {
				if (event.type === "tool_execution_start") {
					push("tool", { phase: "start", toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
				}
				if (event.type === "tool_execution_end") {
					push("tool", {
						phase: "end",
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						result: event.result,
						isError: event.isError,
						...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
					});
				}
			},
			onDomainEvent: (event: DomainEvent) => {
				if (record.sessionId === undefined) ctx.registry.bind(record, event.sessionId);
				push("domain", event);
			},
		});
		push("result", result);
		ctx.registry.finish(record, "done", { sessionId: result.sessionId });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		push("error", { message });
		ctx.registry.finish(record, record.controller.signal.aborted ? "cancelled" : "error", { error: message });
	} finally {
		ctx.registry.settle(record);
	}
}

function stream(ctx: ApiContext, record: RunRecord, res: ServerResponse, url: URL): void {
	const sinceRaw = url.searchParams.get("since");
	const since = sinceRaw === null ? 0 : Number(sinceRaw);
	if (!Number.isInteger(since) || since < 0) throw new HttpError(400, "since must be a sequence number");
	sseHead(res);
	// A client that asks for frames the buffer no longer holds is told so, instead of silently missing them.
	if (since < record.droppedThrough) send(res, "gap", { from: since + 1, to: record.droppedThrough });

	let sent = since;
	let ended = false;
	const write = (frame: RunFrame): void => {
		if (ended || frame.seq <= sent) return;
		sent = frame.seq;
		sendFrame(res, frame.seq, frame.event, frame.data);
		if (frame.event !== "end") return;
		ended = true;
		res.end();
	};

	// Subscribing before the replay is what keeps a frame that arrives in between from being lost.
	const pending: RunFrame[] = [];
	let live = false;
	const unsubscribe = ctx.registry.subscribe(record, (frame) => {
		if (live) write(frame);
		else pending.push(frame);
	});
	const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
	res.on("close", () => {
		clearInterval(heartbeat);
		unsubscribe();
	});

	for (const frame of record.frames) write(frame);
	live = true;
	for (const frame of pending) write(frame);
	pending.length = 0;

	if (!ended && record.status !== "running") {
		ended = true;
		sendFrame(res, record.nextSeq, "end", {
			status: record.status,
			...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
			...(record.error === undefined ? {} : { error: record.error }),
		});
		res.end();
	}
}

function optionalText(value: unknown, name: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.length === 0) throw new HttpError(400, `${name} must be a string`);
	return value;
}

function optionalId(value: unknown, name: string): string | undefined {
	const text = optionalText(value, name);
	if (text !== undefined && !ID.test(text)) throw new HttpError(400, `${name} must be an id`);
	return text;
}

function imagesOf(value: unknown): ImageContent[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new HttpError(400, "images must be an array");
	const images: ImageContent[] = [];
	for (const raw of value) {
		const image = typeof raw === "object" && raw !== null ? (raw as { data?: unknown; mimeType?: unknown }) : {};
		if (typeof image.data !== "string" || image.data.length === 0 || typeof image.mimeType !== "string" || image.mimeType.length === 0) {
			throw new HttpError(400, "an image needs base64 data and a mimeType");
		}
		images.push({ type: "image", data: image.data, mimeType: image.mimeType });
	}
	return images;
}
