import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

function sse(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Every turn asks for one more tool call, so only a budget can end the run. */
function toolStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"read","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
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

async function startTestGateway(requests: string[]): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		const turns = (body.messages ?? []).filter((message) => message.role === "user").length;
		requests.push(body.messages === undefined ? "unknown" : `turn ${turns}`);
		// The first request has only the prompt; every later one also carries a tool result.
		return turns > 1 ? textStream("done") : toolStream();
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

async function runWith(overrides: { maxTokens?: number; maxCostUsd?: number; modelCost?: { input: number; output: number } }) {
	const requests: string[] = [];
	const events: DomainEvent[] = [];
	const gatewayUrl = await startTestGateway(requests);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-budget-"));
	const result = await runPrompt({
		cwd,
		prompt: "read hello.ts",
		gatewayUrl,
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
		onDomainEvent: (event) => events.push(event),
		...(overrides.maxTokens === undefined && overrides.maxCostUsd === undefined
			? {}
			: {
					budget: {
						...(overrides.maxTokens === undefined ? {} : { maxTokens: overrides.maxTokens }),
						...(overrides.maxCostUsd === undefined ? {} : { maxCostUsd: overrides.maxCostUsd }),
					},
				}),
		...(overrides.modelCost === undefined ? {} : { modelCost: overrides.modelCost }),
	});
	return { result, requests, events };
}

describe("a run budget", () => {
	it("stops before the next provider request once the token budget is spent", async () => {
		const { result, requests, events } = await runWith({ maxTokens: 30 });

		expect(requests).toEqual(["turn 1"]);
		expect(result.stopReason).toBe("budget");
		expect(result.budgetStop).toEqual({ limit: "tokens", spent: 30, limitValue: 30 });
		expect(result.usage.totalTokens).toBe(30);
		expect(events.filter((event) => event.type === "run.budget_exceeded")).toHaveLength(1);
		expect(events.at(-1)).toMatchObject({ type: "run.finished", stopReason: "budget" });
	});

	it("leaves no tool call unanswered", async () => {
		const { events } = await runWith({ maxTokens: 30 });

		const started = events.filter((event) => event.type === "tool.started");
		const finished = events.filter((event) => event.type === "tool.finished");
		expect(started).toHaveLength(1);
		expect(finished).toHaveLength(1);
	});

	it("stops on a cost budget when the model has a price", async () => {
		const { result, requests } = await runWith({ maxCostUsd: 0.02, modelCost: { input: 1000, output: 1000 } });

		expect(requests).toEqual(["turn 1"]);
		expect(result.stopReason).toBe("budget");
		expect(result.budgetStop?.limit).toBe("cost");
		expect(result.budgetStop?.spent).toBeCloseTo(0.03, 10);
	});

	it("runs to the model's own stop when nothing is budgeted", async () => {
		const { result, requests, events } = await runWith({});

		expect(requests).toEqual(["turn 1", "turn 2"]);
		expect(result.stopReason).toBe("stop");
		expect(result.budgetStop).toBeUndefined();
		expect(events.some((event) => event.type === "run.budget_exceeded")).toBe(false);
	});
});
