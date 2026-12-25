import type { Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	defaultAccounts,
	GatewayState,
	loadAccounts,
	openUsageFile,
	parseAccounts,
	parseUsageFile,
	parseUsageRecords,
	startGateway,
	UsageLedger,
	type UsageSnapshot,
} from "@anvil-agent/gateway";

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: "mock-anthropic",
	content: [{ type: "text", text: "hi" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

const upstream: typeof globalThis.fetch = async (_input, init) => {
	const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
	if (body.stream === false) {
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	}
	return new Response(
		[
			'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":4,"output_tokens":0}}}\n\n',
			'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
			'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
			'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":9}}\n\n',
			'event: message_stop\ndata: {"type":"message_stop"}\n\n',
		].join(""),
		{ status: 200, headers: { "content-type": "text/event-stream" } },
	);
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function ask(base: string): Promise<void> {
	const response = await fetch(`${base}/v1/messages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model: "mock-anthropic",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		}),
	});
	expect(response.status).toBe(200);
	await response.text();
}

async function usage(base: string): Promise<UsageSnapshot> {
	const response = await fetch(`${base}/usage`);
	expect(response.status).toBe(200);
	return (await response.json()) as UsageSnapshot;
}

async function startWith(usageFile: string): Promise<{ url: string; close: () => Promise<void> }> {
	const started = await startGateway({
		port: 0,
		accounts: defaultAccounts("http://upstream.test"),
		fetch: upstream,
		usageFile,
	});
	servers.push(started.server);
	return {
		url: started.url,
		close: async () => {
			await started.usage?.close();
			await new Promise<void>((resolve) => started.server.close(() => resolve()));
			servers.splice(servers.indexOf(started.server), 1);
		},
	};
}

function accountsFile(overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({
		accounts: [
			{
				id: "ark",
				provider: "ark",
				protocol: "anthropic-messages",
				baseUrl: "https://ark.example.com/api/compatible/",
				apiKeyEnv: "ARK_KEY",
				models: ["doubao-seed-evolving"],
				...overrides,
			},
		],
	});
}

describe("gateway accounts from a file", () => {
	it("reads the key from the environment and trims the base URL", () => {
		const [account] = parseAccounts(accountsFile(), { ARK_KEY: "sk-from-env" });

		expect(account).toEqual({
			id: "ark",
			provider: "ark",
			protocol: "anthropic-messages",
			baseUrl: "https://ark.example.com/api/compatible",
			apiKey: "sk-from-env",
			models: ["doubao-seed-evolving"],
		});
	});

	it("keeps the optional auth and headers an account declares", () => {
		const [account] = parseAccounts(accountsFile({ auth: "bearer", headers: { "x-tenant": "team-a" } }), {
			ARK_KEY: "sk-from-env",
		});

		expect(account).toMatchObject({ auth: "bearer", headers: { "x-tenant": "team-a" } });
	});

	it("keeps the settings of the account's own protocol", () => {
		const [account] = parseAccounts(accountsFile({ options: { cohere: { thinking: true, thinkingTokenBudget: 256 } } }), {
			ARK_KEY: "sk-from-env",
		});

		expect(account?.options).toEqual({ cohere: { thinking: true, thinkingTokenBudget: 256 } });
		expect(() => parseAccounts(accountsFile({ options: { cohere: { thinking: "yes" } } }), { ARK_KEY: "k" })).toThrow(
			'account "ark" has options that are not "providerOptions.cohere.thinking" must be true or false',
		);
	});

	it("says what is wrong with a file it cannot use", () => {
		expect(() => parseAccounts("not json", {})).toThrow("the file is not JSON");
		expect(() => parseAccounts('{"accounts":[]}', {})).toThrow('non-empty "accounts" array');
		expect(() => parseAccounts(accountsFile(), {})).toThrow("environment variable ARK_KEY, which is not set");
		expect(() => parseAccounts(accountsFile({ protocol: "grpc" }), { ARK_KEY: "k" })).toThrow("unknown protocol");
		expect(() => parseAccounts(accountsFile({ baseUrl: "ark.example.com" }), { ARK_KEY: "k" })).toThrow("not a URL");
		expect(() => parseAccounts(accountsFile({ baseUrl: "ftp://ark.example.com" }), { ARK_KEY: "k" })).toThrow("not http(s)");
		expect(() => parseAccounts(accountsFile({ models: [] }), { ARK_KEY: "k" })).toThrow('non-empty "models" array');
		expect(() => parseAccounts(accountsFile({ auth: "basic" }), { ARK_KEY: "k" })).toThrow("unknown auth");
		expect(() => parseAccounts(accountsFile({ headers: { "x-tenant": 7 } }), { ARK_KEY: "k" })).toThrow("map of strings");
		expect(() => parseAccounts(accountsFile({ apiKeyEnv: undefined, apiKey: "" }), {})).toThrow(
			"needs an apiKey, an apiKeyEnv, a tokenCommand or a login",
		);
	});

	it("reads a file a Windows editor left a byte order mark on", () => {
		const [account] = parseAccounts(`\uFEFF${accountsFile()}`, { ARK_KEY: "sk-from-env" });

		expect(account?.id).toBe("ark");
	});

	it("refuses two accounts with one id", () => {
		const text = JSON.stringify({
			accounts: [
				{ id: "a", provider: "p", protocol: "openai-responses", baseUrl: "https://a.test", apiKey: "k", models: ["m"] },
				{ id: "a", provider: "p", protocol: "openai-responses", baseUrl: "https://b.test", apiKey: "k", models: ["m"] },
			],
		});

		expect(() => parseAccounts(text, {})).toThrow('two accounts share the id "a"');
	});

	it("loads a file from disk", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-accounts-"));
		const path = join(dir, "gateway.json");
		await writeFile(path, accountsFile(), "utf8");

		const accounts = await loadAccounts(path, { ARK_KEY: "sk-from-env" });
		expect(accounts.map((account) => account.id)).toEqual(["ark"]);
	});
});

describe("usage records", () => {
	it("skips a line a crash left half-written", () => {
		const records = parseUsageRecords(
			[
				'{"kind":"start","since":1}',
				'{"at":1,"accountId":"a","provider":"p","protocol":"openai-responses","model":"m","outcome":"request","usage":{"inputTokens":1,"outputTokens":2,"totalTokens":3}}',
				'{"at":2,"accountId":"a","pro',
				'{"at":3,"accountId":"a","provider":"p","protocol":"grpc","model":"m","outcome":"failure"}',
				'{"at":4,"accountId":"a","provider":"p","protocol":"openai-responses","model":"m","outcome":"maybe"}',
				"",
			].join("\n"),
		);

		expect(records).toHaveLength(1);
		expect(records[0]).toMatchObject({ at: 1, outcome: "request" });
	});

	it("reads when counting started from the first line", () => {
		expect(parseUsageFile('{"kind":"start","since":42}\n{"kind":"start","since":7}\n').since).toBe(42);
		expect(parseUsageFile('{"at":1,"accountId":"a","provider":"p","protocol":"openai-responses","model":"m","outcome":"failure"}').since).toBeUndefined();
	});

	it("replays records into the totals, and reports when they started", () => {
		const ledger = new UsageLedger();
		ledger.apply({
			at: 1000,
			accountId: "a",
			provider: "p",
			protocol: "openai-responses",
			model: "m",
			outcome: "request",
			usage: { inputTokens: 4, outputTokens: 9, cacheReadTokens: 1, totalTokens: 0 },
		});
		ledger.apply({ at: 2000, accountId: "a", provider: "p", protocol: "openai-responses", model: "m", outcome: "failure" });

		const snapshot = ledger.snapshot();
		expect(snapshot.since).toBe(1000);
		expect(snapshot.entries[0]).toMatchObject({ attempts: 2, requests: 1, failures: 1, totalTokens: 13, lastUsedAt: 1000 });
	});

	it("hands every attempt it counts to the listener, and no replayed record", () => {
		const seen: number[] = [];
		const ledger = new UsageLedger({ onRecord: (record) => seen.push(record.at) });
		const [account] = defaultAccounts("http://upstream.test");

		ledger.apply({ at: 1, accountId: "a", provider: "p", protocol: "openai-responses", model: "m", outcome: "failure" });
		ledger.fail(account, "mock-anthropic");
		ledger.succeed(account, "mock-anthropic", { inputTokens: 1, outputTokens: 1, totalTokens: 2 });

		expect(seen).toHaveLength(2);
	});
});

describe("a usage ledger that survives a restart", () => {
	it("keeps what the first gateway spent and adds to it", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-usage-file-"));
		const usageFile = join(dir, "nested", "gateway-usage.jsonl");

		const first = await startWith(usageFile);
		await ask(first.url);
		const before = await usage(first.url);
		expect(before.totals).toMatchObject({ attempts: 1, requests: 1, failures: 0, totalTokens: 13 });
		await first.close();

		const second = await startWith(usageFile);
		const restored = await usage(second.url);
		expect(restored.since).toBe(before.since);
		expect(restored.totals).toMatchObject({ attempts: 1, requests: 1, failures: 0, totalTokens: 13 });
		expect(restored.entries[0]).toMatchObject({ accountId: "acct-a", model: "mock-anthropic" });

		await ask(second.url);
		const after = await usage(second.url);
		expect(after.totals).toMatchObject({ attempts: 2, requests: 2, failures: 0, totalTokens: 26 });
		await second.close();

		const text = await readFile(usageFile, "utf8");
		expect(parseUsageRecords(text)).toHaveLength(2);
		expect(parseUsageFile(text).since).toBe(before.since);
	});

	it("starts empty when the file is new, and writes one line per attempt", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-usage-file-"));
		const usageFile = join(dir, "gateway-usage.jsonl");
		const file = await openUsageFile(usageFile);
		const [account] = defaultAccounts("http://upstream.test");

		expect(file.ledger.snapshot().entries).toEqual([]);
		file.ledger.fail(account, "mock-anthropic");
		file.ledger.succeed(account, "mock-anthropic", { inputTokens: 2, outputTokens: 3, totalTokens: 5 });
		await file.close();

		const records = parseUsageRecords(await readFile(usageFile, "utf8"));
		expect(records.map((record) => record.outcome)).toEqual(["failure", "request"]);
		expect(records[1]?.usage).toMatchObject({ inputTokens: 2, outputTokens: 3, totalTokens: 5 });
	});

	it("refuses a usage file when the caller also hands in a state", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-usage-file-"));

		await expect(
			startGateway({
				port: 0,
				accounts: defaultAccounts("http://upstream.test"),
				fetch: upstream,
				usageFile: join(dir, "gateway-usage.jsonl"),
				state: new GatewayState(),
			}),
		).rejects.toThrow("usageFile needs a gateway that owns its state");
	});
});
