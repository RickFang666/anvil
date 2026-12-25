import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage, Message, Usage } from "@anvil-agent/llm";
import { loadExport, renderJson, renderMarkdown, Session } from "@anvil-agent/session";

function usage(totalTokens: number, cost: number): Usage {
	return {
		input: totalTokens,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens,
		cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
	};
}

function user(text: string, timestamp: number): Message {
	return { role: "user", content: text, timestamp };
}

function assistant(content: AssistantMessage["content"], timestamp: number, extra: Partial<AssistantMessage> = {}): Message {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: usage(30, 0.5),
		stopReason: "stop",
		timestamp,
		...extra,
	};
}

function toolResult(name: string, text: string, isError: boolean, timestamp: number): Message {
	return {
		role: "toolResult",
		toolCallId: "call-1",
		toolName: name,
		content: [{ type: "text", text }],
		isError,
		timestamp,
	};
}

async function sessionWith(messages: readonly Message[]): Promise<Session> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-export-"));
	const session = await Session.create({
		dir,
		cwd: dir,
		model: { provider: "p", model: "m" },
		title: "Export me",
		events: true,
	});
	for (const message of messages) await session.appendMessage(message);
	session.emit({ type: "run.started", prompt: "hi" });
	session.emit({ type: "run.finished", stopReason: "stop" });
	await session.flush();
	return session;
}

describe("a Markdown transcript", () => {
	it("reads the session back: the header, every message, and what the run spent", async () => {
		const session = await sessionWith([
			user("create hello.ts", 1),
			assistant(
				[
					{ type: "text", text: "writing it" },
					{ type: "thinking", thinking: "plan it first" },
					{ type: "toolCall", id: "call-1", name: "write", arguments: { path: "hello.ts" } },
				],
				2,
			),
			toolResult("write", "wrote hello.ts", false, 3),
			assistant([{ type: "text", text: "done" }], 4),
		]);

		const markdown = renderMarkdown(await loadExport(session.file));

		expect(markdown).toContain("# Export me");
		expect(markdown).toContain(`- Session: \`${session.id}\``);
		expect(markdown).toContain("- Model: `p/m`");
		expect(markdown).toContain("## User\n\ncreate hello.ts");
		expect(markdown).toContain("## Assistant\n\nwriting it");
		expect(markdown).toContain("> plan it first");
		expect(markdown).toContain("### Tool call: write");
		expect(markdown).toContain('"path": "hello.ts"');
		expect(markdown).toContain("## Tool result: write\n");
		expect(markdown).toContain("wrote hello.ts");
		expect(markdown).toContain("4 message(s) · 60 tokens · $1.0000");
	});

	it("says when a tool failed and when the model did", async () => {
		const session = await sessionWith([
			user("break it", 1),
			assistant([{ type: "text", text: "trying" }], 2, { stopReason: "error", errorMessage: "HTTP 500" }),
			toolResult("bash", "command failed", true, 3),
		]);

		const markdown = renderMarkdown(await loadExport(session.file));

		expect(markdown).toContain("> error: HTTP 500");
		expect(markdown).toContain("## Tool result: bash (error)");
	});

	it("keeps content that carries its own code fence inside one", async () => {
		const session = await sessionWith([user("show me", 1), toolResult("bash", "```\nnot a fence\n```", false, 2)]);

		expect(renderMarkdown(await loadExport(session.file))).toContain("````text\n```\nnot a fence\n```\n````");
	});

	it("shows what compaction replaced instead of the turns it dropped", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-export-compacted-"));
		const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
		await session.appendMessage(user("an ancient message", 1));
		const kept = await session.appendMessage(assistant([{ type: "text", text: "still here" }], 2));
		await session.compact("the first exchange was dropped", kept.id);
		await session.flush();

		const markdown = renderMarkdown(await loadExport(session.file));

		expect(markdown).toContain("[Compacted context]");
		expect(markdown).toContain("still here");
		expect(markdown).not.toContain("an ancient message");
	});

	it("exports the branch that ends at the entry it was given", async () => {
		const session = await sessionWith([user("one", 1), user("two", 2)]);
		const first = session.entries[1];

		const markdown = renderMarkdown(await loadExport(session.file, { entryId: first?.id }));

		expect(markdown).toContain("one");
		expect(markdown).not.toContain("two");
		await expect(loadExport(session.file, { entryId: "nope" })).rejects.toThrow(/is not in/);
	});
});

describe("a JSON dump", () => {
	it("carries the entries of the branch and the events of the session", async () => {
		const session = await sessionWith([user("hi", 1)]);

		const dumped = JSON.parse(renderJson(await loadExport(session.file))) as {
			id: string;
			meta: { cwd: string; model: { provider: string; model: string }; title?: string };
			entries: { kind: string }[];
			events: { type: string }[];
		};

		expect(dumped.id).toBe(session.id);
		expect(dumped.meta).toEqual({ cwd: session.meta().cwd, model: { provider: "p", model: "m" }, title: "Export me" });
		expect(dumped.entries.map((entry) => entry.kind)).toEqual(["meta", "message"]);
		expect(dumped.events.map((event) => event.type)).toEqual(
			expect.arrayContaining(["session.created", "run.started", "run.finished"]),
		);
	});

	it("leaves the events out when the caller does not want them", async () => {
		const session = await sessionWith([user("hi", 1)]);

		expect((await loadExport(session.file, { events: false })).events).toEqual([]);
	});
});
