import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { startUi, type UiServer } from "@anvil-agent/ui";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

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

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout;
}

async function tempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	created.push(dir);
	return realpathSync.native(dir);
}

async function repository(): Promise<string> {
	const repo = await tempDir("anvil-commit-message-repo-");
	git(repo, "init", "-q", "-b", "main");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	git(repo, ...IDENTITY, "config", "core.autocrlf", "false");
	await writeFile(join(repo, "a.txt"), "one\ntwo\n", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
	return repo;
}

/** An Anthropic-style text answer the gateway relays to the model call. */
function textStream(text: string): Response {
	const frames = [
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	];
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A gateway whose upstream always answers with `reply`; records the prompt the gateway relayed. */
async function startTestGateway(reply: string): Promise<{ url: string; seen: string[] }> {
	const seen: string[] = [];
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		seen.push(String(init?.body ?? ""));
		return textStream(reply);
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
	return { url: `http://127.0.0.1:${port}`, seen };
}

async function startUiAt(cwd: string, gatewayUrl?: string): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		run: {
			cwd,
			...(gatewayUrl === undefined ? {} : { gatewayUrl }),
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

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/git/commit-message", { timeout: 60_000 }, () => {
	it("drafts one clean commit subject from the uncommitted changes with the workspace's model", async () => {
		const repo = await repository();
		const gateway = await startTestGateway("```\nCommit message: Add a third line to a.txt\n```\n");
		const ui = await startUiAt(repo, gateway.url);
		await writeFile(join(repo, "a.txt"), "one\ntwo\nthree\n", "utf8");
		await writeFile(join(repo, "new.txt"), "hello\n", "utf8");

		const response = await post(`${ui.url}/api/git/commit-message`, {});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ message: "Add a third line to a.txt" });
		// The model saw the changed files and the diff of the tracked file.
		expect(gateway.seen).toHaveLength(1);
		expect(gateway.seen[0]).toContain("modified a.txt");
		expect(gateway.seen[0]).toContain("untracked new.txt");
		expect(gateway.seen[0]).toContain("+three");
	});

	it("refuses a clean tree, a folder that is not a repository, and a workspace with no model", async () => {
		const repo = await repository();
		const gateway = await startTestGateway("unused");
		const ui = await startUiAt(repo, gateway.url);
		const clean = await post(`${ui.url}/api/git/commit-message`, {});
		expect(clean.status).toBe(400);
		expect(((await clean.json()) as { error: string }).error).toContain("nothing to summarize");

		const plain = await tempDir("anvil-commit-message-plain-");
		const plainUi = await startUiAt(plain, gateway.url);
		expect((await post(`${plainUi.url}/api/git/commit-message`, {})).status).toBe(400);

		await writeFile(join(repo, "a.txt"), "one\nTWO\n", "utf8");
		const noModel = await startUiAt(repo);
		const missing = await post(`${noModel.url}/api/git/commit-message`, {});
		expect(missing.status).toBe(400);
		expect(((await missing.json()) as { error: string }).error).toContain("no model is connected");
		expect(await realpath(repo)).toBe(repo);
	});
});
