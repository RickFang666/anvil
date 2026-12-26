import { createServer, type Server } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayFile } from "@anvil-agent/gateway";
import { startUi, type UiOptions, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

const SECRETS = {
	claudeCurrent: "sk-claude-secret-yxp",
	claudeOther: "sk-claude-secret-zk",
	codex: "sk-codex-secret",
	codexAuth: "sk-codex-auth-unused",
};

/** Environment variables discovery reads; a developer's own keys must not change what a test finds. */
const ENV_KEYS = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL",
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"ANTHROPIC_DEFAULT_FABLE_MODEL",
	"OPENAI_API_KEY",
	"OPENAI_MODEL",
	"OPENAI_BASE_URL",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GEMINI_MODEL",
	"GOOGLE_GEMINI_BASE_URL",
	"OPENROUTER_API_KEY",
	"OPENROUTER_MODEL",
	"DEEPSEEK_API_KEY",
	"DEEPSEEK_MODEL",
	"MOONSHOT_API_KEY",
	"MOONSHOT_MODEL",
	"ZHIPU_API_KEY",
	"ZHIPU_MODEL",
	"ARK_API_KEY",
	"ARK_MODEL",
	"OPENCODE_CONFIG_DIR",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
];

beforeEach(() => {
	for (const key of ENV_KEYS) vi.stubEnv(key, "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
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

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

/**
 * Puts a stand-in program with this name in front of PATH, named the way the platform names
 * programs (`name.cmd` on Windows, where npm installs shims, and an executable `name` elsewhere),
 * so the PATH lookup finds it without depending on what the developer's machine has installed.
 */
async function stubProgramOnPath(name: string): Promise<void> {
	const bin = await mkdtemp(join(tmpdir(), "anvil-onboard-bin-"));
	const file = join(bin, process.platform === "win32" ? `${name}.cmd` : name);
	await writeFile(file, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
	if (process.platform !== "win32") await chmod(file, 0o755);
	const current = process.env.PATH ?? process.env.Path ?? "";
	vi.stubEnv("PATH", `${bin}${delimiter}${current}`);
}

interface CcSwitchRow {
	id: string;
	appType: "claude" | "codex";
	name: string;
	settings: unknown;
	current?: boolean;
}

/** A cc-switch v4 database as discovery reads it: one `providers` table with a JSON settings blob per row. */
async function writeCcSwitchDb(home: string, rows: readonly CcSwitchRow[]): Promise<void> {
	const dir = join(home, ".cc-switch");
	await mkdir(dir, { recursive: true });
	const db = new DatabaseSync(join(dir, "cc-switch.db"));
	try {
		db.exec(
			"CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, is_current INTEGER NOT NULL DEFAULT 0)",
		);
		const insert = db.prepare("INSERT INTO providers (id, app_type, name, settings_config, is_current) VALUES (?, ?, ?, ?, ?)");
		for (const row of rows) insert.run(row.id, row.appType, row.name, JSON.stringify(row.settings), row.current === true ? 1 : 0);
	} finally {
		db.close();
	}
}

function claudeSettings(token: string, baseUrl: string, model: string): unknown {
	return { env: { ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_MODEL: model } };
}

function codexSettings(key: string, baseUrl: string, model: string): unknown {
	return {
		auth: { OPENAI_API_KEY: SECRETS.codexAuth },
		config: [
			`model = ${JSON.stringify(model)}`,
			'model_provider = "ark"',
			"",
			"[model_providers.ark]",
			'name = "Ark"',
			`base_url = ${JSON.stringify(baseUrl)}`,
			'wire_api = "responses"',
			`experimental_bearer_token = ${JSON.stringify(key)}`,
			"",
		].join("\n"),
	};
}

const IDS = {
	claudeCurrent: "cc-switch-claude-ark-yxp",
	claudeOther: "cc-switch-claude-ark-zk",
	codex: "cc-switch-codex-ark-codex",
};

async function standardHome(): Promise<string> {
	const home = await mkdtemp(join(tmpdir(), "anvil-onboard-home-"));
	await writeCcSwitchDb(home, [
		{
			id: "claude-yxp",
			appType: "claude",
			name: "Ark yxp",
			settings: claudeSettings(SECRETS.claudeCurrent, "https://ark-yxp.example.test/api", "claude-sonnet-4-5"),
			current: true,
		},
		{
			id: "claude-zk",
			appType: "claude",
			name: "Ark zk",
			settings: claudeSettings(SECRETS.claudeOther, "https://ark-zk.example.test/api", "claude-sonnet-4-5"),
		},
		{
			id: "codex-ark",
			appType: "codex",
			name: "Ark Codex",
			settings: codexSettings(SECRETS.codex, "https://ark-codex.example.test/v1", "gpt-5-codex"),
		},
	]);
	return home;
}

async function startUiAt(
	cwd: string,
	home: string,
	run: Partial<UiRunOptions> = {},
	options: Partial<UiOptions> = {},
): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
		...options,
		run: {
			cwd,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			...run,
		},
	});
	uis.push(ui);
	return ui;
}

async function readJsonFile(file: string): Promise<any> {
	return JSON.parse(await readFile(file, "utf8"));
}

describe("GET /api/onboarding", () => {
	it("lists discovered providers without any key, the known agents, the gateway and the active project", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const ui = await startUiAt(cwd, home, { gatewayUrl });

		const { status, body } = await getJson(`${ui.url}/api/onboarding`);

		expect(status).toBe(200);
		expect(body.needsSetup).toBe(true);
		expect(body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });
		expect(body.project).toMatchObject({ name: basename(cwd), path: cwd, isCurrent: true });
		expect(body.providers.map((provider: { id: string }) => provider.id)).toEqual([IDS.claudeCurrent, IDS.claudeOther, IDS.codex]);
		expect(body.providers[0]).toEqual({
			id: IDS.claudeCurrent,
			label: "Ark yxp · Claude Code · cc-switch",
			source: "cc-switch",
			protocol: "anthropic-messages",
			baseUrl: "https://ark-yxp.example.test/api",
			models: ["claude-sonnet-4-5"],
			defaultModel: "claude-sonnet-4-5",
			isCurrent: true,
			hasKey: true,
		});
		expect(body.providers[1]).toMatchObject({ id: IDS.claudeOther, hasKey: true, defaultModel: "claude-sonnet-4-5" });
		expect(body.providers[1].isCurrent).toBeUndefined();
		expect(body.providers[2]).toEqual({
			id: IDS.codex,
			label: "Ark Codex · Codex · cc-switch",
			source: "cc-switch",
			protocol: "openai-responses",
			baseUrl: "https://ark-codex.example.test/v1",
			models: ["gpt-5-codex"],
			defaultModel: "gpt-5-codex",
			hasKey: true,
		});

		// No secret and no key-bearing field ever leaves the server.
		const text = JSON.stringify(body);
		for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
		expect(text).not.toContain("apiKey");
		expect(text).not.toContain("ANTHROPIC_AUTH_TOKEN");
		expect(text).not.toContain("ANTHROPIC_BASE_URL");
		expect(text).not.toContain("experimental_bearer_token");
		expect(body.providers.every((provider: Record<string, unknown>) => !("apiKey" in provider) && !("apiKeyEnv" in provider))).toBe(
			true,
		);

		expect(body.agents.map((agent: { name: string }) => agent.name)).toEqual(
			expect.arrayContaining(["claude", "codex", "copilot", "gemini", "goose", "opencode"]),
		);
		const codex = body.agents.find((agent: { name: string }) => agent.name === "codex");
		expect(codex).toMatchObject({ title: "Codex CLI", configured: false });
		expect(typeof codex.installed).toBe("boolean");
		expect(
			body.agents.every(
				(agent: { name: unknown; title: unknown; installed: unknown; configured: unknown }) =>
					typeof agent.name === "string" &&
					typeof agent.title === "string" &&
					typeof agent.installed === "boolean" &&
					agent.configured === false,
			),
		).toBe(true);
	});

	it("reports agents the project already configures and does not need setup when a provider is configured", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(
			join(cwd, ".anvil", "config.json"),
			JSON.stringify({ agents: { codex: { command: "codex-acp", description: "mine" } } }, null, "\t"),
			"utf8",
		);
		const ui = await startUiAt(cwd, home, { provider: "anthropic", model: "mock-anthropic" });

		const { body } = await getJson(`${ui.url}/api/onboarding`);

		expect(body.agents.find((agent: { name: string }) => agent.name === "codex")?.configured).toBe(true);
		expect(body.agents.find((agent: { name: string }) => agent.name === "claude")?.configured).toBe(false);
		expect(body.needsSetup).toBe(false);
		expect(body.gateway).toEqual({ running: false, auto: false });
	});

	it("does not need setup when a configured outside agent's command is on PATH, and does when it is not", async () => {
		const home = await standardHome();
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;

		// A configured agent whose command exists (an absolute path to this node binary) is enough to work.
		const ready = await mkdtemp(join(tmpdir(), "anvil-onboard-ready-"));
		await mkdir(join(ready, ".anvil"), { recursive: true });
		await writeFile(
			join(ready, ".anvil", "config.json"),
			JSON.stringify({ agents: { local: { command: process.execPath } } }, null, "\t"),
			"utf8",
		);
		const withAgent = await startUiAt(ready, home, { gatewayUrl });
		const withAgentBody = (await getJson(`${withAgent.url}/api/onboarding`)).body;
		expect(withAgentBody.needsSetup).toBe(false);

		// The same configuration naming a command that is not on PATH is not ready: setup is still needed.
		const missing = await mkdtemp(join(tmpdir(), "anvil-onboard-missing-"));
		await mkdir(join(missing, ".anvil"), { recursive: true });
		await writeFile(
			join(missing, ".anvil", "config.json"),
			JSON.stringify({ agents: { local: { command: "anvil-no-such-command-xyz" } } }, null, "\t"),
			"utf8",
		);
		const withoutAgent = await startUiAt(missing, home, { gatewayUrl });
		const withoutAgentBody = (await getJson(`${withoutAgent.url}/api/onboarding`)).body;
		expect(withoutAgentBody.needsSetup).toBe(true);
	});
});

describe("POST /api/onboarding/apply", () => {
	it("pools every selected provider into gateway.json, writes config.json and .gitignore, and starts the auto gateway", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const ui = await startUiAt(cwd, home, { gatewayUrl });

		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, {
			providerIds: [IDS.claudeCurrent, IDS.claudeOther, IDS.codex],
			agents: ["codex"],
		});

		expect(applied.status).toBe(200);
		expect(applied.body.ok).toBe(true);
		expect(applied.body.model).toBe("claude-sonnet-4-5");
		expect(applied.body.onboarding.needsSetup).toBe(false);
		expect(applied.body.onboarding.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });
		expect(applied.body.onboarding.agents.find((agent: { name: string }) => agent.name === "codex")).toMatchObject({
			title: "Codex CLI",
			configured: true,
		});
		expect(applied.body.onboarding.agents.find((agent: { name: string }) => agent.name === "claude")?.configured).toBe(false);
		expect(JSON.stringify(applied.body)).not.toContain(SECRETS.claudeCurrent);

		// gateway.json holds every selected provider as its own account, with inline keys discovery found.
		const anvilDir = join(cwd, ".anvil");
		const gatewayText = await readFile(join(anvilDir, "gateway.json"), "utf8");
		const parsedGateway = parseGatewayFile(gatewayText, {});
		expect(parsedGateway.accounts.map((account) => account.id)).toEqual([IDS.claudeCurrent, IDS.claudeOther, IDS.codex]);
		expect(parsedGateway.accounts.map((account) => account.apiKey)).toEqual([
			SECRETS.claudeCurrent,
			SECRETS.claudeOther,
			SECRETS.codex,
		]);
		expect(parsedGateway.accounts[0]).toMatchObject({
			protocol: "anthropic-messages",
			baseUrl: "https://ark-yxp.example.test/api",
			models: ["claude-sonnet-4-5"],
		});
		expect(parsedGateway.accounts[2]).toMatchObject({
			protocol: "openai-responses",
			baseUrl: "https://ark-codex.example.test/v1",
			models: ["gpt-5-codex"],
		});
		const rawGateway = JSON.parse(gatewayText) as { accounts: unknown[] };
		expect(rawGateway.accounts).toHaveLength(3);

		// config.json gets the chosen model, the gateway URL and the requested agent.
		const config = await readJsonFile(join(anvilDir, "config.json"));
		expect(config).toMatchObject({
			model: "claude-sonnet-4-5",
			gatewayUrl,
			agents: { codex: { command: "codex-acp" } },
		});

		// .gitignore keeps keys and local state out of git.
		const ignore = (await readFile(join(anvilDir, ".gitignore"), "utf8")).split(/\r?\n/).filter((line) => line.length > 0);
		expect(ignore).toEqual([
			"gateway.json",
			"gateway-usage.jsonl",
			"gateway-tokens.json",
			"devices.json",
			"checkpoints/",
			"worktrees/",
		]);

		// The gateway is running with both Claude accounts pooled for the same model.
		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });
		const pool = await getJson(`${ui.url}/api/gateway/pool`);
		expect(pool.body.accounts.map((account: { id: string }) => account.id).sort()).toEqual(
			[IDS.claudeCurrent, IDS.claudeOther, IDS.codex].sort(),
		);
		const models = await getJson(`${ui.url}/api/models`);
		expect(models.body).toMatchObject({ default: "claude-sonnet-4-5", source: "gateway" });
		expect(models.body.models.map((entry: { id: string }) => entry.id).sort()).toEqual(["claude-sonnet-4-5", "gpt-5-codex"]);
		expect((await getJson(`${ui.url}/api/state`)).body.model).toBe("claude-sonnet-4-5");
		expect((await getJson(`${ui.url}/api/agents`)).body.agents.map((agent: { name: string }) => agent.name)).toContain("codex");

		// The fresh onboarding view agrees, and still carries no keys.
		const after = await getJson(`${ui.url}/api/onboarding`);
		expect(after.body.needsSetup).toBe(false);
		expect(after.body.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });
		expect(JSON.stringify(after.body)).not.toContain(SECRETS.codex);

		await ui.close();
		uis.pop();
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
	});

	it("merges into an existing gateway.json, keeps its top-level settings and other accounts, and appends to .gitignore", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const anvilDir = join(cwd, ".anvil");
		await mkdir(anvilDir, { recursive: true });
		await writeFile(
			join(anvilDir, "gateway.json"),
			JSON.stringify(
				{
					route: "weighted",
					cooldownSeconds: 12,
					groups: { chain: [{ account: "keep-me", model: "kept-model" }] },
					accounts: [
						{
							id: "keep-me",
							provider: "mock-anthropic",
							protocol: "anthropic-messages",
							baseUrl: "http://kept.test",
							apiKey: "sk-kept",
							models: ["kept-model"],
						},
					],
				},
				null,
				2,
			),
			"utf8",
		);
		await writeFile(
			join(anvilDir, "config.json"),
			JSON.stringify({ model: "old-model", gatewayUrl, permission: "auto-edit" }, null, "\t"),
			"utf8",
		);
		await writeFile(join(anvilDir, ".gitignore"), "node_modules/\ngateway.json\n", "utf8");
		const ui = await startUiAt(cwd, home, { gatewayUrl });
		// The existing file already had an account, so the auto gateway was up before the apply.
		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });

		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [IDS.claudeCurrent] });

		expect(applied.status).toBe(200);
		expect(applied.body.model).toBe("claude-sonnet-4-5");
		const raw = await readJsonFile(join(anvilDir, "gateway.json"));
		expect(raw.route).toBe("weighted");
		expect(raw.cooldownSeconds).toBe(12);
		expect(raw.groups).toEqual({ chain: [{ account: "keep-me", model: "kept-model" }] });
		expect(raw.accounts.map((account: { id: string }) => account.id)).toEqual(["keep-me", IDS.claudeCurrent]);
		expect(raw.accounts[0].apiKey).toBe("sk-kept");

		const config = await readJsonFile(join(anvilDir, "config.json"));
		expect(config).toMatchObject({ model: "claude-sonnet-4-5", gatewayUrl, permission: "auto-edit" });

		const ignore = (await readFile(join(anvilDir, ".gitignore"), "utf8")).split(/\r?\n/).filter((line) => line.length > 0);
		expect(ignore).toEqual([
			"node_modules/",
			"gateway.json",
			"gateway-usage.jsonl",
			"gateway-tokens.json",
			"devices.json",
			"checkpoints/",
			"worktrees/",
		]);

		// The running gateway reloaded: the kept account and the new one both serve.
		const models = await getJson(`${ui.url}/api/models`);
		expect(models.body.source).toBe("gateway");
		expect(models.body.models.map((entry: { id: string }) => entry.id).sort()).toEqual([
			"claude-sonnet-4-5",
			"group/chain",
			"kept-model",
		]);
		const pool = await getJson(`${ui.url}/api/gateway/pool`);
		expect(pool.body.strategy).toBe("weighted");
		expect(pool.body.cooldownMs).toBe(12_000);
	});

	it("uses an explicit model, clears a direct provider once the gateway is up, and validates its input", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const ui = await startUiAt(cwd, home, { gatewayUrl, provider: "anthropic", model: "old-model" });

		const before = await getJson(`${ui.url}/api/onboarding`);
		expect(before.body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });
		expect(before.body.needsSetup).toBe(false);

		// Bad input is refused without writing anything.
		expect((await send("POST", `${ui.url}/api/onboarding/apply`, {})).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [] })).status).toBe(400);
		const unknown = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: ["not-a-provider"] });
		expect(unknown.status).toBe(400);
		expect(unknown.body.error).toContain("no discovered provider matches");
		const badAgent = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [IDS.codex], agents: ["ghost"] });
		expect(badAgent.status).toBe(400);
		expect(badAgent.body.error).toContain('unknown agent "ghost"');
		expect((await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [IDS.codex], model: "  " })).status).toBe(400);
		await expect(readFile(join(cwd, ".anvil", "gateway.json"), "utf8")).rejects.toThrow();

		// Unknown ids beside a known one are ignored; an explicit model wins over the provider's default.
		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, {
			providerIds: ["not-a-provider", IDS.codex],
			model: "custom-model",
		});

		expect(applied.status).toBe(200);
		expect(applied.body.model).toBe("custom-model");
		// The provider was cleared so the gateway is used, and the auto gateway started from the new file.
		expect(applied.body.onboarding.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });
		expect(applied.body.onboarding.needsSetup).toBe(false);
		expect((await getJson(`${ui.url}/api/state`)).body.model).toBe("custom-model");
		const config = await readJsonFile(join(cwd, ".anvil", "config.json"));
		expect(config).toMatchObject({ model: "custom-model", gatewayUrl });
		const raw = await readJsonFile(join(cwd, ".anvil", "gateway.json"));
		expect(raw.accounts.map((account: { id: string }) => account.id)).toEqual([IDS.codex]);
		const models = await getJson(`${ui.url}/api/models`);
		expect(models.body).toMatchObject({ default: "custom-model", source: "gateway" });
		expect(models.body.models.map((entry: { id: string }) => entry.id)).toContain("gpt-5-codex");
	});

	it("keeps a direct provider when no gateway ends up answering", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		// A server that answers, but is not a gateway: health is not ok and the port is taken.
		const occupied = createServer((_req, res) => {
			res.writeHead(404);
			res.end("not a gateway");
		});
		servers.push(occupied);
		await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", () => resolve()));
		const { port } = occupied.address() as AddressInfo;
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const logs: string[] = [];
		const ui = await startUiAt(
			cwd,
			home,
			{ gatewayUrl, provider: "anthropic", model: "old-model" },
			{ logger: (message) => logs.push(message) },
		);

		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [IDS.claudeCurrent] });

		expect(applied.status).toBe(200);
		expect(applied.body.model).toBe("claude-sonnet-4-5");
		expect(applied.body.onboarding.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });
		// The provider is still there, so the UI does not report a setup it cannot run.
		expect(applied.body.onboarding.needsSetup).toBe(false);
		expect(logs.some((line) => line.startsWith("could not start a gateway from .anvil/gateway.json:"))).toBe(true);
		// The files are still written for a later start.
		const raw = await readJsonFile(join(cwd, ".anvil", "gateway.json"));
		expect(raw.accounts.map((account: { id: string }) => account.id)).toEqual([IDS.claudeCurrent]);
	});

	it("writes only the first selected provider as an account when pool is false", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const ui = await startUiAt(cwd, home, { gatewayUrl });

		// A non-boolean pool is refused without writing anything.
		expect((await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [IDS.codex], pool: "no" })).status).toBe(400);
		await expect(readFile(join(cwd, ".anvil", "gateway.json"), "utf8")).rejects.toThrow();

		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, {
			providerIds: [IDS.claudeCurrent, IDS.claudeOther, IDS.codex],
			pool: false,
		});

		expect(applied.status).toBe(200);
		expect(applied.body.ok).toBe(true);
		// The model still comes from the first provider selected.
		expect(applied.body.model).toBe("claude-sonnet-4-5");
		expect(applied.body.onboarding.needsSetup).toBe(false);
		expect(applied.body.onboarding.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });

		// Only the first selected provider became an account; the other two were not pooled.
		const raw = await readJsonFile(join(cwd, ".anvil", "gateway.json"));
		expect(raw.accounts.map((account: { id: string }) => account.id)).toEqual([IDS.claudeCurrent]);
		expect(raw.accounts[0].apiKey).toBe(SECRETS.claudeCurrent);
		expect(JSON.stringify(raw)).not.toContain(SECRETS.claudeOther);
		expect(JSON.stringify(raw)).not.toContain(SECRETS.codex);

		const pool = await getJson(`${ui.url}/api/gateway/pool`);
		expect(pool.body.accounts.map((account: { id: string }) => account.id)).toEqual([IDS.claudeCurrent]);
		const models = await getJson(`${ui.url}/api/models`);
		expect(models.body).toMatchObject({ default: "claude-sonnet-4-5", source: "gateway" });
		expect(models.body.models.map((entry: { id: string }) => entry.id)).toEqual(["claude-sonnet-4-5"]);

		const config = await readJsonFile(join(cwd, ".anvil", "config.json"));
		expect(config).toMatchObject({ model: "claude-sonnet-4-5", gatewayUrl });
		const ignore = (await readFile(join(cwd, ".anvil", ".gitignore"), "utf8")).split(/\r?\n/).filter((line) => line.length > 0);
		expect(ignore).toEqual([
			"gateway.json",
			"gateway-usage.jsonl",
			"gateway-tokens.json",
			"devices.json",
			"checkpoints/",
			"worktrees/",
		]);
	});

	it("configures only agents when providerIds is empty, without a gateway or model change", async () => {
		const home = await standardHome();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-onboard-proj-"));
		const gatewayUrl = `http://127.0.0.1:${await freePort()}`;
		const ui = await startUiAt(cwd, home, { gatewayUrl });
		// The agent's ACP command has to be on PATH for the workspace to count as ready.
		await stubProgramOnPath("codex-acp");

		const before = await getJson(`${ui.url}/api/onboarding`);
		expect(before.body.needsSetup).toBe(true);

		// No providers and no agents is still refused; an unknown agent is too.
		expect((await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [], agents: [] })).status).toBe(400);
		const ghost = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [], agents: ["ghost"] });
		expect(ghost.status).toBe(400);
		expect(ghost.body.error).toContain('unknown agent "ghost"');
		await expect(readFile(join(cwd, ".anvil", "config.json"), "utf8")).rejects.toThrow();

		const applied = await send("POST", `${ui.url}/api/onboarding/apply`, { providerIds: [], agents: ["codex"] });

		expect(applied.status).toBe(200);
		expect(applied.body.ok).toBe(true);
		// The current model is kept and no gateway is written or started.
		expect(applied.body.model).toBe("mock-anthropic");
		expect(applied.body.onboarding.needsSetup).toBe(false);
		expect(applied.body.onboarding.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });
		expect(applied.body.onboarding.agents.find((agent: { name: string }) => agent.name === "codex")).toMatchObject({
			title: "Codex CLI",
			installed: true,
			configured: true,
		});
		await expect(readFile(join(cwd, ".anvil", "gateway.json"), "utf8")).rejects.toThrow();
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();

		// config.json names the agent only: no model or gatewayUrl was written for a workspace without a model.
		const config = await readJsonFile(join(cwd, ".anvil", "config.json"));
		expect(config).toEqual({ agents: { codex: { command: "codex-acp" } } });
		expect((await getJson(`${ui.url}/api/state`)).body.model).toBe("mock-anthropic");

		// The onboarding view read back agrees, and the configured agent is listed as ready.
		const after = await getJson(`${ui.url}/api/onboarding`);
		expect(after.body.needsSetup).toBe(false);
		expect(after.body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });
		expect(after.body.agents.find((agent: { name: string }) => agent.name === "codex")).toMatchObject({
			installed: true,
			configured: true,
		});
	});
});
