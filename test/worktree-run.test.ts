import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { startUi, type UiServer } from "@anvil-agent/ui";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

const servers: Server[] = [];
const uis: UiServer[] = [];
const created: string[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))));
	for (const dir of created.splice(0).reverse()) {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
});

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout;
}

async function tempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	created.push(dir);
	// On Windows `mkdtemp` can hand back an 8.3 short path while git reports the long one; use the long one throughout.
	return realpathSync.native(dir);
}

/**
 * A repository with one commit on `main`, `a.txt`, and an `.anvil/.gitignore` hiding the session and
 * worktree directories the way an initialized project does. Checkpoints are deliberately not ignored:
 * a worktree run must not leave any internal state in its checkout.
 */
async function repository(): Promise<string> {
	const repo = await tempDir("anvil-worktree-run-repo-");
	git(repo, "init", "-q", "-b", "main");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	git(repo, ...IDENTITY, "config", "core.autocrlf", "false");
	await writeFile(join(repo, "a.txt"), "one\ntwo\n", "utf8");
	await mkdir(join(repo, ".anvil"), { recursive: true });
	await writeFile(join(repo, ".anvil", ".gitignore"), "sessions/\nworktrees/\n", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
	return repo;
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

/** One turn that asks for a write; the next turn answers with text. */
function writeStream(path = "hello.ts", content = "hi"): Response {
	const partial = JSON.stringify(JSON.stringify({ path, content }));
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${partial}}}\n\n`,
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

async function startWorktreeUi(gatewayUrl: string, cwd: string): Promise<UiServer> {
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

interface Frame {
	event: string;
	data: any;
}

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
			const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "message";
			const data = /^data: (.*)$/m.exec(raw)?.[1] ?? "null";
			yield { event, data: JSON.parse(data) };
			index = buffer.indexOf("\n\n");
		}
	}
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function runFrames(ui: UiServer, runId: string): Promise<Frame[]> {
	const response = await fetch(`${ui.url}/api/runs/${runId}/stream`);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const frames: Frame[] = [];
	for await (const frame of framesOf(response)) frames.push(frame);
	return frames;
}

describe("worktree-per-run", { timeout: 60_000 }, () => {
	it("runs the prompt in a fresh worktree on an anvil branch and reports its status and changes", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const repo = await repository();
		const ui = await startWorktreeUi(gatewayUrl, repo);

		const created = await post(`${ui.url}/api/runs`, { prompt: "create hello.ts", worktree: true });
		expect(created.status).toBe(201);
		const runId = ((await created.json()) as { runId: string }).runId;
		const frames = await runFrames(ui, runId);
		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("done");
		const sessionId = frames.at(-1)?.data.sessionId as string;
		expect(typeof sessionId).toBe("string");

		// The run summary and the result frame both name the worktree.
		const summary = (await (await fetch(`${ui.url}/api/runs/${runId}`)).json()) as {
			worktree?: { name: string; path: string; branch: string };
		};
		const worktree = summary.worktree;
		expect(worktree).toBeDefined();
		expect(worktree?.name).toMatch(/^session-[a-z0-9-]+$/);
		expect(worktree?.branch).toBe(`anvil/${worktree?.name}`);
		expect(worktree?.path).toBe(join(repo, ".anvil", "worktrees", worktree?.name ?? ""));
		expect(frames.find((frame) => frame.event === "result")?.data.worktree).toEqual(worktree);

		// The worktree exists under `<repo>/.anvil/worktrees/` on its own anvil/... branch.
		expect(existsSync(worktree?.path ?? "")).toBe(true);
		expect(git(worktree?.path ?? "", "branch", "--show-current").trim()).toBe(worktree?.branch);

		// The session records the worktree as its cwd, and still lives in the project's session directory.
		const transcript = (await (await fetch(`${ui.url}/api/sessions/${sessionId}/transcript`)).json()) as { cwd: string };
		expect(transcript.cwd).toBe(worktree?.path);
		const sessions = (await (await fetch(`${ui.url}/api/sessions`)).json()) as { id: string; cwd: string }[];
		expect(sessions.find((entry) => entry.id === sessionId)?.cwd).toBe(worktree?.path);

		// The file the run wrote lands in the worktree, not in the main checkout.
		expect(await readFile(join(worktree?.path ?? "", "hello.ts"), "utf8")).toBe("hi");
		expect(existsSync(join(repo, "hello.ts"))).toBe(false);

		// The git status of the session shows the change on the worktree's branch, with no internal state.
		const status = (await (await fetch(`${ui.url}/api/git/status?session=${sessionId}`)).json()) as {
			repo: boolean;
			root?: string;
			branch?: string;
			worktree?: boolean;
			clean?: boolean;
			changed?: { path: string; status: string; added: number; removed: number }[];
		};
		expect(status).toMatchObject({ repo: true, root: worktree?.path, branch: worktree?.branch, worktree: true, clean: false });
		expect(status.changed).toEqual([{ path: "hello.ts", status: "untracked", added: 1, removed: 0 }]);

		// Committing the session commits in the worktree; the main checkout is untouched.
		const committed = await post(`${ui.url}/api/git/commit`, { message: "add hello", session: sessionId });
		expect(committed.status).toBe(200);
		expect(await committed.json()).toMatchObject({ ok: true, committed: true, branch: worktree?.branch });
		expect(git(worktree?.path ?? "", "log", "-1", "--pretty=%s").trim()).toBe("add hello");
		expect(existsSync(join(repo, "hello.ts"))).toBe(false);
		expect(git(repo, "status", "--porcelain").trim()).toBe("");
	});

	it("keeps a resumed thread in its worktree on later messages and honours a chosen title", async () => {
		let calls = 0;
		const gatewayUrl = await startTestGateway(() => {
			calls += 1;
			if (calls === 1) return writeStream();
			if (calls === 3) return writeStream("second.txt", "two");
			return textStream("done");
		});
		const repo = await repository();
		const ui = await startWorktreeUi(gatewayUrl, repo);

		const created = await post(`${ui.url}/api/runs`, { prompt: "create hello.ts", worktree: true, title: "Hello worktree" });
		expect(created.status).toBe(201);
		const runId = ((await created.json()) as { runId: string }).runId;
		const firstFrames = await runFrames(ui, runId);
		expect(firstFrames.at(-1)?.data.status).toBe("done");
		const sessionId = firstFrames.at(-1)?.data.sessionId as string;
		const summary = (await (await fetch(`${ui.url}/api/runs/${runId}`)).json()) as { worktree: { path: string } };
		const worktreePath = summary.worktree.path;

		const sessions = (await (await fetch(`${ui.url}/api/sessions`)).json()) as { id: string; title?: string }[];
		expect(sessions.find((entry) => entry.id === sessionId)?.title).toBe("Hello worktree");

		// A later message without the worktree flag continues in the same worktree.
		const followUp = await post(`${ui.url}/api/runs`, { prompt: "write second.txt", resume: sessionId });
		expect(followUp.status).toBe(201);
		const followRunId = ((await followUp.json()) as { runId: string }).runId;
		const followFrames = await runFrames(ui, followRunId);
		expect(followFrames.at(-1)?.event).toBe("end");
		expect(followFrames.at(-1)?.data.status).toBe("done");

		expect(await readFile(join(worktreePath, "second.txt"), "utf8")).toBe("two");
		expect(existsSync(join(repo, "second.txt"))).toBe(false);
		const transcript = (await (await fetch(`${ui.url}/api/sessions/${sessionId}/transcript`)).json()) as {
			cwd: string;
			title?: string;
		};
		expect(transcript.cwd).toBe(worktreePath);
		expect(transcript.title).toBe("Hello worktree");
	});

	it("refuses worktrees for outside agents and in a workspace that is not a git repository", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const repo = await repository();
		const ui = await startWorktreeUi(gatewayUrl, repo);

		const outside = await post(`${ui.url}/api/runs`, { prompt: "hi", worktree: true, agent: "claude" });
		expect(outside.status).toBe(400);
		expect(await outside.json()).toEqual({ error: "worktrees are only for Anvil's own agent" });

		const badFlag = await post(`${ui.url}/api/runs`, { prompt: "hi", worktree: "yes" });
		expect(badFlag.status).toBe(400);

		const plain = await tempDir("anvil-worktree-run-plain-");
		const plainUi = await startWorktreeUi(gatewayUrl, plain);
		const notRepo = await post(`${plainUi.url}/api/runs`, { prompt: "hi", worktree: true });
		expect(notRepo.status).toBe(400);
		expect(await notRepo.json()).toEqual({ error: "this workspace is not a git repository" });

		// Nothing was started for any of the refused requests.
		expect(await (await fetch(`${ui.url}/api/runs`)).json()).toEqual([]);
		expect(await (await fetch(`${plainUi.url}/api/runs`)).json()).toEqual([]);
		expect(existsSync(join(repo, ".anvil", "worktrees"))).toBe(false);
	});
});
