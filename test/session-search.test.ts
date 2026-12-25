import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, Message, Usage } from "@anvil-agent/llm";
import { searchSession, searchSessions, Session } from "@anvil-agent/session";

function usage(): Usage {
	return {
		input: 10,
		output: 20,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 30,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function user(text: string, timestamp = 1): Message {
	return { role: "user", content: text, timestamp };
}

function assistant(content: AssistantMessage["content"], timestamp = 2): Message {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: usage(),
		stopReason: "stop",
		timestamp,
	};
}

function toolResult(name: string, text: string, timestamp = 3): Message {
	return {
		role: "toolResult",
		toolCallId: "call-1",
		toolName: name,
		content: [{ type: "text", text }],
		isError: false,
		timestamp,
	};
}

async function scratch(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-search-"));
}

async function sessionIn(dir: string, messages: readonly Message[], title?: string): Promise<Session> {
	const session = await Session.create({
		dir,
		cwd: dir,
		model: { provider: "p", model: "m" },
		...(title === undefined ? {} : { title }),
	});
	for (const message of messages) await session.appendMessage(message);
	return session;
}

describe("session search", () => {
	it("finds a phrase in a user message and names the entry it is in", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [user("please refactor the parser"), assistant([{ type: "text", text: "on it" }])]);

		const matches = await searchSession(session.file, "refactor");
		expect(matches).toHaveLength(1);
		expect(matches[0]).toMatchObject({
			sessionId: session.id,
			file: session.file,
			role: "user",
			snippet: "please refactor the parser",
		});
		expect(matches[0]?.entryId).toBe(session.entries[1]?.id);
	});

	it("looks through assistant text, thinking and tool arguments", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [
			assistant([
				{ type: "text", text: "writing the file" },
				{ type: "thinking", thinking: "the parser needs a tokenizer" },
				{ type: "toolCall", id: "call-1", name: "write", arguments: { path: "tokenizer.ts" } },
			]),
		]);

		for (const query of ["writing the file", "needs a tokenizer", "tokenizer.ts"]) {
			const matches = await searchSession(session.file, query);
			expect(matches).toHaveLength(1);
			expect(matches[0]?.role).toBe("assistant");
		}
	});

	it("names the tool a result came from", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [toolResult("read", "export function parse() {}")]);

		expect((await searchSession(session.file, "function parse"))[0]).toMatchObject({
			role: "tool result: read",
			snippet: "export function parse() {}",
		});
	});

	it("finds a compaction summary and a session title", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [user("one"), assistant([{ type: "text", text: "two" }])], "Parser cleanup");
		const kept = session.entries.find((entry) => entry.kind === "message");
		if (kept === undefined) throw new Error("the session has no message entry");
		await session.compact("the user asked to clean up the parser", kept.id);

		expect((await searchSession(session.file, "clean up the parser"))[0]?.role).toBe("summary");
		expect((await searchSession(session.file, "Parser cleanup"))[0]?.role).toBe("title");
	});

	it("ignores case, and finds nothing without a match or a query", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [user("please refactor the parser")]);

		expect((await searchSession(session.file, "REFACTOR"))[0]?.role).toBe("user");
		expect(await searchSession(session.file, "nothing like this")).toEqual([]);
		expect(await searchSession(session.file, "")).toEqual([]);
		expect(await searchSession(session.file, "   ")).toEqual([]);
		expect(await searchSessions(join(dir, "missing"), "refactor")).toEqual([]);
	});

	it("searches a directory newest session first and stops at the limit", async () => {
		const dir = await scratch();
		const older = await sessionIn(dir, [user("shared phrase", 1)]);
		// Written in the same millisecond, the two files tie and the order falls back to the file system's.
		await new Promise((resolve) => setTimeout(resolve, 5));
		const newer = await sessionIn(dir, [user("shared phrase", 2)]);

		const matches = await searchSessions(dir, "shared phrase");
		expect(matches.map((match) => match.sessionId)).toEqual([newer.id, older.id]);
		expect(await searchSessions(dir, "shared phrase", { limit: 1 })).toHaveLength(1);
		expect(await searchSessions(dir, "shared phrase", { limit: 0 })).toEqual([]);
	});

	it("skips a session file that does not parse", async () => {
		const dir = await scratch();
		await sessionIn(dir, [user("shared phrase")]);
		await writeFile(join(dir, "broken.jsonl"), "{not json\n", "utf-8");

		expect(await searchSessions(dir, "shared phrase")).toHaveLength(1);
	});

	it("cuts a long line down to a snippet around the match", async () => {
		const dir = await scratch();
		const session = await sessionIn(dir, [user(`${"x".repeat(200)} needle ${"y".repeat(200)}`)]);

		const [match] = await searchSession(session.file, "needle");
		expect(match?.snippet.startsWith("…")).toBe(true);
		expect(match?.snippet.endsWith("…")).toBe(true);
		expect(match?.snippet).toContain("needle");
		expect(match?.snippet.length).toBeLessThan(200);
	});
});
