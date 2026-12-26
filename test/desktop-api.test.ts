import { createServer, type Server } from "node:http";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { startUi, type UiOptions, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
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

/** One turn that writes a great many small deltas, so a run produces more frames than the buffer keeps. */
function floodStream(count: number): Response {
	const frames = [
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
	];
	for (let index = 0; index < count; index += 1) {
		frames.push(
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x"}}\n\n',
		);
	}
	frames.push(
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	);
	return sse(frames);
}

/** One turn that asks for a write; the next turn answers with text. */
function writeStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\",\\"content\\":\\"hi\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

async function startTestGateway(reply: (turns: number) => Response): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		const turns = (body.messages ?? []).filter((message) => message.role === "user").length;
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
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function startTestUi(gatewayUrl: string, options: Partial<UiOptions> = {}): Promise<{ ui: UiServer; cwd: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-api-"));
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
		...options,
	});
	uis.push(ui);
	return { ui, cwd };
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

const post = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
	fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});

/** Every frame of a run, read to the frame that ends it. */
async function runFrames(ui: UiServer, runId: string, query = ""): Promise<Frame[]> {
	const response = await fetch(`${ui.url}/api/runs/${runId}/stream${query}`);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const frames: Frame[] = [];
	for await (const frame of framesOf(response)) frames.push(frame);
	return frames;
}

async function startRun(ui: UiServer, body: Record<string, unknown>): Promise<string> {
	const created = await post(`${ui.url}/api/runs`, body);
	expect(created.status).toBe(201);
	return ((await created.json()) as { runId: string }).runId;
}

describe("the control API", () => {
	it("starts a run, streams it, and keeps its frames for a client that joins late", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("hello from the api"));
		const { ui } = await startTestUi(gatewayUrl);

		const runId = await startRun(ui, { prompt: "say hello" });
		const frames = await runFrames(ui, runId);

		expect(frames.filter((frame) => frame.event === "text").map((frame) => frame.data.delta)).toEqual([
			"hello from the api",
		]);
		expect(frames.some((frame) => frame.event === "domain" && frame.data.type === "run.finished")).toBe(true);
		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("done");
		const sessionId = frames.at(-1)?.data.sessionId as string;
		expect(typeof sessionId).toBe("string");
		expect(frames.map((frame) => frame.id)).toEqual(frames.map((_, index) => index + 1));

		const replay = await runFrames(ui, runId);
		expect(replay.map((frame) => [frame.event, frame.id])).toEqual(frames.map((frame) => [frame.event, frame.id]));

		const later = await runFrames(ui, runId, "?since=2");
		expect(later.map((frame) => frame.id)).toEqual(frames.slice(2).map((frame) => frame.id));

		const runs = (await (await fetch(`${ui.url}/api/runs`)).json()) as { id: string; status: string; sessionId?: string }[];
		expect(runs).toHaveLength(1);
		expect(runs[0]?.status).toBe("done");
		expect(runs[0]?.sessionId).toBe(sessionId);
		expect((await post(`${ui.url}/api/runs/${runId}/cancel`, {})).status).toBe(409);
		expect((await fetch(`${ui.url}/api/runs/${runId}`)).status).toBe(200);
		expect((await fetch(`${ui.url}/api/runs/does-not-exist`)).status).toBe(404);
	});

	it("answers an approval while the run waits for it", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const { ui, cwd } = await startTestUi(gatewayUrl);

		const runId = await startRun(ui, { prompt: "create hello.ts", permissionMode: "approval-required" });
		const response = await fetch(`${ui.url}/api/runs/${runId}/stream`);
		const frames: Frame[] = [];
		let asked = false;
		for await (const frame of framesOf(response)) {
			frames.push(frame);
			if (frame.event !== "approval" || asked) continue;
			asked = true;
			expect(frame.data.tool).toBe("write");
			const answer = await post(`${ui.url}/api/runs/${runId}/approvals/${frame.data.id}`, { decision: "allow" });
			expect(answer.status).toBe(200);
		}

		expect(asked).toBe(true);
		expect(frames.at(-1)?.data.status).toBe("done");
		await expect(access(join(cwd, "hello.ts"))).resolves.toBeUndefined();
		expect((await post(`${ui.url}/api/runs/${runId}/approvals/nope`, { decision: "allow" })).status).toBe(404);
	});

	it("reads what a session holds: a search, its todos, delegations, usage and its events", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("the answer is forty two"));
		const { ui } = await startTestUi(gatewayUrl);
		const runId = await startRun(ui, { prompt: "what is the answer" });
		const sessionId = (await runFrames(ui, runId)).at(-1)?.data.sessionId as string;

		const matches = (await (await fetch(`${ui.url}/api/sessions?q=forty`)).json()) as { sessionId: string }[];
		expect(matches.map((match) => match.sessionId)).toEqual([sessionId]);
		expect(await (await fetch(`${ui.url}/api/sessions?q=nothing here`)).json()).toEqual([]);

		expect(await (await fetch(`${ui.url}/api/sessions/${sessionId}/todos`)).json()).toEqual([]);
		expect(await (await fetch(`${ui.url}/api/sessions/${sessionId}/delegations`)).json()).toEqual({ records: [], pending: [] });
		const usage = (await (await fetch(`${ui.url}/api/sessions/${sessionId}/usage`)).json()) as { totalTokens: number };
		expect(usage.totalTokens).toBeGreaterThan(0);

		const controller = new AbortController();
		const response = await fetch(`${ui.url}/api/sessions/${sessionId}/tail`, { signal: controller.signal });
		const seen: Frame[] = [];
		try {
			for await (const frame of framesOf(response)) {
				seen.push(frame);
				if (seen.length === 3) break;
			}
		} finally {
			controller.abort();
		}
		expect(seen.map((frame) => frame.event)).toEqual(["domain", "domain", "domain"]);
		expect(seen.map((frame) => frame.id)).toEqual([0, 1, 2]);
		expect(seen[0]?.data.type).toBe("session.created");
		expect(seen[1]?.data.type).toBe("session.entry");
		expect(seen[2]?.data.type).toBe("run.started");

		const later = new AbortController();
		const resumed = await fetch(`${ui.url}/api/sessions/${sessionId}/tail?since=2`, { signal: later.signal });
		const first = await framesOf(resumed).next();
		later.abort();
		expect(first.value?.id).toBe(2);
		expect(first.value?.data.type).toBe("run.started");
	});

	it("lists the checkpoints of a session, diffs them and undoes one", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const { ui, cwd } = await startTestUi(gatewayUrl);
		const runId = await startRun(ui, { prompt: "create hello.ts" });
		const sessionId = (await runFrames(ui, runId)).at(-1)?.data.sessionId as string;

		const checkpoints = (await (await fetch(`${ui.url}/api/checkpoints?session=${sessionId}`)).json()) as {
			id: string;
			path: string;
			existed: boolean;
		}[];
		expect(checkpoints).toHaveLength(1);
		expect(checkpoints[0]?.path).toBe("hello.ts");
		expect(checkpoints[0]?.existed).toBe(false);

		const diffs = (await (await fetch(`${ui.url}/api/checkpoints/diff?session=${sessionId}`)).json()) as {
			path: string;
			created: boolean;
			added: number;
		}[];
		expect(diffs).toHaveLength(1);
		expect(diffs[0]?.created).toBe(true);
		expect(diffs[0]?.added).toBeGreaterThan(0);

		const undone = await post(`${ui.url}/api/checkpoints/undo`, { session: sessionId });
		expect(undone.status).toBe(200);
		await expect(access(join(cwd, "hello.ts"))).rejects.toThrow();
		expect((await post(`${ui.url}/api/checkpoints/undo`, { session: sessionId })).status).toBe(404);
		expect((await fetch(`${ui.url}/api/checkpoints`)).status).toBe(400);
	});

	it("reads the workspace's files and refuses a path that leaves it", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui, cwd } = await startTestUi(gatewayUrl);
		await writeFile(join(cwd, "note.txt"), "a note\n", "utf-8");
		await mkdir(join(cwd, "src"), { recursive: true });
		await writeFile(join(cwd, "src", "main.ts"), "export const main = 1;\n", "utf-8");
		await writeFile(join(cwd, "binary.bin"), Buffer.from([0, 1, 2, 3]));

		const file = (await (await fetch(`${ui.url}/api/file?path=src/main.ts`)).json()) as { path: string; text: string };
		expect(file.path).toBe("src/main.ts");
		expect(file.text).toBe("export const main = 1;\n");

		const listing = (await (await fetch(`${ui.url}/api/files`)).json()) as {
			path: string;
			entries: { name: string; kind: string }[];
		};
		expect(listing.path).toBe("");
		expect(listing.entries.map((entry) => [entry.name, entry.kind])).toEqual([
			["src", "dir"],
			["binary.bin", "file"],
			["note.txt", "file"],
		]);

		expect((await fetch(`${ui.url}/api/file?path=../outside.txt`)).status).toBe(400);
		expect((await fetch(`${ui.url}/api/file?path=binary.bin`)).status).toBe(415);
		expect((await fetch(`${ui.url}/api/file?path=nope.txt`)).status).toBe(404);
		expect((await fetch(`${ui.url}/api/files?path=note.txt`)).status).toBe(400);
	});

	it("refuses a request without the token and one from another origin", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui } = await startTestUi(gatewayUrl, { token: "s3cret" });

		expect((await fetch(`${ui.url}/api/state`)).status).toBe(401);
		expect((await fetch(`${ui.url}/api/state`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
		expect((await fetch(`${ui.url}/api/state?token=s3cret`)).status).toBe(200);
		expect((await fetch(`${ui.url}/api/state`, { headers: { authorization: "Bearer s3cret" } })).status).toBe(200);
		expect(
			(await fetch(`${ui.url}/api/state`, { headers: { authorization: "Bearer s3cret", origin: "http://elsewhere.test" } }))
				.status,
		).toBe(200);

		const open = await startTestUi(gatewayUrl);
		expect((await fetch(`${open.ui.url}/api/state`, { headers: { origin: "http://elsewhere.test" } })).status).toBe(403);
		expect((await fetch(`${open.ui.url}/api/state`, { headers: { origin: open.ui.url } })).status).toBe(200);
	});

	it("shows the gateway's own views and nothing else of it", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui } = await startTestUi(gatewayUrl);

		expect(await (await fetch(`${ui.url}/api/gateway/health`)).json()).toEqual({ ok: true });
		const pool = (await (await fetch(`${ui.url}/api/gateway/pool`)).json()) as { accounts: Record<string, unknown>[] };
		expect(pool.accounts.length).toBeGreaterThan(0);
		expect(JSON.stringify(pool)).not.toContain("apiKey");
		expect((await fetch(`${ui.url}/api/gateway/usage`)).status).toBe(200);
		expect((await fetch(`${ui.url}/api/gateway/nope`)).status).toBe(404);
		expect((await post(`${ui.url}/api/gateway/pool/refresh`, { id: "nope" })).status).toBe(404);
	});

	it("reports the jobs and the schedule of a workspace", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui, cwd } = await startTestUi(gatewayUrl);

		expect(await (await fetch(`${ui.url}/api/jobs`)).json()).toEqual([]);
		expect((await fetch(`${ui.url}/api/jobs/job-20261224-083512-9f3a`)).status).toBe(404);
		expect((await fetch(`${ui.url}/api/jobs/not-a-job`)).status).toBe(400);
		expect(await (await fetch(`${ui.url}/api/schedule`)).json()).toEqual({ entries: [] });

		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(
			join(cwd, ".anvil", "schedule.json"),
			JSON.stringify({ jobs: [{ id: "nightly", prompt: "tidy the repo", every: "1d" }] }),
			"utf-8",
		);
		const schedule = (await (await fetch(`${ui.url}/api/schedule`)).json()) as {
			entries: { id: string; enabled: boolean; nextRunAt: string }[];
		};
		expect(schedule.entries).toHaveLength(1);
		expect(schedule.entries[0]?.enabled).toBe(true);
		expect(Number.isNaN(Date.parse(schedule.entries[0]?.nextRunAt ?? ""))).toBe(false);
	});

	it("refuses a run it cannot start", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui } = await startTestUi(gatewayUrl);

		expect((await post(`${ui.url}/api/runs`, {})).status).toBe(400);
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", permissionMode: "everything" })).status).toBe(400);
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", resume: "../escape" })).status).toBe(400);
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", resume: "a", fork: "b" })).status).toBe(400);
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", images: [{ data: "" }] })).status).toBe(400);
	});

	it("reads the branch of a session as the file holds it", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("the answer"));
		const { ui, cwd } = await startTestUi(gatewayUrl);
		const runId = await startRun(ui, { prompt: "what is the answer" });
		const sessionId = (await runFrames(ui, runId)).at(-1)?.data.sessionId as string;

		const transcript = (await (await fetch(`${ui.url}/api/sessions/${sessionId}/transcript`)).json()) as {
			id: string;
			cwd: string;
			leafId: string;
			entries: { id: string; parentId: string | null; kind: string }[];
		};
		expect(transcript.id).toBe(sessionId);
		expect(transcript.cwd).toBe(cwd);
		expect(transcript.entries[0]?.kind).toBe("meta");
		expect(transcript.entries[0]?.parentId).toBeNull();
		expect(transcript.entries.slice(1).every((entry) => entry.kind === "message")).toBe(true);
		expect(transcript.leafId).toBe(transcript.entries.at(-1)?.id);

		const first = transcript.entries[1];
		const shorter = (await (
			await fetch(`${ui.url}/api/sessions/${sessionId}/transcript?entry=${first?.id ?? ""}`)
		).json()) as { entries: { id: string }[] };
		expect(shorter.entries.map((entry) => entry.id)).toEqual([transcript.entries[0]?.id, first?.id]);
		expect((await fetch(`${ui.url}/api/sessions/${sessionId}/transcript?entry=nope`)).status).toBe(404);
	});

	it("holds a session while a run works on it, and queues a message on that run", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns === 2 ? writeStream() : textStream("done")));
		const { ui } = await startTestUi(gatewayUrl);
		const first = await startRun(ui, { prompt: "say hello" });
		const sessionId = (await runFrames(ui, first)).at(-1)?.data.sessionId as string;

		const runId = await startRun(ui, {
			prompt: "create hello.ts",
			resume: sessionId,
			permissionMode: "approval-required",
		});
		const frames: Frame[] = [];
		let refused: { error: string; runningRunId: string } | undefined;
		for await (const frame of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(frame);
			if (frame.event !== "approval" || refused !== undefined) continue;
			const second = await post(`${ui.url}/api/runs`, { prompt: "again", resume: sessionId });
			expect(second.status).toBe(409);
			refused = (await second.json()) as { error: string; runningRunId: string };

			const queued = await post(`${ui.url}/api/runs/${runId}/messages`, { text: "also write bye.ts", mode: "followUp" });
			expect(queued.status).toBe(202);
			expect(await queued.json()).toMatchObject({ mode: "followUp" });
			expect((await post(`${ui.url}/api/runs/${runId}/messages`, { text: "  " })).status).toBe(400);
			expect((await post(`${ui.url}/api/runs/${runId}/messages`, { text: "hi", mode: "nope" })).status).toBe(400);
			await post(`${ui.url}/api/runs/${runId}/approvals/${frame.data.id}`, { decision: "allow" });
		}

		expect(refused?.runningRunId).toBe(runId);
		expect(frames.some((frame) => frame.event === "queue" && frame.data.text === "also write bye.ts")).toBe(true);
		expect(frames.at(-1)?.data.status).toBe("done");
		expect((await post(`${ui.url}/api/runs/${runId}/messages`, { text: "too late" })).status).toBe(409);

		const third = await post(`${ui.url}/api/runs`, { prompt: "again", resume: sessionId });
		expect(third.status).toBe(201);
		const thirdId = ((await third.json()) as { runId: string }).runId;
		expect([200, 409]).toContain((await post(`${ui.url}/api/runs/${thirdId}/cancel`, {})).status);
	});

	it("allows a tool for the rest of a session once the person says so", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns <= 2 ? writeStream() : textStream("done")));
		const { ui } = await startTestUi(gatewayUrl);
		const runId = await startRun(ui, { prompt: "create hello.ts", permissionMode: "approval-required" });

		// The second call of the same tool is allowed without an answer: the run never waits for one.
		const frames: Frame[] = [];
		let answered = false;
		for await (const frame of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(frame);
			if (frame.event !== "approval" || answered) continue;
			answered = true;
			await post(`${ui.url}/api/runs/${runId}/approvals/${frame.data.id}`, { decision: "allow", scope: "session" });
		}

		expect(frames.filter((frame) => frame.event === "approval")).toHaveLength(2);
		expect(frames.filter((frame) => frame.event === "approval-resolved").map((frame) => frame.data)).toEqual([
			{ id: expect.any(String), decision: "allow", scope: "session" },
			{ id: expect.any(String), decision: "allow", scope: "session", auto: true },
		]);
		expect(frames.at(-1)?.data.status).toBe("done");
	});

	it("tells a client that joins too late which frames it missed", async () => {
		const gatewayUrl = await startTestGateway(() => floodStream(2_100));
		const { ui } = await startTestUi(gatewayUrl);
		const runId = await startRun(ui, { prompt: "write a lot" });
		expect((await runFrames(ui, runId)).at(-1)?.data.status).toBe("done");

		const summary = (await (await fetch(`${ui.url}/api/runs/${runId}`)).json()) as {
			firstSeq: number;
			droppedThrough: number;
		};
		expect(summary.droppedThrough).toBeGreaterThan(1);
		expect(summary.firstSeq).toBe(summary.droppedThrough + 1);

		const late = await runFrames(ui, runId, "?since=1");
		expect(late[0]?.event).toBe("gap");
		expect(late[0]?.data).toEqual({ from: 2, to: summary.droppedThrough });
		expect(late[1]?.id).toBe(summary.droppedThrough + 1);
	});

	it("lists the models a run may name, and falls back to the one the server runs with", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui } = await startTestUi(gatewayUrl);
		const models = (await (await fetch(`${ui.url}/api/models`)).json()) as {
			default: string;
			source: string;
			models: { id: string; ownedBy: string }[];
		};
		expect(models.default).toBe("mock-anthropic");
		expect(models.source).toBe("gateway");
		expect(models.models.map((model) => model.id)).toContain("mock-anthropic");

		const { ui: offline } = await startTestUi("http://127.0.0.1:1");
		const fallback = (await (await fetch(`${offline.url}/api/models`)).json()) as {
			source: string;
			models: { id: string }[];
		};
		expect(fallback.source).toBe("configured");
		expect(fallback.models.map((model) => model.id)).toEqual(["mock-anthropic"]);
	});
});
