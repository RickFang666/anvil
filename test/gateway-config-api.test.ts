import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeAgent } from "@anvil-agent/config";
import { createGatewayHandler, defaultAccounts, GatewayState, loadGatewayFile, startGateway } from "@anvil-agent/gateway";
import { startUi, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

beforeEach(() => {
	// OpenCode's own folder comes from the environment, so a machine that sets it must not decide where a test writes.
	vi.stubEnv("OPENCODE_CONFIG_DIR", "");
	vi.stubEnv("XDG_CONFIG_HOME", "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))));
});

interface Reply {
	status: number;
	body: any;
}

async function getJson(url: string): Promise<Reply> {
	const response = await fetch(url);
	return { status: response.status, body: await response.json() };
}

async function send(method: string, url: string, body?: unknown): Promise<Reply> {
	const response = await fetch(url, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	return { status: response.status, body: await response.json() };
}

/** A gateway that answers its own routes and refuses everything upstream. */
async function startPlainGateway(): Promise<string> {
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: (async () => {
			throw new Error("no upstream in this test");
		}) as typeof globalThis.fetch,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

/** A gateway whose reload re-reads `<cwd>/.anvil/gateway.json`, the way the CLI wires it. */
async function startReloadableGateway(cwd: string, fetchFn?: typeof globalThis.fetch): Promise<string> {
	const started = await startGateway({
		port: 0,
		accounts: defaultAccounts("http://upstream.test"),
		fetch:
			fetchFn ??
			((async () => {
				throw new Error("no upstream in this test");
			}) as typeof globalThis.fetch),
		reload: async () => {
			const file = await loadGatewayFile(join(cwd, ".anvil", "gateway.json"));
			return {
				accounts: file.accounts,
				...(file.route === undefined ? {} : { strategy: file.route }),
				...(file.cooldownSeconds === undefined ? {} : { cooldownMs: file.cooldownSeconds * 1000 }),
				groups: file.groups,
			};
		},
	});
	servers.push(started.server);
	return started.url;
}

async function startUiAt(gatewayUrl: string | undefined, cwd: string, home: string): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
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

async function startTestUi(gatewayUrl?: string): Promise<{ ui: UiServer; cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-gw-api-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-gw-home-"));
	const ui = await startUiAt(gatewayUrl, cwd, home);
	return { ui, cwd, home };
}

const accountInput = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
	id: "anthropic",
	provider: "anthropic",
	protocol: "anthropic-messages",
	baseUrl: "https://api.anthropic.com",
	apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
	models: ["claude-sonnet-4-5"],
	...overrides,
});

async function writeConfig(cwd: string, config: unknown): Promise<string> {
	const file = join(cwd, ".anvil", "gateway.json");
	await mkdir(join(cwd, ".anvil"), { recursive: true });
	await writeFile(file, typeof config === "string" ? config : `${JSON.stringify(config, null, 2)}\n`, "utf8");
	return file;
}

describe("GET /api/gateway/config", () => {
	it("shows an empty config and the provider presets when no file or gateway exists", async () => {
		const { ui, cwd } = await startTestUi();

		const { status, body } = await getJson(`${ui.url}/api/gateway/config`);

		expect(status).toBe(200);
		expect(body).toMatchObject({
			file: join(cwd, ".anvil", "gateway.json"),
			exists: false,
			running: false,
			route: "order",
			cooldownSeconds: 30,
			accounts: [],
			groups: [],
		});
		expect(body.gatewayUrl).toBeUndefined();
		expect(body.presets.map((preset: { id: string }) => preset.id)).toContain("anthropic");
		expect(body.presets.find((preset: { id: string }) => preset.id === "anthropic")).toMatchObject({
			protocol: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			apiKeyEnv: "ANTHROPIC_API_KEY",
		});
		expect(body.presets.find((preset: { id: string }) => preset.id === "volcengine-ark-anthropic")).toMatchObject({
			auth: "bearer",
		});
	});

	it("reads an existing file without returning a key, and reports hasKey from the real environment", async () => {
		vi.stubEnv("ANVIL_TEST_ANTHROPIC_KEY", "sk-real");
		vi.stubEnv("ANVIL_TEST_UNSET_KEY", "");
		const { ui, cwd } = await startTestUi();
		await writeConfig(cwd, {
			route: "weighted",
			cooldownSeconds: 12,
			accounts: [
				accountInput({
					apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
					auth: "bearer",
					headers: { "x-tenant": "team-a" },
					weight: 2,
					maxConcurrent: 3,
					quota: { window: "day", maxTokens: 2000, maxRequests: 500 },
					aliases: { fast: "claude-sonnet-4-5" },
				}),
				accountInput({
					id: "inline",
					provider: "openai",
					protocol: "openai-responses",
					baseUrl: "https://api.openai.com/v1",
					apiKeyEnv: undefined,
					apiKey: "sk-inline-secret",
					models: ["gpt-5"],
				}),
				accountInput({ id: "missing", apiKeyEnv: "ANVIL_TEST_UNSET_KEY" }),
				accountInput({ id: "minted", apiKeyEnv: undefined, tokenCommand: { command: "print-key", args: ["--json"] } }),
				accountInput({
					id: "signed",
					apiKeyEnv: undefined,
					login: { deviceUrl: "https://login.test/device", tokenUrl: "https://login.test/token", clientId: "anvil" },
				}),
			],
		});

		const { status, body } = await getJson(`${ui.url}/api/gateway/config`);

		expect(status).toBe(200);
		expect(body).toMatchObject({ exists: true, route: "weighted", cooldownSeconds: 12, running: false });
		expect(JSON.stringify(body)).not.toContain("sk-inline-secret");
		expect(JSON.stringify(body)).not.toContain("sk-real");
		const [first, second, third, fourth, fifth] = body.accounts;
		expect(first).toMatchObject({
			id: "anthropic",
			provider: "anthropic",
			protocol: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			models: ["claude-sonnet-4-5"],
			apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
			hasKey: true,
			hasInlineKey: false,
			auth: "bearer",
			headers: { "x-tenant": "team-a" },
			weight: 2,
			maxConcurrent: 3,
			quota: { window: "day", maxTokens: 2000, maxRequests: 500 },
			aliases: { fast: "claude-sonnet-4-5" },
		});
		expect(second).toMatchObject({ id: "inline", hasInlineKey: true, hasKey: false });
		expect(second.apiKey).toBeUndefined();
		expect(second.apiKeyEnv).toBeUndefined();
		expect(third).toMatchObject({ id: "missing", hasKey: false, hasInlineKey: false });
		expect(fourth).toMatchObject({ id: "minted", hasKey: false, tokenCommand: { command: "print-key", args: ["--json"] } });
		expect(fifth).toMatchObject({
			id: "signed",
			hasKey: false,
			login: { deviceUrl: "https://login.test/device", tokenUrl: "https://login.test/token", clientId: "anvil" },
		});
	});

	it("reads routing groups from the file in order", async () => {
		const { ui, cwd } = await startTestUi();
		await writeConfig(cwd, {
			accounts: [
				accountInput({ aliases: { fast: "claude-sonnet-4-5" } }),
				accountInput({
					id: "openai",
					provider: "openai",
					protocol: "openai-responses",
					baseUrl: "https://api.openai.com/v1",
					apiKeyEnv: "ANVIL_TEST_OPENAI_KEY",
					models: ["gpt-5"],
				}),
			],
			groups: {
				chain: [
					{ account: "anthropic", model: "fast" },
					{ account: "openai", model: "gpt-5" },
				],
				backup: [{ account: "openai", model: "gpt-5" }],
			},
		});

		const { status, body } = await getJson(`${ui.url}/api/gateway/config`);

		expect(status).toBe(200);
		expect(body.groups).toEqual([
			{ name: "chain", targets: [{ account: "anthropic", model: "fast" }, { account: "openai", model: "gpt-5" }] },
			{ name: "backup", targets: [{ account: "openai", model: "gpt-5" }] },
		]);
	});

	it("answers 400 for an invalid routing group in the file", async () => {
		const { ui, cwd } = await startTestUi();
		await writeConfig(cwd, { accounts: [accountInput()], groups: { chain: [{ account: "ghost", model: "claude-sonnet-4-5" }] } });

		const invalid = await getJson(`${ui.url}/api/gateway/config`);
		expect(invalid.status).toBe(400);
		expect(invalid.body.error).toContain('group "chain" target #1 names account "ghost", which is not in this file');
	});

	it("answers 400 for an invalid file without taking the UI down", async () => {
		const { ui, cwd } = await startTestUi();
		await writeConfig(cwd, { route: "fastest", accounts: [accountInput()] });

		const invalid = await getJson(`${ui.url}/api/gateway/config`);
		expect(invalid.status).toBe(400);
		expect(invalid.body.error).toContain('gateway file: route "fastest"');

		await writeConfig(cwd, "{ not json");
		const broken = await getJson(`${ui.url}/api/gateway/config`);
		expect(broken.status).toBe(400);
		expect(broken.body.error).toContain("not JSON");
		expect((await getJson(`${ui.url}/api/state`)).status).toBe(200);
	});
});

describe("PUT /api/gateway/config", () => {
	it("writes the file atomically, strips UI fields and never returns the key", async () => {
		const { ui, cwd } = await startTestUi();

		const saved = await send("PUT", `${ui.url}/api/gateway/config`, {
			route: "round-robin",
			cooldownSeconds: 10,
			accounts: [
				accountInput({ hasKey: true, hasInlineKey: false, apiKey: "sk-saved-secret", apiKeyEnv: undefined }),
				accountInput({ id: "env", apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY" }),
			],
		});

		expect(saved.status).toBe(200);
		expect(saved.body.applied).toBe(false);
		expect(saved.body.config).toMatchObject({ exists: true, route: "round-robin", cooldownSeconds: 10, running: false });
		expect(JSON.stringify(saved.body)).not.toContain("sk-saved-secret");
		expect(saved.body.config.accounts[0]).toMatchObject({ id: "anthropic", hasInlineKey: true, hasKey: false });
		expect(saved.body.config.accounts[0].apiKey).toBeUndefined();

		const dir = join(cwd, ".anvil");
		const text = await readFile(join(dir, "gateway.json"), "utf8");
		const written = JSON.parse(text) as { route: string; cooldownSeconds: number; accounts: Record<string, unknown>[] };
		expect(written.route).toBe("round-robin");
		expect(written.cooldownSeconds).toBe(10);
		expect(written.accounts[0]).toEqual({
			id: "anthropic",
			provider: "anthropic",
			protocol: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			models: ["claude-sonnet-4-5"],
			apiKey: "sk-saved-secret",
		});
		expect(text.endsWith("}\n")).toBe(true);
		expect(text).toContain('\n  "route": "round-robin"');
		// No temporary file is left beside the config.
		expect(await readdir(dir)).toEqual(["gateway.json"]);
	});

	it("writes the defaults when route and cooldown are omitted, and keeps an existing file's values", async () => {
		const { ui, cwd } = await startTestUi();

		const created = await send("PUT", `${ui.url}/api/gateway/config`, { accounts: [accountInput()] });
		expect(created.status).toBe(200);
		expect(created.body.config).toMatchObject({ route: "order", cooldownSeconds: 30 });
		const file = join(cwd, ".anvil", "gateway.json");
		const first = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
		expect(first).toMatchObject({ route: "order", cooldownSeconds: 30 });

		await writeConfig(cwd, { route: "weighted", cooldownSeconds: 12, accounts: [accountInput()] });
		const kept = await send("PUT", `${ui.url}/api/gateway/config`, { accounts: [accountInput({ models: ["other"] })] });
		expect(kept.status).toBe(200);
		expect(kept.body.config).toMatchObject({ route: "weighted", cooldownSeconds: 12 });
		const second = JSON.parse(await readFile(file, "utf8")) as { route: string; cooldownSeconds: number };
		expect(second).toMatchObject({ route: "weighted", cooldownSeconds: 12 });
	});

	it("saves routing groups, keeps them when a save omits them, and removes them with an empty list", async () => {
		const { ui, cwd } = await startTestUi();
		const file = join(cwd, ".anvil", "gateway.json");
		const accounts = [
			accountInput({ aliases: { fast: "claude-sonnet-4-5" } }),
			accountInput({
				id: "openai",
				provider: "openai",
				protocol: "openai-responses",
				baseUrl: "https://api.openai.com/v1",
				apiKeyEnv: "ANVIL_TEST_OPENAI_KEY",
				models: ["gpt-5"],
			}),
		];
		const groups = [
			{
				name: "chain",
				targets: [
					{ account: "anthropic", model: "fast" },
					{ account: "openai", model: "gpt-5" },
				],
			},
		];

		const saved = await send("PUT", `${ui.url}/api/gateway/config`, { route: "order", cooldownSeconds: 30, accounts, groups });
		expect(saved.status).toBe(200);
		expect(saved.body.config.groups).toEqual(groups);
		let written = JSON.parse(await readFile(file, "utf8")) as { groups?: Record<string, unknown> };
		expect(written.groups).toEqual({
			chain: [
				{ account: "anthropic", model: "fast" },
				{ account: "openai", model: "gpt-5" },
			],
		});

		// A save that does not mention groups keeps the ones the file already had.
		const kept = await send("PUT", `${ui.url}/api/gateway/config`, { accounts });
		expect(kept.status).toBe(200);
		expect(kept.body.config.groups).toEqual(groups);
		written = JSON.parse(await readFile(file, "utf8")) as { groups?: Record<string, unknown> };
		expect(written.groups).toHaveProperty("chain");

		// The map form the file uses is accepted too.
		const mapped = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts,
			groups: { mapped: [{ account: "anthropic", model: "claude-sonnet-4-5" }] },
		});
		expect(mapped.status).toBe(200);
		expect(mapped.body.config.groups).toEqual([
			{ name: "mapped", targets: [{ account: "anthropic", model: "claude-sonnet-4-5" }] },
		]);

		// An empty list removes every group from the file.
		const cleared = await send("PUT", `${ui.url}/api/gateway/config`, { accounts, groups: [] });
		expect(cleared.status).toBe(200);
		expect(cleared.body.config.groups).toEqual([]);
		written = JSON.parse(await readFile(file, "utf8")) as { groups?: Record<string, unknown> };
		expect(written.groups).toBeUndefined();
	});

	it("rejects invalid routing groups without touching the file", async () => {
		const { ui, cwd } = await startTestUi();
		const file = await writeConfig(cwd, { route: "order", cooldownSeconds: 30, accounts: [accountInput()] });
		const before = await readFile(file, "utf8");
		const accounts = [
			accountInput(),
			accountInput({
				id: "openai",
				provider: "openai",
				protocol: "openai-responses",
				baseUrl: "https://api.openai.com/v1",
				apiKeyEnv: "ANVIL_TEST_OPENAI_KEY",
				models: ["gpt-5"],
			}),
		];
		const cases: [unknown, string][] = [
			["nope", "groups must be an array"],
			[[{ targets: [{ account: "anthropic", model: "claude-sonnet-4-5" }] }], "group #1 needs a name"],
			[
				[
					{ name: "fast", targets: [{ account: "anthropic", model: "claude-sonnet-4-5" }] },
					{ name: "fast", targets: [{ account: "anthropic", model: "claude-sonnet-4-5" }] },
				],
				'two groups share the name "fast"',
			],
			[[{ name: "bad name", targets: [{ account: "anthropic", model: "claude-sonnet-4-5" }] }], 'group name "bad name"'],
			[[{ name: "fast", targets: [] }], 'group "fast" must be a non-empty array'],
			[
				[{ name: "fast", targets: [{ account: "ghost", model: "claude-sonnet-4-5" }] }],
				'names account "ghost", which is not in this file',
			],
			[
				[{ name: "fast", targets: [{ account: "anthropic", model: "gpt-5" }] }],
				'names model "gpt-5", which account "anthropic" does not serve',
			],
			[[{ name: "fast", targets: [{ model: "claude-sonnet-4-5" }] }], 'group "fast" target #1 needs an account id'],
		];
		for (const [groups, expected] of cases) {
			const result = await send("PUT", `${ui.url}/api/gateway/config`, { accounts, groups });
			expect(result.status).toBe(400);
			expect(result.body.error).toContain(expected);
		}
		expect(await readFile(file, "utf8")).toBe(before);
		expect(await readdir(join(cwd, ".anvil"))).toEqual(["gateway.json"]);
	});

	it("rejects an invalid config without touching the file", async () => {
		const { ui, cwd } = await startTestUi();
		const file = await writeConfig(cwd, { route: "order", cooldownSeconds: 30, accounts: [accountInput()] });
		const before = await readFile(file, "utf8");

		const cases: [unknown, string][] = [
			[{ route: "fastest", accounts: [accountInput()] }, 'route "fastest"'],
			[{ cooldownSeconds: -5, accounts: [accountInput()] }, "cooldownSeconds"],
			[{ cooldownSeconds: "30", accounts: [accountInput()] }, "cooldownSeconds"],
			[{ accounts: [] }, 'non-empty "accounts" array'],
			[{}, 'non-empty "accounts" array'],
			[{ accounts: [accountInput({ protocol: "grpc" })] }, "unknown protocol"],
			[{ accounts: [accountInput({ apiKeyEnv: undefined })] }, "needs an apiKey, an apiKeyEnv, a tokenCommand or a login"],
			[{ accounts: [accountInput({ id: "a" }), accountInput({ id: "a" })] }, 'two accounts share the id "a"'],
		];
		for (const [body, expected] of cases) {
			const result = await send("PUT", `${ui.url}/api/gateway/config`, body);
			expect(result.status).toBe(400);
			expect(result.body.error).toContain(expected);
		}

		expect(await readFile(file, "utf8")).toBe(before);
		expect(await readdir(join(cwd, ".anvil"))).toEqual(["gateway.json"]);
	});

	it("keeps the inline key an account already had when its other fields are edited", async () => {
		const { ui, cwd } = await startTestUi();
		const file = await writeConfig(cwd, {
			accounts: [
				{
					id: "anthropic",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m"],
					apiKey: "sk-kept",
				},
				{
					id: "env",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m"],
					apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
				},
			],
		});

		// Edit the first without naming a key, and leave the second's blank apiKey empty.
		const edited = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts: [
				{
					id: "anthropic",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m", "m2"],
					weight: 3,
					apiKey: "",
				},
				{
					id: "env",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m"],
					apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
					apiKey: "",
				},
			],
		});
		expect(edited.status).toBe(200);
		expect(edited.body.config.accounts[0]).toMatchObject({ hasInlineKey: true, weight: 3 });

		let written = JSON.parse(await readFile(file, "utf8")) as { accounts: Record<string, unknown>[] };
		expect(written.accounts[0]).toMatchObject({ id: "anthropic", models: ["m", "m2"], weight: 3, apiKey: "sk-kept" });
		expect(written.accounts[1]).not.toHaveProperty("apiKey");
		expect(written.accounts[1]).toMatchObject({ apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY" });

		// A new non-empty key replaces the inline one.
		const replaced = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts: [
				{
					id: "anthropic",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m"],
					apiKey: "sk-new",
				},
			],
		});
		expect(replaced.status).toBe(200);
		written = JSON.parse(await readFile(file, "utf8")) as { accounts: Record<string, unknown>[] };
		expect(written.accounts[0]?.apiKey).toBe("sk-new");

		// Naming an environment variable means no inline key is carried over.
		const switched = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts: [
				{
					id: "anthropic",
					provider: "anthropic",
					protocol: "anthropic-messages",
					baseUrl: "https://api.anthropic.com",
					models: ["m"],
					apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY",
				},
			],
		});
		expect(switched.status).toBe(200);
		written = JSON.parse(await readFile(file, "utf8")) as { accounts: Record<string, unknown>[] };
		expect(written.accounts[0]).not.toHaveProperty("apiKey");
		expect(written.accounts[0]).toMatchObject({ apiKeyEnv: "ANVIL_TEST_ANTHROPIC_KEY" });
	});

	it("applies a save live when the running gateway can reload", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-gw-api-"));
		const home = await mkdtemp(join(tmpdir(), "anvil-gw-home-"));
		const gatewayUrl = await startReloadableGateway(cwd);
		const ui = await startUiAt(gatewayUrl, cwd, home);

		const before = await getJson(`${ui.url}/api/gateway/config`);
		expect(before.body).toMatchObject({ gatewayUrl, running: true, exists: false });

		const saved = await send("PUT", `${ui.url}/api/gateway/config`, {
			route: "weighted",
			cooldownSeconds: 7,
			accounts: [
				{
					id: "inline",
					provider: "openai",
					protocol: "openai-responses",
					baseUrl: "https://api.openai.com/v1",
					apiKey: "sk-live",
					models: ["gpt-live"],
				},
			],
			groups: [{ name: "live", targets: [{ account: "inline", model: "gpt-live" }] }],
		});

		expect(saved.status).toBe(200);
		expect(saved.body.applied).toBe(true);
		expect(saved.body.config).toMatchObject({
			running: true,
			route: "weighted",
			cooldownSeconds: 7,
			groups: [{ name: "live", targets: [{ account: "inline", model: "gpt-live" }] }],
		});
		const models = await getJson(`${ui.url}/api/gateway/models`);
		expect(models.body.data.map((entry: { id: string }) => entry.id)).toEqual(["gpt-live", "group/live"]);
		const pool = await getJson(`${ui.url}/api/gateway/pool`);
		expect(pool.body.strategy).toBe("weighted");
		expect(pool.body.cooldownMs).toBe(7_000);
		expect(pool.body.accounts.map((entry: { id: string }) => entry.id)).toEqual(["inline"]);
		expect(pool.body.groups).toEqual([{ name: "live", targets: [{ account: "inline", model: "gpt-live" }] }]);
	});

	it("routes a saved group through a live gateway after the reload", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-gw-api-"));
		const home = await mkdtemp(join(tmpdir(), "anvil-gw-home-"));
		const openaiJson = {
			id: "chatcmpl_up",
			object: "chat.completion",
			created: 0,
			model: "gpt-5",
			choices: [{ index: 0, message: { role: "assistant", content: "second answered" }, finish_reason: "stop" }],
			usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
		};
		const upstream: typeof globalThis.fetch = async (_input, init) => {
			const key = new Headers(init?.headers).get("x-api-key") ?? "";
			if (key === "key-first") {
				return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
					status: 429,
					headers: { "content-type": "application/json" },
				});
			}
			return new Response(JSON.stringify(openaiJson), { status: 200, headers: { "content-type": "application/json" } });
		};
		const gatewayUrl = await startReloadableGateway(cwd, upstream);
		const ui = await startUiAt(gatewayUrl, cwd, home);

		const saved = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts: [
				{
					id: "first",
					provider: "mock-anthropic",
					protocol: "anthropic-messages",
					baseUrl: "http://first.test",
					apiKey: "key-first",
					models: ["model-one"],
				},
				{
					id: "second",
					provider: "mock-openai",
					protocol: "openai-chat-completions",
					baseUrl: "http://second.test",
					apiKey: "key-second",
					models: ["model-two"],
				},
			],
			groups: [
				{
					name: "chain",
					targets: [
						{ account: "first", model: "model-one" },
						{ account: "second", model: "model-two" },
					],
				},
			],
		});
		expect(saved.status).toBe(200);
		expect(saved.body.applied).toBe(true);

		const response = await fetch(`${gatewayUrl}/v1/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ model: "group/chain", max_tokens: 64, stream: false, messages: [{ role: "user", content: "hi" }] }),
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("second");
		expect(await response.json()).toMatchObject({
			type: "message",
			content: [{ type: "text", text: "second answered" }],
		});

		const usage = await getJson(`${ui.url}/api/gateway/usage`);
		expect(usage.body.entries).toEqual([
			expect.objectContaining({ accountId: "first", model: "model-one", failures: 1 }),
			expect.objectContaining({ accountId: "second", model: "model-two", requests: 1 }),
		]);
		const pool = await getJson(`${ui.url}/api/gateway/pool`);
		expect(pool.body.groups).toEqual([
			{
				name: "chain",
				targets: [
					{ account: "first", model: "model-one" },
					{ account: "second", model: "model-two" },
				],
			},
		]);
	});

	it("saves with applied false when the gateway cannot reload", async () => {
		const { ui } = await startTestUi(await startPlainGateway());

		const saved = await send("PUT", `${ui.url}/api/gateway/config`, {
			accounts: [accountInput({ apiKey: "sk-1", apiKeyEnv: undefined })],
		});

		expect(saved.status).toBe(200);
		expect(saved.body.applied).toBe(false);
		expect(saved.body.config.running).toBe(true);
	});
});

describe("POST /api/gateway/reload", () => {
	it("asks the gateway to reload and reports whether it could", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-gw-api-"));
		const home = await mkdtemp(join(tmpdir(), "anvil-gw-home-"));
		const gatewayUrl = await startReloadableGateway(cwd);
		const ui = await startUiAt(gatewayUrl, cwd, home);

		await writeConfig(cwd, {
			route: "order",
			cooldownSeconds: 30,
			accounts: [
				{
					id: "inline",
					provider: "openai",
					protocol: "openai-responses",
					baseUrl: "https://api.openai.com/v1",
					apiKey: "sk-1",
					models: ["gpt-live"],
				},
			],
		});
		expect(await send("POST", `${ui.url}/api/gateway/reload`)).toEqual({ status: 200, body: { applied: true } });

		// A reload that fails still answers 200, with what the gateway said.
		await writeConfig(cwd, { route: "fastest", accounts: [] });
		const failed = await send("POST", `${ui.url}/api/gateway/reload`);
		expect(failed.status).toBe(200);
		expect(failed.body.applied).toBe(false);
		expect(failed.body.message).toContain('gateway file: route "fastest"');
	});

	it("says an old gateway cannot reload, and refuses when this UI has no gateway", async () => {
		const plain = await startTestUi(await startPlainGateway());
		const old = await send("POST", `${plain.ui.url}/api/gateway/reload`);
		expect(old).toEqual({
			status: 200,
			body: { applied: false, message: "this gateway cannot reload; restart it to apply the change" },
		});

		const { ui } = await startTestUi();
		const missing = await send("POST", `${ui.url}/api/gateway/reload`);
		expect(missing.status).toBe(503);
		expect(missing.body.error).toBe("this UI was started without a gateway");

		const offline = await startTestUi("http://127.0.0.1:1");
		const down = await send("POST", `${offline.ui.url}/api/gateway/reload`);
		expect(down.status).toBe(200);
		expect(down.body.applied).toBe(false);
		expect(down.body.message).toContain("the gateway did not answer");
	});
});

describe("GET /api/gateway/agents", () => {
	it("lists every agent under the configured home and falls back to the config file's models", async () => {
		const { ui, cwd, home } = await startTestUi();
		await writeConfig(cwd, {
			accounts: [
				accountInput({ models: ["claude-sonnet-4-5"], aliases: { fast: "claude-sonnet-4-5" } }),
				accountInput({ id: "other", models: ["claude-sonnet-4-5", "claude-opus-4-5"] }),
			],
			groups: { chain: [{ account: "anthropic", model: "fast" }] },
		});

		const { status, body } = await getJson(`${ui.url}/api/gateway/agents`);

		expect(status).toBe(200);
		expect(body.gatewayUrl).toBeUndefined();
		expect(body.running).toBe(false);
		expect(body.models).toEqual(["claude-sonnet-4-5", "fast", "claude-opus-4-5", "group/chain"]);
		expect(body.agents.map((agent: { name: string }) => agent.name)).toEqual(["claude", "codex", "gemini", "opencode"]);
		expect(body.agents[0]).toEqual({
			name: "claude",
			title: "Claude Code",
			files: [join(home, ".claude", "settings.json")],
			routed: false,
		});
		expect(body.agents.every((agent: { files: string[] }) => agent.files.every((file) => file.startsWith(home)))).toBe(true);
	});

	it("falls back to the config file when the gateway is down, and to an empty list without one", async () => {
		const offline = await startTestUi("http://127.0.0.1:1");
		await writeConfig(offline.cwd, { accounts: [accountInput({ models: ["fallback-model"] })] });
		const down = await getJson(`${offline.ui.url}/api/gateway/agents`);
		expect(down.body).toMatchObject({ gatewayUrl: "http://127.0.0.1:1", running: false, models: ["fallback-model"] });

		const empty = await startTestUi();
		expect((await getJson(`${empty.ui.url}/api/gateway/agents`)).body.models).toEqual([]);
	});

	it("asks a running gateway for its models and shows an agent as routed after it was routed", async () => {
		const { ui, home } = await startTestUi(await startPlainGateway());
		await routeAgent("claude", { url: "http://gw.test", model: "m", home });

		const { body } = await getJson(`${ui.url}/api/gateway/agents`);

		expect(body.running).toBe(true);
		expect(body.gatewayUrl).toBeDefined();
		expect(body.models).toContain("mock-anthropic");
		expect(body.agents.find((agent: { name: string }) => agent.name === "claude")?.routed).toBe(true);
		expect(body.agents.find((agent: { name: string }) => agent.name === "codex")?.routed).toBe(false);
	});
});

describe("POST /api/gateway/agents/:name/route and /restore", () => {
	it("routes an agent to a model the gateway serves, and restores it", async () => {
		const { ui, home } = await startTestUi(await startPlainGateway());

		const routed = await send("POST", `${ui.url}/api/gateway/agents/claude/route`, { model: "mock-anthropic" });

		expect(routed.status).toBe(200);
		expect(routed.body.result.files[0].file).toBe(join(home, ".claude", "settings.json"));
		expect(routed.body.result.settings[0]).toContain("ANTHROPIC_BASE_URL");
		expect(routed.body.agents.find((agent: { name: string }) => agent.name === "claude")?.routed).toBe(true);
		const settings = JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8")) as {
			env: Record<string, string>;
		};
		expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe("anvil");

		const restored = await send("POST", `${ui.url}/api/gateway/agents/claude/restore`, {});
		expect(restored.status).toBe(200);
		expect(restored.body.result.removed).toEqual([join(home, ".claude", "settings.json")]);
		expect(restored.body.agents.find((agent: { name: string }) => agent.name === "claude")?.routed).toBe(false);

		const again = await send("POST", `${ui.url}/api/gateway/agents/claude/restore`, {});
		expect(again.status).toBe(400);
		expect(again.body.error).toContain("nothing to restore");
	});

	it("refuses a route it cannot do", async () => {
		const { ui } = await startTestUi();

		const unknown = await send("POST", `${ui.url}/api/gateway/agents/ghost/route`, { model: "m" });
		expect(unknown.status).toBe(404);
		expect(unknown.body.error).toBe('cannot route "ghost"; agents: claude, codex, gemini, opencode');

		expect((await send("POST", `${ui.url}/api/gateway/agents/claude/route`, {})).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/gateway/agents/claude/route`, { model: "  " })).status).toBe(400);

		const noGateway = await send("POST", `${ui.url}/api/gateway/agents/claude/route`, { model: "m" });
		expect(noGateway.status).toBe(503);
		expect(noGateway.body.error).toBe("this UI was started without a gateway");

		const offline = await startTestUi("http://127.0.0.1:1");
		const down = await send("POST", `${offline.ui.url}/api/gateway/agents/claude/route`, { model: "m" });
		expect(down.status).toBe(502);
		expect(down.body.error).toContain("no Anvil gateway at http://127.0.0.1:1:");

		const live = await startTestUi(await startPlainGateway());
		const missing = await send("POST", `${live.ui.url}/api/gateway/agents/claude/route`, { model: "ghost" });
		expect(missing.status).toBe(400);
		expect(missing.body.error).toMatch(/^the gateway does not serve "ghost"; it serves: /);
		expect(missing.body.error).toContain("mock-anthropic");

		await mkdir(join(live.home, ".claude"), { recursive: true });
		await writeFile(join(live.home, ".claude", "settings.json"), "{ not json", "utf8");
		const broken = await send("POST", `${live.ui.url}/api/gateway/agents/claude/route`, { model: "mock-anthropic" });
		expect(broken.status).toBe(400);
		expect(broken.body.error).toContain("not JSON");
	});
});

describe("the gateway proxies that were already there", () => {
	it("keeps health, models, usage, pool and pool refresh working", async () => {
		const { ui } = await startTestUi(await startPlainGateway());

		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });
		expect((await getJson(`${ui.url}/api/gateway/models`)).body.data.map((entry: { id: string }) => entry.id)).toContain(
			"mock-anthropic",
		);
		expect((await getJson(`${ui.url}/api/gateway/usage`)).status).toBe(200);
		expect((await getJson(`${ui.url}/api/gateway/pool`)).status).toBe(200);
		expect((await send("POST", `${ui.url}/api/gateway/pool/refresh`, { id: "nope" })).status).toBe(404);
	});
});
