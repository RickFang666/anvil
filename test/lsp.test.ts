import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentTool } from "@anvil-agent/agent-core";
import { parseConfig } from "@anvil-agent/config";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import {
	createLspTool,
	handles,
	languageIdOf,
	LspPool,
	MessageReader,
	parseDiagnostics,
	parseLspServers,
	probeLspServer,
	withDiagnostics,
	type LspServerConfig,
} from "@anvil-agent/lsp";
import { runPrompt } from "@anvil-agent/server";

const root = fileURLToPath(new URL("..", import.meta.url));
const SERVER = fileURLToPath(new URL("../fixtures/fake-lsp-server.mjs", import.meta.url));

const servers: Server[] = [];
const pools: LspPool[] = [];

afterEach(async () => {
	await Promise.all(pools.splice(0).map((pool) => pool.close()));
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
	);
});

function fakeServer(env: Record<string, string> = {}): LspServerConfig {
	return { command: process.execPath, args: [SERVER], env };
}

async function workspace(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-lsp-"));
}

function pool(cwd: string, serversByName: Record<string, LspServerConfig>, timeoutMs?: number): LspPool {
	const created = new LspPool({
		cwd,
		servers: serversByName,
		...(timeoutMs === undefined ? {} : { timeoutMs }),
	});
	pools.push(created);
	return created;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => part.text ?? "").join("");
}

describe("a language server over LSP", () => {
	it("publishes what it found in a file, and nothing for a file that is clean", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "const x = 1;\nboom here\n", "utf-8");
		await writeFile(join(cwd, "clean.ts"), "const y = 2;\n", "utf-8");
		const lsp = pool(cwd, { fake: fakeServer() });

		const broken = await lsp.diagnostics("a.ts");
		expect(broken.failures).toEqual([]);
		expect(broken.servers).toEqual([
			{
				name: "fake",
				diagnostics: [
					{
						range: { start: { line: 1, character: 0 }, end: { line: 1, character: 4 } },
						severity: "error",
						message: "fake error on line 2",
						code: "FAKE2",
						source: "fake",
					},
				],
			},
		]);

		const clean = await lsp.diagnostics("clean.ts");
		expect(clean.failures).toEqual([]);
		expect(clean.servers).toEqual([{ name: "fake", diagnostics: [] }]);
	}, 30_000);

	it("asks only the servers whose extensions cover the file", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.py"), "boom\n", "utf-8");
		const lsp = pool(cwd, {
			ts: { ...fakeServer(), extensions: [".ts"] },
			py: { ...fakeServer(), extensions: [".py"] },
		});

		expect(lsp.serversFor("a.ts")).toEqual(["ts"]);
		expect(lsp.serversFor("Makefile")).toEqual([]);
		const result = await lsp.diagnostics("a.py");
		expect(result.servers.map((answer) => answer.name)).toEqual(["py"]);
		expect(result.servers[0]?.diagnostics).toHaveLength(1);
	}, 30_000);

	it("says what went wrong when a server never publishes", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "boom\n", "utf-8");
		// The budget also covers spawning the server and the handshake; what never comes is the publish.
		const lsp = pool(cwd, { fake: fakeServer({ FAKE_LSP_HANG: "1" }) }, 3_000);

		const result = await lsp.diagnostics("a.ts");
		expect(result.servers).toEqual([]);
		expect(result.failures).toEqual([
			expect.stringContaining('server "fake": the server published no diagnostics for'),
		]);
	}, 30_000);

	it("says what went wrong when a server cannot be started", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "boom\n", "utf-8");
		const lsp = pool(cwd, { missing: { command: "anvil-no-such-language-server" } });

		const result = await lsp.diagnostics("a.ts");
		expect(result.servers).toEqual([]);
		expect(result.failures).toEqual([
			expect.stringContaining('server "missing": could not start anvil-no-such-language-server'),
		]);
	}, 30_000);

	it("refuses a file outside the workspace, and one that is not there", async () => {
		const cwd = await workspace();
		const lsp = pool(cwd, { fake: fakeServer() });

		await expect(lsp.diagnostics("../outside.ts")).rejects.toThrow("is outside the workspace");
		await expect(lsp.diagnostics("missing.ts")).rejects.toThrow("cannot read missing.ts");
	}, 30_000);
});

describe("the lsp_diagnostics tool", () => {
	it("spells out what a server found, and stays a read", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "boom\nlet warn = 1\n", "utf-8");
		const tool = createLspTool(pool(cwd, { fake: fakeServer() }));

		expect(tool.effect).toBe("read");
		const result = await tool.execute("call", { path: "a.ts" });
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("fake: 1 error, 1 warning");
		expect(textOf(result)).toContain("a.ts:1:1: error: fake error on line 1 [FAKE1] (fake)");
		expect(textOf(result)).toContain("a.ts:2:5: warning: fake warning on line 2 [FAKE2] (fake)");
		expect(result.details.servers[0]?.diagnostics).toHaveLength(2);
	}, 30_000);

	it("says when nothing handles a file, and refuses a server it does not know", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.py"), "boom\n", "utf-8");
		const tool = createLspTool(pool(cwd, { fake: { ...fakeServer(), extensions: [".ts"] } }));

		const unhandled = await tool.execute("call", { path: "a.py" });
		expect(unhandled.isError).toBeUndefined();
		expect(textOf(unhandled)).toBe("no configured language server handles a.py");

		const unknown = await tool.execute("call", { path: "a.py", server: "nope" });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain('no language server named "nope" is configured');
	}, 30_000);

	it("reports a server it could not ask as a failure the model can read", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "boom\n", "utf-8");
		const tool = createLspTool(pool(cwd, { fake: fakeServer({ FAKE_LSP_CRASH: "1" }) }));

		const result = await tool.execute("call", { path: "a.ts" });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain('could not ask: server "fake"');
		expect(result.details.failures).toHaveLength(1);
	}, 30_000);
});

describe("a tool that changes a file", () => {
	function writer(cwd: string, options: { fail?: boolean } = {}): AgentTool<any> {
		return {
			name: "write",
			label: "Write",
			description: "Write a file.",
			parameters: { type: "object", properties: {} },
			async execute(_toolCallId, params: { path?: string; content?: string }) {
				if (options.fail === true) {
					return { content: [{ type: "text", text: "could not write" }], details: {}, isError: true };
				}
				await writeFile(join(cwd, String(params.path)), String(params.content), "utf-8");
				return { content: [{ type: "text", text: `wrote ${String(params.path)}` }], details: {} };
			},
		};
	}

	it("adds what the servers say about the file it left behind, and nothing when they are quiet", async () => {
		const cwd = await workspace();
		const tool = withDiagnostics(writer(cwd), pool(cwd, { fake: fakeServer() }));

		const broken = await tool.execute("call", { path: "a.ts", content: "boom\n" });
		expect(broken.isError).toBeUndefined();
		expect(textOf(broken)).toContain("wrote a.ts");
		expect(textOf(broken)).toContain("The language servers report problems in a.ts:");
		expect(textOf(broken)).toContain("fake: 1 error");
		expect(textOf(broken)).toContain("a.ts:1:1: error: fake error on line 1 [FAKE1] (fake)");

		const clean = await tool.execute("call", { path: "b.ts", content: "const x = 1;\n" });
		expect(textOf(clean)).toBe("wrote b.ts");
		expect(clean.content).toHaveLength(1);
	}, 30_000);

	it("stays quiet when the call failed, when no server handles the file and when a server cannot be asked", async () => {
		const cwd = await workspace();
		const typescript = pool(cwd, { ts: { ...fakeServer(), extensions: [".ts"] } });
		const broken = pool(cwd, { fake: fakeServer({ FAKE_LSP_CRASH: "1" }) }, 2_000);

		expect(textOf(await withDiagnostics(writer(cwd, { fail: true }), typescript).execute("call", { path: "a.ts", content: "boom\n" }))).toBe(
			"could not write",
		);
		expect(textOf(await withDiagnostics(writer(cwd), typescript).execute("call", { path: "a.py", content: "boom\n" }))).toBe(
			"wrote a.py",
		);
		expect(textOf(await withDiagnostics(writer(cwd), broken).execute("call", { path: "a.ts", content: "boom\n" }))).toBe(
			"wrote a.ts",
		);
	}, 30_000);
});

describe("checking a language server", () => {
	it("reports what a server calls itself, and what a missing one gets wrong", async () => {
		const cwd = await workspace();
		expect(await probeLspServer({ server: fakeServer(), cwd })).toEqual({
			ok: true,
			name: "fake-lsp",
			version: "1.2.3",
		});
		const missing = await probeLspServer({ server: { command: "anvil-no-such-language-server" }, cwd, timeoutMs: 2_000 });
		expect(missing.ok).toBe(false);
		expect(missing.error).toContain("could not start anvil-no-such-language-server");
	}, 30_000);
});

describe("language server configuration", () => {
	it("reads the command, its arguments, its environment and the files it answers for", () => {
		expect(
			parseLspServers({
				ts: { command: "tsserver", args: ["--stdio"], env: { TSSERVER_PATH: "/opt/ts" }, extensions: [".TS", ".tsx"] },
				any: { command: "universal" },
			}),
		).toEqual({
			ts: { command: "tsserver", args: ["--stdio"], env: { TSSERVER_PATH: "/opt/ts" }, extensions: [".ts", ".tsx"] },
			any: { command: "universal" },
		});
	});

	it("refuses what is not a language server", () => {
		expect(() => parseLspServers([])).toThrow("an object that maps a server name to the command that starts it");
		expect(() => parseLspServers({ ts: "tsserver" })).toThrow('server "ts" must be an object');
		expect(() => parseLspServers({ ts: { command: "x", colour: "red" } })).toThrow(
			'server "ts" has an unknown field "colour"',
		);
		expect(() => parseLspServers({ ts: {} })).toThrow('server "ts": "command" must be a program to start');
		expect(() => parseLspServers({ ts: { command: "x", args: [1] } })).toThrow('server "ts": "args" must be a list of strings');
		expect(() => parseLspServers({ ts: { command: "x", extensions: ["ts"] } })).toThrow(
			'server "ts": "extensions" must be a list of file extensions such as ".ts"',
		);
	});

	it("knows which files a server answers for", () => {
		expect(handles({ command: "x" }, "a.py")).toBe(true);
		expect(handles({ command: "x", extensions: [".ts"] }, "a.TS")).toBe(true);
		expect(handles({ command: "x", extensions: [".ts"] }, "a.py")).toBe(false);
		expect(handles({ command: "x", extensions: [".ts"] }, "Makefile")).toBe(false);
	});

	it("is a setting a project's configuration file accepts", () => {
		const config = parseConfig('{"lsp":{"ts":{"command":"tsserver","extensions":[".ts"]}}}', "config.json");
		expect(config.lsp).toEqual({ ts: { command: "tsserver", extensions: [".ts"] } });
		expect(() => parseConfig('{"lsp":{"ts":{}}}', "config.json")).toThrow(
			'config.json: "lsp" must be server "ts": "command" must be a program to start',
		);
	});
});

describe("the wire protocol", () => {
	it("splits a stream into messages, and keeps what is still incomplete", () => {
		const body = '{"jsonrpc":"2.0"}';
		const whole = Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, "ascii");
		const cut = whole.indexOf("\r\n\r\n") + 4 + 5;
		const reader = new MessageReader();

		expect(reader.push(whole.subarray(0, cut))).toEqual([]);
		expect(reader.push(whole.subarray(cut))).toEqual([{ jsonrpc: "2.0" }]);
	});

	it("reads a diagnostic back and knows the language of a file", () => {
		expect(
			parseDiagnostics([
				{
					range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } },
					severity: 2,
					message: "careful",
					code: 42,
					source: "ts",
				},
				{ message: "no range" },
			]),
		).toEqual([
			{
				range: { start: { line: 0, character: 1 }, end: { line: 0, character: 2 } },
				severity: "warning",
				message: "careful",
				code: 42,
				source: "ts",
			},
		]);
		expect(parseDiagnostics("nope")).toEqual([]);
		expect(languageIdOf("a.tsx")).toBe("typescriptreact");
		expect(languageIdOf("a.unknown")).toBe("plaintext");
	});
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

/** One turn that asks for the diagnostics of a file; every later turn answers with text. */
function diagnosticsStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"lsp_diagnostics","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

/** One turn that writes a file the fake server complains about; every later turn answers with text. */
function writeStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\",\\"content\\":\\"boom\\n\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

async function startGateway(reply: (turns: number) => Response, offered?: (tools: string[]) => void): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as {
			messages?: { role: string }[];
			tools?: { name: string }[];
		};
		offered?.((body.tools ?? []).map((tool) => tool.name));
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
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("a run that asks a language server", () => {
	it("offers the tool, and a read-only run may use it", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "a.ts"), "boom\n", "utf-8");
		const offered: string[][] = [];
		const gatewayUrl = await startGateway(
			(turns) => (turns > 1 ? textStream("done") : diagnosticsStream()),
			(tools) => offered.push(tools),
		);

		const result = await runPrompt({
			cwd,
			prompt: "check a.ts",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
			permissionMode: "read-only",
			lsp: { servers: { fake: fakeServer() } },
		});

		expect(result.error).toBeUndefined();
		expect(result.text).toBe("done");
		expect(result.permissionDenials).toEqual([]);
		expect(offered[0]).toContain("lsp_diagnostics");
		expect(await readFile(result.sessionFile, "utf-8")).toContain("fake error on line 1");
	}, 60_000);

	it("offers no tool when no server is configured, or when a host owns the files", async () => {
		const cwd = await workspace();
		const offered: string[][] = [];
		const gatewayUrl = await startGateway(() => textStream("done"), (tools) => offered.push(tools));

		await runPrompt({
			cwd,
			prompt: "check a.ts",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
		});
		await runPrompt({
			cwd,
			prompt: "check a.ts",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
			host: { readText: async () => "boom\n" },
			lsp: { servers: { fake: fakeServer() } },
		});

		expect(offered[0]).not.toContain("lsp_diagnostics");
		expect(offered[1]).not.toContain("lsp_diagnostics");
	}, 60_000);
});

describe("a run that edits a file", () => {
	it("hands the model's own write back with what the language servers say, unless told not to", async () => {
		const cwd = await workspace();
		const gatewayUrl = await startGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const run = (follow: boolean) =>
			runPrompt({
				cwd,
				prompt: "write a.ts",
				gatewayUrl,
				model: "mock-anthropic",
				memory: false,
				skills: false,
				extensions: false,
				codemode: false,
				deferTools: false,
				mcp: false,
				checkpoints: false,
				permissionMode: "full-access",
				lsp: { servers: { fake: fakeServer() }, follow },
			});

		const followed = await run(true);
		expect(followed.error).toBeUndefined();
		expect(followed.text).toBe("done");
		const transcript = await readFile(followed.sessionFile, "utf-8");
		expect(transcript).toContain("The language servers report problems in a.ts:");
		expect(transcript).toContain("fake error on line 1");

		const quiet = await run(false);
		expect(quiet.error).toBeUndefined();
		const quietTranscript = await readFile(quiet.sessionFile, "utf-8");
		expect(quietTranscript).toContain("wrote a.ts");
		expect(quietTranscript).not.toContain("The language servers report problems");
	}, 60_000);
});

describe("anvil lsp", () => {
	it("lists the configured servers and says which ones answer", async () => {
		const cwd = await workspace();
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(
			join(cwd, ".anvil", "config.json"),
			JSON.stringify({
				lsp: { fake: { command: process.execPath, args: [SERVER] }, missing: { command: "anvil-no-such-language-server" } },
			}),
			"utf-8",
		);
		const env = { ...process.env };
		delete env.ANVIL_DEBUG;
		const result = spawnSync(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), "lsp", "--json"],
			{ cwd, encoding: "utf-8", windowsHide: true, env },
		);

		expect(result.status).toBe(1);
		const reports = JSON.parse(result.stdout) as { server: string; ok: boolean; name?: string; error?: string }[];
		expect(reports.map((report) => report.server)).toEqual(["fake", "missing"]);
		expect(reports[0]).toMatchObject({ ok: true, name: "fake-lsp", version: "1.2.3" });
		expect(reports[1]?.ok).toBe(false);
		expect(reports[1]?.error).toContain("could not start anvil-no-such-language-server");
	}, 60_000);
});
