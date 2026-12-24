/**
 * Anvil as an ACP client: another vendor's agent becomes a sub-agent. This side starts the process,
 * opens one session inside the directory it was given and answers the agent's file and permission
 * requests from the run that delegated, so an outside agent never gets more authority than the mode
 * it inherited.
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { Approver, PermissionMode, ToolEffect } from "@anvil/policy";
import type { OutsideAgentConfig } from "./agents.ts";
import {
	ACP_PROTOCOL_VERSION,
	AcpError,
	type AcpConnection,
	type AcpHandlers,
	errorText,
	INVALID_PARAMS,
	INVALID_REQUEST,
	METHOD_NOT_FOUND,
	serveAcp,
} from "./connection.ts";

/** How long a finished or cancelled agent gets to exit before it is killed. */
const GRACE_MS = 2000;
const STDERR_LIMIT = 8 * 1024;

export interface OutsidePromptInput {
	agent: OutsideAgentConfig;
	/** Directory the agent works in; every file request is resolved inside it. */
	cwd: string;
	prompt: string;
	/** Permission mode of the run that delegated. The agent never gets more than this. */
	mode: PermissionMode;
	/** Asked when the mode does not allow a call on its own. Without one such a call is refused. */
	approve?: Approver;
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
	logger?: (message: string) => void;
}

export interface OutsideToolCall {
	id: string;
	title: string;
	kind: string;
	status: string;
}

export interface OutsidePermission {
	title: string;
	effect: ToolEffect;
	decision: "allow" | "deny";
}

export interface OutsidePromptResult {
	/** The agent's own words, concatenated. */
	text: string;
	stopReason: string;
	sessionId: string;
	/** Every tool call the agent reported, in the order it first reported them. */
	toolCalls: OutsideToolCall[];
	/** Every permission the agent asked for, and how it was answered. */
	permissions: OutsidePermission[];
	error?: string;
}

const EFFECTS: Record<string, ToolEffect> = {
	read: "read",
	search: "read",
	fetch: "read",
	think: "read",
	edit: "write",
	delete: "write",
	move: "write",
	execute: "execute",
	switch_mode: "execute",
	other: "execute",
};

const ALLOW_KINDS = ["allow_once", "allow_always"];
const REJECT_KINDS = ["reject_once", "reject_always"];

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** What a tool call does, from the kind the agent gave it. An unknown kind executes. */
function effectOf(kind: unknown): ToolEffect {
	return (typeof kind === "string" ? EFFECTS[kind] : undefined) ?? "execute";
}

/** The same verdicts the policy gate gives Anvil's own tools. */
function disposition(mode: PermissionMode, effect: ToolEffect): "allow" | "approve" | "deny" {
	if (effect === "read" || mode === "full-access") return "allow";
	if (mode === "read-only") return "deny";
	if (mode === "auto-edit" && effect === "write") return "allow";
	return "approve";
}

/** The first option of the wanted kinds, in the order they are preferred. */
function optionFor(options: unknown[], kinds: string[]): string | undefined {
	for (const kind of kinds) {
		for (const option of options) {
			const record = recordOf(option);
			if (record.kind === kind && typeof record.optionId === "string") return record.optionId;
		}
	}
	return undefined;
}

export async function promptOutsideAgent(input: OutsidePromptInput): Promise<OutsidePromptResult> {
	const log = input.logger ?? (() => {});
	const result: OutsidePromptResult = {
		text: "",
		stopReason: "error",
		sessionId: "",
		toolCalls: [],
		permissions: [],
	};
	const toolCalls = new Map<string, OutsideToolCall>();
	// Read-only never writes; every other mode may, and approval-required asks before each write.
	const mayWrite = input.mode !== "read-only";

	const child = spawn(input.agent.command, input.agent.args ?? [], {
		cwd: input.cwd,
		env: { ...process.env, ...input.agent.env },
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	// An agent that dies mid-conversation must not take the run down with an unhandled stream error.
	child.stdin.on("error", () => {});
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		if (stderr.length >= STDERR_LIMIT) return;
		stderr += chunk;
		for (const line of chunk.split("\n")) {
			if (line.trim() !== "") log(`[${input.agent.command}] ${line.trim()}`);
		}
	});

	const started = new Promise<void>((resolveStarted, rejectStarted) => {
		child.once("spawn", () => resolveStarted());
		child.once("error", (error) => rejectStarted(error));
	});

	let connection: AcpConnection | undefined;
	let sessionId = "";

	const pathOf = (value: unknown): string => {
		if (typeof value !== "string" || value === "") throw new AcpError(INVALID_PARAMS, "path is required");
		return isAbsolute(value) ? value : resolve(input.cwd, value);
	};

	const handlers: AcpHandlers = {
		async request(method, params) {
			const record = recordOf(params);
			switch (method) {
				case "fs/read_text_file": {
					const content = await readFile(pathOf(record.path), "utf-8");
					const line = typeof record.line === "number" ? record.line : undefined;
					const limit = typeof record.limit === "number" ? record.limit : undefined;
					if (line === undefined && limit === undefined) return { content };
					const from = Math.max(1, line ?? 1) - 1;
					const lines = content.split("\n").slice(from, limit === undefined ? undefined : from + limit);
					return { content: lines.join("\n") };
				}
				case "fs/write_text_file": {
					if (!mayWrite) {
						throw new AcpError(METHOD_NOT_FOUND, `this client writes no files in ${input.mode} mode`);
					}
					if (typeof record.content !== "string") throw new AcpError(INVALID_PARAMS, "content is required");
					const path = pathOf(record.path);
					if (input.mode === "approval-required") {
						// The agent may have asked and been told yes; the write itself is still a write.
						const answer =
							input.approve === undefined
								? "deny"
								: await input.approve({
										tool: "write",
										effect: "write",
										mode: input.mode,
										params: { path, content: record.content },
									});
						const decision = answer === "allow" ? "allow" : "deny";
						result.permissions.push({ title: `Write ${path}`, effect: "write", decision });
						if (decision === "deny") {
							throw new AcpError(INVALID_REQUEST, "the run that delegated refused this write");
						}
					}
					await writeFile(path, record.content, "utf-8");
					return {};
				}
				case "session/request_permission": {
					const call = recordOf(record.toolCall);
					const title = typeof call.title === "string" ? call.title : String(call.name ?? "tool call");
					const effect = effectOf(call.kind);
					const verdict = disposition(input.mode, effect);
					let decision: "allow" | "deny" = verdict === "deny" ? "deny" : "allow";
					if (verdict === "approve") {
						const answer =
							input.approve === undefined
								? "deny"
								: await input.approve({
										tool: typeof call.name === "string" ? call.name : title,
										effect,
										mode: input.mode,
										params: call.rawInput,
									});
						decision = answer === "allow" ? "allow" : "deny";
					}
					result.permissions.push({ title, effect, decision });
					const options = Array.isArray(record.options) ? record.options : [];
					const optionId = optionFor(options, decision === "allow" ? ALLOW_KINDS : REJECT_KINDS);
					// An agent that offers no way to say no is cancelled rather than talked into a yes.
					if (optionId === undefined) return { outcome: { outcome: "cancelled" } };
					return { outcome: { outcome: "selected", optionId } };
				}
				default:
					throw new AcpError(METHOD_NOT_FOUND, `this client does not serve ${method}`);
			}
		},
		notification(method, params) {
			if (method !== "session/update") return;
			const update = recordOf(recordOf(params).update);
			switch (update.sessionUpdate) {
				case "agent_message_chunk": {
					const content = recordOf(update.content);
					if (content.type === "text" && typeof content.text === "string" && content.text !== "") {
						result.text += content.text;
						input.onTextDelta?.(content.text);
					}
					return;
				}
				case "tool_call": {
					const id = typeof update.toolCallId === "string" ? update.toolCallId : `call_${toolCalls.size + 1}`;
					toolCalls.set(id, {
						id,
						title: typeof update.title === "string" ? update.title : id,
						kind: typeof update.kind === "string" ? update.kind : "other",
						status: typeof update.status === "string" ? update.status : "pending",
					});
					return;
				}
				case "tool_call_update": {
					const call = toolCalls.get(typeof update.toolCallId === "string" ? update.toolCallId : "");
					if (call !== undefined && typeof update.status === "string") call.status = update.status;
					return;
				}
				default:
					// Thoughts, plans and notices stay with the agent that produced them.
					return;
			}
		},
	};

	const server = serveAcp({
		input: child.stdout,
		output: child.stdin,
		create: (created) => {
			connection = created;
			return handlers;
		},
		logger: (message) => log(`[acp] ${message}`),
	});
	server.done.catch(() => undefined);

	const stop = async (): Promise<void> => {
		if (child.exitCode !== null || child.signalCode !== null) return;
		child.stdin.end();
		const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
		const kill = setTimeout(() => child.kill(), GRACE_MS);
		await Promise.race([exited, new Promise<void>((resolveExit) => setTimeout(resolveExit, GRACE_MS * 2))]);
		clearTimeout(kill);
		if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
	};

	// A cancelled turn is asked to stop first; an agent that ignores the request is killed.
	const cancel = (): void => {
		if (sessionId !== "") connection?.notify("session/cancel", { sessionId });
		setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill();
		}, GRACE_MS).unref();
	};
	input.signal?.addEventListener("abort", cancel, { once: true });

	try {
		await started;
		const initialize = recordOf(
			await connection!.request("initialize", {
				protocolVersion: ACP_PROTOCOL_VERSION,
				clientCapabilities: { fs: { readTextFile: true, writeTextFile: mayWrite }, terminal: false },
			}),
		);
		if (typeof initialize.protocolVersion === "number" && initialize.protocolVersion !== ACP_PROTOCOL_VERSION) {
			throw new Error(
				`the agent speaks ACP version ${initialize.protocolVersion}, this client speaks ${ACP_PROTOCOL_VERSION}`,
			);
		}
		const created = recordOf(await connection!.request("session/new", { cwd: input.cwd, mcpServers: [] }));
		if (typeof created.sessionId !== "string") throw new Error("the agent opened no session");
		sessionId = created.sessionId;
		result.sessionId = sessionId;
		if (input.signal?.aborted === true) cancel();
		const answer = recordOf(
			await connection!.request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }),
		);
		result.stopReason = typeof answer.stopReason === "string" ? answer.stopReason : "end_turn";
	} catch (error) {
		result.error = errorText(error);
		if (input.signal?.aborted === true) result.stopReason = "cancelled";
	} finally {
		input.signal?.removeEventListener("abort", cancel);
		await stop();
	}

	result.toolCalls = [...toolCalls.values()];
	const tail = stderr.trim();
	if (result.error !== undefined && tail !== "") {
		result.error = `${result.error}\n${tail.split("\n").slice(-5).join("\n")}`;
	}
	return result;
}
