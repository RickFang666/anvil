/**
 * Anvil as an ACP client: another vendor's agent becomes a sub-agent. This side starts the process,
 * opens one session inside the directory it was given and answers the agent's file and permission
 * requests from the run that delegated, so an outside agent never gets more authority than the mode
 * it inherited.
 */

import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { Approver, PermissionMode, PolicyRule, ToolEffect } from "@anvil-agent/policy";
import type { OutsideAgentConfig } from "./agents.ts";
import {
	ACP_PROTOCOL_VERSION,
	AcpError,
	type AcpHandlers,
	errorText,
	INVALID_PARAMS,
	INVALID_REQUEST,
	METHOD_NOT_FOUND,
} from "./connection.ts";
import { ALLOW_KINDS, decide, effectOf, optionFor, REJECT_KINDS } from "./permissions.ts";
import { type AgentProcess, GRACE_MS, startAgentProcess } from "./process.ts";
import { recordOf } from "./record.ts";
import { createTerminalHost } from "./terminal.ts";

export interface OutsidePromptInput {
	agent: OutsideAgentConfig;
	/** Directory the agent works in; every file request is resolved inside it. */
	cwd: string;
	prompt: string;
	/** Permission mode of the run that delegated. The agent never gets more than this. */
	mode: PermissionMode;
	/** Asked when the mode does not allow a call on its own. Without one such a call is refused. */
	approve?: Approver;
	/** Rules of the run that delegated, tried in order. The first one that matches decides. */
	rules?: readonly PolicyRule[];
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
	/** Called once for every tool call, when the agent first reports it. */
	onToolCall?: (call: OutsideToolCall) => void;
	/** Called whenever the agent reports a new status for a tool call it already reported. */
	onToolCallUpdate?: (call: OutsideToolCall) => void;
	/** Called for every permission that was decided, however it was decided. */
	onPermission?: (permission: OutsidePermission) => void;
	/**
	 * Called with the absolute path of a file the agent is about to write, after the policy allows the
	 * write and before the file is changed, so a host can checkpoint it. A rejection stops the write
	 * and is reported to the agent as its failure.
	 */
	beforeWrite?: (absolutePath: string) => Promise<void> | void;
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
	/** What the rule that decided it says about itself, when a rule did. */
	rule?: string;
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
	const notePermission = (permission: OutsidePermission): void => {
		result.permissions.push(permission);
		input.onPermission?.(permission);
	};
	// Read-only never writes and never runs a command; every other mode may, and asks first when the
	// mode does not allow the call on its own.
	const mayWrite = input.mode !== "read-only" && input.mode !== "plan";
	const terminals = createTerminalHost({
		cwd: input.cwd,
		mode: input.mode,
		enabled: mayWrite,
		...(input.approve === undefined ? {} : { approve: input.approve }),
		...(input.rules === undefined ? {} : { rules: input.rules }),
		onPermission: notePermission,
	});

	let sessionId = "";
	let agent: AgentProcess | undefined;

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
					// The agent may have asked and been told yes; the write itself is still a write.
					const { decision, rule } = await decide({
						mode: input.mode,
						effect: "write",
						tool: "write",
						params: { path, content: record.content },
						...(input.rules === undefined ? {} : { rules: input.rules }),
						...(input.approve === undefined ? {} : { approve: input.approve }),
					});
					notePermission({
						title: `Write ${path}`,
						effect: "write",
						decision,
						...(rule === undefined ? {} : { rule }),
					});
					if (decision === "deny") {
						throw new AcpError(INVALID_REQUEST, "the run that delegated refused this write");
					}
					await input.beforeWrite?.(path);
					await writeFile(path, record.content, "utf-8");
					return {};
				}
				case "session/request_permission": {
					const call = recordOf(record.toolCall);
					const title = typeof call.title === "string" ? call.title : String(call.name ?? "tool call");
					const effect = effectOf(call.kind);
					const { decision, rule } = await decide({
						mode: input.mode,
						effect,
						tool: typeof call.name === "string" ? call.name : title,
						params: call.rawInput,
						...(input.rules === undefined ? {} : { rules: input.rules }),
						...(input.approve === undefined ? {} : { approve: input.approve }),
					});
					notePermission({ title, effect, decision, ...(rule === undefined ? {} : { rule }) });
					const options = Array.isArray(record.options) ? record.options : [];
					const optionId = optionFor(options, decision === "allow" ? ALLOW_KINDS : REJECT_KINDS);
					// An agent that offers no way to say no is cancelled rather than talked into a yes.
					if (optionId === undefined) return { outcome: { outcome: "cancelled" } };
					return { outcome: { outcome: "selected", optionId } };
				}
				case "terminal/create":
				case "terminal/wait_for_exit":
				case "terminal/output":
				case "terminal/kill":
				case "terminal/release":
					return await terminals.handle(method, record);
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
					const call: OutsideToolCall = {
						id,
						title: typeof update.title === "string" ? update.title : id,
						kind: typeof update.kind === "string" ? update.kind : "other",
						status: typeof update.status === "string" ? update.status : "pending",
					};
					toolCalls.set(id, call);
					input.onToolCall?.(call);
					return;
				}
				case "tool_call_update": {
					const call = toolCalls.get(typeof update.toolCallId === "string" ? update.toolCallId : "");
					if (call === undefined || typeof update.status !== "string") return;
					call.status = update.status;
					input.onToolCallUpdate?.(call);
					return;
				}
				default:
					// Thoughts, plans and notices stay with the agent that produced them.
					return;
			}
		},
	};

	// A cancelled turn is asked to stop first; an agent that ignores the request is killed. Whatever
	// command the agent started goes with it.
	const cancel = (): void => {
		terminals.close();
		if (sessionId !== "") agent?.connection.notify("session/cancel", { sessionId });
		setTimeout(() => agent?.kill(), GRACE_MS).unref();
	};
	input.signal?.addEventListener("abort", cancel, { once: true });

	try {
		agent = await startAgentProcess({ agent: input.agent, cwd: input.cwd, handlers, logger: log });
		const initialize = recordOf(
			await agent.connection.request("initialize", {
				protocolVersion: ACP_PROTOCOL_VERSION,
				clientCapabilities: { fs: { readTextFile: true, writeTextFile: mayWrite }, terminal: mayWrite },
			}),
		);
		if (typeof initialize.protocolVersion === "number" && initialize.protocolVersion !== ACP_PROTOCOL_VERSION) {
			throw new Error(
				`the agent speaks ACP version ${initialize.protocolVersion}, this client speaks ${ACP_PROTOCOL_VERSION}`,
			);
		}
		const created = recordOf(await agent.connection.request("session/new", { cwd: input.cwd, mcpServers: [] }));
		if (typeof created.sessionId !== "string") throw new Error("the agent opened no session");
		sessionId = created.sessionId;
		result.sessionId = sessionId;
		if (input.signal?.aborted === true) cancel();
		const answer = recordOf(
			await agent.connection.request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }),
		);
		result.stopReason = typeof answer.stopReason === "string" ? answer.stopReason : "end_turn";
		// An agent that answered after the run was abandoned still ran a cancelled turn.
		if (input.signal?.aborted === true) result.stopReason = "cancelled";
	} catch (error) {
		result.error = errorText(error);
		if (input.signal?.aborted === true) result.stopReason = "cancelled";
	} finally {
		input.signal?.removeEventListener("abort", cancel);
		terminals.close();
		await agent?.stop();
	}

	result.toolCalls = [...toolCalls.values()];
	const tail = (agent?.stderr() ?? "").trim();
	if (result.error !== undefined && tail !== "") {
		result.error = `${result.error}\n${tail.split("\n").slice(-5).join("\n")}`;
	}
	return result;
}
