import { spawnSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, JsonObject, Message, Usage } from "@anvil-agent/llm";
import { loadExport, Session, transcriptUsage } from "@anvil-agent/session";

const root = process.cwd();

function usage(input: number, output: number, total: number, cost: number): Usage {
	return {
		input,
		output,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: total,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

function assistant(content: AssistantMessage["content"], spent: Usage, timestamp: number): Message {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: spent,
		stopReason: "toolUse",
		timestamp,
	};
}

function toolResult(toolCallId: string, details: JsonObject, timestamp: number): Message {
	return {
		role: "toolResult",
		toolCallId,
		toolName: "delegate",
		content: [{ type: "text", text: "report" }],
		details,
		isError: false,
		timestamp,
	};
}

async function sessionWith(messages: readonly Message[]): Promise<Session> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-delegation-usage-"));
	const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
	for (const message of messages) await session.appendMessage(message);
	await session.flush();
	return session;
}

async function transcriptOf(messages: readonly Message[]): Promise<readonly { entryId: string; message: Message }[]> {
	const session = await sessionWith(messages);
	return (await loadExport(session.file, { events: false })).transcript;
}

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

describe("what a transcript spent", () => {
	it("adds up the tokens and the cost its assistant messages reported", async () => {
		const transcript = await transcriptOf([
			{ role: "user", content: "go", timestamp: 1 },
			assistant([{ type: "text", text: "first" }], usage(1000, 500, 1500, 0.25), 2),
			assistant([{ type: "text", text: "second" }], usage(10, 20, 30, 0.05), 3),
		]);

		expect(transcriptUsage(transcript)).toEqual({
			inputTokens: 1010,
			outputTokens: 520,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalTokens: 1530,
			cost: 0.3,
		});
	});

	it("leaves the usage a tool reported out, and finds nothing in a transcript without answers", async () => {
		const withTool = await transcriptOf([
			assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.txt" } }], usage(5, 5, 10, 0.1), 1),
			{
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "read",
				content: [{ type: "text", text: "a" }],
				usage: usage(999, 999, 1998, 9),
				isError: false,
				timestamp: 2,
			},
		]);

		expect(transcriptUsage(withTool)?.totalTokens).toBe(10);
		expect(transcriptUsage(await transcriptOf([{ role: "user", content: "hi", timestamp: 1 }]))).toBeUndefined();
	});
});

describe("the anvil delegations command", () => {
	it("shows what each delegation spent, and leaves a delegation without a session alone", { timeout: 60_000 }, async () => {
		const own = await sessionWith([
			assistant([{ type: "text", text: "working" }], usage(1000, 500, 1800, 0.25), 1),
			assistant([{ type: "text", text: "done" }], usage(10, 20, 30, 0.05), 2),
		]);
		const dir = dirname(own.file);
		const parent = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
		await parent.appendMessage(
			assistant(
				[
					{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "first task" } },
					{ type: "toolCall", id: "call-2", name: "delegate", arguments: { task: "second task" } },
				],
				usage(1, 1, 2, 0),
				1,
			),
		);
		await parent.appendMessage(toolResult("call-1", { name: "first-task", stopReason: "stop", sessionId: own.id }, 2));
		await parent.appendMessage(toolResult("call-2", { name: "second-task", stopReason: "stop" }, 3));
		await parent.flush();

		const table = anvil(dir, parent.id);
		expect(table.status).toBe(0);
		const rows = table.stdout.split(/\r?\n/).filter((line) => line.length > 0);
		expect(rows[0]).toMatch(/^first-task\s+kernel\s+stop\s+1830 tok\s+\$0\.3000\s+first task$/);
		expect(rows[1]).toMatch(/^second-task\s+kernel\s+stop\s+second task$/);
		expect(rows[2]).toBe("2 delegation(s) in " + parent.id + ", 1830 tokens, cost $0.3000");

		const data = anvil(dir, parent.id, "--json");
		expect(data.status).toBe(0);
		const records = JSON.parse(data.stdout) as { toolCallId: string; usage?: { totalTokens: number; cost: number } }[];
		expect(records.map((record) => record.toolCallId)).toEqual(["call-1", "call-2"]);
		expect(records[0]?.usage).toEqual({
			inputTokens: 1010,
			outputTokens: 520,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalTokens: 1830,
			cost: 0.3,
		});
		expect(records[1]?.usage).toBeUndefined();
	});

	it("still lists a delegation whose own session is gone", { timeout: 60_000 }, async () => {
		const session = await sessionWith([
			assistant([{ type: "toolCall", id: "call-1", name: "delegate", arguments: { task: "x" } }], usage(1, 1, 2, 0), 1),
			toolResult("call-1", { name: "gone", stopReason: "stop", sessionId: "no-such-session" }, 2),
		]);

		const table = anvil(dirname(session.file), session.id);

		expect(table.status).toBe(0);
		expect(table.stdout).toContain("gone");
		expect(table.stdout).toContain("1 delegation(s)");
		expect(table.stdout).not.toContain("tokens");
	});
});
