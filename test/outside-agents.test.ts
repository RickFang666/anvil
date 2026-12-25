import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parseOutsideAgents, promptOutsideAgent, type OutsideAgentConfig } from "@anvil-agent/acp-client";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { AssistantMessage } from "@anvil-agent/llm";
import type { ApprovalRequest, PermissionMode } from "@anvil-agent/policy";
import { runPrompt } from "@anvil-agent/server";
import { listSessions, loadExport } from "@anvil-agent/session";
import { listWorktrees, removeWorktree } from "@anvil-agent/worktrees";

const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));
const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
	);
});

function fakeAgent(env: Record<string, string> = {}): OutsideAgentConfig {
	return { command: process.execPath, args: [AGENT], env };
}

async function workspace(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-outside-"));
}

function prompt(cwd: string, mode: PermissionMode, env: Record<string, string> = {}) {
	return promptOutsideAgent({ agent: fakeAgent(env), cwd, prompt: "edit outside.txt", mode });
}

/** Whether a process has gone, allowing a moment for the kill to land. */
async function gone(pid: number): Promise<boolean> {
	for (let attempt = 0; attempt < 40; attempt++) {
		try {
			process.kill(pid, 0);
		} catch {
			return true;
		}
		await new Promise((settled) => setTimeout(settled, 50));
	}
	return false;
}

/** Waits for a file to show up, so a test acts on what the agent did rather than on the clock. */
async function appears(path: string): Promise<void> {
	for (let attempt = 0; attempt < 400; attempt++) {
		if (existsSync(path)) return;
		await new Promise((settled) => setTimeout(settled, 25));
	}
	throw new Error(`${path} never appeared`);
}

describe("outside agents over ACP", () => {
	it("streams the agent's words, reports its tool calls and lets it write through the client", async () => {
		const cwd = await workspace();
		const deltas: string[] = [];
		const result = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			onTextDelta: (delta) => deltas.push(delta),
		});

		expect(result.error).toBeUndefined();
		expect(result.stopReason).toBe("end_turn");
		expect(result.sessionId).toBe("outside-1");
		expect(result.text).toBe("hello world");
		expect(deltas).toEqual(["hello ", "world"]);
		expect(result.toolCalls).toEqual([
			{ id: "call-1", title: "Edit outside.txt", kind: "edit", status: "completed" },
		]);
		expect(result.permissions).toEqual([
			{ title: "Edit outside.txt", effect: "write", decision: "allow" },
			{ title: `Write ${join(cwd, "outside.txt")}`, effect: "write", decision: "allow" },
		]);
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");
	}, 30_000);

	it("reports every tool call and every permission while the turn runs", async () => {
		const cwd = await workspace();
		const calls: string[] = [];
		const permissions: string[] = [];
		const result = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			onToolCall: (call) => calls.push(`${call.id} ${call.title} ${call.status}`),
			onToolCallUpdate: (call) => calls.push(`${call.id} ${call.status}`),
			onPermission: (permission) => permissions.push(`${permission.title} ${permission.decision}`),
		});

		expect(result.error).toBeUndefined();
		expect(calls).toEqual(["call-1 Edit outside.txt pending", "call-1 completed"]);
		expect(permissions).toEqual(["Edit outside.txt allow", `Write ${join(cwd, "outside.txt")} allow`]);
	}, 30_000);

	it("refuses a write in read-only mode, even when the agent asks for no permission", async () => {
		const cwd = await workspace();
		const result = await prompt(cwd, "read-only", { FAKE_ACP_SKIP_PERMISSION: "1" });

		expect(result.error).toBeUndefined();
		expect(result.text).toBe("hello no write");
		expect(result.permissions).toEqual([]);
		expect(result.toolCalls[0]?.status).toBe("failed");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
	}, 30_000);

	it("asks the delegating run's approver when the mode does not allow a call on its own", async () => {
		const cwd = await workspace();
		const asked: ApprovalRequest[] = [];
		const denied = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "approval-required",
			approve: (request) => {
				asked.push(request);
				return "deny";
			},
		});
		expect(denied.permissions).toEqual([{ title: "Edit outside.txt", effect: "write", decision: "deny" }]);
		expect(denied.text).toBe("hello no write");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		expect(asked).toEqual([
			{ tool: "edit", effect: "write", mode: "approval-required", params: { path: "outside.txt" } },
		]);

		const allowedAsks: ApprovalRequest[] = [];
		const allowed = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "approval-required",
			approve: (request) => {
				allowedAsks.push(request);
				return "allow";
			},
		});
		expect(allowed.permissions[0]?.decision).toBe("allow");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");
		// The agent asked once and was allowed; the write through the client is asked about as well.
		expect(allowedAsks).toEqual([
			{ tool: "edit", effect: "write", mode: "approval-required", params: { path: "outside.txt" } },
			{
				tool: "write",
				effect: "write",
				mode: "approval-required",
				params: { path: join(cwd, "outside.txt"), content: "written by the outside agent" },
			},
		]);
	}, 30_000);

	it("refuses a write in approval-required mode when the run has no approver", async () => {
		const cwd = await workspace();
		const result = await prompt(cwd, "approval-required", { FAKE_ACP_SKIP_PERMISSION: "1" });

		expect(result.text).toBe("hello no write");
		expect(result.permissions).toEqual([
			{ title: `Write ${join(cwd, "outside.txt")}`, effect: "write", decision: "deny" },
		]);
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
	}, 30_000);

	it("allows reads and refuses commands in auto-edit mode", async () => {
		const cwd = await workspace();
		const read = await prompt(cwd, "auto-edit", { FAKE_ACP_KIND: "read" });
		expect(read.permissions).toEqual([
			{ title: "Edit outside.txt", effect: "read", decision: "allow" },
			{ title: `Write ${join(cwd, "outside.txt")}`, effect: "write", decision: "allow" },
		]);

		const execute = await prompt(cwd, "auto-edit", { FAKE_ACP_KIND: "execute" });
		expect(execute.permissions).toEqual([{ title: "Edit outside.txt", effect: "execute", decision: "deny" }]);
	}, 30_000);

	it("runs a command the agent asks for, and reports what it printed and how it ended", async () => {
		const cwd = await workspace();
		const result = await promptOutsideAgent({
			agent: fakeAgent({
				FAKE_ACP_SKIP_PERMISSION: "1",
				FAKE_ACP_TERMINAL: "process.stdout.write('out'); process.stderr.write('err'); process.exit(3)",
			}),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
		});

		expect(result.error).toBeUndefined();
		expect(result.text).toBe('hello world[outerr|false|{"exitCode":3}]');
		expect(result.permissions).toEqual([
			{ title: `Write ${join(cwd, "outside.txt")}`, effect: "write", decision: "allow" },
			{ title: expect.stringContaining("-e"), effect: "execute", decision: "allow" },
		]);
	}, 30_000);

	it("asks the delegating run before a command, and refuses one in read-only mode", async () => {
		const cwd = await workspace();
		const asked: ApprovalRequest[] = [];
		const script = "process.stdout.write('hi')";
		const denied = await promptOutsideAgent({
			agent: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1", FAKE_ACP_TERMINAL: script }),
			cwd,
			prompt: "edit outside.txt",
			mode: "approval-required",
			approve: (request) => {
				asked.push(request);
				return "deny";
			},
		});
		expect(asked).toContainEqual({
			tool: "bash",
			effect: "execute",
			mode: "approval-required",
			params: { command: process.execPath, args: ["-e", script], cwd },
		});
		expect(denied.text).toContain("terminal failed: the run that delegated refused this command");
		expect(denied.permissions).toContainEqual({
			title: expect.stringContaining("-e"),
			effect: "execute",
			decision: "deny",
		});

		const readOnly = await prompt(cwd, "read-only", { FAKE_ACP_SKIP_PERMISSION: "1", FAKE_ACP_TERMINAL: script });
		expect(readOnly.text).toContain("terminal failed: this client runs no commands in read-only mode");
		expect(readOnly.permissions.some((permission) => permission.effect === "execute")).toBe(false);
	}, 30_000);

	it("stops a command the run abandons", async () => {
		const cwd = await workspace();
		const controller = new AbortController();
		const pending = promptOutsideAgent({
			agent: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1", FAKE_ACP_TERMINAL_HANG: "1" }),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			signal: controller.signal,
		});
		await appears(join(cwd, "pid.txt"));
		controller.abort();
		const result = await pending;

		expect(result.stopReason).toBe("cancelled");
		const pid = Number(await readFile(join(cwd, "pid.txt"), "utf8"));
		expect(pid).toBeGreaterThan(0);
		expect(await gone(pid)).toBe(true);
	}, 30_000);

	it("reads files the agent asks for, whole and as a line range", async () => {
		const cwd = await workspace();
		await writeFile(join(cwd, "readme.txt"), "one\ntwo\nthree", "utf8");
		const result = await prompt(cwd, "read-only", { FAKE_ACP_READ: "readme.txt" });

		expect(result.error).toBeUndefined();
		expect(result.text).toBe("hello one\ntwo\nthree|two|no write");
	}, 30_000);

	it("refuses an agent that speaks another version of the protocol", async () => {
		const cwd = await workspace();
		const result = await prompt(cwd, "full-access", { FAKE_ACP_VERSION: "2" });

		expect(result.stopReason).toBe("error");
		expect(result.error).toContain("the agent speaks ACP version 2");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
	}, 30_000);

	it("reports an agent that cannot be started", async () => {
		const cwd = await workspace();
		const result = await promptOutsideAgent({
			agent: { command: "anvil-no-such-agent" },
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
		});

		expect(result.stopReason).toBe("error");
		expect(result.error).toContain("anvil-no-such-agent");
	}, 30_000);

	it("reports an agent that dies in the middle of the turn, with what it said on stderr", async () => {
		const cwd = await workspace();
		const result = await prompt(cwd, "full-access", { FAKE_ACP_CRASH: "1" });

		expect(result.stopReason).toBe("error");
		expect(result.error).toContain("closed the connection");
		expect(result.error).toContain("fake agent crashed");
	}, 30_000);

	it("cancels a turn the run abandons", async () => {
		const cwd = await workspace();
		const controller = new AbortController();
		const result = await promptOutsideAgent({
			agent: fakeAgent({ FAKE_ACP_HANG: "1" }),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			signal: controller.signal,
			onTextDelta: () => controller.abort(),
		});

		expect(result.stopReason).toBe("cancelled");
		expect(result.error).toBeUndefined();
	}, 30_000);

	it("stops an agent that ignores the cancellation", async () => {
		const cwd = await workspace();
		const controller = new AbortController();
		const result = await promptOutsideAgent({
			agent: fakeAgent({ FAKE_ACP_HANG: "1", FAKE_ACP_IGNORE_CANCEL: "1" }),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			signal: controller.signal,
			onTextDelta: () => controller.abort(),
		});

		expect(result.stopReason).toBe("cancelled");
		expect(result.error).toContain("closed the connection");
	}, 30_000);
});

describe("an outside agent under the run's rules", () => {
	it("lets a deny rule refuse a permission the mode would grant", async () => {
		const cwd = await workspace();
		const result = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			rules: [{ path: "**/outside.txt", effect: "deny" }],
		});

		expect(result.text).toBe("hello no write");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		expect(result.permissions).toEqual([
			{ title: "Edit outside.txt", effect: "write", decision: "deny", rule: 'path "**/outside.txt"' },
		]);
	}, 30_000);

	it("lets a deny rule refuse the write the agent makes through the client", async () => {
		const cwd = await workspace();
		const result = await promptOutsideAgent({
			agent: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			rules: [{ tool: "write", path: "**/outside.txt", effect: "deny" }],
		});

		expect(result.text).toBe("hello no write");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		expect(result.permissions).toEqual([
			{
				title: `Write ${join(cwd, "outside.txt")}`,
				effect: "write",
				decision: "deny",
				rule: 'tool "write", path "**/outside.txt"',
			},
		]);
	}, 30_000);

	it("lets an ask rule stop a full-access run for the approver", async () => {
		const cwd = await workspace();
		const asked: ApprovalRequest[] = [];
		const result = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			rules: [{ tool: "edit", effect: "ask" }],
			approve: (request) => {
				asked.push(request);
				return "deny";
			},
		});

		expect(result.text).toBe("hello no write");
		expect(asked.map((request) => request.tool)).toEqual(["edit"]);
		expect(result.permissions).toEqual([
			{ title: "Edit outside.txt", effect: "write", decision: "deny", rule: 'tool "edit"' },
		]);
	}, 30_000);

	it("lets an allow rule skip the question an approval-required run would ask", async () => {
		const cwd = await workspace();
		const asked: ApprovalRequest[] = [];
		const result = await promptOutsideAgent({
			agent: fakeAgent(),
			cwd,
			prompt: "edit outside.txt",
			mode: "approval-required",
			rules: [{ path: "**/outside.txt", effect: "allow" }],
			approve: (request) => {
				asked.push(request);
				return "deny";
			},
		});

		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");
		expect(asked).toEqual([]);
		expect(result.permissions.map((permission) => permission.decision)).toEqual(["allow", "allow"]);
	}, 30_000);

	it("matches a rule's command against the whole line of a terminal", async () => {
		const cwd = await workspace();
		const result = await promptOutsideAgent({
			agent: fakeAgent({
				FAKE_ACP_SKIP_PERMISSION: "1",
				FAKE_ACP_TERMINAL: "process.stdout.write('hi')",
			}),
			cwd,
			prompt: "edit outside.txt",
			mode: "full-access",
			rules: [{ tool: "bash", command: "*-e*", effect: "deny" }],
		});

		expect(result.text).toContain("terminal failed: the run that delegated refused this command");
		expect(result.permissions).toContainEqual({
			title: expect.stringContaining("-e"),
			effect: "execute",
			decision: "deny",
			rule: 'tool "bash", command "*-e*"',
		});
	}, 30_000);
});

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

/** A repository with one commit; the identity is local so the package's own `git merge` works. */
async function repository(): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "anvil-outside-repo-"));
	git(repo, "init", "-q");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	await writeFile(join(repo, "a.txt"), "one", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "init");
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

/** One turn that delegates to the outside agent; every later turn answers with text. */
function delegateStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"delegate","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"task\\":\\"write outside.txt\\",\\"agent\\":\\"fake\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

async function startGateway(reply: (turns: number) => Response): Promise<string> {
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
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("a run that delegates to an outside agent", () => {
	it("hands it a worktree of its own and reports what it did", async () => {
		const repo = await repository();
		const gatewayUrl = await startGateway((turns) => (turns > 1 ? textStream("done") : delegateStream()));

		const result = await runPrompt({
			cwd: repo,
			prompt: "let the outside agent write a file",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
			agents: { fake: { command: process.execPath, args: [AGENT], description: "a stand-in agent" } },
		});

		expect(result.error).toBeUndefined();
		expect(result.text).toBe("done");
		expect(result.worktrees).toHaveLength(1);
		const [worktree] = await listWorktrees(repo);
		expect(worktree?.name).toBe(result.worktrees[0]);
		expect(await readFile(join(worktree?.path ?? "", "outside.txt"), "utf8")).toBe("written by the outside agent");
		expect(existsSync(join(repo, "outside.txt"))).toBe(false);
		expect(await readFile(result.sessionFile, "utf8")).toContain("agent: fake");
		expect(await readFile(result.sessionFile, "utf8")).toContain("tool calls: Edit outside.txt (completed)");
		await removeWorktree(repo, worktree?.name ?? "", { discard: true });
	}, 60_000);

	it("leaves a session of its own that records the task, the answer and the tool call", async () => {
		const repo = await repository();
		const gatewayUrl = await startGateway((turns) => (turns > 1 ? textStream("done") : delegateStream()));

		const result = await runPrompt({
			cwd: repo,
			prompt: "let the outside agent write a file",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
			agents: { fake: { command: process.execPath, args: [AGENT], description: "a stand-in agent" } },
		});

		expect(result.error).toBeUndefined();
		const [worktree] = await listWorktrees(repo);
		const record = (await listSessions(join(repo, ".anvil", "sessions"))).find((session) => session.model.provider === "acp");
		expect(record?.model).toEqual({ provider: "acp", model: "fake" });
		expect(record?.title).toBe("outside: fake - write outside.txt");

		const exported = await loadExport(record?.file ?? "");
		expect(exported.transcript.map((item) => item.message.role)).toEqual(["user", "assistant"]);
		expect(exported.transcript[0]?.message.content).toBe("write outside.txt");
		expect((exported.transcript[1]?.message as AssistantMessage).content).toEqual([{ type: "text", text: "hello world" }]);
		expect(exported.events.filter((event) => event.type === "tool.started")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", toolCallId: "call-1" }),
		]);
		expect(exported.events.filter((event) => event.type === "tool.finished")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", toolCallId: "call-1", isError: false }),
		]);
		expect(exported.events.at(-1)).toMatchObject({ type: "run.finished", stopReason: "end_turn" });
		// The report the parent run reads names the record.
		expect(await readFile(result.sessionFile, "utf8")).toContain("session: ");
		await removeWorktree(repo, worktree?.name ?? "", { discard: true });
	}, 60_000);

	it("holds the agent it delegates to to the run's rules", async () => {
		const repo = await repository();
		const gatewayUrl = await startGateway((turns) => (turns > 1 ? textStream("done") : delegateStream()));

		const result = await runPrompt({
			cwd: repo,
			prompt: "let the outside agent write a file",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			deferTools: false,
			mcp: false,
			checkpoints: false,
			agents: { fake: { command: process.execPath, args: [AGENT], description: "a stand-in agent" } },
			rules: [{ path: "**/outside.txt", effect: "deny" }],
		});

		expect(result.error).toBeUndefined();
		const [worktree] = await listWorktrees(repo);
		expect(existsSync(join(worktree?.path ?? "", "outside.txt"))).toBe(false);
		expect(await readFile(result.sessionFile, "utf8")).toContain("refused: Edit outside.txt (write) by a rule: path ");

		const record = (await listSessions(join(repo, ".anvil", "sessions"))).find((session) => session.model.provider === "acp");
		const exported = await loadExport(record?.file ?? "");
		expect(exported.events.filter((event) => event.type === "policy.denied")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", effect: "write", rule: 'path "**/outside.txt"' }),
		]);
		await removeWorktree(repo, worktree?.name ?? "", { discard: true });
	}, 60_000);
});

describe("outside agent configuration", () => {
	it("reads the command, its arguments, its environment and what it is good at", () => {
		expect(
			parseOutsideAgents({
				codex: { command: "codex", args: ["acp"], env: { CODEX_HOME: "/tmp/codex" }, description: "reviews diffs" },
				bare: { command: "gemini" },
			}),
		).toEqual({
			codex: { command: "codex", args: ["acp"], env: { CODEX_HOME: "/tmp/codex" }, description: "reviews diffs" },
			bare: { command: "gemini" },
		});
	});

	it("says what is wrong with an agent that cannot be started", () => {
		const broken: [unknown, RegExp][] = [
			[[], /an object that maps an agent name/],
			[{ "": { command: "codex" } }, /agent names must not be blank/],
			[{ codex: "codex acp" }, /agent "codex" must be an object/],
			[{ codex: { command: "" } }, /agent "codex": "command" must be a program to start/],
			[{ codex: { command: "codex", argv: [] } }, /agent "codex" has an unknown field "argv"/],
			[{ codex: { command: "codex", args: [1] } }, /agent "codex": "args" must be a list of strings/],
			[{ codex: { command: "codex", env: { A: 1 } } }, /agent "codex": "env.A" must be a string/],
			[{ codex: { command: "codex", description: 1 } }, /agent "codex": "description" must be a string/],
		];
		for (const [value, expected] of broken) {
			expect(() => parseOutsideAgents(value), JSON.stringify(value)).toThrow(expected);
		}
	});
});
