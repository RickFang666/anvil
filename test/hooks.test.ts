import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "@anvil-agent/config";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { firstDenial, parseHookConfigs, runHooks, selectHooks, type HookConfig } from "@anvil-agent/hooks";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
	);
});

async function scratch(prefix = "anvil-hooks-"): Promise<string> {
	return mkdtemp(join(tmpdir(), prefix));
}

/** A node script inside `cwd`, and the shell command that runs it. */
async function script(cwd: string, name: string, body: string): Promise<string> {
	const file = join(cwd, name);
	await writeFile(file, body, "utf-8");
	return `node "${file.replaceAll("\\", "/")}"`;
}

/** Reads the payload on stdin and appends one line per call to the file named in `process.argv[2]`. */
const RECORDER = `
const fs = require("node:fs");
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
	const payload = JSON.parse(input);
	fs.appendFileSync(process.argv[2], JSON.stringify({
		event: payload.event,
		tool: payload.tool ?? null,
		args: payload.args ?? null,
		isError: payload.isError ?? null,
		stopReason: payload.stopReason ?? null,
		env: [process.env.ANVIL_HOOK_EVENT, process.env.ANVIL_SESSION_ID, process.env.ANVIL_TOOL, process.env.ANVIL_TOOL_CALL_ID],
	}) + "\\n");
});
`;

async function lines(file: string): Promise<Record<string, unknown>[]> {
	const text = await readFile(file, "utf-8");
	return text
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("a hooks setting", () => {
	it("accepts the hooks it can run and names the one it cannot", () => {
		expect(parseHookConfigs([{ event: "beforeTool", command: "echo hi", tools: ["write"], timeoutSeconds: 5 }])).toEqual([
			{ event: "beforeTool", command: "echo hi", tools: ["write"], timeoutSeconds: 5 },
		]);
		expect(parseHookConfigs([{ event: "runFinished", command: "echo done" }])).toEqual([
			{ event: "runFinished", command: "echo done" },
		]);

		expect(() => parseHookConfigs({})).toThrow(/an array of hook objects/);
		expect(() => parseHookConfigs(["echo hi"])).toThrow(/hook 1 must be an object/);
		expect(() => parseHookConfigs([{ event: "before", command: "x" }])).toThrow(/hook 1: "event" must be beforeTool, afterTool, runFinished/);
		expect(() => parseHookConfigs([{ event: "runFinished" }])).toThrow(/hook 1: "command" must be a command to run/);
		expect(() => parseHookConfigs([{ event: "runFinished", command: "x", nope: 1 }])).toThrow(/hook 1 has an unknown field "nope"/);
		expect(() => parseHookConfigs([{ event: "afterTool", command: "x", tools: "write" }])).toThrow(/hook 1: "tools" must be a list of tool names/);
		expect(() => parseHookConfigs([{ event: "afterTool", command: "x", timeoutSeconds: 0 }])).toThrow(/hook 1: "timeoutSeconds" must be a number above 0/);
	});

	it("takes a gate on a beforeTool hook only", () => {
		expect(parseHookConfigs([{ event: "beforeTool", command: "guard", gate: true }])).toEqual([
			{ event: "beforeTool", command: "guard", gate: true },
		]);
		expect(parseHookConfigs([{ event: "afterTool", command: "note", gate: false }])).toEqual([
			{ event: "afterTool", command: "note", gate: false },
		]);

		expect(() => parseHookConfigs([{ event: "beforeTool", command: "x", gate: "yes" }])).toThrow(/hook 1: "gate" must be true or false/);
		expect(() => parseHookConfigs([{ event: "afterTool", command: "x", gate: true }])).toThrow(/hook 1: "gate" is only for a beforeTool hook/);
		expect(() => parseHookConfigs([{ event: "runFinished", command: "x", gate: true }])).toThrow(/hook 1: "gate" is only for a beforeTool hook/);
	});

	it("is read from a configuration file", () => {
		const config = parseConfig(JSON.stringify({ hooks: [{ event: "runFinished", command: "echo done" }] }), "anvil.json");
		expect(config.hooks).toEqual([{ event: "runFinished", command: "echo done" }]);
		expect(() => parseConfig(JSON.stringify({ hooks: [{ event: "nope", command: "x" }] }), "anvil.json")).toThrow(
			/anvil\.json: "hooks" must be hook 1: "event"/,
		);
	});
});

describe("which hooks run", () => {
	const hooks: HookConfig[] = [
		{ event: "beforeTool", command: "every" },
		{ event: "beforeTool", command: "writes", tools: ["write"] },
		{ event: "afterTool", command: "writes", tools: ["write"] },
		{ event: "runFinished", command: "done", tools: ["write"] },
	];

	it("runs a hook for its own event only", () => {
		expect(selectHooks(hooks, "beforeTool", "write").map((hook) => hook.command)).toEqual(["every", "writes"]);
		expect(selectHooks(hooks, "afterTool", "write").map((hook) => hook.command)).toEqual(["writes"]);
		expect(selectHooks(hooks, "runFinished")).toEqual([]);
	});

	it("runs a hook that names its tools for those tools only", () => {
		expect(selectHooks(hooks, "beforeTool", "read").map((hook) => hook.command)).toEqual(["every"]);
		expect(selectHooks(hooks, "afterTool", "read")).toEqual([]);
	});
});

describe("running a hook", () => {
	it("hands the payload to the command on stdin and in the environment", async () => {
		const cwd = await scratch();
		const record = join(cwd, "record.jsonl");
		const command = `${await script(cwd, "record.cjs", RECORDER)} "${record.replaceAll("\\", "/")}"`;

		const runs = await runHooks({
			hooks: [{ event: "afterTool", command }],
			event: "afterTool",
			sessionId: "session-1",
			cwd,
			tool: "write",
			toolCallId: "call-1",
			args: { path: "a.txt" },
			isError: false,
		});

		expect(runs).toHaveLength(1);
		expect(runs[0]?.ok).toBe(true);
		expect(runs[0]?.failure).toBeUndefined();
		expect(await lines(record)).toEqual([
			{
				event: "afterTool",
				tool: "write",
				args: { path: "a.txt" },
				isError: false,
				stopReason: null,
				env: ["afterTool", "session-1", "write", "call-1"],
			},
		]);
	});

	it("keeps what a hook printed and reports the one that failed", async () => {
		const cwd = await scratch();
		const ok = await script(cwd, "ok.cjs", 'process.stdout.write("hello");');
		const bad = await script(cwd, "bad.cjs", 'process.stderr.write("nope"); process.exit(3);');

		const runs = await runHooks({
			hooks: [
				{ event: "runFinished", command: ok },
				{ event: "runFinished", command: bad },
			],
			event: "runFinished",
			sessionId: "session-1",
			cwd,
			stopReason: "stop",
		});

		expect(runs.map((run) => run.ok)).toEqual([true, false]);
		expect(runs[0]?.output).toBe("hello");
		expect(runs[1]?.output).toBe("nope");
		expect(runs[1]?.failure).toBe("exited with code 3");
	});

	it("kills a hook that runs too long", async () => {
		const cwd = await scratch();
		const hang = await script(cwd, "hang.cjs", "setTimeout(() => {}, 60000);");

		const runs = await runHooks({
			hooks: [{ event: "runFinished", command: hang, timeoutSeconds: 0.5 }],
			event: "runFinished",
			sessionId: "session-1",
			cwd,
		});

		expect(runs[0]?.ok).toBe(false);
		expect(runs[0]?.failure).toBe("timed out after 0.5s");
		expect(runs[0]?.durationMs).toBeLessThan(20_000);
	}, 30_000);

	it("reports a payload it cannot serialize instead of throwing", async () => {
		const cwd = await scratch();
		const circular: Record<string, unknown> = {};
		circular.self = circular;

		const runs = await runHooks({
			hooks: [{ event: "beforeTool", command: "this-command-does-not-exist" }],
			event: "beforeTool",
			sessionId: "session-1",
			cwd,
			tool: "write",
			args: circular,
		});

		expect(runs[0]?.ok).toBe(false);
		expect(runs[0]?.failure).toContain("payload is not JSON");
	});

	it("reports a command that cannot start", async () => {
		const cwd = await scratch();
		const runs = await runHooks({
			hooks: [{ event: "runFinished", command: "anvil-no-such-command-9f2c" }],
			event: "runFinished",
			sessionId: "session-1",
			cwd,
		});

		expect(runs[0]?.ok).toBe(false);
		expect(runs[0]?.failure).toBeTruthy();
	});

	it("runs nothing once the run was aborted", async () => {
		const cwd = await scratch();
		const record = join(cwd, "record.jsonl");
		const command = `${await script(cwd, "record.cjs", RECORDER)} "${record.replaceAll("\\", "/")}"`;
		const controller = new AbortController();
		controller.abort();

		const runs = await runHooks({
			hooks: [{ event: "runFinished", command }],
			event: "runFinished",
			sessionId: "session-1",
			cwd,
			signal: controller.signal,
		});

		expect(runs).toEqual([]);
		await expect(readFile(record, "utf-8")).rejects.toThrow();
	});

	it("names the gate that refused and what it said", async () => {
		const cwd = await scratch();
		const quiet = await script(cwd, "quiet.cjs", "process.exit(4);");
		const loud = await script(cwd, "loud.cjs", 'process.stdout.write("  no secrets in .env  "); process.exit(1);');

		const runs = await runHooks({
			hooks: [
				{ event: "beforeTool", command: quiet },
				{ event: "beforeTool", command: loud, gate: true },
				{ event: "beforeTool", command: quiet, gate: true },
			],
			event: "beforeTool",
			sessionId: "session-1",
			cwd,
			tool: "write",
		});

		expect(runs.map((run) => run.ok)).toEqual([false, false, false]);
		expect(firstDenial(runs.slice(0, 1))).toBeUndefined();
		expect(firstDenial(runs)).toMatchObject({ reason: "no secrets in .env", failure: "exited with code 1" });
		expect(firstDenial(runs)?.hook.command).toBe(loud);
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

/** One turn that asks for a write; every later turn answers with text. */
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

async function startTestGateway(reply: (turns: number) => Response, seen: unknown[] = []): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		seen.push(body);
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

async function runWith(
	hooks: false | HookConfig[],
	reply: (turns: number) => Response = (turns) => (turns > 1 ? textStream("done") : writeStream()),
): Promise<{ cwd: string; result: Awaited<ReturnType<typeof runPrompt>>; events: DomainEvent[]; seen: unknown[] }> {
	const seen: unknown[] = [];
	const gatewayUrl = await startTestGateway(reply, seen);
	const cwd = await scratch("anvil-hooks-run-");
	const events: DomainEvent[] = [];
	const result = await runPrompt({
		cwd,
		prompt: "create hello.ts",
		gatewayUrl,
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
		retry: false,
		hooks,
		onDomainEvent: (event) => events.push(event),
	});
	return { cwd, result, events, seen };
}

describe("a run with hooks", () => {
	it("runs them around every tool call and once the run is over", async () => {
		const scratchDir = await scratch();
		const record = join(scratchDir, "record.jsonl");
		const command = `${await script(scratchDir, "record.cjs", RECORDER)} "${record.replaceAll("\\", "/")}"`;
		const { result } = await runWith([
			{ event: "beforeTool", command },
			{ event: "beforeTool", command, tools: ["read"] },
			{ event: "afterTool", command },
			{ event: "runFinished", command },
		]);

		expect(result.hookFailures).toEqual([]);
		expect(result.stopReason).toBe("stop");
		expect(await lines(record)).toMatchObject([
			{ event: "beforeTool", tool: "write", args: { path: "hello.ts", content: "hi" } },
			{ event: "afterTool", tool: "write", isError: false },
			{ event: "runFinished", stopReason: "stop" },
		]);
	}, 30_000);

	it("reports a hook that failed without stopping the run", async () => {
		const scratchDir = await scratch();
		const bad = await script(scratchDir, "bad.cjs", 'process.stderr.write("nope"); process.exit(3);');
		const { result, events } = await runWith([
			{ event: "afterTool", command: bad },
			{ event: "runFinished", command: bad },
		]);

		expect(result.stopReason).toBe("stop");
		expect(result.hookFailures).toEqual(["afterTool write: exited with code 3", "runFinished: exited with code 3"]);
		expect(events.filter((event) => event.type === "hook.failed")).toMatchObject([
			{ hook: "afterTool", tool: "write", failure: "exited with code 3" },
			{ hook: "runFinished", failure: "exited with code 3" },
		]);
	}, 30_000);

	it("runs the last hook of a run that failed", async () => {
		const scratchDir = await scratch();
		const record = join(scratchDir, "record.jsonl");
		const command = `${await script(scratchDir, "record.cjs", RECORDER)} "${record.replaceAll("\\", "/")}"`;
		const { result } = await runWith([{ event: "runFinished", command }], () => new Response("upstream is down", { status: 500 }));

		expect(result.stopReason).toBe("error");
		expect(await lines(record)).toMatchObject([{ event: "runFinished", stopReason: "error" }]);
	}, 30_000);

	it("runs no hook when the run turns them off", async () => {
		const { result, events } = await runWith(false);

		expect(result.hookFailures).toEqual([]);
		expect(events.some((event) => event.type === "hook.failed")).toBe(false);
	}, 30_000);
});

describe("a run with a gate hook", () => {
	it("refuses the call the gate turns down and tells the model why", async () => {
		const scratchDir = await scratch();
		const deny = await script(scratchDir, "deny.cjs", 'process.stdout.write("no secrets in .env"); process.exit(2);');

		const { cwd, result, events, seen } = await runWith([{ event: "beforeTool", command: deny, gate: true }]);

		expect(result.stopReason).toBe("stop");
		expect(result.hookFailures).toEqual([]);
		await expect(readFile(join(cwd, "hello.ts"), "utf-8")).rejects.toThrow();
		expect(events.filter((event) => event.type === "hook.denied")).toMatchObject([
			{ tool: "write", command: deny, reason: "no secrets in .env" },
		]);
		expect(events.some((event) => event.type === "hook.failed")).toBe(false);
		expect(JSON.stringify(seen.at(-1))).toContain("refused by a hook: no secrets in .env");
	}, 30_000);

	it("lets the call through when the gate is happy", async () => {
		const scratchDir = await scratch();
		const allow = await script(scratchDir, "allow.cjs", 'process.stdout.write("fine");');

		const { cwd, result, events } = await runWith([{ event: "beforeTool", command: allow, gate: true }]);

		expect(result.stopReason).toBe("stop");
		expect(await readFile(join(cwd, "hello.ts"), "utf-8")).toBe("hi");
		expect(events.some((event) => event.type === "hook.denied")).toBe(false);
	}, 30_000);

	it("refuses the call when the gate cannot answer", async () => {
		const scratchDir = await scratch();
		const hang = await script(scratchDir, "hang.cjs", "setTimeout(() => {}, 60000);");

		const { cwd, result, events } = await runWith([
			{ event: "beforeTool", command: hang, gate: true, timeoutSeconds: 0.5 },
		]);

		expect(result.stopReason).toBe("stop");
		expect(result.hookFailures).toEqual([]);
		await expect(readFile(join(cwd, "hello.ts"), "utf-8")).rejects.toThrow();
		expect(events.filter((event) => event.type === "hook.denied")).toMatchObject([
			{ tool: "write", reason: "timed out after 0.5s" },
		]);
	}, 30_000);

	it("gates the tools it names only", async () => {
		const scratchDir = await scratch();
		const deny = await script(scratchDir, "deny.cjs", "process.exit(2);");

		const { cwd, result, events } = await runWith([
			{ event: "beforeTool", command: deny, gate: true, tools: ["bash"] },
		]);

		expect(result.stopReason).toBe("stop");
		expect(await readFile(join(cwd, "hello.ts"), "utf-8")).toBe("hi");
		expect(events.some((event) => event.type === "hook.denied")).toBe(false);
	}, 30_000);

	it("still only observes when the hook is not a gate", async () => {
		const scratchDir = await scratch();
		const deny = await script(scratchDir, "deny.cjs", 'process.stdout.write("no secrets in .env"); process.exit(2);');

		const { cwd, result, events } = await runWith([{ event: "beforeTool", command: deny }]);

		expect(result.stopReason).toBe("stop");
		expect(await readFile(join(cwd, "hello.ts"), "utf-8")).toBe("hi");
		expect(result.hookFailures).toEqual(["beforeTool write: exited with code 2"]);
		expect(events.some((event) => event.type === "hook.denied")).toBe(false);
	}, 30_000);
});
