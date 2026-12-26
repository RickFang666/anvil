import { createServer, type Server } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chat, CHAT_COMMANDS } from "@anvil-agent/cli";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { PermissionMode } from "@anvil-agent/policy";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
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

interface UpstreamRequest {
	messages: { role: string }[];
	tools: string[];
	raw: string;
}

/** Answers a tool call while the request still has tools and no tool result, plain text after that. */
async function startTestGateway(requests: UpstreamRequest[]): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as {
			messages?: { role: string }[];
			tools?: { name: string }[];
		};
		requests.push({
			messages: body.messages ?? [],
			tools: (body.tools ?? []).map((tool) => tool.name),
			raw: JSON.stringify(body),
		});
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

async function* lines(values: readonly string[]): AsyncIterable<string> {
	for (const value of values) yield value;
}

async function chatWith(values: readonly string[], overrides: { permissionMode?: PermissionMode } = {}) {
	const requests: UpstreamRequest[] = [];
	const output: string[] = [];
	const gatewayUrl = await startTestGateway(requests);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-chat-"));
	await chat(
		{ lines: lines(values), write: (text) => output.push(text) },
		{
			cwd,
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			...overrides,
		},
	);
	return { output: output.join(""), requests, cwd };
}

describe("anvil chat", () => {
	it("keeps one session across turns", async () => {
		const { output, requests } = await chatWith(["first", "second"]);

		expect(requests).toHaveLength(3);
		// The second turn carries the first turn's tool result, so it continued the same session.
		expect(requests[2]?.messages.length).toBeGreaterThan(requests[0]?.messages.length ?? 0);
		const sessions = [...output.matchAll(/session ([0-9a-f]{8})/g)].map((match) => match[1]);
		expect(sessions).toHaveLength(2);
		expect(sessions[0]).toBe(sessions[1]);
		expect(output).toContain("[anvil] bye");
	});

	it("answers slash commands without calling the model", async () => {
		const { output, requests } = await chatWith(["/help", "/session", "/new", "/nope", "/exit", "never sent"]);

		expect(requests).toHaveLength(0);
		expect(output).toContain("[anvil] chat: /help for commands");
		for (const command of CHAT_COMMANDS) expect(output).toContain(command.name);
		expect(output).toContain("no session yet");
		expect(output).toContain("the next message starts a new session");
		expect(output).toContain("unknown command /nope");
		expect(output).toContain("[anvil] bye");
	});

	it("asks before a tool call the mode does not allow and takes the next line as the answer", async () => {
		const { output, cwd } = await chatWith(["write hello.ts", "y"], { permissionMode: "approval-required" });

		expect(output).toContain("allow write (write)? [y/N]");
		expect(await readFile(join(cwd, "hello.ts"), "utf8")).toContain("export const hello = 1;");
		expect(output).not.toContain("denied write");
	});

	it("refuses the call when the answer is not yes", async () => {
		const { output, cwd } = await chatWith(["write hello.ts", "n"], { permissionMode: "approval-required" });

		expect(output).toContain("denied write (write): approval_denied");
		await expect(readFile(join(cwd, "hello.ts"), "utf8")).rejects.toThrow();
	});

	it("switches the model for the next turn", async () => {
		const { output } = await chatWith(["/status", "/model other-model", "hello"]);

		expect(output).toContain("model mock-anthropic · permission full-access · no session yet");
		expect(output).toContain("model is now other-model");
		expect(output).toContain("model other-model is not served by this gateway");
	});

	it("sets the permission mode for the next turn and reports status and usage", async () => {
		const { output } = await chatWith([
			"/permission sudo",
			"/permission read-only",
			"/usage",
			"write hello.ts",
			"/status",
			"/usage",
		]);

		expect(output).toContain("usage: /permission read-only|plan|approval-required|auto-edit|full-access");
		expect(output).toContain("permission mode is now read-only");
		expect(output).toContain("[anvil] 0 turn(s) · 0 tokens · $0.0000");
		expect(output).toContain("denied write (write): mode_read_only");
		expect(output).toContain("[anvil] 1 turn(s)");
		expect(output).toContain("model mock-anthropic · permission read-only · session ");
	});

	it("reverts the newest checkpoint with /undo", async () => {
		const { output, cwd } = await chatWith(["write hello.ts", "/undo", "/undo"]);

		expect(output).toContain("removed hello.ts (checkpoint 1)");
		await expect(readFile(join(cwd, "hello.ts"), "utf8")).rejects.toThrow();
		expect(output).toContain("nothing to undo");
	});

	it("joins a line that ends in a backslash with the next one", async () => {
		const { requests } = await chatWith(["first line\\", "second line", "/exit"]);

		expect(requests).toHaveLength(2);
		expect(requests[0]?.raw).toContain("first line\\nsecond line");
	});
});
