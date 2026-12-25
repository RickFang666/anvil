import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState, type GatewayAccount } from "@anvil-agent/gateway";
import { createOrchestrationTools, runPrompt, type SubRunInput } from "@anvil-agent/server";
import { loadSubagents, parseSubagent, subagentsDir, type SubagentProfile } from "@anvil-agent/subagents";
import { listWorktrees } from "@anvil-agent/worktrees";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

/** A repository with one commit; the identity is local so the package's own `git merge` works. */
async function repository(): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "anvil-subagents-"));
	git(repo, "init", "-q");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	await writeFile(join(repo, "a.txt"), "one", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-m", "init");
	return repo;
}

async function project(files: Record<string, string>): Promise<string> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-subagents-"));
	await mkdir(subagentsDir(cwd), { recursive: true });
	for (const [name, text] of Object.entries(files)) {
		await writeFile(join(subagentsDir(cwd), name), text, "utf8");
	}
	return cwd;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("a subagent profile", () => {
	const file = join("C:", "subagents", "reviewer.md");

	it("reads what the front matter says and what the body asks for", () => {
		expect(
			parseSubagent(
				["---", "description: Review a branch", "model: mock-other", "tools: read, grep", "---", "", "Only report what is wrong."].join(
					"\n",
				),
				file,
			),
		).toEqual({
			name: "reviewer",
			description: "Review a branch",
			model: "mock-other",
			tools: ["read", "grep"],
			instructions: "Only report what is wrong.",
			file,
		});
	});

	it("takes instructions on their own", () => {
		expect(parseSubagent("Be brief.\n", file)).toEqual({
			name: "reviewer",
			description: "",
			instructions: "Be brief.",
			file,
		});
	});

	it("refuses a file it cannot use", () => {
		expect(() => parseSubagent("Be brief.", join("C:", "subagents", "bad name.md"))).toThrow(
			/a subagent name may only hold letters, digits, "-" and "_"/,
		);
		expect(() => parseSubagent("---\ndescription: x\nBe brief", file)).toThrow(/the front matter is never closed with "---"/);
		expect(() => parseSubagent("---\ndescription\n---\nBe brief", file)).toThrow(/front matter line "description" is not "key: value"/);
		expect(() => parseSubagent("---\ncolour: red\n---\nBe brief", file)).toThrow(
			/unknown front matter key "colour"; known keys: description, model, tools/,
		);
		expect(() => parseSubagent("---\nmodel: a\nmodel: b\n---\nBe brief", file)).toThrow(/front matter key "model" is set twice/);
		expect(() => parseSubagent("---\nmodel:\n---\nBe brief", file)).toThrow(/front matter key "model" has no value/);
		expect(() => parseSubagent("---\ntools: ,\n---\nBe brief", file)).toThrow(/front matter key "tools" names no tool/);
		expect(() => parseSubagent("---\ntools: read, ba sh\n---\nBe brief", file)).toThrow(/tool name "ba sh" may only hold/);
		expect(() => parseSubagent("---\ndescription: x\n---\n\n", file)).toThrow(/the instructions are empty/);
	});
});

describe("the subagents of a project", () => {
	it("reads every Markdown file, by name, and leaves the rest alone", async () => {
		const cwd = await project({
			"reviewer.md": "---\ndescription: Review a branch\n---\nOnly report what is wrong.",
			"planner.md": "Plan the work.",
			"notes.txt": "not a subagent",
		});
		const profiles = await loadSubagents(cwd);
		expect(profiles.map((entry) => entry.name)).toEqual(["planner", "reviewer"]);
		expect(profiles[1]?.description).toBe("Review a branch");
	});

	it("has none when the project defines none", async () => {
		expect(await loadSubagents(await mkdtemp(join(tmpdir(), "anvil-subagents-")))).toEqual([]);
	});

	it("names the file it could not read", async () => {
		const cwd = await project({ "planner.md": "---\ndescription: x\n---\n" });
		await expect(loadSubagents(cwd)).rejects.toThrow(/the instructions are empty/);
		await expect(loadSubagents(cwd)).rejects.toThrow(/planner\.md/);
	});
});

const reviewer: SubagentProfile = {
	name: "reviewer",
	description: "Review a branch",
	model: "mock-other",
	tools: ["read", "grep"],
	instructions: "Only report what is wrong.",
	file: "/subagents/reviewer.md",
};

describe("a delegation that names a profile", () => {
	it("hands the profile to the sub-agent and says so in the report", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const seen: SubRunInput[] = [];
		const [delegate, , discard] = createOrchestrationTools({
			cwd: repo,
			subagents: [reviewer],
			run: async (input) => {
				seen.push(input);
				return { text: "reviewed", stopReason: "stop", sessionId: "s1" };
			},
		});

		expect(delegate.description).toContain("reviewer: Review a branch");

		const result = await delegate.execute("call-1", { task: "review it", subagent: "reviewer" });
		expect(result.isError).toBeUndefined();
		expect(seen[0]?.profile?.name).toBe("reviewer");
		expect(result.details.subagent).toBe("reviewer");
		expect(textOf(result)).toContain("subagent: reviewer");

		await discard.execute("call-2", { name: "review-it" });
		expect(await listWorktrees(repo)).toEqual([]);
	});

	it("refuses a profile nobody defined, and one named next to an outside agent", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const [delegate] = createOrchestrationTools({
			cwd: repo,
			subagents: [reviewer],
			agents: { fake: { command: "fake-agent" } },
			outside: async () => ({ text: "", stopReason: "stop", sessionId: "o1" }),
			run: async () => ({ text: "", stopReason: "stop", sessionId: "s1" }),
		});

		const unknown = await delegate.execute("call-1", { task: "x", subagent: "nope" });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain('Unknown subagent "nope". Known subagents: reviewer.');
		expect(unknown.details.subagent).toBe("nope");

		const both = await delegate.execute("call-2", { task: "x", agent: "fake", subagent: "reviewer" });
		expect(both.isError).toBe(true);
		expect(textOf(both)).toContain('"agent" and "subagent" cannot both be named');
		expect(await listWorktrees(repo)).toEqual([]);

		const [bare] = createOrchestrationTools({
			cwd: repo,
			run: async () => ({ text: "", stopReason: "stop", sessionId: "s1" }),
		});
		const none = await bare.execute("call-3", { task: "x", subagent: "reviewer" });
		expect(none.isError).toBe(true);
		expect(textOf(none)).toContain('Unknown subagent "reviewer". This project defines no subagents in .anvil/subagents.');
		expect(bare.description).not.toContain("subagent");
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))));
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

/** One assistant message that hands out one delegation. */
function delegationStream(input: Record<string, unknown>): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"delegate","input":{}}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(JSON.stringify(input))}}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

/** Two accounts on the Anthropic protocol, so a profile may name a model of its own. */
async function startGateway(fetchFn: typeof globalThis.fetch): Promise<string> {
	const account = (id: string, model: string): GatewayAccount => ({
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: id,
		models: [model],
	});
	const handler = createGatewayHandler({
		accounts: [account("a", "mock-anthropic"), account("b", "mock-other")],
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

describe("a run whose delegation names a profile of the project", () => {
	it("gives the sub-agent that profile's model, tools and instructions", { timeout: 90_000 }, async () => {
		const repo = await repository();
		await mkdir(subagentsDir(repo), { recursive: true });
		await writeFile(
			join(subagentsDir(repo), "reviewer.md"),
			"---\ndescription: Review a branch\nmodel: mock-other\ntools: read, grep\n---\nOnly report what is wrong.",
			"utf8",
		);
		const bodies: string[] = [];
		const fetchFn: typeof globalThis.fetch = async (_input, init) => {
			const body = String(init?.body ?? "");
			bodies.push(body);
			if (!body.includes("hand out a review")) return textStream("reviewed");
			return body.includes("tool_result") ? textStream("all done") : delegationStream({ task: "review it", subagent: "reviewer" });
		};
		const gatewayUrl = await startGateway(fetchFn);

		const result = await runPrompt({
			cwd: repo,
			prompt: "hand out a review",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			mcp: false,
		});

		expect(result.stopReason).toBe("stop");
		expect([...result.worktrees]).toEqual(["review-it"]);
		const parent = bodies.find((body) => body.includes("hand out a review")) ?? "";
		expect(parent).toContain("reviewer: Review a branch");
		const sub = bodies.find((body) => body.includes("review it")) ?? "";
		expect(sub).toContain('"model":"mock-other"');
		expect(sub).toContain("Only report what is wrong.");
		expect(sub).toContain('"name":"read"');
		expect(sub).toContain('"name":"grep"');
		expect(sub).not.toContain('"name":"bash"');
		expect(sub).not.toContain('"name":"write"');
		expect(sub).not.toContain('"name":"code"');
	});

	it("refuses a tool allowlist that names a tool the run does not have", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const gatewayUrl = await startGateway(async () => textStream("never asked"));

		await expect(
			runPrompt({
				cwd: repo,
				prompt: "hello",
				gatewayUrl,
				model: "mock-anthropic",
				tools: ["read", "nope"],
				delegate: false,
				memory: false,
				skills: false,
				extensions: false,
				codemode: false,
				mcp: false,
			}),
		).rejects.toThrow(/unknown tool "nope": this run offers/);
	});
});

const root = process.cwd();

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-subagents-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("anvil subagents", () => {
	it("lists what the project defines", async () => {
		const cwd = await project({
			"reviewer.md": "---\ndescription: Review a branch\nmodel: mock-other\ntools: read, grep\n---\nOnly report what is wrong.",
			"planner.md": "Plan the work.",
		});

		const table = await anvil(["subagents", "--cwd", cwd]);
		expect(table.status).toBe(0);
		expect(table.stdout).toMatch(/planner\s+-\s+all\s+\(no description\)/);
		expect(table.stdout).toMatch(/reviewer\s+mock-other\s+read,grep\s+Review a branch/);

		const asJson = await anvil(["subagents", "--cwd", cwd, "--json"]);
		expect(asJson.status).toBe(0);
		expect(JSON.parse(asJson.stdout)).toMatchObject([
			{ name: "planner", instructions: "Plan the work." },
			{ name: "reviewer", model: "mock-other", tools: ["read", "grep"] },
		]);
	}, 60_000);

	it("says where a subagent would go when there is none", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-subagents-"));
		const empty = await anvil(["subagents", "--cwd", cwd]);
		expect(empty.status).toBe(0);
		expect(empty.stdout).toContain(`no subagents in ${subagentsDir(cwd)}`);
	}, 60_000);
});
