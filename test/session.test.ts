import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Message } from "@anvil-agent/llm";
import type { DomainEvent } from "@anvil-agent/protocol";
import { Session } from "@anvil-agent/session";

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function user(text: string, timestamp: number): Message {
	return { role: "user", content: text, timestamp };
}

function assistant(text: string, timestamp: number): Message {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: USAGE,
		stopReason: "stop",
		timestamp,
	};
}

function textOf(message: Message): string {
	if (typeof message.content === "string") return message.content;
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("session", () => {
	it("keeps a linear parent chain and every entry after compaction", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-session-"));
		const session = await Session.create({
			dir,
			cwd: dir,
			model: { provider: "p", model: "m" },
			title: "t",
		});
		const first = await session.appendMessage(user("first", 1));
		const second = await session.appendMessage(assistant("second", 2));
		const third = await session.appendMessage(user("third", 3));
		const summary = await session.compact("the first exchange was dropped", second.id);

		expect(summary.payload.firstKeptEntryId).toBe(second.id);
		expect(summary.payload.droppedEntryIds).toEqual([first.id]);
		expect(third.id).not.toBe(summary.id);

		const lines = (await readFile(session.file, "utf8")).trim().split("\n");
		expect(lines).toHaveLength(5);

		const reopened = await Session.open(session.file);
		expect(reopened.entries.map((entry) => entry.id)).toEqual(session.entries.map((entry) => entry.id));
		for (const [index, entry] of reopened.entries.entries()) {
			expect(entry.parentId).toBe(index === 0 ? null : reopened.entries[index - 1].id);
		}
		expect(reopened.meta()).toEqual({ cwd: dir, model: { provider: "p", model: "m" }, title: "t" });

		const messages = reopened.messages();
		expect(messages).toHaveLength(3);
		expect(textOf(messages[0])).toContain("the first exchange was dropped");
		expect(textOf(messages[1])).toBe("second");
		expect(textOf(messages[2])).toBe("third");
	});

	it("rejects a file whose parent chain is broken", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-session-"));
		const file = join(dir, "broken.jsonl");
		await writeFile(
			file,
			`${[
				JSON.stringify({
					id: "a",
					parentId: null,
					kind: "meta",
					payload: { cwd: dir, model: { provider: "p", model: "m" } },
					timestamp: 1,
				}),
				JSON.stringify({ id: "b", parentId: "missing", kind: "message", payload: user("x", 2), timestamp: 2 }),
			].join("\n")}\n`,
			"utf8",
		);
		await expect(Session.open(file)).rejects.toThrow(/unknown parent/);
	});

	it("publishes entry events on one monotonic sequence", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-session-"));
		const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
		const events: DomainEvent[] = [];
		session.subscribe((event) => events.push(event));

		await session.appendMessage(user("a", 1));
		await session.appendMessage(user("b", 2));

		expect(events.map((event) => event.type)).toEqual(["session.entry", "session.entry"]);
		expect(events[1].seq).toBe(events[0].seq + 1);
		expect(events[0].sessionId).toBe(session.id);
	});
});
