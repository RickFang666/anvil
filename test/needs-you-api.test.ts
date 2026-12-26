import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { startUi, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

const uis: UiServer[] = [];
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(
		servers.splice(0).map(
			(server) =>
				new Promise<void>((closed) => {
					server.closeAllConnections();
					server.close(() => closed());
				}),
		),
	);
});

/** One row of `GET /api/needs-you` as the client sees it. */
interface NeedItem {
	id: string;
	kind: "approval" | "ask" | "finished" | "failed";
	runId: string;
	sessionId?: string;
	project?: string;
	title?: string;
	tool?: string;
	effect?: string;
	question?: string;
	choices?: string[];
	at: number;
}

interface Frame {
	id: number;
	event: string;
	data: any;
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** A throwaway workspace with its own home, so a developer's own config never leaks in. */
async function workspace(config?: unknown): Promise<{ cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-needs-you-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-needs-you-home-"));
	if (config !== undefined) {
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), JSON.stringify(config, null, "\t"), "utf8");
	}
	return { cwd, home };
}

function fakeAgent(env: Record<string, string> = {}): Record<string, unknown> {
	return { command: process.execPath, args: [AGENT], env };
}

async function startUiAt(cwd: string, home: string, run: Partial<UiRunOptions> = {}): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
		run: {
			cwd,
			model: "mock-anthropic",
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

async function startRun(ui: UiServer, body: Record<string, unknown>): Promise<string> {
	const created = await post(`${ui.url}/api/runs`, body);
	expect(created.status).toBe(201);
	return ((await created.json()) as { runId: string }).runId;
}

async function needsYou(ui: UiServer): Promise<NeedItem[]> {
	const response = await fetch(`${ui.url}/api/needs-you`);
	expect(response.status).toBe(200);
	const body = (await response.json()) as { items: NeedItem[] };
	expect(Object.keys(body)).toEqual(["items"]);
	return body.items;
}

function frame(event: string, data: unknown): string {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sse(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function startFrame(): string {
	return frame("message_start", {
		type: "message_start",
		message: { id: "msg_up", type: "message", role: "assistant", model: "mock-anthropic", content: [], usage: { input_tokens: 10, output_tokens: 0 } },
	});
}

function textStream(text: string): Response {
	return sse([
		startFrame(),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }),
		frame("message_stop", { type: "message_stop" }),
	]);
}

function toolStream(name: string, input: unknown): Response {
	return sse([
		startFrame(),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_up", name, input: {} } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 20 } }),
		frame("message_stop", { type: "message_stop" }),
	]);
}

/** One turn that asks for a write; the next turn answers with text. */
function writeStream(): Response {
	return toolStream("write", { path: "hello.ts", content: "hi" });
}

/** A stand-in gateway whose reply is scripted by turn, keeping every request body the model was sent. */
async function startTestGateway(
	reply: (turns: number, bodies: unknown[]) => Response,
): Promise<{ url: string; bodies: unknown[] }> {
	const bodies: unknown[] = [];
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		bodies.push(body);
		const turns = (body.messages ?? []).filter((message) => message.role === "user").length;
		return reply(turns, bodies);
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
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}`, bodies };
}

describe("GET /api/needs-you", { timeout: 60_000 }, () => {
	it("answers an empty inbox for a workspace with no runs", async () => {
		const { cwd, home } = await workspace();
		const ui = await startUiAt(cwd, home);

		expect(await needsYou(ui)).toEqual([]);
	});

	it("lists a pending approval with its tool and effect, drops it once answered, and shows the finished run", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent() } });
		const ui = await startUiAt(cwd, home);
		const project = basename(cwd);

		const runId = await startRun(ui, {
			prompt: "edit outside.txt",
			agent: "fake",
			permissionMode: "approval-required",
		});

		const seen: string[] = [];
		const frames: Frame[] = [];
		for await (const item of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(item);
			if (item.event !== "approval") continue;
			const approvalId = item.data.id as string;
			seen.push(item.data.tool as string);
			const items = await needsYou(ui);
			// The one approval the run is waiting on is the only thing that needs the person.
			expect(items).toEqual([
				{
					id: approvalId,
					kind: "approval",
					runId,
					project,
					title: "edit outside.txt",
					tool: item.data.tool,
					effect: "write",
					at: expect.any(Number),
				},
			]);
			// An outside run learns its session id only when it ends.
			expect(items[0]?.sessionId).toBeUndefined();
			expect(items[0]?.at).toBeGreaterThan(0);

			const answer = await post(`${ui.url}/api/runs/${runId}/approvals/${approvalId}`, { decision: "allow" });
			expect(answer.status).toBe(200);
		}

		// The second iteration saw only the "write" approval: answering the first one removed it.
		expect(seen).toEqual(["edit", "write"]);
		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("done");
		const sessionId = frames.at(-1)?.data.sessionId as string;
		const summary = (await (await fetch(`${ui.url}/api/runs/${runId}`)).json()) as { endedAt: number };

		expect(await needsYou(ui)).toEqual([
			{
				id: `run:${runId}`,
				kind: "finished",
				runId,
				sessionId,
				project,
				title: "edit outside.txt",
				at: summary.endedAt,
			},
		]);
	});

	it("lists a pending question with its choices, drops it once answered, and shows the finished run", async () => {
		const { url: gatewayUrl } = await startTestGateway((turns) =>
			turns === 1 ? toolStream("ask_user", { question: "Which database?", choices: ["postgres", "sqlite"] }) : textStream("done"),
		);
		const { cwd, home } = await workspace();
		const ui = await startUiAt(cwd, home, { gatewayUrl });
		const project = basename(cwd);

		const runId = await startRun(ui, { prompt: "set it up" });

		let asked = false;
		let askedSessionId: string | undefined;
		const frames: Frame[] = [];
		for await (const item of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(item);
			if (item.event !== "ask") continue;
			asked = true;
			const questionId = item.data.id as string;
			const items = await needsYou(ui);
			expect(items).toEqual([
				{
					id: questionId,
					kind: "ask",
					runId,
					sessionId: expect.any(String),
					project,
					title: "set it up",
					question: "Which database?",
					choices: ["postgres", "sqlite"],
					at: expect.any(Number),
				},
			]);
			askedSessionId = items[0]?.sessionId;
			const answer = await post(`${ui.url}/api/runs/${runId}/asks/${questionId}`, { answer: "sqlite" });
			expect(answer.status).toBe(200);
			// Answering removes the question from the inbox before the run moves on.
			expect(await needsYou(ui)).toEqual([]);
		}

		expect(asked).toBe(true);
		expect(frames.at(-1)?.data.status).toBe("done");
		expect(frames.at(-1)?.data.sessionId).toBe(askedSessionId);
		expect(await needsYou(ui)).toEqual([
			{
				id: `run:${runId}`,
				kind: "finished",
				runId,
				sessionId: askedSessionId,
				project,
				title: "set it up",
				at: expect.any(Number),
			},
		]);
	});

	it("reports a run that ended in error as failed", async () => {
		const { cwd, home } = await workspace({ agents: { crash: fakeAgent({ FAKE_ACP_CRASH: "1" }) } });
		const ui = await startUiAt(cwd, home);
		const project = basename(cwd);

		const runId = await startRun(ui, { prompt: "crash please", agent: "crash", permissionMode: "full-access" });
		const frames: Frame[] = [];
		for await (const item of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) frames.push(item);
		expect(frames.at(-1)?.data.status).toBe("error");

		const items = await needsYou(ui);
		expect(items).toEqual([
			{
				id: `run:${runId}`,
				kind: "failed",
				runId,
				sessionId: expect.any(String),
				project,
				title: "crash please",
				at: expect.any(Number),
			},
		]);
		expect(items[0]?.at).toBeGreaterThan(0);
	});
});

describe("DELETE /api/runs/:id/queue/:messageId", { timeout: 60_000 }, () => {
	it("takes a queued follow-up back before it is sent and refuses an unknown one", async () => {
		const { url: gatewayUrl, bodies } = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const { cwd, home } = await workspace();
		const ui = await startUiAt(cwd, home, { gatewayUrl });

		const runId = await startRun(ui, { prompt: "create hello.ts", permissionMode: "approval-required" });
		const frames: Frame[] = [];
		let firstId = "";
		let secondId = "";
		for await (const item of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(item);
			if (item.event !== "approval" || firstId !== "") continue;

			const first = await post(`${ui.url}/api/runs/${runId}/messages`, { text: "first follow-up", mode: "followUp" });
			expect(first.status).toBe(202);
			firstId = ((await first.json()) as { id: string }).id;
			const second = await post(`${ui.url}/api/runs/${runId}/messages`, { text: "second follow-up", mode: "followUp" });
			expect(second.status).toBe(202);
			secondId = ((await second.json()) as { id: string }).id;
			expect(firstId).not.toBe(secondId);

			const removed = await fetch(`${ui.url}/api/runs/${runId}/queue/${firstId}`, { method: "DELETE" });
			expect(removed.status).toBe(200);
			expect(await removed.json()).toEqual({ ok: true });

			// The same id again, and an id that was never queued, are both not found.
			const again = await fetch(`${ui.url}/api/runs/${runId}/queue/${firstId}`, { method: "DELETE" });
			expect(again.status).toBe(404);
			expect(await again.json()).toEqual({ error: "queued message not found" });
			const unknown = await fetch(`${ui.url}/api/runs/${runId}/queue/not-a-queued-id`, { method: "DELETE" });
			expect(unknown.status).toBe(404);
			expect(await unknown.json()).toEqual({ error: "queued message not found" });

			const answer = await post(`${ui.url}/api/runs/${runId}/approvals/${item.data.id}`, { decision: "allow" });
			expect(answer.status).toBe(200);
		}

		expect(frames.at(-1)?.data.status).toBe("done");
		// Both queue frames went out when the messages were queued, with their ids.
		expect(
			frames.filter((item) => item.event === "queue").map((item) => ({ id: item.data.id, text: item.data.text, mode: item.data.mode })),
		).toEqual([
			{ id: firstId, text: "first follow-up", mode: "followUp" },
			{ id: secondId, text: "second follow-up", mode: "followUp" },
		]);

		// The model saw the follow-up that stayed and never the one that was taken back.
		const sent = JSON.stringify(bodies);
		expect(sent).not.toContain("first follow-up");
		expect(sent).toContain("second follow-up");

		// Once the run is over its queue is gone: a message that was waiting is no longer found.
		const late = await fetch(`${ui.url}/api/runs/${runId}/queue/${secondId}`, { method: "DELETE" });
		expect(late.status).toBe(404);
		expect(await late.json()).toEqual({ error: "queued message not found" });
	});
});
