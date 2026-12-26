import { describe, expect, it } from "vitest";
import {
	ApiError,
	createClient,
	FrameError,
	httpTransport,
	parseRunEvent,
	SseParser,
	type SseFrame,
	type Transport,
} from "@anvil-agent/client-api";

/** A response whose body hands out the given chunks, one read at a time. */
function response(chunks: string[], status = 200): Response {
	const body = {
		getReader() {
			let index = 0;
			return {
				async read() {
					if (index >= chunks.length) return { done: true, value: undefined };
					return { done: false, value: new TextEncoder().encode(chunks[index++]) };
				},
				async cancel() {
					return undefined;
				},
			};
		},
	};
	return { ok: status < 400, status, statusText: "", body, text: async () => "" } as unknown as Response;
}

/** A fetch that answers with `answer` and remembers what it was asked. */
function fetchOf(answer: (url: string, init: RequestInit) => Response) {
	const asked: { url: string; init: RequestInit }[] = [];
	const fetch = (async (url: string, init: RequestInit) => {
		asked.push({ url, init });
		return answer(url, init);
	}) as unknown as typeof globalThis.fetch;
	return { asked, fetch };
}

/** A transport that remembers every call and answers with `answer`. */
function recorder(answer: unknown = {}) {
	const calls: { method: string; path: string; body: unknown }[] = [];
	const transport: Transport = {
		async json(method, path, body) {
			calls.push({ method, path, body });
			return answer;
		},
		async stream(path, since, onFrame) {
			calls.push({ method: "GET", path: `${path}?since=${since}`, body: undefined });
			onFrame({ id: 7, event: "text", data: '{"delta":"hi"}' });
		},
	};
	return { calls, transport };
}

describe("sse parser", () => {
	it("reads a frame the server sends whole", () => {
		const parser = new SseParser();
		expect(parser.push('id: 7\nevent: text\ndata: {"delta":"hi"}\n\n')).toEqual([
			{ id: 7, event: "text", data: '{"delta":"hi"}' },
		]);
		expect(parser.partial).toBe(false);
	});

	it("keeps a frame a chunk cut in half", () => {
		const parser = new SseParser();
		expect(parser.push("id: 3\nevent: te")).toEqual([]);
		expect(parser.partial).toBe(true);
		expect(parser.push("xt\ndata: {}\n")).toEqual([]);
		expect(parser.push("\n")).toEqual([{ id: 3, event: "text", data: "{}" }]);
		expect(parser.partial).toBe(false);
	});

	it("skips a comment and a frame without data", () => {
		const parser = new SseParser();
		expect(parser.push(": ping\n\n")).toEqual([]);
		expect(parser.push("id: 4\nevent: end\n\n")).toEqual([]);
		expect(parser.push("data: x\n\n")).toEqual([{ id: -1, event: "message", data: "x" }]);
	});

	it("joins data lines and takes carriage returns", () => {
		const parser = new SseParser();
		expect(parser.push("id: 5\r\nevent: domain\r\ndata: one\r\ndata: two\r\n\r\n")).toEqual([
			{ id: 5, event: "domain", data: "one\ntwo" },
		]);
	});

	it("reads an id that is not a number as none", () => {
		const parser = new SseParser();
		expect(parser.push("id: abc\ndata: x\n\n")).toEqual([{ id: -1, event: "message", data: "x" }]);
	});
});

describe("run events", () => {
	it("reads the frames of a run", () => {
		expect(parseRunEvent("text", '{"delta":"hi"}')).toEqual({ kind: "text", delta: "hi" });
		expect(parseRunEvent("tool", '{"phase":"start","toolCallId":"a","toolName":"read","args":{"path":"x"}}')).toEqual({
			kind: "tool-start",
			toolCallId: "a",
			toolName: "read",
			args: { path: "x" },
		});
		expect(
			parseRunEvent("tool", '{"phase":"end","toolCallId":"a","toolName":"read","result":"ok","isError":true,"durationMs":12}'),
		).toEqual({ kind: "tool-end", toolCallId: "a", toolName: "read", result: "ok", isError: true, durationMs: 12 });
		expect(parseRunEvent("domain", '{"type":"run.started","seq":1}')).toEqual({
			kind: "domain",
			type: "run.started",
			event: { type: "run.started", seq: 1 },
		});
		expect(parseRunEvent("end", '{"status":"done","sessionId":"s1"}')).toEqual({
			kind: "end",
			status: "done",
			sessionId: "s1",
		});
		expect(parseRunEvent("error", '{"message":"no"}')).toEqual({ kind: "error", message: "no" });
		expect(parseRunEvent("approval", '{"id":"a1","tool":"shell","effect":"write","params":{"cmd":"ls"}}')).toEqual({
			kind: "approval",
			approval: { id: "a1", tool: "shell", effect: "write", params: { cmd: "ls" } },
		});
		expect(parseRunEvent("ask", '{"id":"q1","question":"which?","choices":["a","b"]}')).toEqual({
			kind: "ask",
			ask: { id: "q1", question: "which?", choices: ["a", "b"] },
		});
		expect(parseRunEvent("queue", '{"id":"m1","text":"also this","mode":"steer"}')).toEqual({
			kind: "queue",
			message: { id: "m1", text: "also this", mode: "steer" },
		});
		expect(parseRunEvent("approval-resolved", '{"id":"a1","decision":"allow","scope":"session","auto":true}')).toEqual({
			kind: "approval-resolved",
			resolution: { id: "a1", decision: "allow", scope: "session", auto: true },
		});
		expect(parseRunEvent("gap", '{"from":2,"to":9}')).toEqual({ kind: "gap", gap: { from: 2, to: 9 } });
	});

	it("reads a frame it does not know and refuses one that is broken", () => {
		expect(parseRunEvent("ping", '{"n":1}')).toEqual({ kind: "other", event: "ping", data: { n: 1 } });
		expect(() => parseRunEvent("text", "not json")).toThrow(FrameError);
		expect(() => parseRunEvent("text", '{"delta":7}')).toThrow(FrameError);
		expect(() => parseRunEvent("end", '{"status":"gone"}')).toThrow(FrameError);
		expect(() => parseRunEvent("gap", '{"from":2}')).toThrow(FrameError);
		expect(() => parseRunEvent("queue", '{"id":"m1","text":"x","mode":"later"}')).toThrow(FrameError);
		expect(() => parseRunEvent("approval-resolved", '{"id":"a1","decision":"maybe","scope":"once"}')).toThrow(FrameError);
	});
});

describe("http transport", () => {
	it("asks the server with the token it was given", async () => {
		const { asked, fetch } = fetchOf(() => response([]));
		const transport = httpTransport({ base: "http://127.0.0.1:8788/", token: "secret", fetch });
		// The response has no text, so the answer is null; what matters here is what was asked.
		await transport.json("POST", "/api/runs/r1/cancel", undefined);
		expect(asked[0]?.url).toBe("http://127.0.0.1:8788/api/runs/r1/cancel");
		expect(asked[0]?.init.method).toBe("POST");
		expect((asked[0]?.init.headers as Record<string, string>).authorization).toBe("Bearer secret");
		expect(asked[0]?.init.body).toBe("{}");
	});

	it("refuses with the status and the message the server sent", async () => {
		const refused = {
			ok: false,
			status: 409,
			statusText: "Conflict",
			text: async () => '{"error":"session s1 is already running","runningRunId":"r2"}',
		} as unknown as Response;
		const { fetch } = fetchOf(() => refused);
		const transport = httpTransport({ base: "http://127.0.0.1:8788", fetch });
		const error = (await transport
			.json("POST", "/api/runs/r1/cancel")
			.catch((cause: unknown) => cause)) as ApiError;
		expect(error).toBeInstanceOf(ApiError);
		expect(error.status).toBe(409);
		expect(error.message).toBe("session s1 is already running");
		expect(error.body).toEqual({ error: "session s1 is already running", runningRunId: "r2" });
	});

	it("sends a PUT with a JSON body and its content type", async () => {
		const answered = { ok: true, status: 200, statusText: "OK", text: async () => '{"applied":true}' } as unknown as Response;
		const { asked, fetch } = fetchOf(() => answered);
		const transport = httpTransport({ base: "http://127.0.0.1:8788", token: "secret", fetch });
		const input = { route: "weighted", cooldownSeconds: 10, accounts: [{ id: "a", models: ["m"] }] };
		expect(await transport.json("PUT", "/api/gateway/config", input)).toEqual({ applied: true });
		expect(asked[0]?.url).toBe("http://127.0.0.1:8788/api/gateway/config");
		expect(asked[0]?.init.method).toBe("PUT");
		const headers = asked[0]?.init.headers as Record<string, string>;
		expect(headers["content-type"]).toBe("application/json");
		expect(headers.authorization).toBe("Bearer secret");
		expect(asked[0]?.init.body).toBe(JSON.stringify(input));
	});

	it("sends a GET without a body or content type", async () => {
		const { asked, fetch } = fetchOf(() => response(['{"ok":true}']));
		const transport = httpTransport({ base: "http://127.0.0.1:8788", fetch });
		await transport.json("GET", "/api/gateway/config", { ignored: true });
		expect(asked[0]?.init.method).toBe("GET");
		expect((asked[0]?.init.headers as Record<string, string>)["content-type"]).toBeUndefined();
		expect(asked[0]?.init.body).toBeUndefined();
	});

	it("sends a DELETE without a body or content type", async () => {
		const answered = { ok: true, status: 200, statusText: "OK", text: async () => '{"ok":true}' } as unknown as Response;
		const { asked, fetch } = fetchOf(() => answered);
		const transport = httpTransport({ base: "http://127.0.0.1:8788", token: "secret", fetch });
		expect(await transport.json("DELETE", "/api/projects/p1")).toEqual({ ok: true });
		expect(asked[0]?.url).toBe("http://127.0.0.1:8788/api/projects/p1");
		expect(asked[0]?.init.method).toBe("DELETE");
		const headers = asked[0]?.init.headers as Record<string, string>;
		expect(headers["content-type"]).toBeUndefined();
		expect(headers.authorization).toBe("Bearer secret");
		expect(asked[0]?.init.body).toBeUndefined();
	});

	it("reads the frames of a stream from the sequence it was given", async () => {
		const { asked, fetch } = fetchOf(() =>
			response(['id: 4\nevent: text\ndata: {"delta":"hi"}\n\n', "id: 5\nevent: end\ndata: {}\n\n"]),
		);
		const transport = httpTransport({ base: "http://127.0.0.1:8788", fetch });
		const frames: SseFrame[] = [];
		await transport.stream("/api/runs/r1/stream", 3, (frame) => frames.push(frame), new AbortController().signal);
		expect(asked[0]?.url).toBe("http://127.0.0.1:8788/api/runs/r1/stream?since=3");
		expect(frames).toEqual([
			{ id: 4, event: "text", data: '{"delta":"hi"}' },
			{ id: 5, event: "end", data: "{}" },
		]);
	});
});

describe("control client", () => {
	it("asks the routes that take no name by their paths", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.runs();
		await client.runHistory();
		await client.sessions();
		await client.jobs();
		await client.schedule();
		await client.gatewayHealth();
		expect(calls.map((call) => call.path)).toEqual([
			"/api/runs",
			"/api/runs/history",
			"/api/sessions",
			"/api/jobs",
			"/api/schedule",
			"/api/gateway/health",
		]);
	});

	it("builds the paths of the routes that take a name", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.checkpoints("s 1");
		await client.files("src/main.ts");
		await client.jobLog("j1");
		expect(calls.map((call) => call.path)).toEqual([
			"/api/checkpoints?session=s%201",
			"/api/files?path=src%2Fmain.ts",
			"/api/jobs/j1/log",
		]);
	});

	it("sends no answer as an empty body and an answer as it is", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.answerAsk("r1", "q1");
		await client.answerAsk("r1", "q1", "yes");
		expect(calls[0]?.path).toBe("/api/runs/r1/asks/q1");
		expect(calls[0]?.body).toEqual({});
		expect(calls[1]?.body).toEqual({ answer: "yes" });
	});

	it("sends the decision of an approval and the name of an undo", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.answerApproval("r1", "a1", "deny");
		await client.answerApproval("r1", "a2", "allow", { scope: "session", comment: "fine" });
		await client.undoCheckpoint("s1", "c1");
		expect(calls[0]?.path).toBe("/api/runs/r1/approvals/a1");
		expect(calls[0]?.body).toEqual({ decision: "deny" });
		expect(calls[1]?.body).toEqual({ decision: "allow", scope: "session", comment: "fine" });
		expect(calls[2]?.path).toBe("/api/checkpoints/undo");
		expect(calls[2]?.body).toEqual({ session: "s1", id: "c1" });
	});

	it("queues a message on a run and reads a session's branch and the models", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.sendMessage("r1", "also this");
		await client.sendMessage("r1", "and this", "followUp");
		await client.sessionTranscript("s 1");
		await client.sessionTranscript("s1", "e2");
		await client.models();
		expect(calls.map((call) => call.path)).toEqual([
			"/api/runs/r1/messages",
			"/api/runs/r1/messages",
			"/api/sessions/s%201/transcript",
			"/api/sessions/s1/transcript?entry=e2",
			"/api/models",
		]);
		expect(calls[0]?.body).toEqual({ text: "also this" });
		expect(calls[1]?.body).toEqual({ text: "and this", mode: "followUp" });
	});

	it("renames a session through the POST alias with the title as its body", async () => {
		const renamed = {
			session: {
				id: "s1",
				file: "/w/.anvil/sessions/s1.jsonl",
				title: "New name",
				cwd: "/w",
				entries: 2,
				messages: 0,
				updatedAt: 5,
			},
		};
		const { calls, transport } = recorder(renamed);
		const client = createClient(transport);
		expect(await client.renameSession("s 1", "New name")).toEqual(renamed);
		expect(calls).toEqual([{ method: "POST", path: "/api/sessions/s%201/rename", body: { title: "New name" } }]);
	});

	it("stops a run and a job without a body of their own", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.cancelRun("r1");
		await client.cancelJob("j1");
		expect(calls[0]).toEqual({ method: "POST", path: "/api/runs/r1/cancel", body: undefined });
		expect(calls[1]).toEqual({ method: "POST", path: "/api/jobs/j1/cancel", body: undefined });
	});

	it("turns the frames of a run into events", async () => {
		const { transport } = recorder();
		const client = createClient(transport);
		const seen: unknown[] = [];
		await client.followRun("r1", 0, (event, seq) => seen.push([seq, event]), new AbortController().signal);
		expect(seen).toEqual([[7, { kind: "text", delta: "hi" }]]);
	});

	it("reads the gateway config and the routable agents", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.gatewayConfig();
		await client.gatewayAgents();
		expect(calls).toEqual([
			{ method: "GET", path: "/api/gateway/config", body: undefined },
			{ method: "GET", path: "/api/gateway/agents", body: undefined },
		]);
	});

	it("saves the gateway config with a PUT, routing groups included", async () => {
		const { calls, transport } = recorder({ config: {}, applied: true });
		const client = createClient(transport);
		const input = {
			route: "weighted",
			cooldownSeconds: 15,
			accounts: [
				{
					id: "anthropic",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["claude-sonnet-4-5"],
					apiKeyEnv: "ANTHROPIC_API_KEY",
				},
			],
			groups: [
				{
					name: "fast",
					targets: [
						{ account: "anthropic", model: "claude-sonnet-4-5" },
						{ account: "anthropic", model: "claude-haiku-4-5" },
					],
				},
			],
		};
		await client.saveGatewayConfig(input);
		expect(calls).toEqual([{ method: "PUT", path: "/api/gateway/config", body: input }]);
	});

	it("routes, restores and reloads through the gateway routes", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.routeGatewayAgent("claude", "claude-sonnet-4-5");
		await client.routeGatewayAgent("co dex", "m 1");
		await client.restoreGatewayAgent("gemini");
		await client.reloadGateway();
		expect(calls).toEqual([
			{ method: "POST", path: "/api/gateway/agents/claude/route", body: { model: "claude-sonnet-4-5" } },
			{ method: "POST", path: "/api/gateway/agents/co%20dex/route", body: { model: "m 1" } },
			{ method: "POST", path: "/api/gateway/agents/gemini/restore", body: undefined },
			{ method: "POST", path: "/api/gateway/reload", body: undefined },
		]);
	});

	it("starts a run through a configured outside agent and lists the agents", async () => {
		const { calls, transport } = recorder({ agents: [{ name: "claude", description: "Claude Code over ACP" }] });
		const client = createClient(transport);
		await client.startRun({ prompt: "fix the tests", agent: "claude", permissionMode: "approval-required" });
		const listed = await client.agents();
		expect(listed).toEqual({ agents: [{ name: "claude", description: "Claude Code over ACP" }] });
		expect(calls).toEqual([
			{
				method: "POST",
				path: "/api/runs",
				body: { prompt: "fix the tests", agent: "claude", permissionMode: "approval-required" },
			},
			{ method: "GET", path: "/api/agents", body: undefined },
		]);
	});

	it("lists, opens, selects and removes projects", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.projects();
		await client.openProject("C:\\work\\app");
		await client.selectProject("abc123");
		await client.removeProject("id with space");
		expect(calls).toEqual([
			{ method: "GET", path: "/api/projects", body: undefined },
			{ method: "POST", path: "/api/projects", body: { path: "C:\\work\\app" } },
			{ method: "POST", path: "/api/projects/select", body: { id: "abc123" } },
			{ method: "DELETE", path: "/api/projects/id%20with%20space", body: undefined },
		]);
	});

	it("reads onboarding and applies a provider choice", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.onboarding();
		await client.applyOnboarding({ providerIds: ["p1", "p2"], agents: ["codex"], model: "m" });
		expect(calls).toEqual([
			{ method: "GET", path: "/api/onboarding", body: undefined },
			{
				method: "POST",
				path: "/api/onboarding/apply",
				body: { providerIds: ["p1", "p2"], agents: ["codex"], model: "m" },
			},
		]);
	});

	it("adds and installs a known outside agent", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.addAgent("codex");
		await client.installAgent("claude");
		expect(calls).toEqual([
			{ method: "POST", path: "/api/agents/add", body: { name: "codex" } },
			{ method: "POST", path: "/api/agents/install", body: { name: "claude" } },
		]);
	});

	it("reads the needs-you inbox", async () => {
		const answer = {
			items: [
				{ id: "a1", kind: "approval", runId: "r1", sessionId: "s1", tool: "write", effect: "write", at: 5 },
				{ id: "q1", kind: "ask", runId: "r2", question: "which one?", choices: ["a", "b"], at: 6 },
				{ id: "r3", kind: "finished", runId: "r3", title: "Fix the tests", at: 7 },
			],
		};
		const { calls, transport } = recorder(answer);
		const client = createClient(transport);
		expect(await client.needsYou()).toEqual(answer);
		expect(calls).toEqual([{ method: "GET", path: "/api/needs-you", body: undefined }]);
	});

	it("removes a queued message from a run", async () => {
		const { calls, transport } = recorder({ ok: true });
		const client = createClient(transport);
		await client.removeQueuedMessage("r 1", "m/2");
		expect(calls).toEqual([{ method: "DELETE", path: "/api/runs/r%201/queue/m%2F2", body: undefined }]);
	});

	it("applies onboarding with a pool choice and with agents only", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.applyOnboarding({ providerIds: ["p1"], agents: ["claude"], model: "m", pool: false });
		await client.applyOnboarding({ providerIds: [], agents: ["claude"] });
		expect(calls).toEqual([
			{
				method: "POST",
				path: "/api/onboarding/apply",
				body: { providerIds: ["p1"], agents: ["claude"], model: "m", pool: false },
			},
			{ method: "POST", path: "/api/onboarding/apply", body: { providerIds: [], agents: ["claude"] } },
		]);
	});

	it("reads the adapter and docs fields of an agent list", async () => {
		const agents = [
			{
				name: "claude",
				title: "Claude Code",
				configured: false,
				installed: false,
				adapterInstalled: false,
				cliInstalled: true,
				docs: "https://example.test/claude",
			},
		];
		const { transport } = recorder({ agents });
		const client = createClient(transport);
		expect(await client.agents()).toEqual({ agents });
	});

	it("keeps the gateway pool routes and passes an optional account id", async () => {
		const { calls, transport } = recorder();
		const client = createClient(transport);
		await client.gatewayUsage();
		await client.gatewayPool();
		await client.refreshPool();
		await client.refreshPool("acct-a");
		expect(calls).toEqual([
			{ method: "GET", path: "/api/gateway/usage", body: undefined },
			{ method: "GET", path: "/api/gateway/pool", body: undefined },
			{ method: "POST", path: "/api/gateway/pool/refresh", body: {} },
			{ method: "POST", path: "/api/gateway/pool/refresh", body: { id: "acct-a" } },
		]);
	});

	it("reads git status for the workspace and for a session", async () => {
		const status = { repo: true, branch: "anvil/session-abc", worktree: true, clean: false, changed: [] };
		const { calls, transport } = recorder(status);
		const client = createClient(transport);
		expect(await client.gitStatus()).toEqual(status);
		expect(await client.gitStatus("s 1")).toEqual(status);
		expect(calls).toEqual([
			{ method: "GET", path: "/api/git/status", body: undefined },
			{ method: "GET", path: "/api/git/status?session=s%201", body: undefined },
		]);
	});

	it("commits, pushes and opens a pull request through the git routes", async () => {
		const { calls, transport } = recorder({ ok: true });
		const client = createClient(transport);
		await client.gitCommit("fix the tests");
		await client.gitCommit("fix the tests", "s1");
		await client.gitPush();
		await client.gitPush("s1");
		await client.gitPr({ title: "Fix the tests", body: "Details", session: "s1" });
		await client.gitPr({ title: "Draft", base: "develop", draft: true });
		await client.gitPr({});
		await client.suggestCommitMessage("s1");
		await client.suggestCommitMessage();
		expect(calls).toEqual([
			{ method: "POST", path: "/api/git/commit", body: { message: "fix the tests" } },
			{ method: "POST", path: "/api/git/commit", body: { message: "fix the tests", session: "s1" } },
			{ method: "POST", path: "/api/git/push", body: {} },
			{ method: "POST", path: "/api/git/push", body: { session: "s1" } },
			{ method: "POST", path: "/api/git/pr", body: { title: "Fix the tests", body: "Details", session: "s1" } },
			{ method: "POST", path: "/api/git/pr", body: { title: "Draft", base: "develop", draft: true } },
			{ method: "POST", path: "/api/git/pr", body: {} },
			{ method: "POST", path: "/api/git/commit-message", body: { session: "s1" } },
			{ method: "POST", path: "/api/git/commit-message", body: {} },
		]);
	});

	it("runs a terminal command in the workspace or in a session", async () => {
		const result = { ok: true, exitCode: 0, output: "hi\n", durationMs: 12, cwd: "/work/app" };
		const { calls, transport } = recorder(result);
		const client = createClient(transport);
		expect(await client.runTerminal({ command: "git status" })).toEqual(result);
		await client.runTerminal({ command: "ls", session: "s1", timeoutMs: 5000 });
		expect(calls).toEqual([
			{ method: "POST", path: "/api/terminal/run", body: { command: "git status" } },
			{ method: "POST", path: "/api/terminal/run", body: { command: "ls", session: "s1", timeoutMs: 5000 } },
		]);
	});

	it("adds, switches and removes schedule entries", async () => {
		const schedule = {
			entries: [{ id: "nightly", prompt: "run the tests", every: "1d", enabled: true, nextRunAt: "2026-12-27T00:00:00.000Z" }],
		};
		const { calls, transport } = recorder(schedule);
		const client = createClient(transport);
		const entry = { id: "nightly", prompt: "run the tests", every: "1d", model: "m1", permission: "plan" };
		expect(await client.scheduleAdd(entry)).toEqual(schedule);
		expect(await client.scheduleSetEnabled("nightly", false)).toEqual(schedule);
		expect(await client.scheduleRemove("night ly")).toEqual(schedule);
		expect(calls).toEqual([
			{ method: "POST", path: "/api/schedule", body: entry },
			{ method: "POST", path: "/api/schedule/nightly/enabled", body: { enabled: false } },
			{ method: "DELETE", path: "/api/schedule/night%20ly", body: undefined },
		]);
	});

	it("starts a run in a new worktree when asked", async () => {
		const { calls, transport } = recorder({ runId: "r1" });
		const client = createClient(transport);
		await client.startRun({ prompt: "fix it", worktree: true });
		await client.startRun({ prompt: "continue", fork: "s1", forkEntry: "e2" });
		expect(calls).toEqual([
			{ method: "POST", path: "/api/runs", body: { prompt: "fix it", worktree: true } },
			{ method: "POST", path: "/api/runs", body: { prompt: "continue", fork: "s1", forkEntry: "e2" } },
		]);
	});
});
