import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGatewayHandler,
	GatewayState,
	parseAccounts,
	runTokenCommand,
	startGateway,
	TokenStore,
	type GatewayAccount,
	type PoolView,
	type TokenCommand,
	type TokenRefresh,
} from "@anvil-agent/gateway";

const MODEL = "mock-anthropic";

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: MODEL,
	content: [{ type: "text", text: "done" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

const COMMAND: TokenCommand = { command: "login", args: ["--json"] };

function account(id: string, extra: Partial<GatewayAccount> = {}): GatewayAccount {
	return {
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: id,
		models: [MODEL],
		...extra,
	};
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

/** An upstream that refuses one key and answers every other. */
function refusing(refused: string, seen: string[]): typeof globalThis.fetch {
	return async (_input, init) => {
		const key = new Headers(init?.headers).get("x-api-key") ?? "";
		seen.push(key);
		if (key === refused) {
			return new Response(JSON.stringify({ error: { message: "expired" } }), {
				status: 401,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	};
}

function messagesRequest(url: string): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model: MODEL,
			max_tokens: 64,
			stream: false,
			messages: [{ role: "user", content: "hi" }],
		}),
	});
}

describe("an account that mints its own key", () => {
	const file = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		models: [MODEL],
	};

	it("needs no key in the file when it names a command", () => {
		const accounts = parseAccounts(JSON.stringify({ accounts: [{ ...file, tokenCommand: { command: "login", args: ["--json"] } }] }));
		expect(accounts[0].tokenCommand).toEqual({ command: "login", args: ["--json"] });
		expect(accounts[0].apiKey).toBe("");
	});

	it("takes a command without arguments", () => {
		const accounts = parseAccounts(JSON.stringify({ accounts: [{ ...file, tokenCommand: { command: "login" } }] }));
		expect(accounts[0].tokenCommand).toEqual({ command: "login", args: [] });
	});

	it("refuses a command it cannot run, and an account with neither key nor command", () => {
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, tokenCommand: "login" }] }))).toThrow(
			/tokenCommand that is not \{ command, args\? \}/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, tokenCommand: { args: [] } }] }))).toThrow(
			/tokenCommand with a command to run/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, tokenCommand: { command: "login", args: [1] } }] }))).toThrow(
			/args that are not an array of strings/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [file] }))).toThrow(
			/needs an apiKey, an apiKeyEnv, a tokenCommand or a login/,
		);
	});
});

describe("token store", () => {
	it("swaps in the key a command prints, and never reports it", async () => {
		const a = account("a", { tokenCommand: COMMAND });
		const store = new TokenStore([a], { run: async () => " fresh-key\n", now: () => 42 });
		expect(await store.refresh(a)).toEqual({ id: "a", ok: true });
		expect(store.keyOf(a)).toBe("fresh-key");
		expect(store.snapshot()).toEqual([{ id: "a", refreshes: 1, refreshedAt: 42 }]);
	});

	it("runs the command once for calls that overlap", async () => {
		const a = account("a", { tokenCommand: COMMAND });
		let runs = 0;
		const gate = deferred();
		const store = new TokenStore([a], {
			run: async () => {
				runs++;
				await gate.promise;
				return "second";
			},
		});
		const first = store.refresh(a);
		const second = store.refresh(a);
		gate.resolve();
		expect(await first).toEqual({ id: "a", ok: true });
		expect(await second).toEqual({ id: "a", ok: true });
		expect(runs).toBe(1);
		expect(store.keyOf(a)).toBe("second");
	});

	it("keeps the key it has when the command fails, or prints nothing", async () => {
		const a = account("a", { tokenCommand: COMMAND });
		const failing = new TokenStore([a], {
			run: async () => {
				throw new Error("login refused");
			},
		});
		expect(await failing.refresh(a)).toEqual({ id: "a", ok: false, error: "login refused" });
		expect(failing.keyOf(a)).toBe("a");
		expect(failing.snapshot()[0]).toMatchObject({ refreshes: 0, lastError: "login refused" });

		const silent = new TokenStore([a], { run: async () => "  \n" });
		expect(await silent.refresh(a)).toMatchObject({ ok: false, error: "login printed no key" });
		expect(silent.keyOf(a)).toBe("a");
	});

	it("refuses an account that names no command", async () => {
		const a = account("a");
		const store = new TokenStore([a]);
		expect(store.canRefresh(a)).toBe(false);
		expect(await store.refresh(a)).toEqual({ id: "a", ok: false, error: "the account names no tokenCommand and no login" });
	});

	it("mints a key at start only for an account that has none", async () => {
		const empty = account("empty", { apiKey: "", tokenCommand: COMMAND });
		const keyed = account("keyed", { tokenCommand: COMMAND });
		const plain = account("plain");
		const minted: string[] = [];
		const store = new TokenStore([empty, keyed, plain], {
			run: async (command) => {
				minted.push(command.command);
				return "minted";
			},
		});
		expect(await store.prime()).toEqual([{ id: "empty", ok: true }]);
		expect(minted).toEqual(["login"]);
		expect(store.keyOf(keyed)).toBe("keyed");
	});
});

describe("the default runner", () => {
	it("reads what a command prints", async () => {
		const printed = await runTokenCommand({ command: process.execPath, args: ["-e", "process.stdout.write('from-node')"] });
		expect(printed).toBe("from-node");
	}, 20_000);

	it("fails on a non-zero exit, and on a command that cannot start", async () => {
		await expect(
			runTokenCommand({ command: process.execPath, args: ["-e", "console.error('nope'); process.exit(3)"] }),
		).rejects.toThrow(/exited with code 3: nope/);
		await expect(runTokenCommand({ command: join(tmpdir(), "anvil-no-such-command"), args: [] })).rejects.toThrow(
			/could not start/,
		);
	}, 20_000);
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function start(
	accounts: readonly GatewayAccount[],
	fetchFn: typeof globalThis.fetch,
	tokens: TokenStore,
): Promise<string> {
	const handler = createGatewayHandler({ accounts: [...accounts], fetch: fetchFn, state: new GatewayState(), tokens });
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function poolOf(base: string): Promise<PoolView> {
	return (await (await fetch(`${base}/pool`)).json()) as PoolView;
}

describe("a gateway whose account mints its own key", () => {
	it("asks for a new key when the upstream refuses the old one, and retries once", async () => {
		const seen: string[] = [];
		let minted = 0;
		const a = account("a", { apiKey: "stale", tokenCommand: COMMAND });
		const tokens = new TokenStore([a], { run: async () => `fresh-${++minted}` });
		const base = await start([a], refusing("stale", seen), tokens);

		const first = await messagesRequest(`${base}/v1/messages`);
		expect(first.status).toBe(200);
		expect(seen).toEqual(["stale", "fresh-1"]);
		expect((await poolOf(base)).tokens[0]).toMatchObject({ id: "a", refreshes: 1 });

		const second = await messagesRequest(`${base}/v1/messages`);
		expect(second.status).toBe(200);
		expect(seen).toEqual(["stale", "fresh-1", "fresh-1"]);
		expect((await poolOf(base)).tokens[0]).toMatchObject({ refreshes: 1 });
	});

	it("answers with the upstream's own refusal when the command fails", async () => {
		const seen: string[] = [];
		const a = account("a", { apiKey: "stale", tokenCommand: COMMAND });
		const tokens = new TokenStore([a], {
			run: async () => {
				throw new Error("no session");
			},
		});
		const base = await start([a], refusing("stale", seen), tokens);

		const response = await messagesRequest(`${base}/v1/messages`);
		expect(response.status).toBe(401);
		expect(seen).toEqual(["stale"]);
		expect((await poolOf(base)).tokens[0]).toMatchObject({ refreshes: 0, lastError: "no session" });
	});

	it("mints a key at start for an account that has none", async () => {
		const seen: string[] = [];
		const a = account("a", { apiKey: "", tokenCommand: COMMAND });
		const tokens = new TokenStore([a], { run: async () => "minted" });
		const { server, url } = await startGateway({
			port: 0,
			accounts: [a],
			tokens,
			fetch: refusing("", seen),
			logger: () => {},
		});
		servers.push(server);

		const response = await messagesRequest(`${url}/v1/messages`);
		expect(response.status).toBe(200);
		expect(seen).toEqual(["minted"]);
	});

	it("refreshes on demand: every account that can, or the one named", async () => {
		const a = account("a", { tokenCommand: COMMAND });
		const b = account("b", { tokenCommand: COMMAND });
		const plain = account("plain");
		const minted: string[] = [];
		const tokens = new TokenStore([a, b, plain], {
			run: async () => {
				minted.push("run");
				return "next";
			},
		});
		const base = await start([a, b, plain], refusing("", []), tokens);

		const all = (await (await fetch(`${base}/pool/refresh`, { method: "POST" })).json()) as { refreshed: TokenRefresh[] };
		expect(all.refreshed).toEqual([
			{ id: "a", ok: true },
			{ id: "b", ok: true },
		]);
		expect(minted).toHaveLength(2);

		const one = (await (await fetch(`${base}/pool/refresh?id=b`, { method: "POST" })).json()) as { refreshed: TokenRefresh[] };
		expect(one.refreshed).toEqual([{ id: "b", ok: true }]);
		expect(minted).toHaveLength(3);

		const missing = await fetch(`${base}/pool/refresh?id=plain`, { method: "POST" });
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual({ error: { message: 'no account "plain" in this pool can refresh a key' } });
		expect(minted).toHaveLength(3);
	});
});

const root = process.cwd();

/** The command as a user runs it, in its own process, against a gateway this test started. */
function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-")), windowsHide: true, env },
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

describe("anvil pool", () => {
	it("refreshes a key on demand and shows it in the table", async () => {
		const a = account("a", { apiKey: "stale", tokenCommand: COMMAND });
		const tokens = new TokenStore([a], { run: async () => "minted" });
		const base = await start([a], refusing("", []), tokens);

		const refreshed = await anvil(["pool", "--gateway", base, "--refresh", "--json"]);
		expect(refreshed.status).toBe(0);
		expect(JSON.parse(refreshed.stdout)).toEqual([{ id: "a", ok: true }]);

		const table = await anvil(["pool", "--gateway", base]);
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("minted 1x");
	}, 40_000);

	it("refuses in one line when the named account cannot refresh", async () => {
		const a = account("a");
		const tokens = new TokenStore([a]);
		const base = await start([a], refusing("", []), tokens);

		const { status, stderr } = await anvil(["pool", "--gateway", base, "--refresh", "--id", "nope"]);
		expect(status).toBe(1);
		expect(stderr.split(/\r?\n/).filter((line) => line.length > 0)).toEqual([
			'[anvil] no account "nope" in this pool can refresh a key',
		]);
	}, 40_000);
});
