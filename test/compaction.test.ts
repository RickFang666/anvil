import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	estimateTokens,
	MAX_SUMMARY_TOOL_RESULT_CHARS,
	planCompaction,
	renderMessage,
	renderSummaryRequest,
	type TranscriptEntry,
} from "@anvil-agent/compaction";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { Message, StopReason } from "@anvil-agent/llm";
import { runPrompt } from "@anvil-agent/server";
import { readEvents, Session } from "@anvil-agent/session";

const USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

let clock = 0;

function user(text: string): Message {
	return { role: "user", content: text, timestamp: ++clock };
}

function assistant(text: string, thinking?: string): Message {
	return {
		role: "assistant",
		content: [
			...(thinking === undefined ? [] : [{ type: "thinking" as const, thinking }]),
			{ type: "text", text },
		],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: USAGE,
		stopReason: "stop",
		timestamp: ++clock,
	};
}

function call(callId: string, toolName: string, stopReason: StopReason = "toolUse"): Message {
	return {
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: toolName, arguments: { path: "a.ts" } }],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: USAGE,
		stopReason,
		timestamp: ++clock,
	};
}

function result(callId: string, toolName: string, text: string): Message {
	return {
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp: ++clock,
	};
}

function transcriptOf(...messages: Message[]): TranscriptEntry[] {
	return messages.map((message, index) => ({ entryId: `e${index}`, message }));
}

function textOf(message: Message): string {
	if (typeof message.content === "string") return message.content;
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** One turn: the user asks, the model calls a tool, gets the result and answers. */
function turn(question: string, answer: string, callId: string): Message[] {
	return [user(question), call(callId, "bash"), result(callId, "bash", "ok"), assistant(answer)];
}

describe("planning a compaction", () => {
	it("estimates four characters per token", () => {
		expect(estimateTokens("")).toBe(0);
		expect(estimateTokens("abcd")).toBe(1);
		expect(estimateTokens("abcde")).toBe(2);
	});

	it("leaves a transcript that still fits alone", () => {
		const transcript = transcriptOf(...turn("first", "one", "c1"), ...turn("second", "two", "c2"));
		expect(planCompaction(transcript, { contextWindow: 1_000_000 })).toBeUndefined();
		expect(planCompaction(transcript, { contextWindow: 10, reserveTokens: 0, keepRecentTokens: 0 })).toBeDefined();
		expect(planCompaction([], { contextWindow: 0, reserveTokens: 1 })).toBeUndefined();
	});

	it("cuts on a user message and keeps whole turns", () => {
		const transcript = transcriptOf(...turn("first", "one", "c1"), ...turn("second", "two", "c2"));
		const plan = planCompaction(transcript, { contextWindow: 10, reserveTokens: 0, keepRecentTokens: 0 });
		expect(plan).toBeDefined();
		expect(plan?.cut).toBe(4);
		expect(plan?.dropped.map((entry) => entry.entryId)).toEqual(["e0", "e1", "e2", "e3"]);
		expect(plan?.kept[0].message.role).toBe("user");
		expect(plan?.tokensAfter).toBeLessThan(plan?.tokensBefore ?? 0);
		// No tool call is dropped without the result that answers it.
		const droppedCalls = plan?.dropped.flatMap((entry) =>
			entry.message.role === "assistant"
				? entry.message.content.filter((part) => part.type === "toolCall").map((part) => part.id)
				: [],
		);
		const droppedResults = plan?.dropped.flatMap((entry) =>
			entry.message.role === "toolResult" ? [entry.message.toolCallId] : [],
		);
		expect(droppedCalls).toEqual(droppedResults);
	});

	it("keeps the recent tail the options ask for", () => {
		const transcript = transcriptOf(
			...turn("first", "one", "c1"),
			...turn("second", "two", "c2"),
			...turn("third", "three", "c3"),
		);
		const keepRecentTokens = estimateTokens("third") + estimateTokens("three") + 16;
		const plan = planCompaction(transcript, { contextWindow: 10, reserveTokens: 0, keepRecentTokens });
		expect(plan?.cut).toBe(8);
		expect(plan?.kept.map((entry) => entry.message.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
	});

	it("never drops a single turn that is all there is", () => {
		const transcript = transcriptOf(...turn("only", "answer", "c1"));
		expect(planCompaction(transcript, { contextWindow: 1, reserveTokens: 0, keepRecentTokens: 0 })).toBeUndefined();
	});
});

describe("rendering the summary request", () => {
	it("trims long tool results and leaves thinking out", () => {
		const long = "x".repeat(MAX_SUMMARY_TOOL_RESULT_CHARS + 500);
		const transcript = transcriptOf(user("read the log"), call("c1", "bash"), result("c1", "bash", long), assistant("done", "secret reasoning"));
		const request = renderSummaryRequest(transcript);

		expect(request).toContain("Goal:");
		expect(request).toContain("State:");
		expect(request).toContain("Decisions:");
		expect(request).toContain("Next:");
		expect(request).toContain("[tool call bash]");
		expect(request).not.toContain("secret reasoning");
		expect(request).not.toContain(long);
		expect(request).toContain("x".repeat(MAX_SUMMARY_TOOL_RESULT_CHARS));
		expect(request).toContain("[tool result bash]");
	});

	it("renders an error result and a plain string message", () => {
		const failed: Message = {
			role: "toolResult",
			toolCallId: "c1",
			toolName: "write",
			content: [{ type: "text", text: "denied" }],
			isError: true,
			timestamp: ++clock,
		};
		expect(renderMessage(failed)).toBe("[tool result write (error)]\ndenied");
		expect(renderMessage(user("hello"))).toBe("[user]\nhello");
	});
});

// ---------------------------------------------------------------------------------------------
// A run that compacts: the fake upstream answers a tool-less request with the handoff note.
// ---------------------------------------------------------------------------------------------

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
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

function fakeUpstream(): typeof globalThis.fetch {
	return async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[] };
		const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
		return textStream(hasTools ? "done" : "Goal: keep going. State: one turn done. Decisions: none. Next: finish.");
	};
}

async function startTestGateway(fetchFn: typeof globalThis.fetch): Promise<string> {
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

describe("compacting a run", () => {
	it("replaces old turns with a summary once the transcript outgrows the window", async () => {
		const gatewayUrl = await startTestGateway(fakeUpstream());
		const cwd = await mkdtemp(join(tmpdir(), "anvil-compaction-"));
		const base = {
			cwd,
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		} as const;

		const first = await runPrompt({ ...base, prompt: "first question" });
		expect(first.compactions).toBe(0);

		const second = await runPrompt({
			...base,
			prompt: "second question",
			resume: first.sessionId,
			contextWindow: 10,
			compaction: { reserveTokens: 0, keepRecentTokens: 0 },
		});
		expect(second.compactions).toBe(1);
		expect(second.text).toBe("done");

		const stored = await Session.open(second.sessionFile);
		const summary = stored.entries.find((entry) => entry.kind === "summary");
		expect(summary?.payload).toMatchObject({ firstKeptEntryId: expect.any(String) });
		const replayed = stored.messages();
		expect(textOf(replayed[0])).toContain("[Compacted context]");
		expect(textOf(replayed[0])).toContain("Goal: keep going.");
		expect(replayed.map(textOf)).toEqual([
			expect.stringContaining("[Compacted context]"),
			"second question",
			"done",
		]);

		const events = await readEvents(second.eventsFile ?? "");
		const compacted = events.filter((event) => event.type === "session.compacted");
		expect(compacted).toHaveLength(1);
		expect(compacted[0]).toMatchObject({ droppedEntries: 2, tokensBefore: expect.any(Number) });
		// The summarizer's own tokens belong to the run.
		expect(second.usage.totalTokens).toBe(60);
	});

	it("keeps every original entry on disk and can be turned off", async () => {
		const gatewayUrl = await startTestGateway(fakeUpstream());
		const cwd = await mkdtemp(join(tmpdir(), "anvil-compaction-off-"));
		const base = {
			cwd,
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			contextWindow: 10,
		} as const;

		const first = await runPrompt({ ...base, prompt: "first question", compaction: false });
		const second = await runPrompt({ ...base, prompt: "second question", resume: first.sessionId, compaction: false });
		expect(second.compactions).toBe(0);

		const stored = await Session.open(second.sessionFile);
		expect(stored.entries.filter((entry) => entry.kind === "summary")).toHaveLength(0);
		expect(stored.messages().map(textOf)).toEqual(["first question", "done", "second question", "done"]);
	});
});
