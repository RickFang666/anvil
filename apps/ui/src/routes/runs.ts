/**
 * The runs of the control API: a client starts one, joins the frames it produces as server-sent
 * events, and answers the approvals and the questions that hold it up.
 */

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import {
	buildHandoffPrompt,
	type HandoffMessage,
	promptOutsideAgent,
	transcriptToHandoff,
	type OutsideAgentConfig,
	type OutsideToolCall,
} from "@anvil-agent/acp-client";
import type { AgentEvent } from "@anvil-agent/agent-core";
import { parseAnswer, type AskRequest } from "@anvil-agent/ask";
import { loadConfig } from "@anvil-agent/config";
import type { ImageContent, UserMessage } from "@anvil-agent/llm";
import {
	type ApprovalDecision,
	type ApprovalRequest,
	isPermissionMode,
	PERMISSION_MODES,
	type PermissionMode,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { recordOutsideRun, runPrompt } from "@anvil-agent/server";
import { type ExportedSession, loadExport, resolveSessionFile, Session, SessionError } from "@anvil-agent/session";
import { createSessionWorktree, repoRoot } from "@anvil-agent/worktrees";
import { decodeId, HttpError, ID, json, readJson, send, sendFrame, sseHead } from "../http.ts";
import type { RunFrame, RunRecord, RunWorktree } from "../registry.ts";
import { loadRunHistory } from "../run-history.ts";
import type { ApiContext } from "./context.ts";

const HEARTBEAT_MS = 15_000;

interface StartInput {
	prompt: string;
	/** Title of the session a new thread starts, when the person named it. */
	title?: string;
	resume?: string;
	fork?: string;
	forkEntry?: string;
	model?: string;
	permissionMode?: PermissionMode;
	images?: ImageContent[];
	/** Directory the run works in when it is not the workspace: the run's own worktree. */
	cwd?: string;
	worktree?: RunWorktree;
}

/** Whether two directories name the same place, ignoring case on Windows. */
function sameDir(left: string, right: string): boolean {
	const a = resolve(left);
	const b = resolve(right);
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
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

	// The finished runs the workspace remembers from earlier server runs, newest first. Kept apart
	// from `/api/runs` so a client can tell what it can still stream or stop from what is history.
	if (path === "/api/runs/history" && req.method === "GET") {
		json(res, 200, await loadRunHistory(ctx.sessionDir));
		return true;
	}

	const match = /^\/api\/runs\/([^/]+)(?:\/(stream|cancel|messages|queue\/[^/]+|approvals\/[^/]+|asks\/[^/]+))?$/.exec(path);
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
		const messageId = randomUUID();
		if (mode === "steer") agent.steer(message);
		else agent.followUp(message);
		ctx.registry.enqueue(record, { id: messageId, text, mode, message, at: Date.now() });
		ctx.registry.push(record, "queue", { id: messageId, text, mode });
		json(res, 202, { id: messageId, mode });
		return true;
	}
	if (rest.startsWith("queue/")) {
		// A queued follow-up or steer the agent has not taken in yet can be taken back before it is sent.
		if (req.method !== "DELETE") return false;
		const messageId = decodeId(rest.slice("queue/".length));
		if (!ctx.registry.removeQueued(record, messageId)) throw new HttpError(404, "queued message not found");
		json(res, 200, { ok: true });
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
	const worktree = body.worktree;
	if (worktree !== undefined && typeof worktree !== "boolean") throw new HttpError(400, "worktree must be true or false");
	const agentName = optionalText(body.agent, "agent");
	if (agentName !== undefined && worktree === true) {
		throw new HttpError(400, "worktrees are only for Anvil's own agent");
	}
	// The kernel continues a session by id; a handoff to an outside agent may also name the session
	// file itself, so only the kernel's resume and fork are held to the id shape.
	const resume = agentName === undefined ? optionalId(body.resume, "resume") : optionalText(body.resume, "resume");
	const fork = agentName === undefined ? optionalId(body.fork, "fork") : optionalText(body.fork, "fork");
	if (resume !== undefined && fork !== undefined) {
		throw new HttpError(400, "resume and fork cannot be combined: resume continues a session, fork starts a new one");
	}
	const forkEntry = optionalText(body.forkEntry, "forkEntry");
	const title = optionalText(body.title, "title");
	const model = optionalText(body.model, "model");
	const mode = body.permissionMode;
	if (mode !== undefined && (typeof mode !== "string" || !isPermissionMode(mode))) {
		throw new HttpError(400, `permissionMode must be one of ${PERMISSION_MODES.join(", ")}`);
	}
	const images = imagesOf(body.images);
	const permissionMode = mode as PermissionMode | undefined;

	// An outside agent run is a run of its own: it cannot resume or fork an Anvil session. Naming a
	// session with `resume` or `fork` hands that conversation over as context instead, and the run
	// is recorded as a new session of its own.
	if (agentName !== undefined) {
		const source = resume ?? fork;
		let outsidePrompt = prompt;
		if (source !== undefined) {
			const previous = await handoffContext(ctx, source, fork === undefined ? undefined : forkEntry);
			outsidePrompt = buildHandoffPrompt(previous, prompt);
		}
		await startOutside(ctx, res, {
			prompt: outsidePrompt,
			name: agentName,
			...(permissionMode === undefined ? {} : { permissionMode }),
		});
		return;
	}

	if (resume !== undefined) {
		const busy = ctx.registry.busy(resume);
		if (busy !== undefined) {
			json(res, 409, { error: `session ${resume} is already running`, runningRunId: busy.id });
			return;
		}
	}

	// `worktree: true` gives the run a checkout of its own on an `anvil/...` branch, so its edits never
	// touch the main checkout until someone commits and merges them.
	const runWorktree = worktree === true ? await createRunWorktree(ctx) : undefined;
	// A thread that ran in a worktree keeps working in it on every later message: resuming a session
	// whose recorded directory is another checkout runs there, not back in the main one.
	let resumedCwd: string | undefined;
	if (resume !== undefined && worktree !== true) {
		try {
			const previous = await Session.open(await resolveSessionFile(ctx.sessionDir, resume));
			const recorded = previous.meta().cwd;
			if (recorded !== undefined && recorded !== "" && !sameDir(recorded, ctx.cwd) && existsSync(recorded)) {
				resumedCwd = recorded;
			}
		} catch {
			// A session that cannot be opened is reported by the run itself.
		}
	}

	const record = ctx.registry.create({
		prompt,
		...(model === undefined ? {} : { model }),
		...(permissionMode === undefined ? {} : { permissionMode }),
		...(resume === undefined ? {} : { sessionId: resume }),
		...(runWorktree === undefined ? {} : { worktree: runWorktree }),
	});
	void execute(ctx, record, {
		prompt,
		...(title === undefined ? {} : { title }),
		...(resume === undefined ? {} : { resume }),
		...(fork === undefined ? {} : { fork }),
		...(forkEntry === undefined ? {} : { forkEntry }),
		...(model === undefined ? {} : { model }),
		...(permissionMode === undefined ? {} : { permissionMode }),
		...(images === undefined ? {} : { images }),
		...(runWorktree !== undefined
			? { cwd: runWorktree.path, worktree: runWorktree }
			: resumedCwd !== undefined
				? { cwd: resumedCwd }
				: {}),
	});
	json(res, 201, { runId: record.id });
}

/** A worktree for one run, created from the workspace's repository; a plain directory is a 400. */
async function createRunWorktree(ctx: ApiContext): Promise<RunWorktree> {
	try {
		await repoRoot(ctx.cwd);
	} catch {
		throw new HttpError(400, "this workspace is not a git repository");
	}
	try {
		const worktree = await createSessionWorktree({ repo: ctx.cwd, sessionId: randomUUID() });
		return { name: worktree.name, path: worktree.path, branch: worktree.branch };
	} catch (error) {
		throw new HttpError(400, error instanceof Error ? error.message : String(error));
	}
}

async function execute(ctx: ApiContext, record: RunRecord, input: StartInput): Promise<void> {
	const push = (event: string, data: unknown): void => {
		ctx.registry.push(record, event, data);
	};
	const approve = approvalWaiter(ctx, record, push);
	const ask = async (request: AskRequest): Promise<string | undefined> => {
		const id = randomUUID();
		push("ask", {
			id,
			question: request.question,
			...(request.choices === undefined ? {} : { choices: request.choices }),
		});
		try {
			return await new Promise<string | undefined>((settle) => record.asks.set(id, { request, settle, at: Date.now() }));
		} finally {
			record.asks.delete(id);
		}
	};

	// The request decides where the run starts from and who answers it, never the options the server was started with.
	const { fork: _fork, forkEntry: _forkEntry, onAsk: _onAsk, ...base } = ctx.run;
	try {
		const result = await runPrompt({
			...base,
			// A worktree run works in its checkout, while its session stays in the project's session
			// directory. Checkpoints are off there: the store would live inside the worktree and be
			// committed with the branch, and undo reads checkpoints from the workspace root.
			...(input.cwd === undefined ? {} : { cwd: input.cwd, sessionDir: ctx.sessionDir, checkpoints: false }),
			...(input.title === undefined ? {} : { title: input.title }),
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
				// A message the agent took in from its queue is no longer waiting to be taken back.
				if (event.type === "message_start") ctx.registry.consumed(record, event.message);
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
		push("result", { ...result, ...(input.worktree === undefined ? {} : { worktree: input.worktree }) });
		ctx.registry.finish(record, "done", { sessionId: result.sessionId });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		push("error", { message });
		ctx.registry.finish(record, record.controller.signal.aborted ? "cancelled" : "error", { error: message });
	} finally {
		ctx.registry.settle(record);
	}
}

/**
 * Emits an approval frame and waits for the person at the client to answer it through the approval
 * route. A run that is cancelled, or a server that closes, resolves the waiting approval to deny.
 */
function approvalWaiter(
	ctx: ApiContext,
	record: RunRecord,
	push: (event: string, data: unknown) => void,
): (request: ApprovalRequest) => Promise<ApprovalDecision> {
	return async (request) => {
		const id = randomUUID();
		push("approval", { id, tool: request.tool, effect: request.effect, mode: request.mode, params: request.params });
		const sessionId = record.sessionId;
		if (sessionId !== undefined && ctx.sessionApprovals.get(sessionId)?.has(`${request.tool}:${request.effect}`) === true) {
			push("approval-resolved", { id, decision: "allow", scope: "session", auto: true });
			return "allow";
		}
		if (record.controller.signal.aborted) {
			push("approval-resolved", { id, decision: "deny", scope: "once" });
			return "deny";
		}
		try {
			return await new Promise<ApprovalDecision>((settle) => {
				const onAbort = (): void => {
					if (!record.approvals.delete(id)) return;
					push("approval-resolved", { id, decision: "deny", scope: "once" });
					settle("deny");
				};
				record.controller.signal.addEventListener("abort", onAbort, { once: true });
				record.approvals.set(id, {
					tool: request.tool,
					effect: request.effect,
					at: Date.now(),
					settle: (decision) => {
						record.controller.signal.removeEventListener("abort", onAbort);
						settle(decision);
					},
				});
			});
		} finally {
			record.approvals.delete(id);
		}
	};
}

interface OutsideStart {
	prompt: string;
	name: string;
	agent: OutsideAgentConfig;
	mode: PermissionMode;
}

/**
 * The conversation a handoff carries: the named session's transcript flattened to role and text,
 * with each tool call shortened to `[tool: <name>]`. `target` is a session id in the workspace's
 * session directory or a path to a session file; `entryId` picks another branch than the leaf.
 */
async function handoffContext(ctx: ApiContext, target: string, entryId: string | undefined): Promise<HandoffMessage[]> {
	let file: string;
	try {
		file = await resolveSessionFile(ctx.sessionDir, target);
	} catch {
		throw new HttpError(404, `no session "${target}" to hand off from`);
	}
	let exported: ExportedSession;
	try {
		exported = await loadExport(file, { ...(entryId === undefined ? {} : { entryId }), events: false });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		// An entry that is not on the session's branch is the caller's mistake; anything else is a session we cannot read.
		if (error instanceof SessionError && entryId !== undefined && message.startsWith(`entry ${entryId} `)) {
			throw new HttpError(400, message);
		}
		throw new HttpError(404, `could not read session "${target}": ${message}`);
	}
	return transcriptToHandoff(exported.transcript);
}

/** Tool statuses an outside agent reports once a call is over. */
const TOOL_ENDED = new Set(["completed", "failed", "cancelled"]);

/**
 * Starts a run that drives one configured outside agent over ACP. It looks the agent up in the
 * project's configuration and runs it in the registry like any other run, so the same frames,
 * approvals, cancellation and session list work for it.
 */
async function startOutside(
	ctx: ApiContext,
	res: ServerResponse,
	input: { prompt: string; name: string; permissionMode?: PermissionMode },
): Promise<void> {
	const { config } = await loadConfig(ctx.cwd, ctx.home === undefined ? {} : { homeDir: ctx.home });
	const configured = config.agents ?? {};
	const agent = configured[input.name];
	if (agent === undefined) {
		const names = Object.keys(configured);
		throw new HttpError(
			400,
			names.length === 0
				? `agent "${input.name}" is not configured; no outside agents are configured in .anvil/config.json`
				: `agent "${input.name}" is not configured; configured agents: ${names.join(", ")}`,
		);
	}
	// The request beats the server's mode; without either, the project's own mode is the ceiling.
	const mode = input.permissionMode ?? ctx.run.permissionMode ?? config.permission ?? "approval-required";
	const record = ctx.registry.create({
		prompt: input.prompt,
		permissionMode: mode,
	});
	void executeOutside(ctx, record, { prompt: input.prompt, name: input.name, agent, mode });
	json(res, 201, { runId: record.id });
}

async function executeOutside(ctx: ApiContext, record: RunRecord, input: OutsideStart): Promise<void> {
	const push = (event: string, data: unknown): void => {
		ctx.registry.push(record, event, data);
	};
	const approve = approvalWaiter(ctx, record, push);
	const openTools = new Map<string, { title: string; startedAt: number }>();
	const endTool = (call: OutsideToolCall): void => {
		const open = openTools.get(call.id);
		if (open === undefined) return;
		openTools.delete(call.id);
		push("tool", {
			phase: "end",
			toolCallId: call.id,
			toolName: call.title,
			result: call.status,
			isError: call.status === "failed",
			durationMs: Date.now() - open.startedAt,
		});
	};
	// A run that starts with a prompt shows it in the client, like a run of Anvil's own agent does.
	push("domain", { type: "run.started", prompt: input.prompt, timestamp: Date.now() });
	try {
		const outside = await recordOutsideRun({
			dir: ctx.sessionDir,
			cwd: ctx.cwd,
			name: input.name,
			prompt: input.prompt,
			mode: input.mode,
			events: true,
			run: (callbacks) =>
				promptOutsideAgent({
					agent: input.agent,
					cwd: ctx.cwd,
					prompt: input.prompt,
					mode: input.mode,
					approve,
					...(ctx.run.rules === undefined ? {} : { rules: ctx.run.rules }),
					signal: record.controller.signal,
					onTextDelta: (delta) => push("text", { delta }),
					logger: (message) => ctx.logger?.(`agent ${input.name}: ${message}`),
					onToolCall: (call) => {
						callbacks.onToolCall(call);
						openTools.set(call.id, { title: call.title, startedAt: Date.now() });
						push("tool", { phase: "start", toolCallId: call.id, toolName: call.title });
						// Some agents report a call that is already over in one notification.
						if (TOOL_ENDED.has(call.status)) {
							endTool(call);
							callbacks.onToolCallUpdate(call);
						}
					},
					onToolCallUpdate: (call) => {
						callbacks.onToolCallUpdate(call);
						if (TOOL_ENDED.has(call.status)) endTool(call);
					},
					onPermission: (permission) => {
						callbacks.onPermission(permission);
						if (permission.decision !== "deny") return;
						push("domain", {
							type: "policy.denied",
							tool: permission.title,
							effect: permission.effect,
							mode: input.mode,
							reason: "the run that delegated refused it",
							timestamp: Date.now(),
							...(permission.rule === undefined ? {} : { rule: permission.rule }),
						});
					},
					// The record checkpoints a file the agent is about to write, so undo can put it back.
					beforeWrite: callbacks.beforeWrite,
				}),
		});
		// A call the agent never closed did not finish: the client sees it ended rather than spinning.
		for (const [id, open] of openTools) {
			push("tool", {
				phase: "end",
				toolCallId: id,
				toolName: open.title,
				result: { status: "abandoned" },
				isError: true,
				durationMs: Date.now() - open.startedAt,
			});
		}
		openTools.clear();
		const { result, sessionId } = outside;
		const cancelled = record.controller.signal.aborted || result.stopReason === "cancelled";
		push("domain", {
			type: "run.finished",
			stopReason: result.stopReason,
			timestamp: Date.now(),
			...(result.error === undefined ? {} : { error: result.error }),
		});
		push("result", {
			stopReason: result.stopReason,
			text: result.text,
			...(result.error === undefined ? {} : { error: result.error }),
		});
		ctx.registry.finish(record, cancelled ? "cancelled" : result.error !== undefined ? "error" : "done", {
			sessionId,
			...(result.error === undefined ? {} : { error: result.error }),
		});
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
