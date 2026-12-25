import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { createOrchestrationTools, runPrompt } from "@anvil-agent/server";
import { branchExists, listWorktrees } from "@anvil-agent/worktrees";

const servers: Server[] = [];

afterEach(async () => {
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

/** One assistant message that asks for two delegations at once. */
function twoDelegationsStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"delegate","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"task\\":\\"first task\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_2","name":"delegate","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"task\\":\\"second task\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration:
// a managed hooks path would run on every fixture commit and has nothing to do with Anvil.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

function commit(cwd: string, message: string): void {
	git(cwd, "add", "-A");
	git(cwd, "commit", "-m", message);
}

/** A repository with one commit; the identity is local so the package's own `git merge` works. */
async function repository(): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "anvil-orchestration-"));
	git(repo, "init", "-q");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	await writeFile(join(repo, "a.txt"), "one", "utf8");
	commit(repo, "init");
	return repo;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("orchestration", () => {
	it("delegates into a worktree, then merges it and discards it", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const created: string[] = [];
		const [delegate, merge, discard] = createOrchestrationTools({
			cwd: repo,
			run: async (input) => {
				await writeFile(join(input.cwd, "delegated.txt"), "done", "utf8");
				commit(input.cwd, "delegated work");
				input.onTextDelta?.("working");
				return {
					text: "finished the task",
					stopReason: "stop",
					sessionId: "s1",
					sessionFile: join(input.cwd, ".anvil", "sessions", "s1.jsonl"),
				};
			},
			onWorktree: (worktree) => created.push(worktree.name),
		});

		const updates: string[] = [];
		const result = await delegate.execute("call-1", { task: "Add a delegated file" }, undefined, (partial) => {
			updates.push(textOf(partial));
		});

		expect(result.isError).toBeUndefined();
		expect(result.details.name).toBe("add-a-delegated-file");
		expect(result.details.branch).toBe("anvil/add-a-delegated-file");
		expect(textOf(result)).toContain("finished the task");
		expect(textOf(result)).toContain("Merge it with worktree_merge");
		expect(created).toEqual(["add-a-delegated-file"]);
		expect(updates).toEqual(["working"]);
		expect(existsSync(join(repo, "delegated.txt"))).toBe(false);

		const merged = await merge.execute("call-2", { name: "add-a-delegated-file" });
		expect(merged.isError).toBeUndefined();
		expect(await readFile(join(repo, "delegated.txt"), "utf8")).toBe("done");
		const discarded = await discard.execute("call-3", { name: "add-a-delegated-file" });
		expect(discarded.isError).toBeUndefined();
		expect(await branchExists(repo, "add-a-delegated-file")).toBe(false);
		expect(await listWorktrees(repo)).toEqual([]);
	});

	it("keeps names unique, refuses a bad name and reports a failed sub-agent", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const [delegate, , discard] = createOrchestrationTools({
			cwd: repo,
			run: async () => ({
				text: "",
				stopReason: "error",
				sessionId: "s2",
				sessionFile: "s2.jsonl",
				error: "model exploded",
			}),
		});

		const bad = await delegate.execute("call-1", { task: "x", name: "Bad Name" });
		expect(bad.isError).toBe(true);
		expect(textOf(bad)).toContain("Invalid worktree name");

		const first = await delegate.execute("call-2", { task: "same task" });
		const second = await delegate.execute("call-3", { task: "same task" });
		expect(first.isError).toBe(true);
		expect(textOf(first)).toContain("The sub-agent failed: model exploded");
		expect(first.details.name).toBe("same-task");
		expect(second.details.name).toBe("same-task-2");
		expect((await listWorktrees(repo)).map((worktree) => worktree.name)).toEqual(["same-task", "same-task-2"]);

		await discard.execute("call-4", { name: "same-task" });
		await discard.execute("call-5", { name: "same-task-2" });
		expect(await listWorktrees(repo)).toEqual([]);

		const missing = await discard.execute("call-6", { name: "same-task" });
		expect(missing.isError).toBe(true);
		expect(textOf(missing)).toContain("No worktree named");
	});

	it("runs delegations asked for together side by side, each in a worktree of its own", { timeout: 60_000 }, async () => {
		const repo = await repository();
		let started = 0;
		let bothStarted: (() => void) | undefined;
		const together = new Promise<void>((resolveStarted) => {
			bothStarted = resolveStarted;
		});
		const [delegate, , discard] = createOrchestrationTools({
			cwd: repo,
			run: async (input) => {
				started += 1;
				if (started === 2) bothStarted?.();
				// Neither sub-agent finishes until both are at work, so the run only ends if they overlap.
				await Promise.race([together, new Promise((resolveTimeout) => setTimeout(resolveTimeout, 20_000))]);
				await writeFile(join(input.cwd, "delegated.txt"), input.prompt, "utf8");
				return { text: `did ${input.prompt}`, stopReason: "stop", sessionId: `s-${input.prompt}` };
			},
		});

		expect(delegate.executionMode).toBe("parallel");
		expect(delegate.description).toContain("run side by side");

		const [first, second] = await Promise.all([
			delegate.execute("call-1", { task: "first task" }),
			delegate.execute("call-2", { task: "first task" }),
		]);

		expect(first.isError).toBeUndefined();
		expect(second.isError).toBeUndefined();
		expect(textOf(first)).toContain("did first task");
		expect(textOf(second)).toContain("did first task");
		// The same task twice still gets two worktrees, and neither name is taken from the other.
		expect([first.details.name, second.details.name]).toEqual(["first-task", "first-task-2"]);
		expect((await listWorktrees(repo)).map((worktree) => worktree.name)).toEqual(["first-task", "first-task-2"]);

		await discard.execute("call-3", { name: "first-task" });
		await discard.execute("call-4", { name: "first-task-2" });
		expect(await listWorktrees(repo)).toEqual([]);
	});

	it("hands a worktree to an outside agent, and refuses one it does not know", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const seen: { name: string; command: string; cwd: string; prompt: string }[] = [];
		const [delegate, , discard] = createOrchestrationTools({
			cwd: repo,
			run: async () => {
				throw new Error("the built-in kernel must not run");
			},
			agents: { fake: { command: "fake-agent", description: "A stand-in for another vendor's agent" } },
			outside: async (input) => {
				seen.push({ name: input.name, command: input.agent.command, cwd: input.cwd, prompt: input.prompt });
				await writeFile(join(input.cwd, "outside.txt"), "done", "utf8");
				return {
					text: "the outside agent finished",
					stopReason: "stop",
					sessionId: "o1",
					toolCalls: [
						{ title: "Edit outside.txt", status: "completed" },
						{ title: "Run the tests", status: "failed" },
					],
					permissions: [
						{ title: "Edit outside.txt", effect: "write", decision: "allow" },
						{ title: "Run the tests", effect: "execute", decision: "deny" },
					],
				};
			},
		});

		expect(delegate.description).toContain("fake: A stand-in for another vendor's agent");

		const unknown = await delegate.execute("call-1", { task: "x", agent: "nope" });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain('Unknown outside agent "nope". Configured agents: fake.');
		expect(unknown.details.agent).toBe("nope");
		expect(await listWorktrees(repo)).toEqual([]);

		const result = await delegate.execute("call-2", { task: "Add an outside file", agent: "fake" });
		expect(result.isError).toBeUndefined();
		expect(result.details.agent).toBe("fake");
		expect(textOf(result)).toContain("the outside agent finished");
		expect(textOf(result)).toContain("agent: fake");
		expect(textOf(result)).not.toContain("session:");
		expect(textOf(result)).toContain("tool calls: Edit outside.txt (completed), Run the tests (failed)");
		expect(textOf(result)).toContain("refused: Run the tests (execute)");
		expect(textOf(result)).not.toContain("refused: Edit outside.txt");
		expect(result.details.name).toBe("add-an-outside-file");
		const worktreePath = seen[0]?.cwd ?? "";
		expect(seen).toEqual([{ name: "fake", command: "fake-agent", cwd: worktreePath, prompt: "Add an outside file" }]);
		expect(await readFile(join(worktreePath, "outside.txt"), "utf8")).toBe("done");

		await discard.execute("call-3", { name: "add-an-outside-file" });
		expect(await listWorktrees(repo)).toEqual([]);
	});

	it("refuses an outside agent when the run cannot start one", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const [delegate] = createOrchestrationTools({
			cwd: repo,
			run: async () => ({ text: "", stopReason: "stop", sessionId: "s1" }),
			agents: { fake: { command: "fake-agent" } },
		});

		const refused = await delegate.execute("call-1", { task: "x", agent: "fake" });
		expect(refused.isError).toBe(true);
		expect(textOf(refused)).toContain("This run cannot start outside agents.");
		expect(refused.details.agent).toBe("fake");
		expect(await listWorktrees(repo)).toEqual([]);

		const [bare] = createOrchestrationTools({
			cwd: repo,
			run: async () => ({ text: "", stopReason: "stop", sessionId: "s1" }),
		});
		const none = await bare.execute("call-2", { task: "x", agent: "fake" });
		expect(none.isError).toBe(true);
		expect(textOf(none)).toContain('Unknown outside agent "fake". No outside agents are configured.');
		expect(bare.description).not.toContain("outside agent");
	});
});

describe("a run that asks for two delegations in one message", () => {
	it("starts both sub-agents before either one has finished", { timeout: 90_000 }, async () => {
		const repo = await repository();
		const requests: string[] = [];
		let subRuns = 0;
		let answered = 0;
		let overlapped = false;
		let bothHere: (() => void) | undefined;
		const together = new Promise<void>((resolveHere) => {
			bothHere = resolveHere;
		});

		const fetchFn: typeof globalThis.fetch = async (_input, init) => {
			const body = JSON.stringify(JSON.parse(String(init?.body ?? "{}")));
			if (body.includes("hand out two tasks")) {
				requests.push(body.includes("tool_result") ? "parent 2" : "parent 1");
				return body.includes("tool_result") ? textStream("both are in") : twoDelegationsStream();
			}
			subRuns += 1;
			if (subRuns === 2) {
				overlapped = answered === 0;
				bothHere?.();
			}
			// A sub-agent that answered before the other one had even started would prove nothing.
			await Promise.race([together, new Promise((resolveTimeout) => setTimeout(resolveTimeout, 30_000))]);
			answered += 1;
			return textStream("did the task");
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

		const result = await runPrompt({
			cwd: repo,
			prompt: "hand out two tasks",
			gatewayUrl: `http://127.0.0.1:${port}`,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			mcp: false,
		});

		expect(overlapped).toBe(true);
		expect(subRuns).toBe(2);
		expect(requests).toEqual(["parent 1", "parent 2"]);
		expect(result.stopReason).toBe("stop");
		expect([...result.worktrees].sort()).toEqual(["first-task", "second-task"]);
		expect((await listWorktrees(repo)).map((worktree) => worktree.name).sort()).toEqual(["first-task", "second-task"]);
	});
});
