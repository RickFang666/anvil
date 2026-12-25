import { spawn } from "node:child_process";
import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, JsonObject, Message, Usage } from "@anvil-agent/llm";
import { delegationCalls, pendingDelegations, Session, watchDelegations, type DelegationRecord, type PendingDelegation } from "@anvil-agent/session";

const root = process.cwd();

function usage(): Usage {
	return {
		input: 10,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 10,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function assistant(content: AssistantMessage["content"], timestamp: number): Message {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: usage(),
		stopReason: "toolUse",
		timestamp,
	};
}

function toolResult(
	toolCallId: string,
	toolName: string,
	details: JsonObject | undefined,
	isError: boolean,
	timestamp: number,
	durationMs?: number,
): Message {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: "report" }],
		...(details === undefined ? {} : { details }),
		isError,
		timestamp,
		...(durationMs === undefined ? {} : { durationMs }),
	};
}

async function sessionWith(messages: readonly Message[]): Promise<Session> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-watch-"));
	const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
	for (const message of messages) await session.appendMessage(message);
	await session.flush();
	return session;
}

const CALL: AssistantMessage["content"] = [
	{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "first task", agent: "codex" } },
	{ type: "toolCall", id: "call-2", name: "delegate", arguments: { task: "second task" } },
];

describe("the delegations a session is still waiting on", () => {
	it("lists every call, and only the unanswered ones as pending", async () => {
		const session = await sessionWith([
			assistant(CALL, 1),
			toolResult("call-1", "delegate", { name: "first-task", stopReason: "stop" }, false, 2, 1500),
		]);
		const transcript = session.transcript();

		expect(delegationCalls(transcript)).toEqual([
			{ toolCallId: "call-1", task: "first task", agent: "codex" },
			{ toolCallId: "call-2", task: "second task" },
		]);
		expect(pendingDelegations(transcript)).toEqual([{ toolCallId: "call-2", task: "second task" }]);
	});
});

/** Starts a watcher and hands back what it reported, so a test can wait for an event. */
function watcher(file: string): {
	started: PendingDelegation[];
	ended: DelegationRecord[];
	until: (condition: () => boolean) => Promise<void>;
	stop: () => Promise<void>;
} {
	const started: PendingDelegation[] = [];
	const ended: DelegationRecord[] = [];
	const controller = new AbortController();
	const done = watchDelegations(file, {
		intervalMs: 10,
		signal: controller.signal,
		onStart: (call) => started.push(call),
		onEnd: (record) => ended.push(record),
	});
	const until = async (condition: () => boolean): Promise<void> => {
		for (let round = 0; round < 500 && !condition(); round++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		if (!condition()) throw new Error("the watcher never reported what the test waited for");
	};
	return {
		started,
		ended,
		until,
		stop: async () => {
			controller.abort();
			await done;
		},
	};
}

describe("watching a run's delegations", () => {
	it("reports each delegation once, when it starts and when it ends", async () => {
		const session = await sessionWith([assistant(CALL, 1)]);
		const watch = watcher(session.file);
		await watch.until(() => watch.started.length === 2);
		expect(watch.started).toEqual([
			{ toolCallId: "call-1", task: "first task", agent: "codex" },
			{ toolCallId: "call-2", task: "second task" },
		]);
		expect(watch.ended).toEqual([]);

		await session.appendMessage(
			toolResult("call-1", "delegate", { name: "first-task", stopReason: "stop", agent: "codex" }, false, 2, 1500),
		);
		await session.flush();
		await watch.until(() => watch.ended.length === 1);
		expect(watch.ended[0]).toMatchObject({ toolCallId: "call-1", name: "first-task", agent: "codex", failed: false });

		await session.appendMessage(toolResult("call-2", "delegate", { name: "second-task" }, true, 3));
		await session.flush();
		await watch.until(() => watch.ended.length === 2);
		expect(watch.ended[1]).toMatchObject({ toolCallId: "call-2", failed: true });

		await watch.stop();
		expect(watch.started).toHaveLength(2);
		expect(watch.ended).toHaveLength(2);
	}, 30_000);

	it("reads a file whose last line is still being written", async () => {
		const session = await sessionWith([assistant(CALL, 1)]);
		const watch = watcher(session.file);
		await watch.until(() => watch.started.length === 2);

		const line = `${JSON.stringify({
			id: "result-1",
			parentId: session.leafId,
			kind: "message",
			payload: toolResult("call-1", "delegate", { name: "first-task" }, false, 2),
			timestamp: 2,
		})}\n`;
		await appendFile(session.file, line.slice(0, 24), "utf8");
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(watch.ended).toEqual([]);

		await appendFile(session.file, line.slice(24), "utf8");
		await watch.until(() => watch.ended.length === 1);
		expect(watch.ended[0]).toMatchObject({ toolCallId: "call-1", name: "first-task" });

		await watch.stop();
	}, 30_000);

	it("says nothing about a file that is not a session yet, or is not there at all", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-watch-late-"));
		const file = join(dir, "later.jsonl");
		await writeFile(file, "", "utf8");
		const empty = watcher(file);
		const missing = watcher(join(dir, "missing.jsonl"));
		await new Promise((resolve) => setTimeout(resolve, 60));

		expect(empty.started).toEqual([]);
		expect(empty.ended).toEqual([]);
		expect(missing.started).toEqual([]);
		await empty.stop();
		await missing.stop();
	}, 30_000);
});

/** The command as a user runs it: its own process, following a session directory. */
function anvil(dir: string, ...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				join(root, "node_modules", "tsx", "dist", "cli.mjs"),
				join(root, "apps", "cli", "bin", "anvil.ts"),
				"watch",
				...args,
				"--session-dir",
				dir,
			],
			{ windowsHide: true },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("the anvil watch command", () => {
	it("prints what a session already did, then stops when the timeout asks", async () => {
		const session = await sessionWith([
			assistant(CALL, 1),
			toolResult("call-1", "delegate", { name: "first-task", stopReason: "stop" }, false, 2, 1500),
		]);
		const dir = dirname(session.file);

		const table = await anvil(dir, "--interval", "50", "--timeout", "1");
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("started   codex");
		expect(table.stdout).toContain("finished  first-task");
		expect(table.stdout).toContain("1.5s");

		const data = await anvil(dir, "--interval", "50", "--timeout", "1", "--json");
		expect(data.status).toBe(0);
		expect(
			data.stdout
				.split(/\r?\n/)
				.filter((line) => line.length > 0)
				.map((line) => JSON.parse(line)),
		).toEqual([
			{ event: "started", toolCallId: "call-1", task: "first task", agent: "codex" },
			{ event: "started", toolCallId: "call-2", task: "second task" },
			{
				event: "finished",
				toolCallId: "call-1",
				task: "first task",
				name: "first-task",
				stopReason: "stop",
				failed: false,
				durationMs: 1500,
			},
		]);
	}, 60_000);

	it("refuses a bad interval with one line", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-watch-empty-"));
		const { status, stderr } = await anvil(dir, "--interval", "soon");
		expect(status).toBe(1);
		expect(stderr.split(/\r?\n/).filter((line) => line.length > 0)).toEqual(["[anvil] invalid --interval soon"]);
	}, 60_000);
});
