import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type AcpConnection, createAcpAgent } from "@anvil-agent/acp";
import type { RunOptions, RunResult } from "@anvil-agent/server";
import {
	createBashTool,
	createEditTool,
	createReadTool,
	createWorkspace,
	createWriteTool,
	type HostCommand,
	type WorkspaceHost,
} from "@anvil-agent/tools";

describe("workspace host", () => {
	it("reads, writes and edits through the host instead of the disk", async () => {
		const workspace = createWorkspace(await mkdtemp(join(tmpdir(), "anvil-host-")));
		const target = workspace.assertInside("notes.md");
		const reads: string[] = [];
		const writes: { path: string; content: string }[] = [];
		const host: WorkspaceHost = {
			async readText(path) {
				reads.push(path);
				return "alpha\nbeta\n";
			},
			async writeText(path, content) {
				writes.push({ path, content });
			},
		};

		const read = await createReadTool(workspace, host).execute("call-1", { path: "notes.md" });
		expect(read.isError).toBeUndefined();
		expect(read.content[0]).toMatchObject({ text: "1: alpha\n2: beta" });
		expect(reads).toEqual([target]);

		const written = await createWriteTool(workspace, host).execute("call-2", { path: "notes.md", content: "gamma\n" });
		expect(written.isError).toBeUndefined();
		expect(written.details).toMatchObject({ path: "notes.md", bytes: 6, created: true });
		expect(writes).toEqual([{ path: target, content: "gamma\n" }]);
		// The host owns the file, so nothing may appear on this machine's disk.
		await expect(stat(target)).rejects.toThrow();

		const edited = await createEditTool(workspace, host).execute("call-3", {
			path: "notes.md",
			edits: [{ oldText: "alpha", newText: "omega" }],
		});
		expect(edited.isError).toBeUndefined();
		expect(reads).toEqual([target, target]);
		expect(writes.at(-1)).toEqual({ path: target, content: "omega\nbeta\n" });
	});

	it("runs a command through the host and reports a host that cannot", async () => {
		const workspace = createWorkspace(await mkdtemp(join(tmpdir(), "anvil-host-")));
		const runs: HostCommand[] = [];
		const host: WorkspaceHost = {
			async run(request) {
				runs.push(request);
				return { stdout: "hi\n", stderr: "", exitCode: 0, signal: null, timedOut: false };
			},
		};

		const ran = await createBashTool(workspace, host).execute("call-1", { command: "echo hi" });
		expect(ran.isError).toBeUndefined();
		expect(ran.content[0]).toMatchObject({ text: expect.stringContaining("exit code: 0") });
		expect(ran.content[0]).toMatchObject({ text: expect.stringContaining("hi") });
		expect(runs).toEqual([{ command: "echo hi", cwd: workspace.root, timeoutMs: 120_000 }]);

		const failing: WorkspaceHost = {
			async run() {
				return { stdout: "", stderr: "nope", exitCode: 2, signal: null, timedOut: false };
			},
		};
		const failed = await createBashTool(workspace, failing).execute("call-2", { command: "false" });
		expect(failed.isError).toBe(true);
		expect(failed.details).toMatchObject({ exitCode: 2, timedOut: false });

		const broken: WorkspaceHost = {
			async run() {
				throw new Error("the client has no terminal");
			},
		};
		const refused = await createBashTool(workspace, broken).execute("call-3", { command: "echo hi" });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]).toMatchObject({ text: expect.stringContaining("the client has no terminal") });
	});
});

interface Recorded {
	method: string;
	params: Record<string, unknown>;
}

async function harness(answer: (method: string, params: Record<string, unknown>) => unknown) {
	const requests: Recorded[] = [];
	const connection: AcpConnection = {
		notify() {},
		async request<T>(method: string, params?: unknown): Promise<T> {
			const record = (params ?? {}) as Record<string, unknown>;
			requests.push({ method, params: record });
			return (await answer(method, record)) as T;
		},
	};
	let captured: RunOptions | undefined;
	const handlers = createAcpAgent({
		connection,
		run: { model: "mock-anthropic", events: false },
		runner: async (options) => {
			captured = options;
			return { stopReason: "stop", usage: { totalTokens: 0, cost: { total: 0 } } } as unknown as RunResult;
		},
	});
	const cwd = await mkdtemp(join(tmpdir(), "anvil-acp-host-"));
	const session = async (clientCapabilities: Record<string, unknown>): Promise<string> => {
		await handlers.request("initialize", { protocolVersion: 1, clientCapabilities });
		const created = (await handlers.request("session/new", { cwd, mcpServers: [] })) as { sessionId: string };
		await handlers.request("session/prompt", {
			sessionId: created.sessionId,
			prompt: [{ type: "text", text: "go" }],
		});
		return created.sessionId;
	};
	return { requests, session, host: () => captured?.host };
}

describe("acp client host", () => {
	it("leaves the workspace to this process when the client offers nothing", async () => {
		const { host, session } = await harness(() => ({}));
		await session({});
		expect(host()).toBeUndefined();
	});

	it("reads and writes through a client that offers text files", async () => {
		const { host, requests, session } = await harness((method) => {
			if (method === "fs/read_text_file") return { content: "hello\n" };
			return {};
		});
		const sessionId = await session({ fs: { readTextFile: true, writeTextFile: true } });

		const client = host();
		expect(client?.run).toBeUndefined();
		expect(await client?.readText?.("/work/notes.md")).toBe("hello\n");
		await client?.writeText?.("/work/notes.md", "bye\n");
		expect(requests).toEqual([
			{ method: "fs/read_text_file", params: { sessionId, path: "/work/notes.md" } },
			{ method: "fs/write_text_file", params: { sessionId, path: "/work/notes.md", content: "bye\n" } },
		]);
	});

	it("runs a command in the client's terminal and releases it", async () => {
		const { host, requests, session } = await harness((method) => {
			if (method === "terminal/create") return { terminalId: "t1" };
			if (method === "terminal/wait_for_exit") return { exitStatus: { exitCode: 3, signal: null } };
			if (method === "terminal/output") return { output: "boom", truncated: false };
			return {};
		});
		const sessionId = await session({ terminal: true });

		const outcome = await host()?.run?.({ command: "exit 3", cwd: "/work", timeoutMs: 1_000 });
		expect(outcome).toEqual({ stdout: "boom", stderr: "", exitCode: 3, signal: null, timedOut: false });
		expect(requests.map((entry) => entry.method)).toEqual([
			"terminal/create",
			"terminal/wait_for_exit",
			"terminal/output",
			"terminal/release",
		]);
		expect(requests[0].params).toMatchObject({
			sessionId,
			cwd: "/work",
			args: expect.arrayContaining(["exit 3"]),
		});
		expect(requests[2].params).toEqual({ sessionId, terminalId: "t1" });
	});

	it("kills a terminal the client never finishes and one the turn cancels", async () => {
		const { host, requests, session } = await harness((method) => {
			if (method === "terminal/create") return { terminalId: "t1" };
			if (method === "terminal/wait_for_exit") return new Promise(() => {});
			if (method === "terminal/output") return { output: "partial", truncated: false };
			return {};
		});
		await session({ terminal: true });

		const timedOut = await host()?.run?.({ command: "sleep 30", cwd: "/work", timeoutMs: 20 });
		expect(timedOut).toMatchObject({ stdout: "partial", exitCode: null, timedOut: true });
		expect(requests.map((entry) => entry.method)).toContain("terminal/kill");

		const controller = new AbortController();
		const cancelled = host()?.run?.({ command: "sleep 30", cwd: "/work", timeoutMs: 60_000, signal: controller.signal });
		controller.abort();
		expect(await cancelled).toMatchObject({ exitCode: null, timedOut: false });
		expect(requests.filter((entry) => entry.method === "terminal/kill")).toHaveLength(2);
	});
});
