import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildHandoffPrompt,
	HANDOFF_MAX_CHARS,
	HANDOFF_MAX_MESSAGES,
	transcriptToHandoff,
} from "@anvil-agent/acp-client";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { AssistantMessage } from "@anvil-agent/llm";
import { listSessions, loadExport, resolveSessionFile, Session } from "@anvil-agent/session";
import { startUi, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

const uis: UiServer[] = [];
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))));
});

const HEADER_START = "--- Previous conversation ---\n";
const HEADER_END = "\n--- End of previous conversation ---";

/** The history block a handoff prompt carries, between its two markers. */
function historyBlock(prompt: string): string {
	const start = prompt.indexOf(HEADER_START);
	const end = prompt.indexOf(HEADER_END);
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	return prompt.slice(start + HEADER_START.length, end);
}

describe("buildHandoffPrompt", () => {
	it("returns the prompt unchanged when there is no history to carry", () => {
		expect(buildHandoffPrompt([], "do the thing")).toBe("do the thing");
		expect(buildHandoffPrompt([{ role: "user", text: "   " }, { role: "assistant", text: "" }], "do the thing")).toBe(
			"do the thing",
		);
		expect(buildHandoffPrompt([{ role: "user", text: "hi" }], "do the thing", { maxChars: 0 })).toBe("do the thing");
		expect(buildHandoffPrompt([{ role: "user", text: "hi" }], "do the thing", { maxMessages: 0 })).toBe("do the thing");
	});

	it("carries role-prefixed messages and always appends the new prompt whole", () => {
		const prompt = buildHandoffPrompt(
			[
				{ role: "user", text: "rename parser.ts" },
				{ role: "assistant", text: "renamed it" },
			],
			"now add tests",
		);
		expect(historyBlock(prompt)).toBe("user: rename parser.ts\nassistant: renamed it");
		expect(prompt.endsWith("--- End of previous conversation ---\n\nNew request:\nnow add tests")).toBe(true);
		// The history block sits before the new request.
		expect(prompt.indexOf("rename parser.ts")).toBeLessThan(prompt.indexOf("New request:"));
	});

	it("defaults a blank role to user and trims the carried text", () => {
		const prompt = buildHandoffPrompt(
			[
				{ role: "  ", text: "  spaced  " },
				{ role: "assistant", text: "\nanswer\n" },
			],
			"go",
		);
		expect(historyBlock(prompt)).toBe("user: spaced\nassistant: answer");
	});

	it(`keeps only the last ${HANDOFF_MAX_MESSAGES} messages by default, and honors maxMessages`, () => {
		const many = Array.from({ length: 20 }, (_, index) => ({
			role: index % 2 === 0 ? "user" : "assistant",
			text: `message-${index}`,
		}));
		const block = historyBlock(buildHandoffPrompt(many, "next"));
		const lines = block.split("\n");
		expect(lines).toHaveLength(HANDOFF_MAX_MESSAGES);
		expect(lines[0]).toBe("user: message-8");
		expect(lines.at(-1)).toBe("assistant: message-19");
		expect(block).not.toContain("message-7");

		const three = historyBlock(buildHandoffPrompt(many, "next", { maxMessages: 3 }));
		expect(three.split("\n")).toEqual(["assistant: message-17", "user: message-18", "assistant: message-19"]);
	});

	it("bounds the history block to maxChars and keeps the newest messages", () => {
		const previous = Array.from({ length: 10 }, (_, index) => ({
			role: index % 2 === 0 ? "user" : "assistant",
			text: `turn-${index} ${"x".repeat(500)}`,
		}));
		const prompt = buildHandoffPrompt(previous, "carry on", { maxChars: 1000 });
		const block = historyBlock(prompt);
		expect(block.length).toBeLessThanOrEqual(1000);
		expect(block).toContain("turn-9");
		expect(block).not.toContain("turn-0");
		expect(block.split("\n").at(-1)?.startsWith("assistant: turn-9")).toBe(true);
		expect(prompt.endsWith("New request:\ncarry on")).toBe(true);
	});

	it("truncates a message that alone exceeds the budget, marking the cut with an ellipsis", () => {
		const prompt = buildHandoffPrompt([{ role: "user", text: "a".repeat(1000) }], "next", { maxChars: 50 });
		const block = historyBlock(prompt);
		expect(block.length).toBeLessThanOrEqual(50);
		// "user: " is 6 characters, leaving 44: 43 letters and the ellipsis.
		expect(block).toBe(`user: ${"a".repeat(43)}…`);
		expect(prompt.endsWith("New request:\nnext")).toBe(true);
	});

	it("keeps the new prompt whole even when it is longer than maxChars", () => {
		const request = "r".repeat(500);
		const prompt = buildHandoffPrompt([{ role: "user", text: "earlier" }], request, { maxChars: 40 });
		expect(prompt.endsWith(`New request:\n${request}`)).toBe(true);
		const block = historyBlock(prompt);
		expect(block.length).toBeLessThanOrEqual(40);
		expect(block).toContain("earlier");
	});

	it("drops the history when maxChars cannot hold even one role prefix", () => {
		expect(buildHandoffPrompt([{ role: "assistant", text: "hi" }], "next", { maxChars: 3 })).toBe("next");
	});

	it(`bounds the default block to ${HANDOFF_MAX_CHARS} characters and ${HANDOFF_MAX_MESSAGES} messages`, () => {
		expect(HANDOFF_MAX_CHARS).toBe(8000);
		expect(HANDOFF_MAX_MESSAGES).toBe(12);
		const previous = Array.from({ length: 40 }, (_, index) => ({
			role: "user",
			text: `${index}: ${"y".repeat(600)}`,
		}));
		const prompt = buildHandoffPrompt(previous, "next");
		const block = historyBlock(prompt);
		expect(block.length).toBeLessThanOrEqual(HANDOFF_MAX_CHARS);
		expect(block.split("\n")).toHaveLength(HANDOFF_MAX_MESSAGES);
		expect(block).toContain("39:");
		expect(block).not.toContain("27:");
	});
});

describe("transcriptToHandoff", () => {
	const usage = {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};

	function assistantMessage(content: AssistantMessage["content"], timestamp: number): AssistantMessage {
		return {
			role: "assistant",
			content,
			api: "anthropic-messages",
			provider: "anthropic",
			model: "mock-anthropic",
			usage,
			stopReason: "stop",
			timestamp,
		};
	}

	it("keeps user and assistant text, summarizes tool calls as [tool: <name>] and drops the rest", () => {
		const messages = [
			{ role: "system", content: "you are an agent", timestamp: 0 },
			{ role: "user", content: "fix the bug", timestamp: 1 },
			assistantMessage(
				[
					{ type: "thinking", thinking: "let me look" },
					{ type: "text", text: "Looking at parser.ts." },
					{ type: "toolCall", id: "t1", name: "read", arguments: { path: "parser.ts" } },
					{ type: "toolCall", id: "t2", name: "edit", arguments: { path: "parser.ts" } },
				],
				2,
			),
			{
				role: "toolResult",
				toolCallId: "t1",
				toolName: "read",
				content: [{ type: "text", text: "file body" }],
				isError: false,
				timestamp: 3,
			},
			{
				role: "user",
				content: [
					{ type: "text", text: "thanks, also run tests" },
					{ type: "image", data: "AA==", mimeType: "image/png" },
				],
				timestamp: 4,
			},
			assistantMessage([{ type: "text", text: "Done." }], 5),
		];
		expect(transcriptToHandoff(messages)).toEqual([
			{ role: "user", text: "fix the bug" },
			{ role: "assistant", text: "Looking at parser.ts.\n[tool: read]\n[tool: edit]" },
			{ role: "user", text: "thanks, also run tests[image]" },
			{ role: "assistant", text: "Done." },
		]);
	});

	it("reads the { entryId, message } entries a session transcript holds and drops blank turns", () => {
		const entries = [
			{ entryId: "e1", message: { role: "user", content: "first", timestamp: 1 } },
			{ entryId: "e2", message: assistantMessage([{ type: "thinking", thinking: "hmm" }], 2) },
			{
				entryId: "e3",
				message: assistantMessage(
					[
						{ type: "text", text: "   " },
						{ type: "toolCall", id: "t1", name: "bash", arguments: {} },
					],
					3,
				),
			},
			{ entryId: "e4", message: { role: "user", content: [{ type: "text", text: "  " }], timestamp: 4 } },
		];
		expect(transcriptToHandoff(entries)).toEqual([
			{ role: "user", text: "first" },
			{ role: "assistant", text: "[tool: bash]" },
		]);
		expect(transcriptToHandoff([null, 7, {}, { role: "user", content: 42 }])).toEqual([]);
	});
});

/** A stand-in outside agent, configured the way a project configures a real one. */
function fakeAgent(env: Record<string, string> = {}): Record<string, unknown> {
	return { command: process.execPath, args: [AGENT], env };
}

/** A throwaway workspace with its own home, so a developer's `~/.anvil/config.json` never leaks in. */
async function workspace(config?: unknown): Promise<{ cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-handoff-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-handoff-home-"));
	if (config !== undefined) {
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), JSON.stringify(config, null, "\t"), "utf8");
	}
	return { cwd, home };
}

async function startAgentsUi(cwd: string, home: string, run: Partial<UiRunOptions> = {}): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
		run: {
			cwd,
			model: "mock-anthropic",
			permissionMode: "full-access",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			...run,
		},
	});
	uis.push(ui);
	return ui;
}

interface Frame {
	id: number;
	event: string;
	data: any;
}

/** The frames of a server-sent event stream, yielded as they arrive. */
async function* framesOf(response: Response): AsyncGenerator<Frame> {
	if (response.body === null) throw new Error("the response has no body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		buffer += decoder.decode(chunk.value, { stream: true });
		let index = buffer.indexOf("\n\n");
		while (index !== -1) {
			const raw = buffer.slice(0, index);
			buffer = buffer.slice(index + 2);
			const id = /^id: (.*)$/m.exec(raw)?.[1];
			const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "message";
			const data = /^data: (.*)$/m.exec(raw)?.[1] ?? "null";
			yield { id: id === undefined ? -1 : Number(id), event, data: JSON.parse(data) };
			index = buffer.indexOf("\n\n");
		}
	}
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function startRun(ui: UiServer, body: Record<string, unknown>): Promise<string> {
	const created = await post(`${ui.url}/api/runs`, body);
	expect(created.status, await created.clone().text()).toBe(201);
	return ((await created.json()) as { runId: string }).runId;
}

/** Every frame of a run, read to the frame that ends it. */
async function runFrames(ui: UiServer, runId: string): Promise<Frame[]> {
	const response = await fetch(`${ui.url}/api/runs/${runId}/stream`);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const frames: Frame[] = [];
	for await (const frame of framesOf(response)) frames.push(frame);
	return frames;
}

const USAGE = {
	input: 1,
	output: 1,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 2,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistantMessage(content: AssistantMessage["content"], timestamp: number): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "anthropic",
		model: "mock-anthropic",
		usage: USAGE,
		stopReason: "stop",
		timestamp,
	};
}

/**
 * A session on disk with two exchanges; the first assistant turn called a tool, so the handoff can
 * show it shortened to `[tool: edit]`. `branchPoint` is the entry id right after that turn.
 */
async function seedSession(
	sessionsDir: string,
	cwd: string,
): Promise<{ id: string; file: string; branchPoint: string }> {
	const session = await Session.create({
		dir: sessionsDir,
		cwd,
		model: { provider: "anthropic", model: "mock-anthropic" },
		title: "earlier work",
	});
	await session.appendMessage({ role: "user", content: "rename the parser module", timestamp: 1 });
	const branchPoint = await session.appendMessage(
		assistantMessage(
			[
				{ type: "text", text: "I renamed parser.ts." },
				{ type: "toolCall", id: "call-1", name: "edit", arguments: { path: "parser.ts" } },
			],
			2,
		),
	);
	await session.appendMessage({ role: "user", content: "now add tests", timestamp: 3 });
	await session.appendMessage(assistantMessage([{ type: "text", text: "Tests are in parser.test.ts." }], 4));
	await session.flush();
	return { id: session.id, file: session.file, branchPoint: branchPoint.id };
}

/** The user message a run recorded in its session — the prompt the outside agent was handed. */
async function recordedPrompt(sessionsDir: string, sessionId: string): Promise<string> {
	const exported = await loadExport(await resolveSessionFile(sessionsDir, sessionId));
	expect(exported.transcript[0]?.message.role).toBe("user");
	return exported.transcript[0]?.message.content as string;
}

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

/** A scripted upstream behind the gateway that remembers every request body it was sent. */
async function startTestGateway(reply: (turns: number) => Response): Promise<{ url: string; bodies: string[] }> {
	const bodies: string[] = [];
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = String(init?.body ?? "{}");
		bodies.push(body);
		const parsed = JSON.parse(body) as { messages?: { role: string }[] };
		const turns = (parsed.messages ?? []).filter((message) => message.role === "user").length;
		return reply(turns);
	};
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
	return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
}

describe("handing a session to an outside agent over the control API", () => {
	it("carries the previous conversation into the new agent's run and records a new session", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) } });
		const ui = await startAgentsUi(cwd, home);
		const sessionsDir = join(cwd, ".anvil", "sessions");
		const previous = await seedSession(sessionsDir, cwd);

		const runId = await startRun(ui, { prompt: "also update the docs", agent: "fake", resume: previous.id });
		const frames = await runFrames(ui, runId);

		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("done");
		const newSessionId = frames.at(-1)?.data.sessionId as string;
		expect(typeof newSessionId).toBe("string");
		expect(newSessionId).not.toBe(previous.id);
		expect(frames.find((frame) => frame.event === "result")?.data).toEqual({
			stopReason: "end_turn",
			text: "hello world",
		});

		// The run started from the handoff prompt: the old exchange, the tool call as a marker, the new request.
		const started = frames.find((frame) => frame.event === "domain" && frame.data.type === "run.started");
		const handed = started?.data.prompt as string;
		expect(handed).toContain("rename the parser module");
		expect(handed).toContain("I renamed parser.ts.");
		expect(handed).toContain("[tool: edit]");
		expect(handed).toContain("now add tests");
		expect(handed).toContain("Tests are in parser.test.ts.");
		expect(handed).toContain("New request:\nalso update the docs");

		// The new session recorded the handoff prompt and the agent's answer; the old session is untouched.
		const sessions = await listSessions(sessionsDir);
		expect(sessions.map((session) => session.id).sort()).toEqual([previous.id, newSessionId].sort());
		const recorded = await loadExport(await resolveSessionFile(sessionsDir, newSessionId));
		expect(recorded.model).toEqual({ provider: "acp", model: "fake" });
		expect(recorded.transcript.map((item) => item.message.role)).toEqual(["user", "assistant"]);
		expect(recorded.transcript[0]?.message.content).toBe(handed);
		expect(recorded.transcript[1]?.message.content).toEqual([{ type: "text", text: "hello world" }]);
		expect(await recordedPrompt(sessionsDir, newSessionId)).toBe(handed);

		const original = await loadExport(previous.file);
		expect(original.transcript).toHaveLength(4);
		expect(original.transcript[0]?.message.content).toBe("rename the parser module");
		expect(original.transcript.at(-1)?.message.content).toEqual([
			{ type: "text", text: "Tests are in parser.test.ts." },
		]);
	}, 30_000);

	it("accepts a path to the session file and hands over a branch named with fork and forkEntry", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) } });
		const ui = await startAgentsUi(cwd, home);
		const sessionsDir = join(cwd, ".anvil", "sessions");
		const previous = await seedSession(sessionsDir, cwd);

		// `resume` may name the session file itself, not only an id in the session directory.
		const pathRun = await startRun(ui, { prompt: "path handoff", agent: "fake", resume: previous.file });
		const pathFrames = await runFrames(ui, pathRun);
		expect(pathFrames.at(-1)?.data.status).toBe("done");
		const pathSessionId = pathFrames.at(-1)?.data.sessionId as string;
		const pathPrompt = await recordedPrompt(sessionsDir, pathSessionId);
		expect(pathPrompt).toContain("rename the parser module");
		expect(pathPrompt).toContain("Tests are in parser.test.ts.");
		expect(pathPrompt).toContain("New request:\npath handoff");

		// `fork` with `forkEntry` hands over the branch up to that entry, not the later turns.
		const forkRun = await startRun(ui, {
			prompt: "branch handoff",
			agent: "fake",
			fork: previous.id,
			forkEntry: previous.branchPoint,
		});
		const forkFrames = await runFrames(ui, forkRun);
		expect(forkFrames.at(-1)?.data.status).toBe("done");
		const forkSessionId = forkFrames.at(-1)?.data.sessionId as string;
		expect(forkSessionId).not.toBe(previous.id);
		const forkPrompt = await recordedPrompt(sessionsDir, forkSessionId);
		expect(forkPrompt).toContain("rename the parser module");
		expect(forkPrompt).toContain("I renamed parser.ts.");
		expect(forkPrompt).toContain("[tool: edit]");
		expect(forkPrompt).not.toContain("now add tests");
		expect(forkPrompt).not.toContain("Tests are in parser.test.ts.");
		expect(forkPrompt).toContain("New request:\nbranch handoff");
	}, 30_000);

	it("answers a missing or unreadable session with a clear 404 and a bad branch with 400", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) } });
		const ui = await startAgentsUi(cwd, home);
		const sessionsDir = join(cwd, ".anvil", "sessions");
		const previous = await seedSession(sessionsDir, cwd);

		const missing = await post(`${ui.url}/api/runs`, { prompt: "hi", agent: "fake", resume: "no-such-session" });
		expect(missing.status).toBe(404);
		const missingBody = (await missing.json()) as { error: string };
		expect(missingBody.error).toContain("no-such-session");
		expect(missingBody.error).toContain("hand off");

		const missingPath = await post(`${ui.url}/api/runs`, {
			prompt: "hi",
			agent: "fake",
			resume: join(cwd, "nope.jsonl"),
		});
		expect(missingPath.status).toBe(404);

		await writeFile(join(sessionsDir, "broken.jsonl"), "not json\n", "utf8");
		const broken = await post(`${ui.url}/api/runs`, { prompt: "hi", agent: "fake", resume: "broken" });
		expect(broken.status).toBe(404);
		expect(((await broken.json()) as { error: string }).error).toContain("could not read session");

		const badBranch = await post(`${ui.url}/api/runs`, {
			prompt: "hi",
			agent: "fake",
			fork: previous.id,
			forkEntry: "nope",
		});
		expect(badBranch.status).toBe(400);
		expect(((await badBranch.json()) as { error: string }).error).toContain("nope");

		// resume and fork still cannot be combined, and the kernel's resume still has to look like an id.
		expect(
			(await post(`${ui.url}/api/runs`, { prompt: "hi", agent: "fake", resume: previous.id, fork: previous.id })).status,
		).toBe(400);
		const kernelBad = await post(`${ui.url}/api/runs`, { prompt: "hi", resume: "../escape" });
		expect(kernelBad.status).toBe(400);
		expect(((await kernelBad.json()) as { error: string }).error).toContain("resume must be an id");
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", agent: 7, resume: "x" })).status).toBe(400);

		// None of the refused requests started a run or wrote a session.
		expect((await (await fetch(`${ui.url}/api/runs`)).json()) as unknown[]).toEqual([]);
		expect((await listSessions(sessionsDir)).map((session) => session.id)).toEqual([previous.id]);
	}, 30_000);

	it("hands a session an outside agent recorded to the next outside run", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) } });
		const ui = await startAgentsUi(cwd, home);
		const sessionsDir = join(cwd, ".anvil", "sessions");

		const firstRun = await startRun(ui, { prompt: "first task for the agent", agent: "fake" });
		const firstFrames = await runFrames(ui, firstRun);
		expect(firstFrames.at(-1)?.data.status).toBe("done");
		const firstSessionId = firstFrames.at(-1)?.data.sessionId as string;

		const secondRun = await startRun(ui, { prompt: "second task", agent: "fake", resume: firstSessionId });
		const secondFrames = await runFrames(ui, secondRun);
		expect(secondFrames.at(-1)?.data.status).toBe("done");
		const secondSessionId = secondFrames.at(-1)?.data.sessionId as string;
		expect(secondSessionId).not.toBe(firstSessionId);

		const secondPrompt = await recordedPrompt(sessionsDir, secondSessionId);
		expect(secondPrompt).toContain("first task for the agent");
		expect(secondPrompt).toContain("hello world");
		expect(secondPrompt).toContain("New request:\nsecond task");
		expect((await listSessions(sessionsDir)).map((session) => session.id).sort()).toEqual(
			[firstSessionId, secondSessionId].sort(),
		);
	}, 30_000);

	it("still resumes an outside-agent session with the kernel when no agent is named", async () => {
		const gateway = await startTestGateway(() => textStream("continued by the kernel"));
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) } });
		const ui = await startAgentsUi(cwd, home, { gatewayUrl: gateway.url, permissionMode: "full-access" });

		// An outside-agent run first, recorded as a session of its own.
		const outsideRun = await startRun(ui, { prompt: "edit outside.txt", agent: "fake" });
		const outsideFrames = await runFrames(ui, outsideRun);
		expect(outsideFrames.at(-1)?.data.status).toBe("done");
		const sessionId = outsideFrames.at(-1)?.data.sessionId as string;
		expect(gateway.bodies).toHaveLength(0);

		// The kernel picks the same session up: its transcript goes to the model with the new request.
		const kernelRun = await startRun(ui, { prompt: "what did the other agent do?", resume: sessionId });
		const kernelFrames = await runFrames(ui, kernelRun);
		expect(kernelFrames.at(-1)?.event).toBe("end");
		expect(kernelFrames.at(-1)?.data.status).toBe("done");
		expect(kernelFrames.at(-1)?.data.sessionId).toBe(sessionId);
		expect(kernelFrames.find((frame) => frame.event === "result")?.data.text).toBe("continued by the kernel");
		expect(gateway.bodies.length).toBeGreaterThan(0);
		const sent = gateway.bodies.join("\n");
		expect(sent).toContain("edit outside.txt");
		expect(sent).toContain("hello world");
		expect(sent).toContain("what did the other agent do?");

		// Still one session, now with the kernel's answer appended.
		const sessions = await listSessions(join(cwd, ".anvil", "sessions"));
		expect(sessions.map((session) => session.id)).toEqual([sessionId]);
		const exported = await loadExport(await resolveSessionFile(join(cwd, ".anvil", "sessions"), sessionId));
		expect(exported.transcript.map((item) => item.message.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(exported.transcript.at(-1)?.message.content).toEqual([
			{ type: "text", text: "continued by the kernel" },
		]);
	}, 30_000);
});
