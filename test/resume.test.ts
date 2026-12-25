import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { Message, StopReason } from "@anvil-agent/llm";
import { runPrompt } from "@anvil-agent/server";
import { eventFileFor, listSessions, readEvents, resolveSessionFile, Session } from "@anvil-agent/session";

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

function assistantWithCall(callId: string, toolName: string, timestamp: number, stopReason: StopReason = "toolUse"): Message {
	return {
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name: toolName, arguments: {} }],
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: USAGE,
		stopReason,
		timestamp,
	};
}

function toolResult(callId: string, toolName: string, text: string, timestamp: number): Message {
	return {
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: [{ type: "text", text }],
		isError: false,
		timestamp,
	};
}

function textOf(message: Message): string {
	if (typeof message.content === "string") return message.content;
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

const MODEL = { provider: "p", model: "m" } as const;

describe("session replay", () => {
	it("forks a branch, keeps its entry ids and records where it came from", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-fork-"));
		const source = await Session.create({ dir, cwd: dir, model: MODEL, title: "first" });
		const a = await source.appendMessage(user("a", 1));
		const b = await source.appendMessage(assistant("b", 2));
		await source.appendMessage(user("c", 3));

		const forked = await Session.fork(source, { entryId: b.id, title: "branch" });
		expect(forked.id).not.toBe(source.id);
		expect(forked.meta()).toMatchObject({ title: "branch", forkedFrom: { sessionId: source.id, entryId: b.id } });
		expect(forked.messages().map(textOf)).toEqual(["a", "b"]);

		const ids = forked.branch().map((entry) => entry.id);
		expect(ids).toHaveLength(3);
		expect(ids.slice(-2)).toEqual([a.id, b.id]);

		// A compaction inside the fork still names the copied entries.
		const summary = await forked.compact("the first exchange was dropped", b.id);
		expect(summary.payload.droppedEntryIds).toEqual([a.id]);
		expect(forked.messages().map(textOf)).toEqual(["[Compacted context]\nthe first exchange was dropped", "b"]);

		const reopened = await Session.open(forked.file);
		expect(reopened.meta().forkedFrom).toEqual({ sessionId: source.id, entryId: b.id });
		expect(await listSessions(dir)).toMatchObject([
			{ id: forked.id, forkedFrom: { sessionId: source.id, entryId: b.id } },
			{ id: source.id, title: "first" },
		]);
		expect(await resolveSessionFile(dir, source.id)).toBe(source.file);
		await expect(resolveSessionFile(dir, "missing")).rejects.toThrow(/no session/);
	});

	it("answers a tool call the session never answered instead of replaying it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-dangling-"));
		const session = await Session.create({ dir, cwd: dir, model: MODEL });
		await session.appendMessage(user("go", 1));
		await session.appendMessage(assistantWithCall("call-1", "bash", 2));
		await session.appendMessage(toolResult("call-1", "bash", "ok", 3));
		await session.appendMessage(assistantWithCall("call-2", "write", 4));

		const replayed = session.messages();
		expect(replayed.map((message) => message.role)).toEqual([
			"user",
			"assistant",
			"toolResult",
			"assistant",
			"toolResult",
		]);
		const synthesized = replayed.at(-1);
		expect(synthesized).toMatchObject({
			role: "toolResult",
			toolCallId: "call-2",
			toolName: "write",
			isError: true,
			details: { reason: "missing_result" },
		});
	});

	it("drops an assistant turn that never finished, with its results", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-unfinished-"));
		const session = await Session.create({ dir, cwd: dir, model: MODEL });
		await session.appendMessage(user("go", 1));
		await session.appendMessage(assistantWithCall("call-1", "bash", 2, "aborted"));
		await session.appendMessage(toolResult("call-1", "bash", "partial", 3));
		await session.appendMessage(user("next", 4));

		expect(session.messages().map((message) => message.role)).toEqual(["user", "user"]);
		expect(session.entries).toHaveLength(5);
	});
});

describe("session events", () => {
	it("records every event, survives a torn last line and keeps the sequence on reopen", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-events-"));
		const session = await Session.create({ dir, cwd: dir, model: MODEL, title: "with events", events: true });
		await session.appendMessage(user("a", 1));
		await session.flush();

		const file = session.eventsFile;
		expect(file).toBe(eventFileFor(session.file));
		expect((await readEvents(file ?? "")).map((event) => event.type)).toEqual([
			"session.created",
			"session.entry",
			"session.entry",
		]);

		await appendFile(file ?? "", '{"seq":99,"sessionId":"torn', "utf8");
		expect(await readEvents(file ?? "")).toHaveLength(3);

		const reopened = await Session.open(session.file, { events: true });
		expect(reopened.emit({ type: "run.started", prompt: "again" }).seq).toBe(4);
		await reopened.flush();
		expect((await readEvents(file ?? "")).map((event) => event.seq)).toEqual([1, 2, 3, 4]);
	});
});

// ---------------------------------------------------------------------------------------------
// A run against a scripted upstream: one tool call on the first turn, a final answer after it.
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

function toolStream(callId: string): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		`event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"${callId}","name":"write","input":{}}}\n\n`,
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\",\\"content\\":\\"export const hello = 1;\\\\n\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

function textStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"done"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

interface Recorded {
	body: { messages?: { content?: unknown }[] };
}

function fakeUpstream(recorded: Recorded[]): typeof globalThis.fetch {
	let sequence = 0;
	return async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as Recorded["body"];
		recorded.push({ body });
		const results = (body.messages ?? []).flatMap((message) =>
			Array.isArray(message.content)
				? (message.content as { type?: string }[]).filter((block) => block?.type === "tool_result")
				: [],
		);
		return results.length === 0 ? toolStream(`toolu_up_${++sequence}`) : textStream();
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

describe("resume, fork and usage", () => {
	it("continues a session, forks it, and records events and usage", async () => {
		const recorded: Recorded[] = [];
		const gatewayUrl = await startTestGateway(fakeUpstream(recorded));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-resume-"));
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

		const first = await runPrompt({ ...base, prompt: "create hello.ts" });
		expect(first.resumed).toBe(false);
		expect(first.text).toBe("done");
		expect(existsSync(join(cwd, "hello.ts"))).toBe(true);
		expect(first.usage.totalTokens).toBe(60);
		expect(first.eventsFile).toBe(eventFileFor(first.sessionFile));

		const events = await readEvents(first.eventsFile ?? "");
		const types = events.map((event) => event.type);
		expect(types[0]).toBe("session.created");
		expect(types.at(-1)).toBe("run.finished");
		expect(types.filter((type) => type === "tool.started")).toHaveLength(1);
		expect(types.filter((type) => type === "tool.finished")).toHaveLength(1);
		expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1));

		const stored = await Session.open(first.sessionFile);
		const roles = stored.entries
			.filter((entry) => entry.kind === "message")
			.map((entry) => (entry.payload as Message).role);
		expect(roles).toEqual(["user", "assistant", "toolResult", "assistant"]);

		const second = await runPrompt({ ...base, prompt: "again", resume: first.sessionId });
		expect(second.resumed).toBe(true);
		expect(second.sessionId).toBe(first.sessionId);
		expect(second.usage.totalTokens).toBe(30);
		const replayed = JSON.stringify(recorded.at(-1)?.body.messages);
		expect(replayed).toContain("create hello.ts");
		expect(replayed).toContain("again");

		const forked = await runPrompt({ ...base, prompt: "branch", fork: first.sessionId, title: "branch" });
		expect(forked.sessionId).not.toBe(first.sessionId);
		expect(forked.resumed).toBe(false);
		expect(forked.forkedFrom?.sessionId).toBe(first.sessionId);
		expect(await listSessions(join(cwd, ".anvil", "sessions"))).toHaveLength(2);

		await expect(runPrompt({ ...base, prompt: "x", resume: "missing" })).rejects.toThrow(/no session/);
		await expect(runPrompt({ ...base, prompt: "x", resume: "a", fork: "b" })).rejects.toThrow(/cannot be combined/);
	});
});
