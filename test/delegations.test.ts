import { spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, JsonObject, Message, Usage } from "@anvil-agent/llm";
import { listDelegations, loadExport, Session } from "@anvil-agent/session";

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
	const dir = await mkdtemp(join(tmpdir(), "anvil-delegations-"));
	const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
	for (const message of messages) await session.appendMessage(message);
	await session.flush();
	return session;
}

async function transcriptOf(messages: readonly Message[]): Promise<readonly { entryId: string; message: Message }[]> {
	const session = await sessionWith(messages);
	return (await loadExport(session.file, { events: false })).transcript;
}

describe("the delegations of a session", () => {
	it("pairs every delegate call with what it reported, and leaves other tools alone", async () => {
		const transcript = await transcriptOf([
			{ role: "user", content: "hand out the work", timestamp: 1 },
			assistant(
				[
					{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "first task", agent: "codex" } },
					{ type: "toolCall", id: "call-2", name: "delegate", arguments: { task: "second task" } },
					{ type: "toolCall", id: "call-3", name: "read", arguments: { path: "a.txt" } },
					{ type: "toolCall", id: "call-4", name: "delegate", arguments: { task: "never answered" } },
				],
				2,
			),
			toolResult(
				"call-1",
				"delegate",
				{
					name: "first-task",
					path: "/repo/.anvil/worktrees/first-task",
					branch: "anvil/first-task",
					sessionId: "s1",
					stopReason: "stop",
					agent: "codex",
				},
				false,
				3,
				1200,
			),
			toolResult("call-2", "delegate", { name: "second-task", stopReason: "error" }, true, 4),
			toolResult("call-3", "read", undefined, false, 5),
		]);

		expect(listDelegations(transcript)).toEqual([
			{
				toolCallId: "call-1",
				task: "first task",
				name: "first-task",
				path: "/repo/.anvil/worktrees/first-task",
				branch: "anvil/first-task",
				agent: "codex",
				stopReason: "stop",
				sessionId: "s1",
				failed: false,
				durationMs: 1200,
			},
			{
				toolCallId: "call-2",
				task: "second task",
				name: "second-task",
				stopReason: "error",
				failed: true,
			},
		]);
	});

	it("reports a delegation that was refused before it had a worktree", async () => {
		const transcript = await transcriptOf([
			assistant([{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "x", agent: "nope" } }], 1),
			toolResult("call-1", "delegate", { agent: "nope" }, true, 2),
		]);

		expect(listDelegations(transcript)).toEqual([
			{ toolCallId: "call-1", task: "x", agent: "nope", failed: true },
		]);
	});

	it("finds nothing in a session that never delegated", async () => {
		const transcript = await transcriptOf([
			{ role: "user", content: "just read a file", timestamp: 1 },
			assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.txt" } }], 2),
			toolResult("call-1", "read", undefined, false, 3),
		]);

		expect(listDelegations(transcript)).toEqual([]);
	});
});

/** The command as a user runs it: its own process, reading a session directory. */
function anvil(dir: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(
		process.execPath,
		[
			join(root, "node_modules", "tsx", "dist", "cli.mjs"),
			join(root, "apps", "cli", "bin", "anvil.ts"),
			"delegations",
			...args,
			"--session-dir",
			dir,
		],
		{ encoding: "utf-8", windowsHide: true },
	);
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("the anvil delegations command", () => {
	it("prints the newest session's delegations as a table, and as data", { timeout: 60_000 }, async () => {
		const session = await sessionWith([
			assistant([{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "first task" } }], 1),
			toolResult("call-1", "delegate", { name: "first-task", stopReason: "stop" }, false, 2, 1500),
		]);
		const dir = dirname(session.file);

		const table = anvil(dir);
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("first-task");
		expect(table.stdout).toContain("kernel");
		expect(table.stdout).toContain("1.5s");
		expect(table.stdout).toContain("1 delegation(s)");

		const data = anvil(dir, "--json");
		expect(data.status).toBe(0);
		expect(JSON.parse(data.stdout)).toEqual([
			{ toolCallId: "call-1", task: "first task", name: "first-task", stopReason: "stop", failed: false, durationMs: 1500 },
		]);
	});

	it("says so when the directory holds no session", { timeout: 60_000 }, async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-delegations-empty-"));

		const result = anvil(dir);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(`[anvil] no sessions in ${dir}`);
	});
});
