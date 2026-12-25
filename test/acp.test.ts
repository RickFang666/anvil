import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	AcpError,
	type AcpConnection,
	type AcpHandlers,
	type AcpRunOptions,
	createAcpAgent,
	INTERNAL_ERROR,
	INVALID_PARAMS,
	INVALID_REQUEST,
	METHOD_NOT_FOUND,
	PARSE_ERROR,
	RESOURCE_NOT_FOUND,
	serveAcp,
	TURN_IN_FLIGHT,
} from "@anvil-agent/acp";
import type { AgentEvent } from "@anvil-agent/agent-core";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { ApprovalRequest, PermissionMode } from "@anvil-agent/policy";
import type { RunOptions, RunResult } from "@anvil-agent/server";

type Frame = Record<string, unknown>;
interface Recorded {
	method: string;
	params: Record<string, unknown>;
}

const tick = async (): Promise<void> => {
	await new Promise((resolve) => setTimeout(resolve, 0));
};

async function until(done: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 400; attempt++) {
		if (done()) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error("timed out waiting for the agent");
}

function result(overrides: Partial<RunResult> = {}): RunResult {
	return {
		sessionId: "s1",
		sessionFile: "s1.jsonl",
		stopReason: "stop",
		text: "",
		memoryFiles: [],
		skills: [],
		extensions: [],
		extensionFailures: [],
		worktrees: [],
		todos: [],
		mcpServers: [],
		deferredTools: [],
		mcpFailures: [],
		permissionMode: "approval-required",
		permissionDenials: [],
		sandbox: "none",
		usage: {
			input: 10,
			output: 20,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 30,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		compactions: 0,
		checkpoints: 0,
		retries: 0,
		hookFailures: [],
		resumed: true,
		...overrides,
	};
}

function event(value: Record<string, unknown>): AgentEvent {
	return value as unknown as AgentEvent;
}

/** An agent on a connection that records what it says and answers what it asks. */
function recorder(answer: (method: string, params: Record<string, unknown>) => unknown = () => ({})) {
	const notifications: Recorded[] = [];
	const requests: Recorded[] = [];
	const connection: AcpConnection = {
		notify(method, params) {
			notifications.push({ method, params: (params ?? {}) as Record<string, unknown> });
		},
		async request<T>(method: string, params?: unknown): Promise<T> {
			const record = (params ?? {}) as Record<string, unknown>;
			requests.push({ method, params: record });
			return (await answer(method, record)) as T;
		},
	};
	return { connection, notifications, requests };
}

async function agent(
	overrides: {
		run?: Partial<AcpRunOptions>;
		defaultMode?: PermissionMode;
		runner?: (options: RunOptions) => Promise<RunResult>;
		answer?: (method: string, params: Record<string, unknown>) => unknown;
	} = {},
) {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-acp-"));
	const { connection, notifications, requests } = recorder(overrides.answer);
	const handlers = createAcpAgent({
		connection,
		cwd,
		run: { model: "mock-anthropic", events: false, ...overrides.run },
		...(overrides.defaultMode === undefined ? {} : { defaultMode: overrides.defaultMode }),
		...(overrides.runner === undefined ? {} : { runner: overrides.runner }),
	});
	const initialize = async (clientCapabilities: Record<string, unknown> = {}) =>
		(await handlers.request("initialize", { protocolVersion: 1, clientCapabilities })) as Record<string, unknown>;
	const newSession = async (extra: Record<string, unknown> = {}) =>
		(
			(await handlers.request("session/new", { cwd, mcpServers: [], ...extra })) as {
				sessionId: string;
				modes: { currentModeId: string };
				configOptions: { id: string; currentValue: string }[];
			}
		);
	const updates = () =>
		notifications
			.filter((entry) => entry.method === "session/update")
			.map((entry) => entry.params.update as Record<string, unknown>);
	return { handlers, notifications, requests, updates, cwd, initialize, newSession };
}

async function codeOf(promise: Promise<unknown>): Promise<number> {
	try {
		await promise;
	} catch (error) {
		return error instanceof AcpError ? error.code : INTERNAL_ERROR;
	}
	throw new Error("the request succeeded");
}

/** One ACP conversation over a stream pair: every frame the agent writes is collected. */
function harness(
	create: (connection: AcpConnection) => AcpHandlers,
	answer: (frame: Frame) => unknown = () => undefined,
) {
	const input = new PassThrough();
	const output = new PassThrough();
	const frames: Frame[] = [];
	let buffer = "";
	output.setEncoding("utf8");
	output.on("data", (chunk: string) => {
		buffer += chunk;
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			index = buffer.indexOf("\n");
			if (line === "") continue;
			const frame = JSON.parse(line) as Frame;
			frames.push(frame);
			const reply = answer(frame);
			if (reply !== undefined) input.write(`${JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: reply })}\n`);
		}
	});
	const server = serveAcp({ input, output, create, logger: () => {} });
	const send = (message: unknown): void => {
		input.write(`${JSON.stringify(message)}\n`);
	};
	const answerOf = (id: number): Frame | undefined =>
		frames.find((frame) => frame.id === id && !("method" in frame));
	return { frames, server, input, send, answerOf };
}

const quiet: AcpHandlers = {
	async request() {
		return { ok: true };
	},
	notification() {},
};

describe("acp transport", () => {
	it("echoes the id with the type the client used", async () => {
		const { frames, send } = harness(() => quiet);

		send({ jsonrpc: "2.0", id: "abc", method: "initialize", params: {} });
		send({ jsonrpc: "2.0", id: 7, method: "initialize", params: {} });
		await until(() => frames.length >= 2);

		expect(frames[0]?.id).toBe("abc");
		expect(frames[1]?.id).toBe(7);
		expect(frames[0]?.result).toEqual({ ok: true });
	});

	it("answers invalid JSON with a null id", async () => {
		const { frames, input } = harness(() => quiet);

		input.write("not json\n");
		await until(() => frames.length >= 1);

		expect(frames[0]?.id).toBeNull();
		expect((frames[0]?.error as { code: number }).code).toBe(PARSE_ERROR);
	});

	it("never answers a notification, whatever the handler does with it", async () => {
		const logged: string[] = [];
		const input = new PassThrough();
		const output = new PassThrough();
		const frames: Frame[] = [];
		output.setEncoding("utf8");
		output.on("data", (chunk: string) => {
			for (const line of chunk.split("\n")) {
				if (line.trim() !== "") frames.push(JSON.parse(line) as Frame);
			}
		});
		serveAcp({
			input,
			output,
			logger: (message) => logged.push(message),
			create: () => ({
				async request() {
					return { ok: true };
				},
				notification() {
					throw new Error("boom");
				},
			}),
		});

		input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: {} })}\n`);
		input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
		await until(() => frames.length >= 1);
		await tick();

		expect(frames).toHaveLength(1);
		expect(frames[0]?.id).toBe(1);
		expect(logged.join("\n")).toContain("boom");
	});

	it("settles the agent's own request by id", async () => {
		const { frames, send, input } = harness((connection) => ({
			async request(method) {
				if (method === "ask") return connection.request("session/request_permission", { sessionId: "s" });
				throw new AcpError(METHOD_NOT_FOUND, "no");
			},
			notification() {},
		}));

		send({ jsonrpc: "2.0", id: 1, method: "ask", params: {} });
		await until(() => frames.some((frame) => frame.method === "session/request_permission"));
		input.write(
			`${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { outcome: { outcome: "selected", optionId: "allow-once" } } })}\n`,
		);
		await until(() => frames.some((frame) => frame.id === 1 && !("method" in frame)));

		expect(frames.at(-1)?.result).toEqual({ outcome: { outcome: "selected", optionId: "allow-once" } });
	});

	it("fails the agent's request when the client answers with an error", async () => {
		const { frames, send, input } = harness((connection) => ({
			async request() {
				return connection.request("session/request_permission", { sessionId: "s" });
			},
			notification() {},
		}));

		send({ jsonrpc: "2.0", id: 1, method: "ask", params: {} });
		await until(() => frames.some((frame) => frame.method === "session/request_permission"));
		input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "no" } })}\n`);
		await until(() => frames.some((frame) => frame.id === 1 && !("method" in frame)));

		expect((frames.at(-1)?.error as { code: number }).code).toBe(-32001);
	});

	it("rejects what the agent still waits for when the client goes away", async () => {
		let failure: unknown;
		const { frames, send, input, server } = harness((connection) => ({
			async request() {
				try {
					await connection.request("never");
				} catch (error) {
					failure = error;
				}
				return {};
			},
			notification() {},
		}));

		send({ jsonrpc: "2.0", id: 1, method: "ask", params: {} });
		await until(() => frames.some((frame) => frame.method === "never"));
		input.end();
		await server.done;
		await tick();

		expect(failure).toBeInstanceOf(AcpError);
	});

	it("reads a last message that has no newline", async () => {
		const { frames, input, server } = harness(() => quiet);

		input.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
		await server.done;
		await tick();

		expect(frames[0]?.id).toBe(1);
	});
});

describe("acp agent", () => {
	it("refuses every method before initialize", async () => {
		const { handlers } = await agent();

		expect(await codeOf(handlers.request("session/new", { cwd: "/tmp" }))).toBe(INVALID_REQUEST);
	});

	it("initializes with version 1 and no authentication", async () => {
		const { initialize } = await agent();

		const answer = await initialize();

		expect(answer.protocolVersion).toBe(1);
		expect(answer.authMethods).toEqual([]);
		expect(answer.agentInfo).toMatchObject({ name: "anvil" });
		expect(answer.agentCapabilities).toMatchObject({
			loadSession: true,
			promptCapabilities: { image: false, audio: false, embeddedContext: true },
			mcpCapabilities: { http: false, sse: false },
		});
	});

	it("refuses a protocol version that is not an integer", async () => {
		const { handlers } = await agent();

		expect(await codeOf(handlers.request("initialize", { protocolVersion: "1" }))).toBe(INVALID_PARAMS);
	});

	it("refuses authentication and unknown methods", async () => {
		const { handlers, initialize } = await agent();
		await initialize();

		expect(await codeOf(handlers.request("authenticate", { methodId: "x" }))).toBe(INVALID_PARAMS);
		expect(await codeOf(handlers.request("session/close", {}))).toBe(METHOD_NOT_FOUND);
	});

	it("creates a session on disk and advertises its permission modes", async () => {
		const { cwd, initialize, newSession } = await agent();
		await initialize();

		const session = await newSession();

		expect(session.sessionId).toMatch(/^[0-9a-f]{8}/);
		expect(session.modes.currentModeId).toBe("approval-required");
		expect(session.configOptions).toHaveLength(1);
		expect(session.configOptions[0]).toMatchObject({ id: "mode", currentValue: "approval-required" });
		expect(await readdir(join(cwd, ".anvil", "sessions"))).toHaveLength(1);
	});

	it("refuses a relative cwd, a system prompt and a duplicate config option", async () => {
		const { handlers, initialize, cwd } = await agent();
		await initialize();

		expect(await codeOf(handlers.request("session/new", { cwd: "relative" }))).toBe(INVALID_PARAMS);
		expect(await codeOf(handlers.request("session/new", { cwd, systemPrompt: "x" }))).toBe(INVALID_PARAMS);
		expect(
			await codeOf(
				handlers.request("session/new", {
					cwd,
					configOptions: [
						{ configId: "mode", value: "read-only" },
						{ configId: "mode", value: "full-access" },
					],
				}),
			),
		).toBe(INVALID_PARAMS);
	});

	it("answers an unknown session with resource not found and the id", async () => {
		const { handlers, initialize } = await agent();
		await initialize();

		try {
			await handlers.request("session/prompt", { sessionId: "nope", prompt: [{ type: "text", text: "hi" }] });
			throw new Error("the prompt succeeded");
		} catch (error) {
			expect(error).toBeInstanceOf(AcpError);
			expect((error as AcpError).code).toBe(RESOURCE_NOT_FOUND);
			expect((error as AcpError).data).toEqual({ sessionId: "nope" });
		}
	});

	it("switches the permission mode through both APIs", async () => {
		const seen: (PermissionMode | undefined)[] = [];
		const { handlers, initialize, newSession } = await agent({
			runner: async (options) => {
				seen.push(options.permissionMode);
				return result();
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		expect(await handlers.request("session/set_mode", { sessionId, modeId: "read-only" })).toEqual({});
		const switched = (await handlers.request("session/set_config_option", {
			sessionId,
			configId: "mode",
			value: "auto-edit",
		})) as { configOptions: { currentValue: string }[] };
		expect(switched.configOptions[0]?.currentValue).toBe("auto-edit");

		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] });
		expect(seen).toEqual(["auto-edit"]);
		expect(await codeOf(handlers.request("session/set_mode", { sessionId, modeId: "nonsense" }))).toBe(INVALID_PARAMS);
		expect(
			await codeOf(handlers.request("session/set_config_option", { sessionId, configId: "other", value: "x" })),
		).toBe(INVALID_PARAMS);
	});

	it("keeps a mode above the ceiling out", async () => {
		const { handlers, initialize, newSession, cwd } = await agent({
			run: { permissionCeiling: "approval-required" },
			defaultMode: "approval-required",
		});
		await initialize();

		expect(
			await codeOf(
				handlers.request("session/new", {
					cwd,
					mcpServers: [],
					configOptions: [{ configId: "mode", value: "full-access" }],
				}),
			),
		).toBe(INVALID_PARAMS);
		const { sessionId } = await newSession();
		expect(await codeOf(handlers.request("session/set_mode", { sessionId, modeId: "full-access" }))).toBe(
			INVALID_PARAMS,
		);
		expect(
			await codeOf(
				handlers.request("session/set_config_option", { sessionId, configId: "mode", value: "full-access" }),
			),
		).toBe(INVALID_PARAMS);
	});

	it("lists the sessions of one workspace", async () => {
		const { handlers, initialize, newSession, cwd } = await agent();
		await initialize();
		const { sessionId } = await newSession();

		const all = (await handlers.request("session/list", {})) as {
			sessions: { sessionId: string; cwd: string; updatedAt: string }[];
		};
		expect(all.sessions).toHaveLength(1);
		expect(all.sessions[0]).toMatchObject({ sessionId, cwd });
		expect(typeof all.sessions[0]?.updatedAt).toBe("string");

		const other = (await handlers.request("session/list", { cwd: join(tmpdir(), "elsewhere") })) as {
			sessions: unknown[];
		};
		expect(other.sessions).toEqual([]);
		expect(await codeOf(handlers.request("session/list", { cursor: "next" }))).toBe(INVALID_PARAMS);
	});

	it("loads nothing for an unknown session id", async () => {
		const { handlers, initialize, cwd } = await agent();
		await initialize();

		expect(await codeOf(handlers.request("session/load", { sessionId: "nope", cwd }))).toBe(RESOURCE_NOT_FOUND);
	});

	it("publishes a turn's messages, tool calls and usage", async () => {
		const { handlers, initialize, newSession, updates, cwd } = await agent({
			runner: async (options) => {
				const events: AgentEvent[] = [
					event({ type: "message_start", message: { role: "assistant", content: [] } }),
					event({
						type: "message_update",
						message: { role: "assistant", content: [] },
						assistantMessageEvent: { type: "text_delta", delta: "writing" },
					}),
					event({
						type: "message_update",
						message: { role: "assistant", content: [] },
						assistantMessageEvent: { type: "thinking_delta", delta: "planning" },
					}),
					event({ type: "tool_execution_start", toolCallId: "call_1", toolName: "write", args: { path: "hello.ts" } }),
					event({
						type: "tool_execution_update",
						toolCallId: "call_1",
						toolName: "write",
						args: { path: "hello.ts" },
						partialResult: { content: [{ type: "text", text: "half" }] },
					}),
					event({
						type: "tool_execution_end",
						toolCallId: "call_1",
						toolName: "write",
						result: { content: [{ type: "text", text: "wrote hello.ts" }], details: { path: "hello.ts", created: true } },
						isError: false,
					}),
				];
				for (const item of events) options.onEvent?.(item);
				return result({ text: "writing" });
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		const answer = await handlers.request("session/prompt", {
			sessionId,
			prompt: [{ type: "text", text: "write hello.ts" }],
		});

		expect(answer).toEqual({ stopReason: "end_turn" });
		const seen = updates();
		expect(seen.map((update) => update.sessionUpdate)).toEqual([
			"agent_message_chunk",
			"agent_thought_chunk",
			"tool_call",
			"tool_call_update",
			"tool_call_update",
			"usage_update",
		]);
		expect(seen[0]).toMatchObject({ content: { type: "text", text: "writing" } });
		expect(seen[0]?.messageId).toMatch(/^msg_/);
		expect(seen[2]).toMatchObject({
			toolCallId: "call_1",
			name: "write",
			kind: "edit",
			status: "pending",
			title: "Write hello.ts",
			locations: [{ path: join(cwd, "hello.ts") }],
			rawInput: { path: "hello.ts" },
		});
		expect(seen[3]).toMatchObject({ status: "in_progress", content: [{ type: "content", content: { text: "half" } }] });
		expect(seen[4]).toMatchObject({
			status: "completed",
			content: [{ type: "content", content: { text: "wrote hello.ts" } }],
			rawOutput: { path: "hello.ts", created: true },
		});
		expect(seen[5]).toMatchObject({ used: 30, size: 200_000, cost: { amount: 0, currency: "USD" } });
	});

	it("maps the run's ending onto a stop reason", async () => {
		const { handlers, initialize, newSession, updates } = await agent({
			runner: async () => result({ stopReason: "length" }),
		});
		await initialize();
		const { sessionId } = await newSession();

		expect(await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] })).toEqual({
			stopReason: "max_tokens",
		});
		expect(updates().some((update) => update.sessionUpdate === "notice")).toBe(false);

		const failed = await agent({ runner: async () => result({ error: "the provider fell over" }) });
		await failed.initialize();
		const other = await failed.newSession();
		expect(
			await codeOf(failed.handlers.request("session/prompt", { sessionId: other.sessionId, prompt: [{ type: "text", text: "go" }] })),
		).toBe(INTERNAL_ERROR);
	});

	it("warns about a budget stop only when the client takes notices", async () => {
		const budget = { limit: "tokens", spent: 100, limitValue: 100 } as const;
		const quietClient = await agent({ runner: async () => result({ budgetStop: budget }) });
		await quietClient.initialize();
		const first = await quietClient.newSession();
		await quietClient.handlers.request("session/prompt", {
			sessionId: first.sessionId,
			prompt: [{ type: "text", text: "go" }],
		});
		expect(quietClient.updates().some((update) => update.sessionUpdate === "notice")).toBe(false);

		const loud = await agent({ runner: async () => result({ budgetStop: budget }) });
		await loud.initialize({ session: { notices: {} } });
		const second = await loud.newSession();
		await loud.handlers.request("session/prompt", {
			sessionId: second.sessionId,
			prompt: [{ type: "text", text: "go" }],
		});
		expect(loud.updates().at(-1)).toMatchObject({ sessionUpdate: "notice", severity: "warning" });
	});

	it("asks for permission and announces the tool call the request belongs to", async () => {
		const decisions: string[] = [];
		const { handlers, initialize, newSession, requests, updates } = await agent({
			answer: () => ({ outcome: { outcome: "selected", optionId: "allow-once" } }),
			runner: async (options) => {
				const request: ApprovalRequest = {
					tool: "write",
					effect: "write",
					mode: "approval-required",
					params: { path: "hello.ts" },
				};
				decisions.push(String(await options.onApproval?.(request)));
				return result();
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] });

		expect(decisions).toEqual(["allow"]);
		expect(requests).toHaveLength(1);
		expect(requests[0]?.method).toBe("session/request_permission");
		const toolCall = (requests[0]?.params.toolCall ?? {}) as Record<string, unknown>;
		expect(toolCall).toMatchObject({ name: "write", kind: "edit", status: "pending" });
		// The client had not seen this call, so it was announced before it was asked about.
		expect(updates()[0]).toMatchObject({ sessionUpdate: "tool_call", toolCallId: toolCall.toolCallId });
	});

	it("remembers an always-allow choice for the session", async () => {
		const decisions: string[] = [];
		const { handlers, initialize, newSession, requests } = await agent({
			answer: () => ({ outcome: { outcome: "selected", optionId: "allow-always" } }),
			runner: async (options) => {
				decisions.push(
					String(
						await options.onApproval?.({ tool: "write", effect: "write", mode: "approval-required", params: {} }),
					),
				);
				return result();
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "one" }] });
		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "two" }] });

		expect(decisions).toEqual(["allow", "allow"]);
		expect(requests).toHaveLength(1);
	});

	it("remembers a never-allow choice for the session", async () => {
		const decisions: string[] = [];
		const { handlers, initialize, newSession, requests } = await agent({
			answer: () => ({ outcome: { outcome: "selected", optionId: "reject-always" } }),
			runner: async (options) => {
				decisions.push(
					String(
						await options.onApproval?.({ tool: "bash", effect: "execute", mode: "approval-required", params: {} }),
					),
				);
				return result();
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "one" }] });
		await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "two" }] });

		expect(decisions).toEqual(["deny", "deny"]);
		expect(requests).toHaveLength(1);
	});

	it("denies every outcome it did not offer", async () => {
		for (const answer of [
			{ outcome: { outcome: "selected", optionId: "not-offered" } },
			{ outcome: { outcome: "something-else" } },
			{},
		]) {
			const decisions: string[] = [];
			const { handlers, initialize, newSession } = await agent({
				answer: () => answer,
				runner: async (options) => {
					decisions.push(
						String(
							await options.onApproval?.({ tool: "bash", effect: "execute", mode: "approval-required", params: {} }),
						),
					);
					return result();
				},
			});
			await initialize();
			const { sessionId } = await newSession();
			await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] });
			expect(decisions).toEqual(["deny"]);
		}
	});

	it("cancels the turn when the client cancels the permission request", async () => {
		const { handlers, initialize, newSession } = await agent({
			answer: () => ({ outcome: { outcome: "cancelled" } }),
			runner: async (options) => {
				await options.onApproval?.({ tool: "bash", effect: "execute", mode: "approval-required", params: {} });
				return result();
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		expect(await handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "go" }] })).toEqual({
			stopReason: "cancelled",
		});
	});

	it("refuses a second prompt while a turn runs, and cancels on request", async () => {
		let release = (): void => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let aborted = false;
		const { handlers, initialize, newSession } = await agent({
			runner: async (options) => {
				await gate;
				aborted = options.signal?.aborted === true;
				return result({ stopReason: "aborted" });
			},
		});
		await initialize();
		const { sessionId } = await newSession();

		const first = handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "one" }] });
		expect(
			await codeOf(handlers.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "two" }] })),
		).toBe(TURN_IN_FLIGHT);

		await handlers.notification("session/cancel", { sessionId });
		release();

		expect(await first).toEqual({ stopReason: "cancelled" });
		expect(aborted).toBe(true);
	});

	it("ignores a cancel with no turn in flight and every notification it does not know", async () => {
		const { handlers, initialize, newSession } = await agent();
		await initialize();
		const { sessionId } = await newSession();

		await handlers.notification("session/cancel", { sessionId });
		await handlers.notification("session/whatever", {});
		await handlers.notification("session/cancel", { sessionId: "nope" });
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

function sse(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function textStream(text: string): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

function writeStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\",\\"content\\":\\"export const hello = 1;\\\\n\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

/** A gateway that asks for one write and then answers with text. */
async function startGateway(): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		const answered = (body.messages ?? []).some((message) => message.role === "user" && message !== body.messages?.[0]);
		return answered ? textStream("done") : writeStream();
	};
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function conversation(optionId: string) {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-acp-run-"));
	const gatewayUrl = await startGateway();
	const { frames, send, answerOf } = harness(
		(connection) =>
			createAcpAgent({
				connection,
				cwd,
				defaultMode: "approval-required",
				run: {
					model: "mock-anthropic",
					gatewayUrl,
					memory: false,
					skills: false,
					extensions: false,
					codemode: false,
					delegate: false,
					mcp: false,
					checkpoints: false,
					events: false,
				},
			}),
		(frame) =>
			frame.method === "session/request_permission"
				? { outcome: { outcome: "selected", optionId } }
				: undefined,
	);
	send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
	await until(() => answerOf(1) !== undefined);
	send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd, mcpServers: [] } });
	await until(() => answerOf(2) !== undefined);
	const sessionId = (answerOf(2)?.result as { sessionId: string }).sessionId;
	return { cwd, frames, send, answerOf, sessionId };
}

function updateKinds(frames: readonly Frame[]): string[] {
	return frames
		.filter((frame) => frame.method === "session/update")
		.map((frame) => (frame.params as { update: Record<string, unknown> }).update.sessionUpdate as string);
}

describe("acp agent end to end", () => {
	it("writes a file through a real run, with every update before the response", async () => {
		const { cwd, frames, send, answerOf, sessionId } = await conversation("allow-once");

		send({
			jsonrpc: "2.0",
			id: 3,
			method: "session/prompt",
			params: { sessionId, prompt: [{ type: "text", text: "write hello.ts" }] },
		});
		await until(() => answerOf(3) !== undefined);

		expect(answerOf(3)?.result).toEqual({ stopReason: "end_turn" });
		const responseIndex = frames.findIndex((frame) => frame.id === 3 && !("method" in frame));
		const updateIndexes = frames
			.map((frame, index) => ({ frame, index }))
			.filter(({ frame }) => frame.method === "session/update")
			.map(({ index }) => index);
		expect(updateIndexes.length).toBeGreaterThan(0);
		expect(Math.max(...updateIndexes)).toBeLessThan(responseIndex);

		const kinds = updateKinds(frames);
		expect(kinds).toContain("tool_call");
		expect(kinds).toContain("tool_call_update");
		expect(kinds).toContain("usage_update");
		expect(kinds).toContain("agent_message_chunk");
		expect(frames.some((frame) => frame.method === "session/request_permission")).toBe(true);
		expect(await readFile(join(cwd, "hello.ts"), "utf8")).toContain("export const hello");
	});

	it("leaves the file alone when the client rejects the tool", async () => {
		const { cwd, frames, send, answerOf, sessionId } = await conversation("reject-once");

		send({
			jsonrpc: "2.0",
			id: 3,
			method: "session/prompt",
			params: { sessionId, prompt: [{ type: "text", text: "write hello.ts" }] },
		});
		await until(() => answerOf(3) !== undefined);

		expect(answerOf(3)?.result).toEqual({ stopReason: "end_turn" });
		expect(existsSync(join(cwd, "hello.ts"))).toBe(false);
		const failed = frames
			.filter((frame) => frame.method === "session/update")
			.map((frame) => (frame.params as { update: Record<string, unknown> }).update)
			.some((update) => update.sessionUpdate === "tool_call_update" && update.status === "failed");
		expect(failed).toBe(true);
	});

	it("replays a stored session before it answers the load", async () => {
		const { cwd, frames, send, answerOf, sessionId } = await conversation("allow-once");
		send({
			jsonrpc: "2.0",
			id: 3,
			method: "session/prompt",
			params: { sessionId, prompt: [{ type: "text", text: "write hello.ts" }] },
		});
		await until(() => answerOf(3) !== undefined);

		const start = frames.length;
		send({ jsonrpc: "2.0", id: 4, method: "session/load", params: { sessionId, cwd, mcpServers: [] } });
		await until(() => answerOf(4) !== undefined);

		const replayed = frames.slice(start);
		const responseIndex = replayed.findIndex((frame) => frame.id === 4 && !("method" in frame));
		const updateIndexes = replayed
			.map((frame, index) => ({ frame, index }))
			.filter(({ frame }) => frame.method === "session/update")
			.map(({ index }) => index);
		const kinds = updateKinds(replayed);
		expect(kinds).toContain("user_message_chunk");
		expect(kinds).toContain("agent_message_chunk");
		expect(kinds).toContain("tool_call");
		expect(kinds).toContain("tool_call_update");
		expect(Math.max(...updateIndexes)).toBeLessThan(responseIndex);
	});
});
