import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import {
	createDeferralTools,
	MAX_TOOL_NAME_LENGTH,
	renderDeferredPrompt,
	sanitizeToolName,
	splitDeferral,
	TOOL_CALL_NAME,
	TOOL_SEARCH_NAME,
	type ToolCallDetails,
	type ToolSearchDetails,
} from "@anvil-agent/deferral";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { applyPolicy, createPolicy } from "@anvil-agent/policy";
import { runPrompt } from "@anvil-agent/server";

const FIXTURE = join(process.cwd(), "fixtures", "mcp-echo-server.mjs");

interface HiddenCall {
	name: string;
	params: unknown;
}

function hiddenTool(
	name: string,
	description: string,
	parameters: object,
	calls: HiddenCall[],
	result: (params: any) => AgentToolResult<{ tool: string }> = (params) => ({
		content: [{ type: "text", text: `${name}(${JSON.stringify(params)})` }],
		details: { tool: name },
	}),
): AgentTool<any> {
	return {
		name,
		label: name,
		description,
		parameters,
		async execute(_id, params) {
			calls.push({ name, params });
			return result(params);
		},
	};
}

function textOf(result: AgentToolResult<any>): string {
	return result.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
}

const ISSUE_SCHEMA = {
	type: "object",
	properties: { title: { type: "string" }, count: { type: "integer" } },
	required: ["title"],
};

function catalog(calls: HiddenCall[]): AgentTool<any>[] {
	return [
		hiddenTool("mcp__gh__create_issue", "Create an issue.", ISSUE_SCHEMA, calls),
		hiddenTool("mcp__gh__list_issues", "List the issues of a repository.", ISSUE_SCHEMA, calls),
		hiddenTool("mcp__slack__post", "Post a message to a channel.", { type: "object" }, calls),
	];
}

function deferralTools(calls: HiddenCall[], options: { maxResults?: number; schemaBudgetBytes?: number } = {}) {
	const [search, call] = createDeferralTools({ hidden: catalog(calls), ...options });
	return { search, call };
}

describe("tool names", () => {
	it("keeps a name a provider accepts and replaces what it would refuse", () => {
		expect(sanitizeToolName("read")).toBe("read");
		expect(sanitizeToolName("mcp__a.b__c d")).toBe("mcp__a_b__c_d");
	});

	it("cuts a long name to 64 characters with a stable hash, and never reuses a taken name", () => {
		const long = `mcp__${"x".repeat(90)}`;
		const cut = sanitizeToolName(long);
		expect(cut).toHaveLength(MAX_TOOL_NAME_LENGTH);
		expect(cut).toMatch(/^mcp__x+_[0-9a-f]{8}$/);
		expect(sanitizeToolName(long)).toBe(cut);

		const taken = sanitizeToolName("a-b", (candidate) => candidate === "a-b");
		expect(taken).not.toBe("a-b");
		expect(taken).toMatch(/^a-b_[0-9a-f]{8}$/);
		expect(sanitizeToolName("a-b")).toBe("a-b");
	});
});

describe("tool_search", () => {
	it("ranks an exact name first, then a name match, then a description match", async () => {
		const { search } = deferralTools([]);
		const exact = await search.execute("s1", { query: "mcp__slack__post" });
		expect((exact.details as ToolSearchDetails).matches).toEqual(["mcp__slack__post"]);

		const issues = await search.execute("s2", { query: "issue" });
		expect((issues.details as ToolSearchDetails).matches).toEqual(["mcp__gh__create_issue", "mcp__gh__list_issues"]);
		expect(textOf(issues)).toContain("inputSchema:");

		const described = await search.execute("s3", { query: "channel" });
		expect((described.details as ToolSearchDetails).matches).toEqual(["mcp__slack__post"]);
	});

	it("lists everything for an empty query, caps the hits and says what it left out", async () => {
		const { search } = deferralTools([], { maxResults: 2 });
		const all = await search.execute("s1", { query: "" });
		expect((all.details as ToolSearchDetails).matches).toEqual(["mcp__gh__create_issue", "mcp__gh__list_issues"]);
		expect(textOf(all)).toContain("2 of 3 deferred tools");
	});

	it("drops schemas that do not fit the byte budget", async () => {
		const { search } = deferralTools([], { schemaBudgetBytes: 40 });
		const result = await search.execute("s1", { query: "issue" });
		expect((result.details as ToolSearchDetails).withSchema).toBe(0);
		expect(textOf(result)).not.toContain("inputSchema:");
		expect(textOf(result)).toContain("left out");
		expect((result.details as ToolSearchDetails).matches.length).toBeGreaterThan(0);
	});

	it("names the deferred tools when nothing matches", async () => {
		const { search } = deferralTools([]);
		const result = await search.execute("s1", { query: "zzz" });
		expect(result.details as ToolSearchDetails).toMatchObject({ matches: [], withSchema: 0 });
		expect(textOf(result)).toContain("mcp__slack__post");
	});
});

describe("tool_call", () => {
	it("runs a hidden tool with validated arguments", async () => {
		const calls: HiddenCall[] = [];
		const { call } = deferralTools(calls);
		const result = await call.execute("c1", { name: "mcp__gh__create_issue", arguments: { title: "bug", count: "3" } });
		expect(calls).toEqual([{ name: "mcp__gh__create_issue", params: { title: "bug", count: 3 } }]);
		expect(textOf(result)).toContain("mcp__gh__create_issue");
		expect(result.isError).toBeUndefined();
	});

	it("passes a failing tool's result through", async () => {
		const calls: HiddenCall[] = [];
		const [search, call] = createDeferralTools({
			hidden: [hiddenTool("mcp__x__boom", "Always fails.", { type: "object" }, calls, () => ({
				content: [{ type: "text", text: "boom" }],
				details: { tool: "mcp__x__boom" },
				isError: true,
			}))],
		});
		expect(search.name).toBe(TOOL_SEARCH_NAME);
		expect(call.name).toBe(TOOL_CALL_NAME);
		const result = await call.execute("c1", { name: "mcp__x__boom", arguments: {} });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toBe("boom");
	});

	it("refuses itself, tool_search and a tool it does not have", async () => {
		const { call } = deferralTools([]);
		for (const name of [TOOL_CALL_NAME, TOOL_SEARCH_NAME]) {
			const result = await call.execute("c1", { name, arguments: {} });
			expect(result.isError).toBe(true);
			expect(result.details as ToolCallDetails).toMatchObject({ tool: name, stage: "unknown_tool" });
		}
		const unknown = await call.execute("c2", { name: "read", arguments: {} });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain("mcp__gh__create_issue");
	});

	it("answers bad arguments with the schema the tool expects, and never runs the tool", async () => {
		const calls: HiddenCall[] = [];
		const { call } = deferralTools(calls);
		const missing = await call.execute("c1", { name: "mcp__gh__create_issue", arguments: { count: 1 } });
		expect(missing.isError).toBe(true);
		expect(missing.details as ToolCallDetails).toMatchObject({ stage: "validation" });
		expect(textOf(missing)).toContain('The inputSchema of "mcp__gh__create_issue"');
		expect(textOf(missing)).toContain("- title: missing");
		expect(textOf(missing)).toContain('"required"');

		const notAnObject = await call.execute("c2", { name: "mcp__gh__create_issue", arguments: "title=bug" });
		expect(notAnObject.details as ToolCallDetails).toMatchObject({ stage: "bad_arguments" });
		expect(calls).toEqual([]);
	});

	it("cannot reach past the policy: a refused tool stays refused", async () => {
		const calls: HiddenCall[] = [];
		const gated = applyPolicy(catalog(calls)[0], createPolicy({ mode: "read-only" }));
		const [, call] = createDeferralTools({ hidden: [gated] });
		const result = await call.execute("c1", { name: "mcp__gh__create_issue", arguments: { title: "bug" } });
		expect(result.isError).toBe(true);
		expect(result.details).toMatchObject({ effect: "write", reason: "mode_read_only" });
		expect(calls).toEqual([]);
	});
});

describe("choosing what the request lists", () => {
	const tools = [
		{ name: "read" },
		{ name: "bash" },
		{ name: "mcp__gh__create_issue" },
		{ name: "mcp__slack__post" },
	] as AgentTool<any>[];

	it("defers MCP tools by default and nothing when turned off", () => {
		expect(splitDeferral(tools).hidden.map((tool) => tool.name)).toEqual(["mcp__gh__create_issue", "mcp__slack__post"]);
		expect(splitDeferral(tools).direct.map((tool) => tool.name)).toEqual(["read", "bash"]);
		expect(splitDeferral(tools, false)).toEqual({ direct: tools, hidden: [] });
	});

	it("takes explicit lists, and a direct name always wins", () => {
		expect(splitDeferral(tools, { hidden: ["bash"] }).hidden.map((tool) => tool.name)).toEqual(["bash"]);
		expect(splitDeferral(tools, { direct: ["read"] }).hidden.map((tool) => tool.name)).toEqual([
			"bash",
			"mcp__gh__create_issue",
			"mcp__slack__post",
		]);
		expect(splitDeferral(tools, { hidden: ["bash", "read"], direct: ["read"] }).hidden.map((tool) => tool.name)).toEqual(["bash"]);
	});

	it("tells the model in the prompt that the hidden tools exist", () => {
		const prompt = renderDeferredPrompt(catalog([]));
		expect(prompt).toContain("# Deferred tools");
		expect(prompt).toContain("3 tools are not listed");
		expect(prompt).toContain(TOOL_SEARCH_NAME);
		expect(prompt).toContain(TOOL_CALL_NAME);
	});
});

// ---------------------------------------------------------------------------------------------
// A run whose request lists no MCP tool: the model finds one and calls it through tool_call.
// ---------------------------------------------------------------------------------------------

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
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
		message: {
			id: "msg_up",
			type: "message",
			role: "assistant",
			model: "mock-anthropic",
			content: [],
			usage: { input_tokens: 10, output_tokens: 0 },
		},
	});
}

function toolUse(callId: string, name: string, input: unknown): string {
	return [
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: callId, name, input: {} } }),
		frame("content_block_delta", {
			type: "content_block_delta",
			index: 0,
			delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
		}),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
	].join("");
}

function textBlock(text: string): string {
	return [
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
	].join("");
}

function finish(stopReason: "tool_use" | "end_turn"): string {
	return (
		frame("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } }) +
		frame("message_stop", { type: "message_stop" })
	);
}

interface RecordedRequest {
	tools?: { name: string }[];
	messages?: unknown[];
	system?: unknown;
}

async function startTestGateway(fetchFn: typeof globalThis.fetch): Promise<string> {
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

describe("a run with deferred tools", () => {
	it("hides the MCP tools from the request and still reaches them through tool_call", async () => {
		const recorded: RecordedRequest[] = [];
		let turn = 0;
		const gatewayUrl = await startTestGateway(async (_input, init) => {
			recorded.push(JSON.parse(String(init?.body ?? "{}")) as RecordedRequest);
			turn++;
			if (turn === 1) {
				return sse([
					start(),
					toolUse("toolu_1", TOOL_CALL_NAME, { name: "mcp__fixture__echo", arguments: { text: "hi" } }),
					finish("tool_use"),
				]);
			}
			return sse([start(), textBlock("done"), finish("end_turn")]);
		});

		const cwd = await mkdtemp(join(tmpdir(), "anvil-deferral-"));
		const result = await runPrompt({
			cwd,
			prompt: "echo hi through the fixture",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: { servers: [{ name: "fixture", command: process.execPath, args: [FIXTURE] }] },
		});

		expect(result.mcpServers).toEqual(["fixture"]);
		expect(result.deferredTools).toEqual(["mcp__fixture__echo", "mcp__fixture__boom"]);
		expect(result.text).toBe("done");

		const listed = (recorded[0].tools ?? []).map((tool) => tool.name);
		expect(listed).toContain(TOOL_SEARCH_NAME);
		expect(listed).toContain(TOOL_CALL_NAME);
		expect(listed).toContain("read");
		expect(listed).not.toContain("mcp__fixture__echo");
		expect(JSON.stringify(recorded[0].system)).toContain("# Deferred tools");
		expect(JSON.stringify(recorded[1].messages)).toContain("echo: hi");
	});

	it("lists every tool again when deferral is turned off", async () => {
		const recorded: RecordedRequest[] = [];
		const gatewayUrl = await startTestGateway(async (_input, init) => {
			recorded.push(JSON.parse(String(init?.body ?? "{}")) as RecordedRequest);
			return sse([start(), textBlock("done"), finish("end_turn")]);
		});
		const cwd = await mkdtemp(join(tmpdir(), "anvil-deferral-off-"));
		const result = await runPrompt({
			cwd,
			prompt: "just answer",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			deferTools: false,
			mcp: { servers: [{ name: "fixture", command: process.execPath, args: [FIXTURE] }] },
		});

		expect(result.deferredTools).toEqual([]);
		const listed = (recorded[0].tools ?? []).map((tool) => tool.name);
		expect(listed).toContain("mcp__fixture__echo");
		expect(listed).not.toContain(TOOL_SEARCH_NAME);
	});
});
