import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AgentTool } from "@anvil-agent/agent-core";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import {
	connectHttp,
	connectStdio,
	createMcpServer,
	handleMessage,
	loadMcpConfig,
	mcpPromptTools,
	mcpResourceTools,
	mcpTools,
	serveHttp,
	serveStdio,
} from "@anvil-agent/mcp";
import { applyPolicy, createPolicy } from "@anvil-agent/policy";
import { runPrompt } from "@anvil-agent/server";
import { afterEach, describe, expect, it } from "vitest";

const FIXTURE = join(process.cwd(), "fixtures", "mcp-echo-server.mjs");

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

function tool(name: string, prefix: string, isError = false): AgentTool<any> {
	return {
		name,
		label: name,
		description: `${name} tool`,
		parameters: { type: "object", properties: { value: { type: "string" } } },
		async execute(_id, params) {
			const value = (params as { value?: string }).value ?? "";
			return {
				content: [{ type: "text" as const, text: `${prefix}:${value}` }],
				details: undefined,
				...(isError ? { isError: true } : {}),
			};
		},
	};
}

describe("mcp server", () => {
	it("answers initialize, tools/list and tools/call", async () => {
		const server = createMcpServer({
			name: "anvil-test",
			version: "9.9.9",
			tools: [tool("shout", "SHOUT"), tool("sad", "SAD", true)],
		});

		const initialize = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
		expect(initialize).toMatchObject({
			id: 1,
			result: {
				protocolVersion: "2025-06-18",
				capabilities: { tools: { listChanged: false } },
				serverInfo: { name: "anvil-test", version: "9.9.9" },
			},
		});

		const list = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
		expect((list?.result as { tools: { name: string; description: string }[] }).tools).toEqual([
			{
				name: "shout",
				title: "shout",
				description: "shout tool",
				inputSchema: { type: "object", properties: { value: { type: "string" } } },
			},
			{
				name: "sad",
				title: "sad",
				description: "sad tool",
				inputSchema: { type: "object", properties: { value: { type: "string" } } },
			},
		]);

		const called = await server.handle({
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "shout", arguments: { value: "hi" } },
		});
		expect(called?.result).toEqual({ content: [{ type: "text", text: "SHOUT:hi" }] });

		const failed = await server.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "sad" } });
		expect(failed?.result).toEqual({ content: [{ type: "text", text: "SAD:" }], isError: true });
	});

	it("refuses what it does not know and stays silent for notifications", async () => {
		const server = createMcpServer({ name: "anvil-test", version: "0", tools: [] });
		expect(await server.handle({ jsonrpc: "2.0", id: 1, method: "nope" })).toMatchObject({
			id: 1,
			error: { code: -32601 },
		});
		expect(
			await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ghost" } }),
		).toMatchObject({ id: 2, error: { code: -32602 } });
		expect(await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {} })).toMatchObject({
			id: 3,
			error: { code: -32602 },
		});
		expect(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
		expect(await server.handle({ id: 4, method: "ping" })).toMatchObject({ id: null, error: { code: -32600 } });
		expect(
			await handleMessage(server, [
				{ jsonrpc: "2.0", id: 5, method: "ping" },
				{ jsonrpc: "2.0", method: "notifications/initialized" },
			]),
		).toHaveLength(1);
	});

	it("serves newline-delimited JSON on a stream", async () => {
		const input = new PassThrough();
		const output = new PassThrough();
		const written: string[] = [];
		output.on("data", (chunk: Buffer) => written.push(chunk.toString("utf8")));

		const server = createMcpServer({ name: "anvil-test", version: "0", tools: [tool("shout", "SHOUT")] });
		const serving = serveStdio(server, { input, output });
		input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
		input.write("not json\n");
		input.end();
		await serving;
		await new Promise((resolve) => setImmediate(resolve));

		const responses = written
			.join("")
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line));
		expect(responses[0]).toMatchObject({ id: 1, result: { tools: [{ name: "shout" }] } });
		expect(responses[1]).toMatchObject({ id: null, error: { code: -32700 } });
	});
});

describe("mcp client", () => {
	it("talks to a server over stdio", async () => {
		const client = await connectStdio("fixture", { command: process.execPath, args: [FIXTURE] });
		try {
			expect((await client.listTools()).map((info) => info.name)).toEqual(["echo", "boom"]);
			expect(await client.callTool("echo", { text: "hi" })).toEqual({
				content: [{ type: "text", text: "echo: hi" }],
			});
			expect(await client.callTool("boom", {})).toMatchObject({ isError: true });
			await expect(client.callTool("ghost", {})).rejects.toThrow(/unknown tool ghost/);
		} finally {
			await client.close();
		}
	});

	it("talks to a server over HTTP", async () => {
		const endpoint = await serveHttp(
			createMcpServer({ name: "anvil-test", version: "0", tools: [tool("shout", "SHOUT")] }),
		);
		try {
			const client = await connectHttp("http", { url: endpoint.url });
			expect((await client.listTools()).map((info) => info.name)).toEqual(["shout"]);
			expect(await client.callTool("shout", { value: "hi" })).toEqual({
				content: [{ type: "text", text: "SHOUT:hi" }],
			});
			await client.close();
		} finally {
			await endpoint.close();
		}
	});

	it("reports a server that dies before it answers", async () => {
		await expect(
			connectStdio("dead", { command: process.execPath, args: ["-e", "process.exit(3)"] }, { timeoutMs: 5000 }),
		).rejects.toThrow(/exited \(3\)/);
	});

	it("wraps a server's tools for the kernel and lets the policy gate them", async () => {
		const client = await connectStdio("fixture", { command: process.execPath, args: [FIXTURE] });
		try {
			const tools = await mcpTools(client);
			expect(tools.map((entry) => entry.name)).toEqual(["mcp__fixture__echo", "mcp__fixture__boom"]);

			const echo = tools[0];
			expect(echo.description).toBe("Echo the text back.");
			const result = await echo.execute("call-1", { text: "hi" });
			expect(result.content).toEqual([{ type: "text", text: "echo: hi" }]);
			expect(result.details).toEqual({ server: "fixture", tool: "echo", isError: false });
			expect((await tools[1].execute("call-2", {})).isError).toBe(true);

			const denied = await applyPolicy(echo, createPolicy({ mode: "read-only" })).execute("call-3", { text: "hi" });
			expect(denied.isError).toBe(true);
			expect(denied.details).toMatchObject({ effect: "execute", reason: "mode_read_only" });
		} finally {
			await client.close();
		}
	});
});

describe("mcp config", () => {
	it("lets the project file win and reports what is wrong", async () => {
		const user = await mkdtemp(join(tmpdir(), "anvil-mcp-user-"));
		const project = await mkdtemp(join(tmpdir(), "anvil-mcp-project-"));
		await writeFile(
			join(user, "mcp.json"),
			JSON.stringify({
				mcpServers: { shared: { url: "http://user.example/mcp" }, userOnly: { command: "user-server" } },
			}),
			"utf8",
		);
		await writeFile(
			join(project, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					shared: { command: "project-server", args: ["--flag"], env: { TOKEN: "x" } },
					broken: {},
				},
			}),
			"utf8",
		);

		const loaded = await loadMcpConfig({
			cwd: project,
			userFile: join(user, "mcp.json"),
			projectFile: join(project, "mcp.json"),
		});
		expect(loaded.servers.map((server) => server.name)).toEqual(["shared", "userOnly"]);
		expect(loaded.servers[0]).toEqual({
			name: "shared",
			command: "project-server",
			args: ["--flag"],
			env: { TOKEN: "x" },
		});
		expect(loaded.failures).toEqual([expect.stringContaining('server "broken" needs a command or a url')]);
	});

	it("treats a missing file as no servers and unreadable JSON as a failure", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-mcp-empty-"));
		const options = { cwd: dir, userFile: join(dir, "user.json"), projectFile: join(dir, "project.json") };
		expect(await loadMcpConfig(options)).toEqual({ servers: [], failures: [] });

		await writeFile(join(dir, "project.json"), "{ not json", "utf8");
		const loaded = await loadMcpConfig(options);
		expect(loaded.servers).toEqual([]);
		expect(loaded.failures).toHaveLength(1);
	});
});

const RESOURCES = [
	{
		uri: "docs://readme",
		name: "readme",
		description: "The readme.",
		mimeType: "text/plain",
		read: () => ({ text: "# Anvil" }),
	},
	{
		uri: "img://logo",
		name: "logo",
		mimeType: "image/png",
		read: () => ({ blob: "aGk=" }),
	},
];

const PROMPTS = [
	{
		name: "review",
		description: "Ask for a review.",
		arguments: [{ name: "path", required: true }],
		messages: (args: Record<string, string>) => [{ role: "user", content: { type: "text", text: `Review ${args.path}.` } }],
	},
];

const TEMPLATES = [
	{
		uriTemplate: "docs://pages/{page}",
		name: "page",
		description: "One page of the docs.",
		mimeType: "text/markdown",
		read: (values: Record<string, string>) => ({ text: `# ${values.page}` }),
	},
];

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

describe("mcp resources and prompts", () => {
	it("serves the ones it was given and declares them", async () => {
		const server = createMcpServer({ name: "anvil-test", version: "0", tools: [], resources: RESOURCES, prompts: PROMPTS });

		expect((await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }))?.result).toMatchObject({
			capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
		});
		expect((await server.handle({ jsonrpc: "2.0", id: 2, method: "resources/list" }))?.result).toEqual({
			resources: [
				{ uri: "docs://readme", name: "readme", description: "The readme.", mimeType: "text/plain" },
				{ uri: "img://logo", name: "logo", mimeType: "image/png" },
			],
		});
		expect((await server.handle({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "docs://readme" } }))?.result).toEqual({
			contents: [{ uri: "docs://readme", mimeType: "text/plain", text: "# Anvil" }],
		});
		expect(await server.handle({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "ghost" } })).toMatchObject({
			error: { code: -32602 },
		});
		expect((await server.handle({ jsonrpc: "2.0", id: 5, method: "prompts/list" }))?.result).toEqual({
			prompts: [{ name: "review", description: "Ask for a review.", arguments: [{ name: "path", required: true }] }],
		});
		expect(
			(await server.handle({ jsonrpc: "2.0", id: 6, method: "prompts/get", params: { name: "review", arguments: { path: "a.ts" } } }))?.result,
		).toEqual({
			description: "Ask for a review.",
			messages: [{ role: "user", content: { type: "text", text: "Review a.ts." } }],
		});
		expect(await server.handle({ jsonrpc: "2.0", id: 7, method: "prompts/get", params: { name: "ghost" } })).toMatchObject({
			error: { code: -32602 },
		});
	});

	it("reads what a template's placeholders matched, and only one path segment", async () => {
		const server = createMcpServer({
			name: "anvil-test",
			version: "0",
			tools: [],
			resources: RESOURCES,
			resourceTemplates: TEMPLATES,
		});

		expect((await server.handle({ jsonrpc: "2.0", id: 1, method: "resources/templates/list" }))?.result).toEqual({
			resourceTemplates: [
				{ uriTemplate: "docs://pages/{page}", name: "page", description: "One page of the docs.", mimeType: "text/markdown" },
			],
		});
		expect((await server.handle({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "docs://pages/intro" } }))?.result).toEqual({
			contents: [{ uri: "docs://pages/intro", mimeType: "text/markdown", text: "# intro" }],
		});
		for (const uri of ["docs://pages/a/b", "docs://pages/", "docs://pages", "ghost"]) {
			expect(await server.handle({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } })).toMatchObject({
				error: { code: -32602 },
			});
		}
		expect(await server.handle({ jsonrpc: "2.0", id: 4, method: "resources/read", params: {} })).toMatchObject({
			error: { code: -32602 },
		});
	});

	it("serves templates for a server that lists no resource", async () => {
		const server = createMcpServer({ name: "anvil-test", version: "0", tools: [], resourceTemplates: TEMPLATES });

		expect((await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }))?.result).toMatchObject({
			capabilities: { resources: { listChanged: false } },
		});
		expect((await server.handle({ jsonrpc: "2.0", id: 2, method: "resources/list" }))?.result).toEqual({ resources: [] });
		expect((await server.handle({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "docs://pages/intro" } }))?.result).toMatchObject({
			contents: [{ text: "# intro" }],
		});
	});

	it("refuses the ones it does not have", async () => {
		const server = createMcpServer({ name: "anvil-test", version: "0", tools: [] });
		for (const method of ["resources/list", "resources/templates/list", "resources/read", "prompts/list", "prompts/get"]) {
			expect(await server.handle({ jsonrpc: "2.0", id: 1, method })).toMatchObject({ error: { code: -32601 } });
		}
	});

	it("reads a server's resources and prompts over HTTP", async () => {
		const endpoint = await serveHttp(
			createMcpServer({
				name: "anvil-test",
				version: "0",
				tools: [],
				resources: RESOURCES,
				resourceTemplates: TEMPLATES,
				prompts: PROMPTS,
			}),
		);
		try {
			const client = await connectHttp("http", { url: endpoint.url });
			expect(client.capabilities).toEqual({
				tools: { listChanged: false },
				resources: { listChanged: false },
				prompts: { listChanged: false },
			});
			expect(await client.listResources()).toEqual([
				{ uri: "docs://readme", name: "readme", description: "The readme.", mimeType: "text/plain" },
				{ uri: "img://logo", name: "logo", mimeType: "image/png" },
			]);
			expect(await client.readResource("docs://readme")).toEqual([
				{ uri: "docs://readme", mimeType: "text/plain", text: "# Anvil" },
			]);
			expect(await client.listResourceTemplates()).toEqual([
				{ uriTemplate: "docs://pages/{page}", name: "page", description: "One page of the docs.", mimeType: "text/markdown" },
			]);
			expect(await client.listPrompts()).toEqual([
				{ name: "review", description: "Ask for a review.", arguments: [{ name: "path", required: true }] },
			]);
			expect(await client.getPrompt("review", { path: "a.ts" })).toEqual({
				description: "Ask for a review.",
				messages: [{ role: "user", content: { type: "text", text: "Review a.ts." } }],
			});
			await client.close();
		} finally {
			await endpoint.close();
		}
	});

	it("turns them into tools, and only for a server that declares them", async () => {
		const both = await serveHttp(
			createMcpServer({ name: "both", version: "0", tools: [], resources: RESOURCES, resourceTemplates: TEMPLATES, prompts: PROMPTS }),
		);
		const plain = await serveHttp(createMcpServer({ name: "plain", version: "0", tools: [tool("shout", "SHOUT")] }));
		try {
			const client = await connectHttp("both", { url: both.url });
			const resourceTools = await mcpResourceTools(client);
			const promptTools = await mcpPromptTools(client);
			expect(resourceTools.map((entry) => entry.name)).toEqual(["mcp__both__list_resources", "mcp__both__read_resource"]);
			expect(promptTools.map((entry) => entry.name)).toEqual(["mcp__both__list_prompts", "mcp__both__get_prompt"]);

			expect(textOf(await resourceTools[0].execute("call-1", {}))).toContain("docs://readme — readme (text/plain): The readme.");
			expect(textOf(await resourceTools[0].execute("call-1b", {}))).toContain(
				"docs://pages/{page} — page (text/markdown): One page of the docs.",
			);
			expect((await resourceTools[1].execute("call-2", { uri: "docs://readme" })).content).toEqual([
				{ type: "text", text: "# Anvil" },
			]);
			expect((await resourceTools[1].execute("call-3", { uri: "img://logo" })).content).toEqual([
				{ type: "image", data: "aGk=", mimeType: "image/png" },
			]);

			expect(textOf(await promptTools[0].execute("call-4", {}))).toContain("review (path): Ask for a review.");
			expect(textOf(await promptTools[1].execute("call-5", { name: "review", arguments: { path: "a.ts" } }))).toContain(
				"user: Review a.ts.",
			);

			const policy = createPolicy({ mode: "read-only" });
			expect(policy.effectOf(resourceTools[0])).toBe("read");
			expect(policy.effectOf(promptTools[1])).toBe("read");
			expect(await policy.check(resourceTools[1], {})).toBeUndefined();
			await client.close();

			const other = await connectHttp("plain", { url: plain.url });
			expect(await mcpResourceTools(other)).toEqual([]);
			expect(await mcpPromptTools(other)).toEqual([]);
			await other.close();
		} finally {
			await both.close();
			await plain.close();
		}
	});
});

function frame(event: string, data: unknown): string {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function textStream(text: string): Response {
	return new Response(
		[
			frame("message_start", {
				type: "message_start",
				message: { id: "msg_up", type: "message", role: "assistant", model: "mock-anthropic", content: [], usage: { input_tokens: 10, output_tokens: 0 } },
			}),
			frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
			frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
			frame("content_block_stop", { type: "content_block_stop", index: 0 }),
			frame("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }),
			frame("message_stop", { type: "message_stop" }),
		].join(""),
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);
}

async function startGateway(bodies: unknown[]): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		bodies.push(JSON.parse(String(init?.body ?? "{}")));
		return textStream("ok");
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

function toolNames(body: unknown): string[] {
	return (body as { tools?: { name: string }[] }).tools?.map((entry) => entry.name) ?? [];
}

describe("a run with an MCP server", () => {
	it(
		"offers the server's resources and prompts beside its tools",
		async () => {
			const endpoint = await serveHttp(
				createMcpServer({ name: "docs", version: "0", tools: [tool("shout", "SHOUT")], resources: RESOURCES, prompts: PROMPTS }),
			);
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies);
			const cwd = await mkdtemp(join(tmpdir(), "anvil-mcp-run-"));
			try {
				const result = await runPrompt({
					cwd,
					prompt: "hello",
					gatewayUrl,
					model: "mock-anthropic",
					memory: false,
					skills: false,
					extensions: false,
					codemode: false,
					delegate: false,
					web: false,
					checkpoints: false,
					mcp: { servers: [{ name: "docs", url: endpoint.url }] },
					deferTools: false,
				});

				expect(result.text).toBe("ok");
				expect(result.mcpServers).toEqual(["docs"]);
				expect(result.mcpFailures).toEqual([]);
				const names = toolNames(bodies[0]);
				expect(names).toContain("mcp__docs__shout");
				expect(names).toContain("mcp__docs__list_resources");
				expect(names).toContain("mcp__docs__read_resource");
				expect(names).toContain("mcp__docs__list_prompts");
				expect(names).toContain("mcp__docs__get_prompt");
			} finally {
				await endpoint.close();
			}
		},
		30_000,
	);
});
