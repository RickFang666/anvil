import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { createPolicy } from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";
import { createTodoTool, normalizeTodos, renderTodos, todoSummary, todosFromMessages, type TodoItem } from "@anvil-agent/todo";
import type { Message } from "@anvil-agent/llm";
import { Session } from "@anvil-agent/session";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

const PLAN: TodoItem[] = [
	{ content: "read the parser", status: "in_progress" },
	{ content: "write the test", status: "pending" },
];

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

function assistantWithCall(name: string, args: unknown): Message {
	return {
		role: "assistant",
		content: [
			{ type: "text", text: "planning" },
			{ type: "toolCall", id: "call_1", name, arguments: args as Record<string, never> },
		],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: 1,
	};
}

describe("the todo list", () => {
	it("keeps what a model sent and refuses what is not a task", () => {
		expect(normalizeTodos([{ content: " read the parser ", status: "in_progress" }])).toEqual([
			{ content: "read the parser", status: "in_progress" },
		]);
		expect(normalizeTodos([])).toEqual([]);
		expect(normalizeTodos("nope")).toBeUndefined();
		expect(normalizeTodos([{ content: "", status: "pending" }])).toBeUndefined();
		expect(normalizeTodos([{ content: "x", status: "doing" }])).toBeUndefined();
		expect(normalizeTodos([{ content: "x" }])).toBeUndefined();
	});

	it("renders the list and one line about it", () => {
		expect(renderTodos(PLAN)).toBe("1. [>] read the parser\n2. [ ] write the test");
		expect(renderTodos([{ content: "done", status: "completed" }])).toBe("1. [x] done");
		expect(renderTodos([])).toBe("The todo list is empty.");
		expect(todoSummary(PLAN)).toBe("2 of 2 left · in progress: read the parser");
		expect(todoSummary([{ content: "done", status: "completed" }])).toBe("0 of 1 left");
		expect(todoSummary([])).toBe("nothing to do");
	});

	it("reads back the list a transcript still holds", () => {
		const messages: Message[] = [
			assistantWithCall("todo_write", { todos: [{ content: "first plan", status: "pending" }] }),
			{ role: "user", content: "carry on", timestamp: 2 },
			assistantWithCall("todo_write", { todos: PLAN }),
			assistantWithCall("read", { path: "parser.ts" }),
		];
		expect(todosFromMessages(messages)).toEqual(PLAN);
		expect(todosFromMessages([])).toEqual([]);
		expect(todosFromMessages([assistantWithCall("todo_write", { todos: "nope" })])).toEqual([]);
	});
});

describe("the todo_write tool", () => {
	it("replaces the list and reports the change", async () => {
		const state: TodoItem[] = [];
		const seen: TodoItem[][] = [];
		const tool = createTodoTool(state, (items) => seen.push([...items]));

		const result = await tool.execute("call", { todos: PLAN });
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("1. [>] read the parser");
		expect(textOf(result)).toContain("2 of 2 left · in progress: read the parser");
		expect(result.details).toEqual({ items: PLAN, left: 2 });
		expect(state).toEqual(PLAN);
		expect(seen).toEqual([PLAN]);

		const next = await tool.execute("call", {
			todos: [{ content: "read the parser", status: "completed" }, { content: "write the test", status: "in_progress" }],
		});
		expect(next.details.left).toBe(1);
		expect(state.map((item) => item.status)).toEqual(["completed", "in_progress"]);

		await tool.execute("call", { todos: [] });
		expect(state).toEqual([]);
		expect(seen).toHaveLength(3);
	});

	it("refuses two tasks in progress and keeps the list it had", async () => {
		const state: TodoItem[] = [...PLAN];
		const tool = createTodoTool(state);

		const result = await tool.execute("call", {
			todos: [
				{ content: "one", status: "in_progress" },
				{ content: "two", status: "in_progress" },
			],
		});

		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("Only one task may be in progress; 2 are: one, two.");
		expect(state).toEqual(PLAN);
	});

	it("is a read, so a read-only run may keep a list", async () => {
		const policy = createPolicy({ mode: "read-only" });
		expect(policy.effectOf({ name: "todo_write" })).toBe("read");
		expect(await policy.check({ name: "todo_write" }, {})).toBeUndefined();
	});
});

function frame(event: string, data: unknown): string {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sse(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function start(): string {
	return frame("message_start", {
		type: "message_start",
		message: { id: "msg_up", type: "message", role: "assistant", model: "mock-anthropic", content: [], usage: { input_tokens: 10, output_tokens: 0 } },
	});
}

function textStream(text: string): Response {
	return sse([
		start(),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }),
		frame("message_stop", { type: "message_stop" }),
	]);
}

function toolStream(name: string, input: unknown): Response {
	return sse([
		start(),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_up", name, input: {} } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }),
		frame("message_stop", { type: "message_stop" }),
	]);
}

async function startGateway(bodies: unknown[], turn: (index: number) => Response): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		bodies.push(JSON.parse(String(init?.body ?? "{}")));
		return turn(bodies.length);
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

interface WireBody {
	system?: unknown;
	tools?: { name: string }[];
}

const QUIET = {
	memory: false,
	skills: false,
	extensions: false,
	codemode: false,
	delegate: false,
	mcp: false,
	web: false,
	checkpoints: false,
} as const;

function systemText(body: unknown): string {
	const system = (body as WireBody).system;
	if (typeof system === "string") return system;
	return Array.isArray(system) ? system.map((part: { text?: string }) => part.text ?? "").join("\n") : "";
}

describe("a run that keeps a todo list", () => {
	it("records every change and reports the list it ended with", async () => {
		const bodies: unknown[] = [];
		const gatewayUrl = await startGateway(bodies, (index) =>
			index === 1 ? toolStream("todo_write", { todos: PLAN }) : textStream("done"),
		);
		const cwd = await mkdtemp(join(tmpdir(), "anvil-todo-"));
		const events: DomainEvent[] = [];

		const result = await runPrompt({
			cwd,
			prompt: "plan the work",
			gatewayUrl,
			model: "mock-anthropic",
			...QUIET,
			onDomainEvent: (event) => events.push(event),
		});

		expect(result.text).toBe("done");
		expect(result.todos).toEqual(PLAN);
		const updates = events.filter((event) => event.type === "todo.updated");
		expect(updates).toHaveLength(1);
		expect(updates[0]).toMatchObject({ type: "todo.updated", items: PLAN });
	});

	it("offers the tool, and takes it away with todos: false", async () => {
		const bodies: unknown[] = [];
		const gatewayUrl = await startGateway(bodies, () => textStream("ok"));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-todo-off-"));

		await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET, todos: false });
		expect((bodies[0] as WireBody).tools?.map((tool) => tool.name)).not.toContain("todo_write");

		bodies.length = 0;
		await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET });
		expect((bodies[0] as WireBody).tools?.map((tool) => tool.name)).toContain("todo_write");
	});

	it("gives a resumed run the list its transcript holds", async () => {
		const first: unknown[] = [];
		const firstGateway = await startGateway(first, (index) =>
			index === 1 ? toolStream("todo_write", { todos: PLAN }) : textStream("planned"),
		);
		const cwd = await mkdtemp(join(tmpdir(), "anvil-todo-resume-"));
		const started = await runPrompt({ cwd, prompt: "plan the work", gatewayUrl: firstGateway, model: "mock-anthropic", ...QUIET });

		const second: unknown[] = [];
		const secondGateway = await startGateway(second, () => textStream("continued"));
		const resumed = await runPrompt({
			cwd,
			prompt: "carry on",
			gatewayUrl: secondGateway,
			model: "mock-anthropic",
			...QUIET,
			resume: started.sessionId,
		});

		expect(resumed.resumed).toBe(true);
		expect(resumed.todos).toEqual(PLAN);
		expect(systemText(second[0])).toContain("# Todo list");
		expect(systemText(second[0])).toContain("1. [>] read the parser");
	});
});

const root = process.cwd();

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-todo-cli-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("anvil run", () => {
	it(
		"prints the todo list as the model changes it",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, (index) =>
				index === 1 ? toolStream("todo_write", { todos: PLAN }) : textStream("done"),
			);
			const cwd = await mkdtemp(join(tmpdir(), "anvil-todo-run-"));

			const run = await anvil([
				"run",
				"--cwd",
				cwd,
				"--prompt",
				"plan the work",
				"--gateway",
				gatewayUrl,
				"--model",
				"mock-anthropic",
				"--no-memory",
				"--no-skills",
				"--no-extensions",
				"--no-codemode",
				"--no-delegate",
				"--no-mcp",
				"--no-web",
				"--no-checkpoints",
				"--no-events",
			]);

			expect(run.status).toBe(0);
			expect(run.stderr).toContain("[todo] 2 of 2 left · in progress: read the parser");
		},
		120_000,
	);
});

function todoCall(id: string, todos: unknown): Message {
	return {
		role: "assistant",
		content: [{ type: "toolCall", id, name: "todo_write", arguments: { todos } as unknown as Record<string, never> }],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: 1,
	};
}

async function sessionWith(messages: readonly Message[]): Promise<{ dir: string; id: string }> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-todos-"));
	const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
	for (const message of messages) await session.appendMessage(message);
	await session.flush();
	return { dir, id: session.id };
}

describe("the anvil todos command", () => {
	it(
		"prints the last list a session wrote, and the same list as JSON",
		async () => {
			const { dir, id } = await sessionWith([
				todoCall("call_1", PLAN),
				todoCall("call_2", [
					{ content: "read the parser", status: "completed" },
					{ content: "write the test", status: "in_progress" },
				]),
			]);

			const list = await anvil(["todos", "--session-dir", dir]);
			expect(list.status).toBe(0);
			expect(list.stdout).toContain("1. [x] read the parser");
			expect(list.stdout).toContain("2. [>] write the test");
			expect(list.stdout).toContain("1 of 2 left · in progress: write the test");
			expect(list.stdout).toContain(id);

			const data = await anvil(["todos", id, "--session-dir", dir, "--json"]);
			expect(data.status).toBe(0);
			expect(JSON.parse(data.stdout)).toEqual({
				session: id,
				todos: [
					{ content: "read the parser", status: "completed" },
					{ content: "write the test", status: "in_progress" },
				],
			});
		},
		60_000,
	);

	it(
		"says so when a session never wrote one",
		async () => {
			const { dir, id } = await sessionWith([assistantWithCall("read", { path: "parser.ts" })]);
			const out = await anvil(["todos", id, "--session-dir", dir]);
			expect(out.status).toBe(0);
			expect(out.stdout).toContain("no todo list in");
		},
		60_000,
	);
});
