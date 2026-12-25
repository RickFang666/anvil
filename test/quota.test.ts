import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountPool,
	createGatewayHandler,
	GatewayState,
	parseAccounts,
	QUOTA_WINDOWS,
	QuotaLedger,
	quotaWindowName,
	startGateway,
	type GatewayAccount,
	type PoolView,
	type UsageRecord,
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

function record(extra: Partial<UsageRecord> = {}): UsageRecord {
	return {
		at: 0,
		accountId: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		model: MODEL,
		outcome: "request",
		...extra,
	};
}

function tokens(inputTokens: number, outputTokens: number): UsageRecord["usage"] {
	return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

function ids(accounts: readonly GatewayAccount[]): string[] {
	return accounts.map((entry) => entry.id);
}

describe("a quota in the accounts file", () => {
	const one = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		models: [MODEL],
		apiKey: "key-a",
	};
	const withQuota = (quota: unknown): string => JSON.stringify({ accounts: [{ ...one, quota }] });

	it("keeps a named window and the limits of the plan", () => {
		const accounts = parseAccounts(withQuota({ window: "day", maxTokens: 2000, maxRequests: 10 }));
		expect(accounts[0].quota).toEqual({ windowMs: QUOTA_WINDOWS.day, maxTokens: 2000, maxRequests: 10 });
	});

	it("takes a window in seconds", () => {
		const accounts = parseAccounts(withQuota({ windowSeconds: 90, maxRequests: 5 }));
		expect(accounts[0].quota).toEqual({ windowMs: 90_000, maxRequests: 5 });
	});

	it("leaves an account without a quota alone", () => {
		expect(parseAccounts(JSON.stringify({ accounts: [one] }))[0].quota).toBeUndefined();
	});

	it("refuses a quota it cannot read", () => {
		expect(() => parseAccounts(withQuota("day"))).toThrow(/has a quota that is not \{ window \| windowSeconds, maxTokens\?, maxRequests\? \}/);
		expect(() => parseAccounts(withQuota({ window: "day", windowSeconds: 60, maxRequests: 1 }))).toThrow(
			/names both a quota window and a quota windowSeconds/,
		);
		expect(() => parseAccounts(withQuota({ window: "fortnight", maxRequests: 1 }))).toThrow(
			/has a quota window "fortnight" that is not minute, hour, day, week/,
		);
		expect(() => parseAccounts(withQuota({ windowSeconds: 0, maxRequests: 1 }))).toThrow(
			/quota windowSeconds that is not at least 1 second/,
		);
		expect(() => parseAccounts(withQuota({ maxRequests: 1 }))).toThrow(/needs a quota with a window or a windowSeconds/);
		expect(() => parseAccounts(withQuota({ window: "day", maxTokens: 0 }))).toThrow(
			/quota maxTokens that is not a positive number/,
		);
		expect(() => parseAccounts(withQuota({ window: "day", maxRequests: "10" }))).toThrow(
			/quota maxRequests that is not a positive number/,
		);
		expect(() => parseAccounts(withQuota({ window: "day" }))).toThrow(/needs a quota with a maxTokens or a maxRequests/);
	});
});

describe("what an account has spent", () => {
	it("counts the requests and the tokens of the window it is in", () => {
		const ledger = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.minute, maxTokens: 100, maxRequests: 2 } })], {
			now: () => 30_000,
		});
		ledger.apply(record({ at: 10_000, usage: tokens(40, 20) }));
		ledger.apply(record({ at: 20_000, usage: tokens(1, 1) }));
		expect(ledger.stateOf("a")).toEqual({
			accountId: "a",
			windowMs: 60_000,
			resetsAt: 60_000,
			tokens: 62,
			requests: 2,
			maxTokens: 100,
			maxRequests: 2,
			spent: true,
		});
	});

	it("counts a request that reported no tokens, and no failed attempt at all", () => {
		const ledger = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.minute, maxRequests: 5 } })], {
			now: () => 30_000,
		});
		ledger.apply(record({ at: 10_000 }));
		ledger.apply(record({ at: 11_000, outcome: "failure" }));
		expect(ledger.stateOf("a")).toMatchObject({ tokens: 0, requests: 1, spent: false });
	});

	it("counts the input and output split when an upstream reports no total", () => {
		const ledger = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.minute, maxTokens: 100 } })], {
			now: () => 30_000,
		});
		ledger.apply(record({ at: 10_000, usage: { inputTokens: 40, outputTokens: 20, totalTokens: 0 } }));
		expect(ledger.stateOf("a")).toMatchObject({ tokens: 60, requests: 1, spent: false });
	});

	it("is spent once either limit is reached", () => {
		const byTokens = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.day, maxTokens: 100 } })], {
			now: () => 0,
		});
		byTokens.apply(record({ at: 1_000, usage: tokens(60, 39) }));
		expect(byTokens.hasSpent("a")).toBe(false);
		byTokens.apply(record({ at: 2_000, usage: tokens(1, 0) }));
		expect(byTokens.hasSpent("a")).toBe(true);

		const byRequests = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.day, maxRequests: 2 } })], {
			now: () => 0,
		});
		byRequests.apply(record({ at: 1_000 }));
		expect(byRequests.hasSpent("a")).toBe(false);
		byRequests.apply(record({ at: 2_000 }));
		expect(byRequests.hasSpent("a")).toBe(true);
	});

	it("starts over in the next window, and leaves an older window out", () => {
		let now = 30_000;
		const ledger = new QuotaLedger([account("a", { quota: { windowMs: QUOTA_WINDOWS.minute, maxRequests: 1 } })], {
			now: () => now,
		});
		ledger.apply(record({ at: 10_000 }));
		expect(ledger.hasSpent("a")).toBe(true);
		now = 60_000;
		expect(ledger.stateOf("a")).toMatchObject({ tokens: 0, requests: 0, spent: false, resetsAt: 120_000 });
		ledger.apply(record({ at: 10_000 }));
		expect(ledger.stateOf("a")).toMatchObject({ tokens: 0, requests: 0, spent: false });
	});

	it("says nothing about an account that names no quota", () => {
		const ledger = new QuotaLedger([account("a"), account("b", { quota: { windowMs: QUOTA_WINDOWS.hour, maxRequests: 1 } })]);
		expect(ledger.stateOf("a")).toBeUndefined();
		expect(ledger.hasSpent("a")).toBe(false);
		expect(ledger.snapshot().map((state) => state.accountId)).toEqual(["b"]);
	});

	it("names a window it knows, and counts one it does not in seconds", () => {
		expect(quotaWindowName(QUOTA_WINDOWS.minute)).toBe("minute");
		expect(quotaWindowName(QUOTA_WINDOWS.hour)).toBe("hour");
		expect(quotaWindowName(QUOTA_WINDOWS.day)).toBe("day");
		expect(quotaWindowName(QUOTA_WINDOWS.week)).toBe("week");
		expect(quotaWindowName(90_000)).toBe("90s");
	});
});

describe("a pool that watches quotas", () => {
	const a = account("a", { quota: { windowMs: QUOTA_WINDOWS.minute, maxRequests: 1 } });
	const b = account("b");

	it("tries an account that has spent its quota last", () => {
		const quotas = new QuotaLedger([a, b], { now: () => 0 });
		const pool = new AccountPool([a, b], { quotas, now: () => 0 });
		expect(ids(pool.order([a, b], MODEL))).toEqual(["a", "b"]);
		quotas.apply(record({ at: 0 }));
		expect(ids(pool.order([a, b], MODEL))).toEqual(["b", "a"]);
	});

	it("still answers with the only account there is", () => {
		const quotas = new QuotaLedger([a], { now: () => 0 });
		const pool = new AccountPool([a], { quotas, now: () => 0 });
		quotas.apply(record({ at: 0 }));
		expect(ids(pool.order([a], MODEL))).toEqual(["a"]);
	});

	it("leaves the pool as it was without a ledger", () => {
		expect(ids(new AccountPool([a, b]).order([a, b], MODEL))).toEqual(["a", "b"]);
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

function answered(calls: string[]): typeof globalThis.fetch {
	return async (_input, init) => {
		calls.push(new Headers(init?.headers).get("x-api-key") ?? "");
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	};
}

function messagesRequest(url: string): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ model: MODEL, max_tokens: 64, stream: false, messages: [{ role: "user", content: "hi" }] }),
	});
}

async function poolOf(base: string): Promise<PoolView> {
	return (await (await fetch(`${base}/pool`)).json()) as PoolView;
}

// Windows are aligned to the epoch, so a test that runs in real time asks for a week: a minute can roll over while it runs.
describe("a gateway that watches what its accounts may spend", () => {
	it("moves to another account once one has spent its quota", async () => {
		const calls: string[] = [];
		const handler = createGatewayHandler({
			accounts: [account("a", { quota: { windowMs: QUOTA_WINDOWS.week, maxRequests: 1 } }), account("b")],
			fetch: answered(calls),
			state: new GatewayState(),
		});
		const base = await listen((req, res) => {
			void handler(req, res);
		});

		const first = await messagesRequest(`${base}/v1/messages`);
		expect(first.headers.get("x-anvil-account")).toBe("a");
		const second = await messagesRequest(`${base}/v1/messages`);
		expect(second.headers.get("x-anvil-account")).toBe("b");
		expect(second.headers.get("x-anvil-route-reason")).toBe("primary");
		expect(calls).toEqual(["a", "b"]);

		const view = await poolOf(base);
		expect(view.quotas).toEqual([
			{
				accountId: "a",
				windowMs: 604_800_000,
				resetsAt: expect.any(Number),
				tokens: 13,
				requests: 1,
				maxRequests: 1,
				spent: true,
			},
		]);
	});

	it("rebuilds what an account spent from the usage file it restarts with", async () => {
		const usageFile = join(mkdtempSync(join(tmpdir(), "anvil-quota-")), "usage.jsonl");
		await writeFile(
			usageFile,
			`${JSON.stringify({ kind: "start", since: 1 })}\n${JSON.stringify(
				record({ at: Date.now(), usage: tokens(40, 20) }),
			)}\n`,
			"utf8",
		);
		const calls: string[] = [];
		const { server, url } = await startGateway({
			port: 0,
			accounts: [account("a", { quota: { windowMs: QUOTA_WINDOWS.day, maxTokens: 50 } }), account("b")],
			usageFile,
			fetch: answered(calls),
		});
		servers.push(server);

		const view = await poolOf(url);
		expect(view.quotas[0]).toMatchObject({ accountId: "a", tokens: 60, requests: 1, spent: true });
		const response = await messagesRequest(`${url}/v1/messages`);
		expect(response.headers.get("x-anvil-account")).toBe("b");
		expect(calls).toEqual(["b"]);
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
	it("shows what each account may spend, and what it has spent", async () => {
		const handler = createGatewayHandler({
			accounts: [account("a", { quota: { windowMs: QUOTA_WINDOWS.week, maxRequests: 1 } }), account("b")],
			fetch: answered([]),
			state: new GatewayState(),
		});
		const base = await listen((req, res) => {
			void handler(req, res);
		});
		await messagesRequest(`${base}/v1/messages`);

		const table = await anvil(["pool", "--gateway", base]);
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("quota");
		expect(table.stdout).toContain("1/1 req spent");
		expect(table.stdout).toMatch(/quota of a is spent until \d{4}-\d{2}-\d{2}T/);

		const asJson = await anvil(["pool", "--gateway", base, "--json"]);
		expect(asJson.status).toBe(0);
		expect(JSON.parse(asJson.stdout).quotas[0]).toMatchObject({ accountId: "a", spent: true });
	}, 60_000);
});
