import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkpointDir, createCheckpointStore } from "@anvil-agent/checkpoints";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { AssistantMessage, Message, ToolResultMessage, Usage } from "@anvil-agent/llm";
import { recordOutsideRun, runPrompt } from "@anvil-agent/server";
import { eventFileFor, Session } from "@anvil-agent/session";
import { createWorkspace } from "@anvil-agent/tools";
import { auditCommand, parseSince, type AuditReport } from "../apps/cli/src/audit.ts";

const DAY = 86_400_000;
const servers: Server[] = [];

afterEach(async () => {
	process.exitCode = undefined;
	vi.restoreAllMocks();
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))));
});

async function capture(run: () => Promise<void>): Promise<string> {
	const lines: string[] = [];
	const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
		lines.push(args.map((arg) => String(arg)).join(" "));
	});
	try {
		await run();
	} finally {
		spy.mockRestore();
	}
	return lines.join("\n");
}

async function workspace(): Promise<{ cwd: string; sessions: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-audit-"));
	return { cwd, sessions: join(cwd, ".anvil", "sessions") };
}

function usage(totalTokens: number, cost: number): Usage {
	return {
		input: totalTokens,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens,
		cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

function user(text: string, timestamp: number): Message {
	return { role: "user", content: text, timestamp };
}

function assistant(
	content: AssistantMessage["content"],
	timestamp: number,
	totalTokens: number,
	cost: number,
): Message {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "mock-anthropic",
		model: "mock-anthropic",
		usage: usage(totalTokens, cost),
		stopReason: "stop",
		timestamp,
	};
}

function toolResult(
	toolCallId: string,
	toolName: string,
	details: ToolResultMessage["details"],
	isError: boolean,
	timestamp: number,
): Message {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: isError ? "refused" : "ok" }],
		details,
		isError,
		timestamp,
	};
}

interface RawSessionOptions {
	id: string;
	cwd: string;
	title?: string;
	model?: { provider: string; model: string };
	timestamp: number;
	messages?: readonly Message[];
	events?: readonly Record<string, unknown>[];
	withEvents?: boolean;
}

/** A session written by hand, so a test can choose its timestamps or leave the event log out. */
async function writeRawSession(dir: string, options: RawSessionOptions): Promise<string> {
	await mkdir(dir, { recursive: true });
	const entries: Record<string, unknown>[] = [
		{
			id: "root",
			parentId: null,
			kind: "meta",
			payload: {
				cwd: options.cwd,
				model: options.model ?? { provider: "mock-anthropic", model: "mock-anthropic" },
				...(options.title === undefined ? {} : { title: options.title }),
			},
			timestamp: options.timestamp,
		},
	];
	let parentId = "root";
	for (const [index, payload] of (options.messages ?? []).entries()) {
		const id = `entry-${index + 1}`;
		entries.push({ id, parentId, kind: "message", payload, timestamp: options.timestamp + index + 1 });
		parentId = id;
	}
	const file = join(dir, `${options.id}.jsonl`);
	await writeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), "utf8");
	if (options.withEvents !== false) {
		const lines = (options.events ?? [])
			.map(
				(event, index) =>
					`${JSON.stringify({ seq: index + 1, sessionId: options.id, timestamp: options.timestamp + index, ...event })}\n`,
			)
			.join("");
		await writeFile(eventFileFor(file), lines, "utf8");
	}
	return file;
}

/** A session with tool events, a policy denial, two checkpoints and assistant usage. */
async function richSession(sessions: string, cwd: string): Promise<Session> {
	const session = await Session.create({
		dir: sessions,
		cwd,
		model: { provider: "mock-anthropic", model: "mock-anthropic" },
		title: "Fix the build",
		events: true,
	});
	const now = Date.now();
	session.emit({ type: "run.started", prompt: "fix the build" });
	await session.appendMessage(user("fix the build", now));
	session.emit({ type: "tool.started", tool: "write", toolCallId: "call-1" });
	session.emit({ type: "tool.finished", tool: "write", toolCallId: "call-1", isError: false });
	session.emit({ type: "tool.started", tool: "write", toolCallId: "call-2" });
	session.emit({
		type: "policy.denied",
		tool: "write",
		effect: "write",
		mode: "full-access",
		reason: "rule_denied",
		rule: 'path "**/.env"',
	});
	session.emit({ type: "tool.finished", tool: "write", toolCallId: "call-2", isError: true });
	session.emit({ type: "tool.started", tool: "read", toolCallId: "call-3" });
	session.emit({ type: "tool.finished", tool: "read", toolCallId: "call-3", isError: false });
	await session.appendMessage(
		assistant(
			[
				{ type: "text", text: "writing" },
				{ type: "toolCall", id: "call-1", name: "write", arguments: { path: "src/app.ts" } },
			],
			now + 1,
			100,
			0.0123,
		),
	);
	await session.appendMessage(toolResult("call-1", "write", { path: "src/app.ts" }, false, now + 2));
	await session.appendMessage(assistant([{ type: "text", text: "done" }], now + 3, 50, 0.0077));
	session.emit({ type: "run.finished", stopReason: "stop" });
	await session.flush();
	const store = createCheckpointStore(checkpointDir(cwd, session.id), createWorkspace(cwd));
	await store.record("write", join(cwd, "src", "app.ts"));
	await store.record("write", join(cwd, "README.md"));
	return session;
}

/** An outside ACP agent's session, recorded the way `anvil agents run` records one. */
async function outsideSession(sessions: string, cwd: string): Promise<string> {
	const record = await recordOutsideRun({
		dir: sessions,
		cwd,
		name: "fake",
		prompt: "edit outside.txt",
		mode: "approval-required",
		run: async (callbacks) => {
			callbacks.onToolCall({ id: "call-1", title: "Edit outside.txt", kind: "edit", status: "pending" });
			callbacks.onToolCallUpdate({ id: "call-1", title: "Edit outside.txt", kind: "edit", status: "failed" });
			callbacks.onPermission({
				title: "Edit outside.txt",
				effect: "write",
				decision: "deny",
				rule: 'path "**/outside.txt"',
			});
			return {
				text: "no write",
				stopReason: "end_turn",
				sessionId: "outside-1",
				toolCalls: [],
				permissions: [],
			};
		},
	});
	return record.sessionId;
}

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

/** One turn that asks for a write of `hello.ts`; every later turn answers with text. */
function writeStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\",\\"content\\":\\"hi\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

async function startTestGateway(reply: (turns: number) => Response): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		const turns = (body.messages ?? []).filter((message) => message.role === "user").length;
		return reply(turns);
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
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

describe("anvil audit", () => {
	it("reports Anvil and outside-agent sessions: tools, denials, files, tokens and cost", async () => {
		const { cwd, sessions } = await workspace();
		const rich = await richSession(sessions, cwd);
		const outsideId = await outsideSession(sessions, cwd);

		const report = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, json: "true" })),
		) as AuditReport;
		expect(report.since).toBeUndefined();
		expect(report.totals.sessions).toBe(2);
		expect(report.totals.tools).toBe(4);
		expect(report.totals.denied).toBe(2);
		expect(report.totals.tokens).toBe(150);
		expect(report.totals.cost).toBeCloseTo(0.02, 10);

		const anvil = report.sessions.find((session) => session.id === rich.id);
		expect(anvil).toMatchObject({
			id: rich.id,
			file: rich.file,
			title: "Fix the build",
			model: "mock-anthropic/mock-anthropic",
			tools: [
				{ name: "write", count: 2 },
				{ name: "read", count: 1 },
			],
			denied: [
				{
					tool: "write",
					effect: "write",
					mode: "full-access",
					reason: "rule_denied",
					rule: 'path "**/.env"',
				},
			],
			filesChanged: 2,
			files: ["src/app.ts", "README.md"],
			tokens: 150,
		});
		expect(anvil?.agent).toBeUndefined();
		expect(anvil?.cost).toBeCloseTo(0.02, 10);
		expect(typeof anvil?.startedAt).toBe("number");
		expect(anvil?.lastAt).toBeGreaterThanOrEqual(anvil?.startedAt ?? 0);

		const outside = report.sessions.find((session) => session.id === outsideId);
		expect(outside).toMatchObject({
			id: outsideId,
			title: "outside: fake - edit outside.txt",
			agent: "fake",
			tools: [{ name: "Edit outside.txt", count: 1 }],
			denied: [
				{
					tool: "Edit outside.txt",
					effect: "write",
					mode: "approval-required",
					reason: "the run that delegated refused it",
					rule: 'path "**/outside.txt"',
				},
			],
			tokens: 0,
		});
		expect(outside?.model).toBeUndefined();
		expect(outside?.filesChanged).toBeUndefined();
		expect(outside?.cost).toBe(0);

		const human = await capture(() => auditCommand(["audit"], { cwd }));
		expect(human).toContain("Denied actions (2):");
		expect(human).toContain('rule: path "**/.env"');
		expect(human).toContain('rule: path "**/outside.txt"');
		expect(human).toContain("tool=write");
		expect(human).toContain("mode=full-access");
		expect(human).toContain("reason=rule_denied");
		expect(human).toContain("Fix the build");
		expect(human).toContain("agent fake");
		expect(human).toContain(rich.id.slice(0, 8));
		expect(human).toContain(outsideId.slice(0, 8));
		expect(human).toContain("TOTAL");
		expect(human).toContain("2 session(s)");
		expect(human).toContain("150");
		expect(human).toContain("$0.0200");
	});

	it("--fail-on-deny sets exit code 1 when any action was refused and 0 otherwise", async () => {
		const { cwd, sessions } = await workspace();
		await richSession(sessions, cwd);

		process.exitCode = undefined;
		await capture(() => auditCommand(["audit"], { cwd, "fail-on-deny": "true" }));
		expect(process.exitCode).toBe(1);

		process.exitCode = undefined;
		await capture(() => auditCommand(["audit"], { cwd }));
		expect(process.exitCode ?? 0).toBe(0);

		process.exitCode = undefined;
		const json = await capture(() => auditCommand(["audit"], { cwd, json: "true", "fail-on-deny": "true" }));
		expect((JSON.parse(json) as AuditReport).totals.denied).toBe(1);
		expect(process.exitCode).toBe(1);

		const clean = await workspace();
		const session = await Session.create({
			dir: clean.sessions,
			cwd: clean.cwd,
			model: { provider: "mock-anthropic", model: "mock-anthropic" },
			events: true,
		});
		session.emit({ type: "tool.started", tool: "read", toolCallId: "call-1" });
		session.emit({ type: "tool.finished", tool: "read", toolCallId: "call-1", isError: false });
		await session.flush();
		process.exitCode = undefined;
		const cleanText = await capture(() => auditCommand(["audit"], { cwd: clean.cwd, "fail-on-deny": "true" }));
		expect(process.exitCode ?? 0).toBe(0);
		expect(cleanText).toContain("Denied actions: none");
	});

	it("--since filters sessions by their newest activity, with ISO dates or Nd/Nh durations", async () => {
		const { cwd, sessions } = await workspace();
		const oldTime = Date.now() - 10 * DAY;
		await writeRawSession(sessions, {
			id: "old-session-0001",
			cwd,
			title: "Old work",
			timestamp: oldTime,
			messages: [user("old prompt", oldTime)],
			events: [
				{ type: "run.started", prompt: "old prompt" },
				{ type: "tool.started", tool: "bash", toolCallId: "call-1" },
				{
					type: "policy.denied",
					tool: "bash",
					effect: "execute",
					mode: "full-access",
					reason: "rule_denied",
					rule: 'command "rm -rf *"',
				},
				{ type: "tool.finished", tool: "bash", toolCallId: "call-1", isError: true },
				{ type: "run.finished", stopReason: "stop" },
			],
		});
		const recent = await Session.create({
			dir: sessions,
			cwd,
			model: { provider: "mock-anthropic", model: "mock-anthropic" },
			title: "Recent work",
			events: true,
		});
		recent.emit({ type: "tool.started", tool: "read", toolCallId: "call-1" });
		recent.emit({ type: "tool.finished", tool: "read", toolCallId: "call-1", isError: false });
		await recent.flush();

		const all = JSON.parse(await capture(() => auditCommand(["audit"], { cwd, json: "true" }))) as AuditReport;
		expect(all.sessions.map((session) => session.id).sort()).toEqual(["old-session-0001", recent.id].sort());
		const old = all.sessions.find((session) => session.id === "old-session-0001");
		expect(old).toMatchObject({
			title: "Old work",
			tools: [{ name: "bash", count: 1 }],
			denied: [{ tool: "bash", rule: 'command "rm -rf *"' }],
		});
		expect(old?.startedAt).toBe(oldTime);
		expect(old?.lastAt).toBeGreaterThanOrEqual(oldTime);

		const week = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, since: "7d", json: "true" })),
		) as AuditReport;
		expect(typeof week.since).toBe("string");
		expect(week.sessions.map((session) => session.id)).toEqual([recent.id]);
		expect(week.totals).toEqual({ sessions: 1, tools: 1, denied: 0, tokens: 0, cost: 0 });

		const month = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, since: "30d", json: "true" })),
		) as AuditReport;
		expect(month.sessions).toHaveLength(2);

		const hour = new Date(Date.now() - 3_600_000).toISOString();
		const recentOnly = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, since: hour, json: "true" })),
		) as AuditReport;
		expect(recentOnly.sessions.map((session) => session.id)).toEqual([recent.id]);

		const future = new Date(Date.now() + 3_600_000).toISOString();
		const none = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, since: future, json: "true" })),
		) as AuditReport;
		expect(none.sessions).toEqual([]);
		expect(none.totals).toEqual({ sessions: 0, tools: 0, denied: 0, tokens: 0, cost: 0 });
		expect(none.since).toBe(future);

		const emptyText = await capture(() => auditCommand(["audit"], { cwd, since: future }));
		expect(emptyText).toContain("no sessions active since");
		expect(emptyText).toContain(future);

		await expect(auditCommand(["audit"], { cwd, since: "someday" })).rejects.toThrow(/invalid --since someday/);
		await expect(auditCommand(["audit"], { cwd, since: "1w" })).rejects.toThrow(/invalid --since 1w/);

		const now = 1_000_000_000;
		expect(parseSince("2026-12-26")).toBe(Date.parse("2026-12-26"));
		expect(parseSince("2d", now)).toBe(now - 2 * DAY);
		expect(parseSince("12h", now)).toBe(now - 12 * 3_600_000);
		expect(() => parseSince("nope", now)).toThrow(/invalid --since nope/);
	});

	it("an empty workspace is not an error", async () => {
		const { cwd, sessions } = await workspace();
		process.exitCode = undefined;
		const text = await capture(() => auditCommand(["audit"], { cwd, "fail-on-deny": "true" }));
		expect(text).toBe(`no sessions in ${sessions}`);
		expect(process.exitCode ?? 0).toBe(0);

		const json = await capture(() => auditCommand(["audit"], { cwd, json: "true" }));
		expect(JSON.parse(json)).toEqual({
			totals: { sessions: 0, tools: 0, denied: 0, tokens: 0, cost: 0 },
			sessions: [],
		});
	});

	it("--session and --session-dir choose what is audited", async () => {
		const { cwd, sessions } = await workspace();
		const first = await richSession(sessions, cwd);
		const secondId = await outsideSession(sessions, cwd);

		const one = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, session: first.id, json: "true" })),
		) as AuditReport;
		expect(one.sessions.map((session) => session.id)).toEqual([first.id]);
		expect(one.totals.sessions).toBe(1);

		const byFile = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, session: first.file, json: "true" })),
		) as AuditReport;
		expect(byFile.sessions.map((session) => session.id)).toEqual([first.id]);

		const single = await capture(() => auditCommand(["audit"], { cwd, session: first.id }));
		expect(single).toContain(`session ${first.id}  Fix the build`);
		expect(single).toContain("started ");
		expect(single).toContain("last ");
		expect(single).toContain("AGENT / MODEL");
		expect(single).toContain("mock-anthropic/mock-anthropic");
		expect(single).not.toContain(secondId.slice(0, 8));

		const positional = JSON.parse(
			await capture(() => auditCommand(["audit", secondId], { cwd, json: "true" })),
		) as AuditReport;
		expect(positional.sessions.map((session) => session.id)).toEqual([secondId]);

		await expect(auditCommand(["audit"], { cwd, session: "nope" })).rejects.toThrow(/no session "nope"/);

		const custom = await mkdtemp(join(tmpdir(), "anvil-audit-custom-"));
		const session = await Session.create({
			dir: custom,
			cwd,
			model: { provider: "acp", model: "gemini" },
			title: "Elsewhere",
			events: true,
		});
		session.emit({ type: "run.started", prompt: "hi" });
		await session.flush();
		const moved = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, "session-dir": custom, json: "true" })),
		) as AuditReport;
		expect(moved.sessions.map((entry) => entry.id)).toEqual([session.id]);
		expect(moved.sessions[0]).toMatchObject({ agent: "gemini", title: "Elsewhere" });
	});

	it("falls back to the transcript when no event log was written", async () => {
		const { cwd, sessions } = await workspace();
		const now = Date.now();
		await writeRawSession(sessions, {
			id: "transcript-only",
			cwd,
			title: "No events",
			timestamp: now,
			withEvents: false,
			messages: [
				user("write .env", now),
				assistant(
					[
						{ type: "toolCall", id: "call-1", name: "write", arguments: { path: ".env" } },
						{ type: "toolCall", id: "call-2", name: "read", arguments: { path: "src/app.ts" } },
					],
					now + 1,
					80,
					0.004,
				),
				toolResult(
					"call-1",
					"write",
					{
						tool: "write",
						effect: "write",
						mode: "full-access",
						reason: "rule_denied",
						rule: 'path "**/.env"',
					},
					true,
					now + 2,
				),
				toolResult("call-2", "read", { path: "src/app.ts" }, false, now + 3),
				assistant([{ type: "text", text: "done" }], now + 4, 20, 0.001),
			],
		});

		const report = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, json: "true" })),
		) as AuditReport;
		expect(report.totals.sessions).toBe(1);
		expect(report.totals.tools).toBe(2);
		expect(report.totals.denied).toBe(1);
		expect(report.totals.tokens).toBe(100);
		const [session] = report.sessions;
		expect(session).toMatchObject({
			id: "transcript-only",
			title: "No events",
			tools: [
				{ name: "read", count: 1 },
				{ name: "write", count: 1 },
			],
			denied: [
				{
					tool: "write",
					effect: "write",
					mode: "full-access",
					reason: "rule_denied",
					rule: 'path "**/.env"',
				},
			],
			tokens: 100,
		});
		expect(session?.cost).toBeCloseTo(0.005, 10);
	});

	it("audits real runs: a refused write and a checkpointed one", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const { cwd } = await workspace();

		const refused = await runPrompt({
			cwd,
			prompt: "create hello.ts",
			gatewayUrl,
			model: "mock-anthropic",
			permissionMode: "full-access",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			rules: [{ path: "hello.ts", effect: "deny" }],
		});
		const wrote = await runPrompt({
			cwd,
			prompt: "create hello.ts for real",
			gatewayUrl,
			model: "mock-anthropic",
			permissionMode: "full-access",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		});

		const report = JSON.parse(
			await capture(() => auditCommand(["audit"], { cwd, json: "true" })),
		) as AuditReport;
		expect(report.totals.sessions).toBe(2);
		expect(report.totals.denied).toBe(1);
		expect(report.totals.tools).toBeGreaterThanOrEqual(2);
		expect(report.totals.tokens).toBeGreaterThan(0);
		expect(report.totals.cost).toBe(0);

		const denied = report.sessions.find((session) => session.id === refused.sessionId);
		expect(denied).toMatchObject({
			id: refused.sessionId,
			model: "anvil-gateway/mock-anthropic",
			title: "create hello.ts",
			tools: [{ name: "write", count: 1 }],
			denied: [
				{
					tool: "write",
					effect: "write",
					mode: "full-access",
					reason: "rule_denied",
					rule: 'path "hello.ts"',
				},
			],
		});
		expect(denied?.filesChanged).toBeUndefined();
		expect(denied?.tokens).toBeGreaterThan(0);

		const changed = report.sessions.find((session) => session.id === wrote.sessionId);
		expect(changed).toMatchObject({
			id: wrote.sessionId,
			title: "create hello.ts for real",
			tools: [{ name: "write", count: 1 }],
			denied: [],
			filesChanged: 1,
			files: ["hello.ts"],
		});
		expect(changed?.tokens).toBeGreaterThan(0);
	}, 30_000);
});
