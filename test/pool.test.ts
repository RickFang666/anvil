import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
	AccountPool,
	createGatewayHandler,
	defaultAccounts,
	GatewayState,
	parseAccounts,
	UsageLedger,
	type GatewayAccount,
	type PoolSnapshot,
	type RouteStrategy,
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

function ids(accounts: readonly GatewayAccount[]): string[] {
	return accounts.map((entry) => entry.id);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

describe("account pool", () => {
	it("keeps the configured order, and puts a cooling or a busy account last", () => {
		const a = account("a");
		const b = account("b", { maxConcurrent: 1 });
		const c = account("c");
		const pool = new AccountPool([a, b, c]);
		pool.release(a, { ok: false, status: 429 });
		pool.acquire(b);
		expect(ids(pool.order([a, b, c], MODEL))).toEqual(["c", "a", "b"]);
	});

	it("still offers every candidate when none is ready", () => {
		const a = account("a");
		const b = account("b");
		const pool = new AccountPool([a, b]);
		pool.release(a, { ok: false, status: 429 });
		pool.release(b, { ok: false, status: 503 });
		expect(ids(pool.order([a, b], MODEL))).toEqual(["a", "b"]);
	});

	it("rotates with round-robin", () => {
		const candidates = [account("a"), account("b"), account("c")];
		const pool = new AccountPool(candidates, { strategy: "round-robin" });
		expect(ids(pool.order(candidates, MODEL))).toEqual(["a", "b", "c"]);
		expect(ids(pool.order(candidates, MODEL))).toEqual(["b", "c", "a"]);
		expect(ids(pool.order(candidates, MODEL))).toEqual(["c", "a", "b"]);
	});

	it("sends the next request to the account that has spent least", () => {
		const ledger = new UsageLedger();
		const a = account("a");
		const b = account("b");
		ledger.succeed(a, MODEL, { inputTokens: 60, outputTokens: 40, totalTokens: 100 });
		ledger.succeed(b, MODEL, { inputTokens: 1, outputTokens: 1, totalTokens: 2 });
		const pool = new AccountPool([a, b], { strategy: "least-used", usage: ledger });
		expect(ids(pool.order([a, b], MODEL))).toEqual(["b", "a"]);
	});

	it("spreads by weight", () => {
		const a = account("a", { weight: 3 });
		const b = account("b");
		const pool = new AccountPool([a, b], { strategy: "weighted" });
		const picks = Array.from({ length: 8 }, () => pool.order([a, b], MODEL)[0].id);
		expect(picks.filter((id) => id === "a")).toHaveLength(6);
		expect(picks.filter((id) => id === "b")).toHaveLength(2);
	});

	it("cools for as long as the upstream asks, and clears when it answers again", () => {
		let now = 1_000;
		const a = account("a");
		const pool = new AccountPool([a], { cooldownMs: 30_000, now: () => now });
		pool.release(a, { ok: false, status: 429, retryAfterMs: 5_000 });
		expect(pool.snapshot().accounts[0].coolingUntil).toBe(6_000);
		now = 6_000;
		expect(ids(pool.order([a], MODEL))).toEqual(["a"]);
		pool.release(a, { ok: false, status: 500 });
		expect(pool.snapshot().accounts[0].coolingUntil).toBe(36_000);
		pool.release(a, { ok: false, status: 400 });
		expect(pool.snapshot().accounts[0].coolingUntil).toBe(36_000);
		pool.release(a, { ok: true, status: 200 });
		expect(pool.snapshot().accounts[0]).toMatchObject({ coolingUntil: 0, lastStatus: 200, inFlight: 0 });
	});

	it("counts what each account carries", () => {
		const a = account("a", { weight: 2, maxConcurrent: 4 });
		const pool = new AccountPool([a]);
		pool.acquire(a);
		pool.acquire(a);
		expect(pool.snapshot()).toEqual({
			strategy: "order",
			cooldownMs: 30_000,
			accounts: [{ id: "a", provider: "mock-anthropic", weight: 2, maxConcurrent: 4, inFlight: 2, coolingUntil: 0 }],
		});
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

interface GatewaySetup {
	strategy?: RouteStrategy;
	cooldownMs?: number;
	accounts?: GatewayAccount[];
}

async function startPoolGateway(fetchFn: typeof globalThis.fetch, setup: GatewaySetup = {}): Promise<string> {
	const handler = createGatewayHandler({
		accounts: setup.accounts ?? defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
		...(setup.strategy === undefined ? {} : { strategy: setup.strategy }),
		...(setup.cooldownMs === undefined ? {} : { cooldownMs: setup.cooldownMs }),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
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

function answered(calls: string[], rateLimited?: string): typeof globalThis.fetch {
	return async (_input, init) => {
		const key = new Headers(init?.headers).get("x-api-key") ?? "";
		calls.push(key);
		if (key === rateLimited) {
			return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
				status: 429,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	};
}

describe("a gateway that pools its accounts", () => {
	it("spreads two requests over two accounts with round-robin", async () => {
		const calls: string[] = [];
		const base = await startPoolGateway(answered(calls), { strategy: "round-robin" });
		const first = await messagesRequest(`${base}/v1/messages`);
		const second = await messagesRequest(`${base}/v1/messages`);

		expect(first.headers.get("x-anvil-account")).toBe("acct-a");
		expect(first.headers.get("x-anvil-route-reason")).toBe("primary:round-robin");
		expect(second.headers.get("x-anvil-account")).toBe("acct-b");
		expect(calls).toEqual(["key-a", "key-b"]);
	});

	it("keeps a rate limited account out of the way of the next request", async () => {
		const calls: string[] = [];
		const base = await startPoolGateway(answered(calls, "key-a"), { cooldownMs: 60_000 });
		const first = await messagesRequest(`${base}/v1/messages`);
		expect(first.headers.get("x-anvil-account")).toBe("acct-b");

		const second = await messagesRequest(`${base}/v1/messages`);
		expect(second.headers.get("x-anvil-account")).toBe("acct-b");
		expect(second.headers.get("x-anvil-route-reason")).toBe("primary");
		expect(calls).toEqual(["key-a", "key-b", "key-b"]);

		const pool = (await (await fetch(`${base}/pool`)).json()) as PoolSnapshot;
		expect(pool.strategy).toBe("order");
		expect(pool.cooldownMs).toBe(60_000);
		const benched = pool.accounts.find((entry) => entry.id === "acct-a");
		expect(benched?.lastStatus).toBe(429);
		expect(benched?.coolingUntil).toBeGreaterThan(Date.now());
		expect(pool.accounts.every((entry) => entry.inFlight === 0)).toBe(true);
	});

	it("sends a second request elsewhere while the first account is busy", async () => {
		const calls: string[] = [];
		const started = deferred();
		const release = deferred();
		const upstream: typeof globalThis.fetch = async (_input, init) => {
			const key = new Headers(init?.headers).get("x-api-key") ?? "";
			calls.push(key);
			if (key === "a") {
				started.resolve();
				await release.promise;
			}
			return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
		};
		const base = await startPoolGateway(upstream, { accounts: [account("a", { maxConcurrent: 1 }), account("b")] });

		const first = messagesRequest(`${base}/v1/messages`);
		await started.promise;
		const second = await messagesRequest(`${base}/v1/messages`);
		expect(second.headers.get("x-anvil-account")).toBe("b");
		release.resolve();

		const firstResponse = await first;
		expect(firstResponse.headers.get("x-anvil-account")).toBe("a");
		expect(calls).toEqual(["a", "b"]);
	});
});

describe("accounts file", () => {
	const one = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		models: [MODEL],
		apiKey: "key-a",
	};

	it("keeps a weight and a concurrency limit", () => {
		const accounts = parseAccounts(JSON.stringify({ accounts: [{ ...one, weight: 3, maxConcurrent: 2 }] }));
		expect(accounts[0]).toMatchObject({ weight: 3, maxConcurrent: 2 });
	});

	it("refuses a weight or a limit that is not a positive integer", () => {
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...one, weight: 0 }] }))).toThrow(
			/weight that is not a positive integer/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...one, maxConcurrent: 1.5 }] }))).toThrow(
			/maxConcurrent that is not a positive integer/,
		);
	});
});
