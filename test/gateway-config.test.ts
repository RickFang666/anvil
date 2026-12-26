import type { Server } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRouteStatus, restoreAgent, routeAgent } from "@anvil-agent/config";
import {
	defaultAccounts,
	GatewayState,
	loadAccounts,
	loadGatewayFile,
	openUsageFile,
	parseAccounts,
	parseGatewayFile,
	parseUsageFile,
	parseUsageRecords,
	QuotaLedger,
	startGateway,
	UsageLedger,
	type AccountQuota,
	type GatewayAccount,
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

describe("the gateway file", () => {
	const withRoute = JSON.stringify({
		route: "round-robin",
		cooldownSeconds: 15,
		accounts: [
			{
				id: "ark",
				provider: "ark",
				protocol: "anthropic-messages",
				baseUrl: "https://ark.example.com",
				apiKeyEnv: "ARK_KEY",
				models: ["m"],
			},
		],
	});

	it("reads the route and cooldown beside the accounts", () => {
		const file = parseGatewayFile(withRoute, { ARK_KEY: "k" });

		expect(file.route).toBe("round-robin");
		expect(file.cooldownSeconds).toBe(15);
		expect(file.accounts.map((account) => account.id)).toEqual(["ark"]);
		expect(file.accounts[0]?.apiKey).toBe("k");
	});

	it("leaves both out when the file does not name them, and parseAccounts still ignores them", () => {
		const bare = parseGatewayFile(accountsFile(), { ARK_KEY: "k" });

		expect(bare.route).toBeUndefined();
		expect(bare.cooldownSeconds).toBeUndefined();
		expect(bare.groups).toBeUndefined();
		expect("route" in bare).toBe(false);
		expect("cooldownSeconds" in bare).toBe(false);
		expect("groups" in bare).toBe(false);
		expect(parseAccounts(withRoute, { ARK_KEY: "k" }).map((account) => account.id)).toEqual(["ark"]);
	});

	it("reads routing groups beside the accounts and leaves them to parseGatewayFile", () => {
		const text = JSON.stringify({
			accounts: [
				{
					id: "ark",
					provider: "ark",
					protocol: "anthropic-messages",
					baseUrl: "https://ark.example.com",
					apiKeyEnv: "ARK_KEY",
					models: ["m", "m2"],
					aliases: { fast: "m" },
				},
				{
					id: "openai",
					provider: "openai",
					protocol: "openai-responses",
					baseUrl: "https://api.openai.com/v1",
					apiKeyEnv: "ARK_KEY",
					models: ["gpt-5"],
				},
			],
			groups: {
				fast: [
					{ account: "ark", model: "m" },
					{ account: "openai", model: "gpt-5" },
				],
				aliased: [{ account: "ark", model: "fast" }],
			},
		});

		const file = parseGatewayFile(text, { ARK_KEY: "k" });

		expect(file.groups).toEqual({
			fast: [
				{ account: "ark", model: "m" },
				{ account: "openai", model: "gpt-5" },
			],
			aliased: [{ account: "ark", model: "fast" }],
		});
		// parseAccounts keeps reading the accounts and ignores the groups key.
		expect(parseAccounts(text, { ARK_KEY: "k" }).map((account) => account.id)).toEqual(["ark", "openai"]);
	});

	it("says what is wrong with a routing group", () => {
		const withGroups = (groups: unknown): string =>
			JSON.stringify({
				accounts: [
					{
						id: "ark",
						provider: "ark",
						protocol: "anthropic-messages",
						baseUrl: "https://ark.example.com",
						apiKey: "k",
						models: ["m"],
					},
				],
				groups,
			});

		expect(() => parseGatewayFile(withGroups("fast"), {})).toThrow("gateway file: groups must be a map of group names");
		expect(() => parseGatewayFile(withGroups({ "fast lane": [{ account: "ark", model: "m" }] }), {})).toThrow(
			'gateway file: group name "fast lane" must start with a letter or digit',
		);
		expect(() => parseGatewayFile(withGroups({ fast: [] }), {})).toThrow('gateway file: group "fast" must be a non-empty array');
		expect(() => parseGatewayFile(withGroups({ fast: [{ account: "ark" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 needs a model id',
		);
		expect(() => parseGatewayFile(withGroups({ fast: [{ account: "ghost", model: "m" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 names account "ghost", which is not in this file',
		);
		expect(() => parseGatewayFile(withGroups({ fast: [{ account: "ark", model: "other" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 names model "other", which account "ark" does not serve',
		);
	});

	it("says what is wrong with a route or a cooldown", () => {
		expect(() => parseGatewayFile(JSON.stringify({ route: "fastest", accounts: [] }), {})).toThrow(
			'gateway file: route "fastest" is not a route strategy; expected order, round-robin, least-used, weighted',
		);
		expect(() => parseGatewayFile(JSON.stringify({ route: 7, accounts: [] }), {})).toThrow("gateway file: route 7");
		expect(() => parseGatewayFile(JSON.stringify({ cooldownSeconds: -1, accounts: [] }), {})).toThrow(
			"gateway file: cooldownSeconds must be a finite number >= 0, got -1",
		);
		expect(() => parseGatewayFile(JSON.stringify({ cooldownSeconds: "30", accounts: [] }), {})).toThrow(
			"gateway file: cooldownSeconds must be a finite number >= 0",
		);
		expect(() => parseGatewayFile("not json", {})).toThrow("the file is not JSON");
	});

	it("still reports account errors with the accounts prefix", () => {
		expect(() => parseGatewayFile(JSON.stringify({ route: "order", accounts: [] }), {})).toThrow(
			'gateway accounts: expected a non-empty "accounts" array',
		);
		expect(() => parseGatewayFile(withRoute, {})).toThrow('gateway accounts: account "ark" names the environment variable ARK_KEY');
	});

	it("loads a gateway file from disk", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-gateway-file-"));
		const path = join(dir, "gateway.json");
		await writeFile(
			path,
			JSON.stringify({
				route: "round-robin",
				cooldownSeconds: 15,
				accounts: [
					{
						id: "ark",
						provider: "ark",
						protocol: "anthropic-messages",
						baseUrl: "https://ark.example.com",
						apiKeyEnv: "ARK_KEY",
						models: ["m"],
					},
				],
				groups: { primary: [{ account: "ark", model: "m" }] },
			}),
			"utf8",
		);

		const file = await loadGatewayFile(path, { ARK_KEY: "sk-from-env" });

		expect(file.route).toBe("round-robin");
		expect(file.cooldownSeconds).toBe(15);
		expect(file.accounts[0]?.apiKey).toBe("sk-from-env");
		expect(file.groups).toEqual({ primary: [{ account: "ark", model: "m" }] });
	});
});

describe("the quota ledger across a reload", () => {
	const accountWith = (quota: AccountQuota): GatewayAccount => ({
		id: "a",
		provider: "p",
		protocol: "openai-responses",
		baseUrl: "http://upstream.test",
		apiKey: "k",
		models: ["m"],
		quota,
	});

	it("keeps what an account spent when its quota changes or the account goes away", () => {
		const ledger = new QuotaLedger([accountWith({ windowMs: 60_000, maxTokens: 100 })], { now: () => 1_000 });
		ledger.apply({
			at: 1_000,
			accountId: "a",
			provider: "p",
			protocol: "openai-responses",
			model: "m",
			outcome: "request",
			usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
		});

		ledger.setAccounts([accountWith({ windowMs: 60_000, maxTokens: 100, maxRequests: 5 })]);

		expect(ledger.stateOf("a")).toMatchObject({ tokens: 7, requests: 1, maxTokens: 100, maxRequests: 5, spent: false });
		ledger.setAccounts([]);
		expect(ledger.stateOf("a")).toBeUndefined();
		expect(ledger.snapshot()).toEqual([]);
	});
});

describe("whether an agent is routed", () => {
	beforeEach(() => {
		// OpenCode's own folder comes from the environment, so a machine that sets it must not decide where a test writes.
		vi.stubEnv("OPENCODE_CONFIG_DIR", "");
		vi.stubEnv("XDG_CONFIG_HOME", "");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("is false when the agent has no files, and never throws for files it cannot read", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-status-"));

		const status = await agentRouteStatus("claude", { home: dir });
		expect(status).toEqual({
			name: "claude",
			title: "Claude Code",
			files: [join(dir, ".claude", "settings.json")],
			routed: false,
		});

		// A file that is not JSON reads as not routed, and so does a directory where the file should be.
		await mkdir(join(dir, ".claude"), { recursive: true });
		await writeFile(join(dir, ".claude", "settings.json"), "{ not json", "utf8");
		expect((await agentRouteStatus("claude", { home: dir })).routed).toBe(false);
		const other = await mkdtemp(join(tmpdir(), "anvil-status-"));
		await mkdir(join(other, ".codex", "config.toml"), { recursive: true });
		expect((await agentRouteStatus("codex", { home: other })).routed).toBe(false);
	});

	it("is true after a route for every agent, and false again after a restore", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-status-"));

		for (const name of ["claude", "codex", "gemini", "opencode"]) {
			expect((await agentRouteStatus(name, { home: dir })).routed).toBe(false);
			await routeAgent(name, { url: "http://gw.test", model: "m", home: dir });
			const status = await agentRouteStatus(name, { home: dir });
			expect(status.routed).toBe(true);
			expect(status.files.every((file) => file.startsWith(dir))).toBe(true);
			await restoreAgent(name, { home: dir });
			expect((await agentRouteStatus(name, { home: dir })).routed).toBe(false);
		}
	});

	it("only counts a file that names the gateway it is asked about", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-status-"));
		await routeAgent("claude", { url: "http://one.test", model: "m", home: dir });

		expect((await agentRouteStatus("claude", { home: dir, url: "http://one.test" })).routed).toBe(true);
		expect((await agentRouteStatus("claude", { home: dir, url: "http://two.test" })).routed).toBe(false);
	});

	it("does not mistake an unrelated mention of anvil for a route", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-status-"));
		await mkdir(join(dir, ".claude"), { recursive: true });
		await writeFile(
			join(dir, ".claude", "settings.json"),
			JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", NOTE: "anvil" } }),
			"utf8",
		);

		expect((await agentRouteStatus("claude", { home: dir })).routed).toBe(false);
	});

	it("names the agents it can route", async () => {
		await expect(agentRouteStatus("ghost", { home: "/tmp" })).rejects.toThrow(
			'cannot route "ghost"; agents: claude, codex, gemini, opencode',
		);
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
