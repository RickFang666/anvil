import { createServer, type Server } from "node:http";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHECKPOINTED_TOOLS, checkpointDir, createCheckpointStore, withCheckpoints } from "@anvil-agent/checkpoints";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { applyPolicy, createPolicy } from "@anvil-agent/policy";
import { runPrompt } from "@anvil-agent/server";
import { createReadTool, createWorkspace, createWriteTool } from "@anvil-agent/tools";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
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

async function scratch(): Promise<{ cwd: string; store: ReturnType<typeof createCheckpointStore> }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-checkpoint-"));
	const workspace = createWorkspace(cwd);
	return { cwd, store: createCheckpointStore(checkpointDir(cwd, "session-1"), workspace) };
}

describe("workspace checkpoints", () => {
	it("restores the content a write overwrote", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);
		await writeFile(join(cwd, "a.txt"), "old", "utf-8");

		const tool = withCheckpoints(createWriteTool(workspace), store, workspace);
		await tool.execute("call-1", { path: "a.txt", content: "new" });
		expect(await readFile(join(cwd, "a.txt"), "utf-8")).toBe("new");

		const listed = await store.list();
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({ id: "1", tool: "write", path: "a.txt", existed: true });

		const undone = await store.undo();
		expect(undone?.id).toBe("1");
		expect(await readFile(join(cwd, "a.txt"), "utf-8")).toBe("old");
		expect(await store.list()).toEqual([]);
		expect(await store.undo()).toBeUndefined();
	});

	it("removes a file the run created", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);

		const tool = withCheckpoints(createWriteTool(workspace), store, workspace);
		await tool.execute("call-1", { path: "nested/b.txt", content: "new" });
		expect((await store.list())[0]).toMatchObject({ path: "nested/b.txt", existed: false });

		const undone = await store.undo();
		expect(undone?.existed).toBe(false);
		await expect(access(join(cwd, "nested", "b.txt"))).rejects.toThrow();
	});

	it("undoes one named checkpoint and keeps the rest", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);
		const tool = withCheckpoints(createWriteTool(workspace), store, workspace);

		await tool.execute("call-1", { path: "a.txt", content: "one" });
		await tool.execute("call-2", { path: "b.txt", content: "two" });
		expect((await store.list()).map((entry) => entry.id)).toEqual(["1", "2"]);

		expect((await store.undo("1"))?.path).toBe("a.txt");
		expect((await store.list()).map((entry) => entry.id)).toEqual(["2"]);
		await expect(access(join(cwd, "a.txt"))).rejects.toThrow();
		expect(await readFile(join(cwd, "b.txt"), "utf-8")).toBe("two");
	});

	it("never hands the same id to two calls that run at once", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);
		const tool = withCheckpoints(createWriteTool(workspace), store, workspace);

		await Promise.all(
			[1, 2, 3, 4, 5].map((index) => tool.execute(`call-${index}`, { path: `f${index}.txt`, content: "x" })),
		);

		const listed = await store.list();
		expect(listed).toHaveLength(5);
		expect(new Set(listed.map((entry) => entry.id)).size).toBe(5);
	});

	it("leaves no checkpoint when the policy refuses the call", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);

		const gated = applyPolicy(
			withCheckpoints(createWriteTool(workspace), store, workspace),
			createPolicy({ mode: "read-only" }),
		);
		const result = await gated.execute("call-1", { path: "c.txt", content: "x" });

		expect(result.isError).toBe(true);
		expect(await store.list()).toEqual([]);
		await expect(access(join(cwd, "c.txt"))).rejects.toThrow();
	});

	it("leaves a tool that does not change files alone", async () => {
		const { cwd, store } = await scratch();
		const workspace = createWorkspace(cwd);
		const read = createReadTool(workspace);

		expect(CHECKPOINTED_TOOLS.has("read")).toBe(false);
		expect(withCheckpoints(read, store, workspace)).toBe(read);
	});

	it("refuses to undo a path outside the workspace", async () => {
		const { store } = await scratch();
		await mkdir(store.dir, { recursive: true });
		await writeFile(
			join(store.dir, "index.jsonl"),
			`${JSON.stringify({ id: "1", tool: "write", path: "../escape.txt", createdAt: 1, existed: true })}\n`,
			"utf-8",
		);

		await expect(store.undo()).rejects.toThrow(/escapes the workspace/);
	});

	it("records what a run wrote and reverts it", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-checkpoint-run-"));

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
		});

		expect(result.checkpoints).toBe(1);
		expect(await readFile(join(cwd, "hello.ts"), "utf-8")).toBe("hi");

		const store = createCheckpointStore(checkpointDir(cwd, result.sessionId), createWorkspace(cwd));
		expect((await store.list())[0]).toMatchObject({ tool: "write", path: "hello.ts", existed: false });
		await store.undo();
		await expect(access(join(cwd, "hello.ts"))).rejects.toThrow();
	});

	it("records nothing when the run turns checkpoints off", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-checkpoint-off-"));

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
			checkpoints: false,
		});

		expect(result.checkpoints).toBe(0);
		const store = createCheckpointStore(checkpointDir(cwd, result.sessionId), createWorkspace(cwd));
		expect(await store.list()).toEqual([]);
	});
});
