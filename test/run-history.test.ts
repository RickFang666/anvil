import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { loadRunHistory, rememberRun, startUi, type RunSummary, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];
const created: string[] = [];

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
	for (const dir of created.splice(0).reverse()) {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
});

/** A one-turn answer: the model writes `text` and stops. */
function textStream(text: string): Response {
	const frames = [
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	];
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function startTestGateway(): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async () => textStream("ok");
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
	return `http://127.0.0.1:${port}`;
}

async function tempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	created.push(dir);
	return dir;
}

async function startUiAt(cwd: string, gatewayUrl: string): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		run: {
			cwd,
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		},
	});
	uis.push(ui);
	return ui;
}

/** Starts a run and reads its stream to the end frame, answering with the run and session ids. */
async function runToEnd(ui: UiServer, prompt: string): Promise<{ runId: string; sessionId: string }> {
	const response = await fetch(`${ui.url}/api/runs`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ prompt }),
	});
	expect(response.status).toBe(201);
	const { runId } = (await response.json()) as { runId: string };
	const text = await (await fetch(`${ui.url}/api/runs/${runId}/stream`)).text();
	const data = text
		.split("\n")
		.filter((line) => line.startsWith("data: "))
		.map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
	const end = data.at(-1);
	expect(end?.status).toBe("done");
	expect(typeof end?.sessionId).toBe("string");
	return { runId, sessionId: end?.sessionId as string };
}

async function settledHistory(sessionDir: string): Promise<RunSummary[]> {
	for (let attempt = 0; attempt < 80; attempt++) {
		const history = await loadRunHistory(sessionDir);
		if (history.length > 0) return history;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return loadRunHistory(sessionDir);
}

describe("run history", { timeout: 60_000 }, () => {
	it("remembers a finished run across a server restart and answers it on /api/runs/history", async () => {
		const gatewayUrl = await startTestGateway();
		const cwd = await tempDir("anvil-run-history-");
		const first = await startUiAt(cwd, gatewayUrl);
		const { runId, sessionId } = await runToEnd(first, "say hello");
		await first.close();
		uis.pop();

		const sessionDir = join(cwd, ".anvil", "sessions");
		const remembered = await settledHistory(sessionDir);
		expect(remembered).toHaveLength(1);
		expect(remembered[0]).toMatchObject({ id: runId, sessionId, status: "done", prompt: "say hello" });
		expect(typeof remembered[0]?.endedAt).toBe("number");

		// A fresh server has no live runs, but still answers the remembered one.
		const second = await startUiAt(cwd, gatewayUrl);
		expect(await (await fetch(`${second.url}/api/runs`)).json()).toEqual([]);
		const history = (await (await fetch(`${second.url}/api/runs/history`)).json()) as RunSummary[];
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({ id: runId, sessionId, status: "done", prompt: "say hello" });
	});

	it("keeps one entry per session, newest first", async () => {
		const dir = await tempDir("anvil-run-history-dir-");
		const base = { prompt: "p", firstSeq: 1, lastSeq: 1, droppedThrough: 0 };
		await rememberRun(dir, { ...base, id: "a", sessionId: "s1", status: "error", error: "boom", startedAt: 1 });
		await rememberRun(dir, { ...base, id: "b", sessionId: "s1", status: "done", startedAt: 2 });
		await rememberRun(dir, { ...base, id: "c", sessionId: "s2", status: "cancelled", startedAt: 3 });

		const history = await loadRunHistory(dir);
		expect(history.map((entry) => entry.id)).toEqual(["c", "b"]);
		expect(history.find((entry) => entry.id === "b")?.status).toBe("done");
	});
});
