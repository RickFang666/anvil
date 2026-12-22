import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AgentTool } from "@anvil/agent-core";
import {
	connectHttp,
	connectStdio,
	createMcpServer,
	handleMessage,
	loadMcpConfig,
	mcpTools,
	serveHttp,
	serveStdio,
} from "@anvil/mcp";
import { applyPolicy, createPolicy } from "@anvil/policy";
import { describe, expect, it } from "vitest";

const FIXTURE = join(process.cwd(), "fixtures", "mcp-echo-server.mjs");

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
