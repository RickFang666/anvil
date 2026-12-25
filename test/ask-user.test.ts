import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAskTool, parseAnswer, renderQuestion, type AskEvent, type AskRequest } from "@anvil-agent/ask";
import { chat } from "@anvil-agent/cli";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { createPolicy } from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

describe("the question a run asks", () => {
	it("prints the choices and reads what a person typed", () => {
		expect(renderQuestion({ question: "Which database?" })).toBe("Which database?");
		expect(renderQuestion({ question: "Which database?", choices: ["postgres", "sqlite"] })).toBe(
			"Which database?\n  1. postgres\n  2. sqlite",
		);
		const request: AskRequest = { question: "Which database?", choices: ["postgres", "sqlite"] };
		expect(parseAnswer(request, "2")).toBe("sqlite");
		expect(parseAnswer(request, "  1 ")).toBe("postgres");
		expect(parseAnswer(request, "9")).toBe("9");
		expect(parseAnswer(request, " mysql ")).toBe("mysql");
		expect(parseAnswer(request, "   ")).toBeUndefined();
		expect(parseAnswer({ question: "Which database?" }, "sqlite")).toBe("sqlite");
	});
});

describe("the ask_user tool", () => {
	it("asks, waits, and hands the answer to the model", async () => {
		const asked: AskRequest[] = [];
		const events: AskEvent[] = [];
		const tool = createAskTool(
			async (request) => {
				asked.push(request);
				return "  sqlite ";
			},
			(event) => events.push(event),
		);

		const result = await tool.execute("call", { question: " Which database? ", choices: [" postgres ", "sqlite"] });

		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("The person answered: sqlite");
		expect(result.details).toEqual({
			question: "Which database?",
			choices: ["postgres", "sqlite"],
			answer: "sqlite",
			answered: true,
		});
		expect(asked).toEqual([{ question: "Which database?", choices: ["postgres", "sqlite"] }]);
		expect(events).toEqual([
			{ type: "ask.requested", question: "Which database?", choices: ["postgres", "sqlite"] },
			{ type: "ask.answered", question: "Which database?", answer: "sqlite" },
		]);
	});

	it("tells the model to decide when nobody answers", async () => {
		const events: AskEvent[] = [];
		const tool = createAskTool(() => undefined, (event) => events.push(event));

		const result = await tool.execute("call", { question: "Which database?" });

		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("Nobody answered. Decide yourself and say what you assumed.");
		expect(result.details).toEqual({ question: "Which database?", answered: false });
		expect(events).toEqual([
			{ type: "ask.requested", question: "Which database?" },
			{ type: "ask.answered", question: "Which database?" },
		]);
	});

	it("is a read, so a read-only run may ask", async () => {
		const policy = createPolicy({ mode: "read-only" });
		expect(policy.effectOf({ name: "ask_user" })).toBe("read");
		expect(await policy.check({ name: "ask_user" }, {})).toBeUndefined();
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
	tools?: { name: string }[];
}

function toolNames(body: unknown): string[] {
	return (body as WireBody).tools?.map((tool) => tool.name) ?? [];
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

const QUESTION = { question: "Which database?", choices: ["postgres", "sqlite"] };

describe("a run that asks the person", () => {
	it(
		"asks, waits for the answer and carries it into the next request",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, (index) =>
				index === 1 ? toolStream("ask_user", QUESTION) : textStream("done"),
			);
			const cwd = await mkdtemp(join(tmpdir(), "anvil-ask-"));
			const events: DomainEvent[] = [];
			const asked: AskRequest[] = [];

			const result = await runPrompt({
				cwd,
				prompt: "set it up",
				gatewayUrl,
				model: "mock-anthropic",
				...QUIET,
				onAsk: async (request) => {
					asked.push(request);
					return "sqlite";
				},
				onDomainEvent: (event) => events.push(event),
			});

			expect(result.text).toBe("done");
			expect(asked).toEqual([QUESTION]);
			expect(JSON.stringify(bodies[1])).toContain("sqlite");
			expect(events.filter((event) => event.type === "ask.requested")).toMatchObject([
				{ type: "ask.requested", question: "Which database?", choices: ["postgres", "sqlite"] },
			]);
			expect(events.filter((event) => event.type === "ask.answered")).toMatchObject([
				{ type: "ask.answered", question: "Which database?", answer: "sqlite" },
			]);
		},
		30_000,
	);

	it(
		"keeps working when the question goes unanswered",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, (index) =>
				index === 1 ? toolStream("ask_user", { question: "Which database?" }) : textStream("done"),
			);
			const cwd = await mkdtemp(join(tmpdir(), "anvil-ask-unanswered-"));

			const result = await runPrompt({
				cwd,
				prompt: "set it up",
				gatewayUrl,
				model: "mock-anthropic",
				...QUIET,
				onAsk: () => undefined,
			});

			expect(result.text).toBe("done");
			expect(JSON.stringify(bodies[1])).toContain("Nobody answered");
		},
		30_000,
	);

	it(
		"offers the tool only when someone can answer",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, () => textStream("ok"));
			const cwd = await mkdtemp(join(tmpdir(), "anvil-ask-off-"));

			await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET });
			expect(toolNames(bodies[0])).not.toContain("ask_user");

			bodies.length = 0;
			await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET, onAsk: () => "x", ask: false });
			expect(toolNames(bodies[0])).not.toContain("ask_user");

			bodies.length = 0;
			await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET, onAsk: () => "x" });
			expect(toolNames(bodies[0])).toContain("ask_user");
		},
		30_000,
	);
});

async function* lines(values: readonly string[]): AsyncIterable<string> {
	for (const value of values) yield value;
}

describe("anvil chat", () => {
	it(
		"takes the next line as the answer to a question",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, (index) =>
				index === 1 ? toolStream("ask_user", QUESTION) : textStream("done"),
			);
			const cwd = await mkdtemp(join(tmpdir(), "anvil-ask-chat-"));
			const output: string[] = [];

			await chat(
				{ lines: lines(["set it up", "2"]), write: (text) => output.push(text) },
				{ cwd, gatewayUrl, model: "mock-anthropic", ...QUIET },
			);

			expect(output.join("")).toContain("Which database?");
			expect(output.join("")).toContain("1. postgres");
			expect(JSON.stringify(bodies[1])).toContain("sqlite");
		},
		30_000,
	);
});
