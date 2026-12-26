import { describe, expect, it } from "vitest";
import {
	applyRunEvent,
	conversationFromTranscript,
	describeToolCall,
	emptyConversation,
	patchStats,
	parseRunEvent,
	summarizeToolGroup,
	toolResultPatch,
	toolResultText,
	type Conversation,
	type ConversationRow,
	type RunEvent,
	type SessionTranscript,
	type ToolRow,
} from "@anvil-agent/client-api";

/** Folds frames into a conversation, one after the other, as a client does. */
function fold(events: RunEvent[], from: Conversation = emptyConversation()): Conversation {
	let state = from;
	events.forEach((event, index) => {
		state = applyRunEvent(state, event, index + 1);
	});
	return state;
}

function tool(rows: ConversationRow[], callId: string): ToolRow | undefined {
	return rows.find((row): row is ToolRow => row.kind === "tool" && row.toolCallId === callId);
}

const transcript = (entries: SessionTranscript["entries"]): SessionTranscript => ({
	id: "session-1",
	file: "/tmp/session-1.jsonl",
	cwd: "/tmp",
	model: { provider: "anthropic", model: "claude" },
	leafId: entries.at(-1)?.id ?? null,
	entries,
});

describe("a conversation a run produces", () => {
	it("writes the model's text into one row and closes it when a tool starts", () => {
		const state = fold([
			{ kind: "text", delta: "Hello " },
			{ kind: "text", delta: "world" },
			{ kind: "tool-start", toolCallId: "call-1", toolName: "read", args: { path: "a.ts" } },
			{ kind: "text", delta: "Done." },
		]);

		const rows = state.rows.filter((row) => row.kind === "assistant");
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({ text: "Hello world", streaming: false });
		expect(rows[1]).toMatchObject({ text: "Done.", streaming: true });
		expect(state.openTextId).toBe(rows[1]?.id);
	});

	it("ignores a frame it already holds", () => {
		const once = fold([{ kind: "text", delta: "hi" }]);
		const twice = applyRunEvent(once, { kind: "text", delta: "hi" }, 1);
		expect(twice).toBe(once);
	});

	it("follows a tool call from its start to how it ended", () => {
		const state = fold([
			{ kind: "tool-start", toolCallId: "call-1", toolName: "bash", args: { command: "pnpm test" } },
			{ kind: "tool-end", toolCallId: "call-1", toolName: "bash", result: { content: [] }, isError: true, durationMs: 12 },
		]);
		expect(tool(state.rows, "call-1")).toMatchObject({ status: "error", durationMs: 12 });
	});

	it("keeps the question a run asked until it is answered", () => {
		const state = fold([
			{ kind: "ask", ask: { id: "ask-1", question: "Which one?", choices: ["a", "b"] } },
			{ kind: "domain", type: "ask.answered", event: { type: "ask.answered", question: "Which one?", answer: "b" } },
		]);
		expect(state.rows[0]).toMatchObject({ kind: "ask", settled: true, answer: "b" });
	});

	it("settles an approval, whoever settled it", () => {
		const state = fold([
			{ kind: "approval", approval: { id: "a1", tool: "write", effect: "write" } },
			{ kind: "approval-resolved", resolution: { id: "a1", decision: "allow", scope: "session", auto: true } },
		]);
		expect(state.rows[0]).toMatchObject({ kind: "approval", resolution: { decision: "allow", auto: true } });
	});

	it("shows a message sent mid-run as the queued message it is", () => {
		const state = fold([{ kind: "queue", message: { id: "m1", text: "also do this", mode: "followUp" } }]);
		expect(state.rows[0]).toMatchObject({ kind: "user", text: "also do this", queued: "followUp" });
	});

	it("takes the prompt of a run from its first domain event, and ignores the entries it repeats", () => {
		const started = parseRunEvent(
			"domain",
			JSON.stringify({ type: "run.started", sessionId: "s1", timestamp: 5, seq: 1, prompt: "fix the bug" }),
		);
		const entry = parseRunEvent(
			"domain",
			JSON.stringify({
				type: "session.entry",
				sessionId: "s1",
				timestamp: 6,
				seq: 2,
				entry: { id: "e1", parentId: null, kind: "message", payload: { role: "user" }, timestamp: 6 },
			}),
		);
		const state = fold([started, entry]);
		expect(state.rows).toHaveLength(1);
		expect(state.rows[0]).toMatchObject({ kind: "user", text: "fix the bug", timestamp: 5 });
		expect(state).toMatchObject({ status: "running", sessionId: "s1" });
	});

	it("reports what a run did beside its messages", () => {
		const state = fold([
			{ kind: "domain", type: "todo.updated", event: { type: "todo.updated", items: [{ content: "ship", status: "in_progress" }] } },
			{ kind: "domain", type: "policy.denied", event: { type: "policy.denied", tool: "write", effect: "write", mode: "read-only", reason: "read_only" } },
			{ kind: "domain", type: "provider.retry", event: { type: "provider.retry", attempt: 2, delayMs: 500, reason: "status", status: 429 } },
			{ kind: "domain", type: "session.compacted", event: { type: "session.compacted", droppedEntries: 4, tokensBefore: 900, tokensAfter: 200 } },
		]);
		expect(state.todos).toEqual([{ content: "ship", status: "in_progress" }]);
		expect(state.rows.map((row) => (row.kind === "notice" ? row.title : row.kind))).toEqual([
			"Refused write (write)",
			"Retrying the provider (attempt 2)",
			"Context compacted",
		]);
	});

	it("says so when the server dropped frames", () => {
		const state = fold([{ kind: "gap", gap: { from: 3, to: 9 } }]);
		expect(state.gap).toEqual({ from: 3, to: 9 });
		expect(state.rows[0]).toMatchObject({ kind: "notice", tone: "warn" });
	});

	it("ends the way the run ended", () => {
		const state = fold([
			{ kind: "text", delta: "working" },
			{ kind: "result", result: { stopReason: "stop" } },
			{ kind: "end", status: "done", sessionId: "s1" },
		]);
		expect(state).toMatchObject({ status: "done", sessionId: "s1", result: { stopReason: "stop" } });
		expect(state.rows[0]).toMatchObject({ streaming: false });
	});
});

describe("a conversation a session file holds", () => {
	const entries: SessionTranscript["entries"] = [
		{ id: "m0", parentId: null, kind: "meta", payload: { cwd: "/tmp", model: { provider: "anthropic", model: "claude" } }, timestamp: 1 },
		{ id: "m1", parentId: "m0", kind: "message", payload: { role: "user", content: "read a.ts", timestamp: 2 }, timestamp: 2 },
		{
			id: "m2",
			parentId: "m1",
			kind: "message",
			payload: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "the user wants the file" },
					{ type: "text", text: "Reading it." },
					{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.ts" } },
				],
				timestamp: 3,
			},
			timestamp: 3,
		},
		{
			id: "m3",
			parentId: "m2",
			kind: "message",
			payload: {
				role: "toolResult",
				toolCallId: "call-1",
				toolName: "read",
				content: [{ type: "text", text: "1: export const a = 1;" }],
				details: { path: "a.ts", returnedLines: 1 },
				isError: false,
				timestamp: 4,
			},
			timestamp: 4,
		},
		{
			id: "m4",
			parentId: "m3",
			kind: "message",
			payload: {
				role: "assistant",
				content: [{ type: "toolCall", id: "call-2", name: "bash", arguments: { command: "pnpm test" } }],
				timestamp: 5,
			},
			timestamp: 5,
		},
		{ id: "m5", parentId: "m4", kind: "summary", payload: { summary: "the earlier turns", firstKeptEntryId: "m1", droppedEntryIds: [] }, timestamp: 6 },
	];

	it("rebuilds the messages, the tool calls and how they ended", () => {
		const state = conversationFromTranscript(transcript(entries));
		expect(state.sessionId).toBe("session-1");
		expect(state.rows.map((row) => row.kind)).toEqual(["user", "assistant", "tool", "tool", "notice"]);
		expect(state.rows[1]).toMatchObject({ kind: "assistant", text: "Reading it.", thinking: "the user wants the file" });
		expect(tool(state.rows, "call-1")).toMatchObject({ status: "done", toolName: "read" });
		// A call nothing answered never finished.
		expect(tool(state.rows, "call-2")).toMatchObject({ status: "abandoned" });
		expect(state.rows[4]).toMatchObject({ kind: "notice", title: "Context compacted", text: "the earlier turns" });
	});

	it("leaves out the entries a live run is still writing", () => {
		const state = conversationFromTranscript(transcript(entries), { before: 3 });
		expect(state.rows.map((row) => row.kind)).toEqual(["user"]);
	});
});

describe("what a tool call is called", () => {
	it("names the tools a run uses most", () => {
		expect(describeToolCall("read", { path: "src/a.ts", offset: 10, limit: 5 })).toEqual({
			label: "Read",
			detail: "src/a.ts lines 10-14",
		});
		expect(describeToolCall("edit", { path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] })).toEqual({
			label: "Edit",
			detail: "src/a.ts · 1 change",
		});
		expect(describeToolCall("bash", { command: "pnpm test\n" }, { details: { exitCode: 1 } })).toEqual({
			label: "Shell",
			detail: "pnpm test · exit 1",
		});
		expect(describeToolCall("grep", { pattern: "TODO", path: ".", glob: "**/*.ts" }, { details: { matches: [1, 2] } })).toEqual({
			label: "Search",
			detail: "/TODO/ (**/*.ts) · 2 matches",
		});
		expect(describeToolCall("delegate", { task: "review the diff", agent: "claude" })).toEqual({
			label: "Delegate",
			detail: "claude · review the diff",
		});
		expect(describeToolCall("mcp__linear__list", { limit: 3 })).toEqual({
			label: "mcp__linear__list",
			detail: '{"limit":3}',
		});
	});

	it("reads the text and the diff of a result", () => {
		const result = {
			content: [{ type: "text", text: "Edited a.ts" }, { type: "image", data: "", mimeType: "image/png" }],
			details: { patch: "--- a/a.ts\n+++ b/a.ts\n" },
		};
		expect(toolResultText(result)).toBe("Edited a.ts[image]");
		expect(toolResultPatch(result)).toBe("--- a/a.ts\n+++ b/a.ts\n");
		expect(toolResultPatch({ content: [] })).toBeUndefined();
	});
});

describe("edit summaries and tool groups", () => {
	const patch = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n+more\n";

	it("counts added and removed lines without the file headers", () => {
		expect(patchStats(patch)).toEqual({ added: 2, removed: 1 });
		expect(patchStats("")).toEqual({ added: 0, removed: 0 });
	});

	it("labels a finished edit with its line counts and keeps an unfinished one plain", () => {
		const result = { content: [{ type: "text", text: "Edited" }], details: { path: "src/a.ts", patch } };
		expect(describeToolCall("edit", { path: "src/a.ts", edits: [{}] }, result)).toEqual({
			label: "Edited",
			detail: "src/a.ts",
			stats: { added: 2, removed: 1 },
		});
		expect(describeToolCall("edit", { path: "src/a.ts", edits: [{}] })).toEqual({
			label: "Edit",
			detail: "src/a.ts · 1 change",
		});
		expect(describeToolCall("write", { path: "src/b.ts" }, { content: [], details: { path: "src/b.ts", created: true } })).toMatchObject({
			label: "Created",
			detail: "src/b.ts",
		});
	});

	it("summarizes a group of calls by the files it edited and the commands it ran", () => {
		const edited = { content: [], details: { path: "src/a.ts", patch } };
		const rows: ToolRow[] = [
			{ kind: "tool", id: "t1", toolCallId: "c1", toolName: "edit", args: { path: "src/a.ts" }, result: edited, status: "done", durationMs: 100 },
			{ kind: "tool", id: "t2", toolCallId: "c2", toolName: "edit", args: { path: "src/a.ts" }, result: edited, status: "done", durationMs: 50 },
			{ kind: "tool", id: "t3", toolCallId: "c3", toolName: "bash", args: { command: "pnpm test" }, status: "done", durationMs: 200 },
		];
		expect(summarizeToolGroup(rows, { collapsed: true })).toEqual({
			label: "Edited src/a.ts",
			detail: "",
			stats: { added: 4, removed: 2 },
			commands: 1,
			durationMs: 350,
		});
		expect(summarizeToolGroup(rows, { collapsed: false }).label).toBe("Edited 1 file");
		const steps = summarizeToolGroup([rows[2]!], { collapsed: true });
		expect(steps).toEqual({ label: "1 step", detail: "Shell pnpm test", durationMs: 200 });
	});
});
