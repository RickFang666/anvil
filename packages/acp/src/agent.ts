/**
 * Anvil as an ACP agent: an editor launches `anvil acp`, opens a session per conversation and
 * drives it over stdio. Every message, tool call and permission request reaches the client as a
 * `session/update` notification, and all of a turn's updates are written before its
 * `session/prompt` response.
 */

import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import type { AgentEvent } from "@anvil-agent/agent-core";
import type { UserMessage } from "@anvil-agent/llm";
import { loadMcpConfig, type McpServerConfig } from "@anvil-agent/mcp";
import {
	type ApprovalDecision,
	type ApprovalRequest,
	type Approver,
	isPermissionMode,
	PERMISSION_MODES,
	type PermissionMode,
} from "@anvil-agent/policy";
import { runPrompt, type RunOptions, type RunResult } from "@anvil-agent/server";
import { listSessions, resolveSessionFile, Session } from "@anvil-agent/session";
import {
	type AcpConnection,
	AcpError,
	type AcpHandlers,
	errorText,
	INTERNAL_ERROR,
	INVALID_PARAMS,
	INVALID_REQUEST,
	METHOD_NOT_FOUND,
	RESOURCE_NOT_FOUND,
	TURN_IN_FLIGHT,
} from "@anvil-agent/acp-client";
import { createClientHost } from "./host.ts";
import {
	ACP_PROTOCOL_VERSION,
	type AcpClientCapabilities,
	type AcpStopReason,
	configOptionsOf,
	MODE_CONFIG_ID,
	modesOf,
	parseClientCapabilities,
	renderPrompt,
	toolCallContent,
	toolKind,
} from "./protocol.ts";

/** Everything a turn needs except the prompt, the workspace, the session and the permission mode. */
export type AcpRunOptions = Omit<
	RunOptions,
	| "prompt"
	| "cwd"
	| "resume"
	| "fork"
	| "forkEntry"
	| "title"
	| "permissionMode"
	| "onApproval"
	| "onEvent"
	| "onTextDelta"
	| "signal"
>;

export interface AcpAgentOptions {
	connection: AcpConnection;
	run: AcpRunOptions;
	/** Where sessions live when a request names no directory. Default: `process.cwd()`. */
	cwd?: string;
	/** Permission mode of a session the client set none for. Default: `approval-required`. */
	defaultMode?: PermissionMode;
	name?: string;
	title?: string;
	version?: string;
	/** Turns go through this. Default: `runPrompt`. */
	runner?: (options: RunOptions) => Promise<RunResult>;
	logger?: (message: string) => void;
}

interface OpenCall {
	toolCallId: string;
	tool: string;
	args: unknown;
	/** True once a permission request has taken this call. */
	claimed: boolean;
}

interface Turn {
	controller: AbortController;
	cancelled: boolean;
	open: OpenCall[];
	messageId?: string;
}

interface AcpSession {
	id: string;
	cwd: string;
	dir: string;
	mode: PermissionMode;
	mcpServers: McpServerConfig[];
	alwaysAllowed: Set<string>;
	alwaysRejected: Set<string>;
	turn?: Turn;
}

const VERBS: Record<string, string> = {
	read: "Read",
	write: "Write",
	edit: "Edit",
	bash: "Run",
	glob: "Find files",
	grep: "Search",
	skill: "Load skill",
	remember: "Remember",
	code: "Run code",
	tool_search: "Search tools",
	tool_call: "Call tool",
	delegate: "Delegate",
	worktree_merge: "Merge worktree",
	worktree_discard: "Discard worktree",
};

function newId(prefix: string): string {
	return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function fieldOf(params: unknown, key: string): string | undefined {
	const value = recordOf(params)[key];
	return typeof value === "string" ? value : undefined;
}

function titleOf(tool: string, params: unknown): string {
	const verb = VERBS[tool] ?? tool;
	const path = fieldOf(params, "path");
	if (path !== undefined) return `${verb} ${path}`;
	const command = fieldOf(params, "command");
	return command === undefined ? verb : `${verb} ${command}`;
}

function textsOf(content: UserMessage["content"]): string[] {
	if (typeof content === "string") return content === "" ? [] : [content];
	const texts: string[] = [];
	for (const block of content) {
		if (block.type === "text" && block.text !== "") texts.push(block.text);
	}
	return texts;
}

/** A tool call the client has not seen yet, with the fields that let it describe the operation. */
function callOf(session: AcpSession, toolCallId: string, tool: string, args: unknown): Record<string, unknown> {
	const path = fieldOf(args, "path");
	return {
		sessionUpdate: "tool_call",
		toolCallId,
		title: titleOf(tool, args),
		name: tool,
		kind: toolKind(tool),
		status: "pending",
		...(path === undefined ? {} : { locations: [{ path: isAbsolute(path) ? path : join(session.cwd, path) }] }),
		...(args === undefined ? {} : { rawInput: args }),
	};
}

export function createAcpAgent(options: AcpAgentOptions): AcpHandlers {
	const { connection, run } = options;
	const runner = options.runner ?? runPrompt;
	const log = options.logger ?? (() => {});
	const baseCwd = options.cwd ?? process.cwd();
	const defaultMode = options.defaultMode ?? "approval-required";
	const sessions = new Map<string, AcpSession>();
	let capabilities: AcpClientCapabilities = parseClientCapabilities(undefined);
	let initialized = false;

	const notify = (session: AcpSession, update: Record<string, unknown>): void => {
		connection.notify("session/update", { sessionId: session.id, update });
	};

	const dirOf = (cwd: string): string => run.sessionDir ?? join(cwd, ".anvil", "sessions");

	const assertWithinCeiling = (mode: PermissionMode): void => {
		const ceiling = run.permissionCeiling;
		if (ceiling !== undefined && PERMISSION_MODES.indexOf(mode) > PERMISSION_MODES.indexOf(ceiling)) {
			throw new AcpError(INVALID_PARAMS, `permission mode "${mode}" is above the ceiling "${ceiling}"`);
		}
	};

	const sessionOf = (value: unknown): AcpSession => {
		if (typeof value !== "string") throw new AcpError(INVALID_PARAMS, "sessionId is required");
		const session = sessions.get(value);
		if (session === undefined) throw new AcpError(RESOURCE_NOT_FOUND, "unknown session", { sessionId: value });
		return session;
	};

	const absoluteCwd = (value: unknown): string => {
		if (typeof value !== "string" || !isAbsolute(value)) {
			throw new AcpError(INVALID_PARAMS, "cwd must be an absolute path");
		}
		return value;
	};

	/** Setup fields this agent does not advertise: refusing beats silently dropping them. */
	const refuseUnsupportedSetup = (record: Record<string, unknown>): void => {
		if (record.systemPrompt !== undefined) {
			throw new AcpError(INVALID_PARAMS, "this agent does not take a system prompt");
		}
		if (record.additionalDirectories !== undefined) {
			throw new AcpError(INVALID_PARAMS, "this agent does not take additional directories");
		}
	};

	const initialMode = (value: unknown): PermissionMode => {
		let mode = defaultMode;
		if (!Array.isArray(value)) return mode;
		const seen = new Set<string>();
		for (const entry of value) {
			const record = recordOf(entry);
			const id = record.configId;
			if (typeof id !== "string") continue;
			if (seen.has(id)) throw new AcpError(INVALID_PARAMS, `duplicate config option "${id}"`);
			seen.add(id);
			// An entry this agent cannot apply is ignored rather than refused.
			if (id === MODE_CONFIG_ID && typeof record.value === "string" && isPermissionMode(record.value)) {
				mode = record.value;
			}
		}
		assertWithinCeiling(mode);
		return mode;
	};

	/** The stdio MCP servers a client handed over. Anything else this agent cannot launch is dropped. */
	const mcpServersOf = (value: unknown): McpServerConfig[] => {
		if (!Array.isArray(value)) return [];
		const servers: McpServerConfig[] = [];
		for (const entry of value) {
			const record = recordOf(entry);
			const name = record.name;
			const command = record.command;
			if (record.type !== undefined && record.type !== "stdio") {
				log(`ignoring ${String(record.type)} MCP server "${String(name)}": this agent launches stdio servers only`);
				continue;
			}
			if (typeof name !== "string" || typeof command !== "string") {
				log("ignoring an MCP server without a name or a command");
				continue;
			}
			const env: Record<string, string> = {};
			for (const variable of Array.isArray(record.env) ? record.env : []) {
				const pair = recordOf(variable);
				if (typeof pair.name === "string" && typeof pair.value === "string") env[pair.name] = pair.value;
			}
			servers.push({
				name,
				command,
				args: (Array.isArray(record.args) ? record.args : []).filter((arg): arg is string => typeof arg === "string"),
				env,
			});
		}
		return servers;
	};

	/** The project's own servers stay, minus the ones the client replaces by name. */
	const mcpOptionOf = async (session: AcpSession): Promise<{ mcp?: RunOptions["mcp"] }> => {
		if (run.mcp === false) return { mcp: false };
		if (session.mcpServers.length === 0) return run.mcp === undefined ? {} : { mcp: run.mcp };
		const configured = await loadMcpConfig({ cwd: session.cwd });
		for (const failure of configured.failures) log(`mcp config: ${failure}`);
		const names = new Set(session.mcpServers.map((server) => server.name));
		return {
			mcp: { servers: [...configured.servers.filter((server) => !names.has(server.name)), ...session.mcpServers] },
		};
	};

	const publish = (session: AcpSession, turn: Turn, event: AgentEvent): void => {
		if (event.type === "message_start") {
			if (event.message.role === "assistant") turn.messageId = newId("msg");
			return;
		}
		if (event.type === "message_update") {
			const delta = event.assistantMessageEvent;
			if ((delta.type !== "text_delta" && delta.type !== "thinking_delta") || delta.delta === "") return;
			notify(session, {
				sessionUpdate: delta.type === "text_delta" ? "agent_message_chunk" : "agent_thought_chunk",
				messageId: turn.messageId,
				content: { type: "text", text: delta.delta },
			});
			return;
		}
		if (event.type === "tool_execution_start") {
			turn.open.push({ toolCallId: event.toolCallId, tool: event.toolName, args: event.args, claimed: false });
			notify(session, callOf(session, event.toolCallId, event.toolName, event.args));
			return;
		}
		if (event.type === "tool_execution_update") {
			const content = toolCallContent(event.partialResult);
			notify(session, {
				sessionUpdate: "tool_call_update",
				toolCallId: event.toolCallId,
				status: "in_progress",
				...(content.length === 0 ? {} : { content }),
			});
			return;
		}
		if (event.type === "tool_execution_end") {
			turn.open = turn.open.filter((call) => call.toolCallId !== event.toolCallId);
			const content = toolCallContent(event.result);
			const details = (event.result as { details?: unknown } | null)?.details;
			notify(session, {
				sessionUpdate: "tool_call_update",
				toolCallId: event.toolCallId,
				status: event.isError ? "failed" : "completed",
				...(content.length === 0 ? {} : { content }),
				...(details === undefined ? {} : { rawOutput: details }),
			});
		}
	};

	/** The tool call a permission request belongs to, announcing one the client has not seen. */
	const claim = (session: AcpSession, turn: Turn, request: ApprovalRequest): string => {
		const wanted = JSON.stringify(request.params ?? null);
		const open = turn.open.filter((call) => !call.claimed);
		const match =
			open.find((call) => call.tool === request.tool && JSON.stringify(call.args ?? null) === wanted) ??
			open.find((call) => call.tool === request.tool) ??
			open[0];
		if (match !== undefined) {
			match.claimed = true;
			return match.toolCallId;
		}
		// A tool the `code` tool runs has no execution event of its own, so the client hears about it here.
		const toolCallId = newId("call");
		turn.open.push({ toolCallId, tool: request.tool, args: request.params, claimed: true });
		notify(session, callOf(session, toolCallId, request.tool, request.params));
		return toolCallId;
	};

	const approverOf = (session: AcpSession, turn: Turn): Approver => {
		return async (request: ApprovalRequest): Promise<ApprovalDecision> => {
			if (turn.cancelled) return "deny";
			if (session.alwaysAllowed.has(request.tool)) return "allow";
			if (session.alwaysRejected.has(request.tool)) return "deny";

			const choices = [
				{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
				{ optionId: "allow-always", name: `Always allow ${request.tool} in this session`, kind: "allow_always" },
				{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
				{ optionId: "reject-always", name: `Never allow ${request.tool} in this session`, kind: "reject_always" },
			];
			let answer: unknown;
			try {
				answer = await connection.request("session/request_permission", {
					sessionId: session.id,
					toolCall: {
						toolCallId: claim(session, turn, request),
						title: titleOf(request.tool, request.params),
						name: request.tool,
						kind: toolKind(request.tool),
						status: "pending",
						rawInput: request.params,
					},
					options: choices,
				});
			} catch (error) {
				log(`permission request failed: ${errorText(error)}`);
				turn.cancelled = true;
				turn.controller.abort();
				return "deny";
			}

			const outcome = recordOf(recordOf(answer).outcome);
			if (outcome.outcome === "cancelled") {
				turn.cancelled = true;
				turn.controller.abort();
				return "deny";
			}
			// An outcome this agent did not offer is never treated as approval.
			if (outcome.outcome !== "selected" || typeof outcome.optionId !== "string") return "deny";
			const chosen = choices.find((choice) => choice.optionId === outcome.optionId);
			if (chosen === undefined) return "deny";
			if (chosen.kind === "allow_once") return "allow";
			if (chosen.kind === "allow_always") {
				session.alwaysAllowed.add(request.tool);
				return "allow";
			}
			if (chosen.kind === "reject_always") session.alwaysRejected.add(request.tool);
			return "deny";
		};
	};

	const prompt = async (params: unknown): Promise<{ stopReason: AcpStopReason }> => {
		const record = recordOf(params);
		const session = sessionOf(record.sessionId);
		if (session.turn !== undefined) {
			throw new AcpError(TURN_IN_FLIGHT, "a turn is already running for this session", { sessionId: session.id });
		}
		const text = renderPrompt(record.prompt);
		const turn: Turn = { controller: new AbortController(), cancelled: false, open: [] };
		session.turn = turn;
		try {
			const mcp = await mcpOptionOf(session);
			const host = createClientHost(connection, session.id, capabilities);
			const result = await runner({
				...run,
				...mcp,
				...(host === undefined ? {} : { host }),
				cwd: session.cwd,
				sessionDir: session.dir,
				resume: session.id,
				prompt: text,
				permissionMode: session.mode,
				onApproval: approverOf(session, turn),
				onEvent: (event) => publish(session, turn, event),
				signal: turn.controller.signal,
			});
			notify(session, {
				sessionUpdate: "usage_update",
				used: result.usage.totalTokens,
				size: run.contextWindow ?? 200_000,
				cost: { amount: result.usage.cost.total, currency: "USD" },
			});
			const { budgetStop } = result;
			if (budgetStop !== undefined && capabilities.notices) {
				const spent = budgetStop.limit === "tokens" ? `${budgetStop.spent} tokens` : `$${budgetStop.spent.toFixed(4)}`;
				notify(session, {
					sessionUpdate: "notice",
					severity: "warning",
					title: "Budget reached",
					description: `spent ${spent} of ${budgetStop.limitValue}`,
				});
			}
			if (turn.cancelled || result.stopReason === "aborted") return { stopReason: "cancelled" };
			if (result.error !== undefined) throw new AcpError(INTERNAL_ERROR, result.error);
			return { stopReason: result.stopReason === "length" ? "max_tokens" : "end_turn" };
		} catch (error) {
			// A cancelled turn must never reach the client as an error.
			if (turn.cancelled) return { stopReason: "cancelled" };
			throw error instanceof AcpError ? error : new AcpError(INTERNAL_ERROR, errorText(error));
		} finally {
			session.turn = undefined;
		}
	};

	const newSession = async (params: unknown): Promise<Record<string, unknown>> => {
		const record = recordOf(params);
		const cwd = absoluteCwd(record.cwd);
		refuseUnsupportedSetup(record);
		const mode = initialMode(record.configOptions);
		const dir = dirOf(cwd);
		const created = await Session.create({
			dir,
			cwd,
			model: { provider: run.provider ?? "anvil-gateway", model: run.model },
			events: run.events !== false,
		});
		await created.flush();
		const session: AcpSession = {
			id: created.id,
			cwd,
			dir,
			mode,
			mcpServers: mcpServersOf(record.mcpServers),
			alwaysAllowed: new Set(),
			alwaysRejected: new Set(),
		};
		sessions.set(session.id, session);
		return { sessionId: session.id, modes: modesOf(session.mode), configOptions: configOptionsOf(session.mode) };
	};

	const replay = (session: AcpSession, opened: Session): void => {
		for (const { message } of opened.transcript()) {
			if (message.role === "user") {
				const messageId = newId("msg");
				for (const text of textsOf(message.content)) {
					notify(session, { sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
				}
				continue;
			}
			if (message.role === "assistant") {
				const messageId = newId("msg");
				for (const part of message.content) {
					if (part.type === "text") {
						if (part.text !== "") {
							notify(session, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: part.text } });
						}
					} else if (part.type === "thinking") {
						if (part.thinking !== "") {
							notify(session, { sessionUpdate: "agent_thought_chunk", messageId, content: { type: "text", text: part.thinking } });
						}
					} else {
						notify(session, callOf(session, part.id, part.name, part.arguments));
					}
				}
				continue;
			}
			if (message.role === "toolResult") {
				const content = toolCallContent(message);
				notify(session, {
					sessionUpdate: "tool_call_update",
					toolCallId: message.toolCallId,
					status: message.isError ? "failed" : "completed",
					...(content.length === 0 ? {} : { content }),
					...(message.details === undefined ? {} : { rawOutput: message.details }),
				});
			}
		}
	};

	const loadSession = async (params: unknown): Promise<Record<string, unknown>> => {
		const record = recordOf(params);
		const sessionId = record.sessionId;
		if (typeof sessionId !== "string") throw new AcpError(INVALID_PARAMS, "sessionId is required");
		const cwd = absoluteCwd(record.cwd);
		refuseUnsupportedSetup(record);
		const dir = dirOf(cwd);
		let file: string;
		try {
			file = await resolveSessionFile(dir, sessionId);
		} catch {
			throw new AcpError(RESOURCE_NOT_FOUND, "unknown session", { sessionId });
		}
		const opened = await Session.open(file);
		const session: AcpSession = {
			id: opened.id,
			cwd,
			dir,
			mode: initialMode(record.configOptions),
			mcpServers: mcpServersOf(record.mcpServers),
			alwaysAllowed: new Set(),
			alwaysRejected: new Set(),
		};
		sessions.set(session.id, session);
		replay(session, opened);
		return { modes: modesOf(session.mode), configOptions: configOptionsOf(session.mode) };
	};

	const list = async (params: unknown): Promise<{ sessions: Record<string, unknown>[] }> => {
		const record = recordOf(params);
		if (record.cursor !== undefined) throw new AcpError(INVALID_PARAMS, "this agent does not paginate sessions");
		const cwd = record.cwd === undefined ? undefined : absoluteCwd(record.cwd);
		const found = await listSessions(dirOf(cwd ?? baseCwd));
		return {
			sessions: found
				.filter((summary) => cwd === undefined || summary.cwd === cwd)
				.map((summary) => ({
					sessionId: summary.id,
					cwd: summary.cwd,
					...(summary.title === undefined ? {} : { title: summary.title }),
					updatedAt: new Date(summary.updatedAt).toISOString(),
				})),
		};
	};

	const setMode = (params: unknown): Record<string, never> => {
		const record = recordOf(params);
		const session = sessionOf(record.sessionId);
		const modeId = record.modeId;
		if (typeof modeId !== "string" || !isPermissionMode(modeId)) {
			throw new AcpError(INVALID_PARAMS, `unknown mode "${String(modeId)}"`);
		}
		assertWithinCeiling(modeId);
		session.mode = modeId;
		return {};
	};

	const setConfigOption = (params: unknown): { configOptions: ReturnType<typeof configOptionsOf> } => {
		const record = recordOf(params);
		const session = sessionOf(record.sessionId);
		if (record.configId !== MODE_CONFIG_ID) {
			throw new AcpError(INVALID_PARAMS, `unknown config option "${String(record.configId)}"`);
		}
		const value = record.value;
		if (typeof value !== "string" || !isPermissionMode(value)) {
			throw new AcpError(INVALID_PARAMS, `unknown permission mode "${String(value)}"`);
		}
		assertWithinCeiling(value);
		session.mode = value;
		return { configOptions: configOptionsOf(session.mode) };
	};

	const initialize = (params: unknown): Record<string, unknown> => {
		const record = recordOf(params);
		const requested = record.protocolVersion;
		if (typeof requested !== "number" || !Number.isInteger(requested)) {
			throw new AcpError(INVALID_PARAMS, "protocolVersion must be an integer");
		}
		capabilities = parseClientCapabilities(record.clientCapabilities);
		initialized = true;
		return {
			// v1 asks for the latest version the agent supports, whatever the client asked for.
			protocolVersion: ACP_PROTOCOL_VERSION,
			agentCapabilities: {
				loadSession: true,
				promptCapabilities: { image: false, audio: false, embeddedContext: true },
				mcpCapabilities: { http: false, sse: false },
				sessionCapabilities: { list: {} },
			},
			agentInfo: {
				name: options.name ?? "anvil",
				title: options.title ?? "Anvil",
				version: options.version ?? "0.1.0",
			},
			authMethods: [],
		};
	};

	return {
		async request(method, params) {
			if (method === "initialize") return initialize(params);
			if (!initialized) throw new AcpError(INVALID_REQUEST, "initialize must come first");
			switch (method) {
				case "authenticate":
					throw new AcpError(INVALID_PARAMS, "this agent advertises no authentication methods");
				case "session/new":
					return newSession(params);
				case "session/load":
					return loadSession(params);
				case "session/list":
					return list(params);
				case "session/prompt":
					return prompt(params);
				case "session/set_mode":
					return setMode(params);
				case "session/set_config_option":
					return setConfigOption(params);
				default:
					throw new AcpError(METHOD_NOT_FOUND, `unknown method ${method}`);
			}
		},
		async notification(method, params) {
			if (!initialized || method !== "session/cancel") return;
			const sessionId = recordOf(params).sessionId;
			const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
			// Cancelling a session with no turn in flight is a no-op.
			if (session?.turn === undefined) return;
			session.turn.cancelled = true;
			session.turn.controller.abort();
		},
	};
}
