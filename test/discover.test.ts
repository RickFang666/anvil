import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	accountsFromDiscovered,
	discoverProviders,
	discoveredSources,
	ensureAnvilGitignore,
	importDiscoveredAccounts,
	parseConfig,
	parseMinimalToml,
	type DiscoveredProvider,
} from "@anvil-agent/config";
import { parseGatewayFile } from "@anvil-agent/gateway";

const root = process.cwd();

/** Every fake secret the fixtures below use; none of them may ever reach stdout or stderr. */
const SECRETS = [
	"test-key-claude-1",
	"test-key-claude-2",
	"test-key-claude-3",
	"test-key-codex-1",
	"test-key-codex-2",
	"test-key-codex-env",
	"test-key-live-claude",
	"test-key-live-codex",
	"test-key-gemini",
	"test-key-opencode",
	"test-key-env-anthropic",
	"test-key-openai",
	"test-key-openrouter",
	"test-key-ark",
];

/** Environment variables that would let the real machine's keys leak into a spawned CLI. */
const PROVIDER_ENV_KEYS = [
	"ANVIL_DEBUG",
	"ANTHROPIC_BASE_URL",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"ANTHROPIC_DEFAULT_FABLE_MODEL",
	"ARK_API_KEY",
	"ARK_MODEL",
	"OPENAI_API_KEY",
	"OPENAI_BASE_URL",
	"OPENAI_MODEL",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GEMINI_BASE_URL",
	"GEMINI_MODEL",
	"OPENROUTER_API_KEY",
	"OPENROUTER_MODEL",
	"DEEPSEEK_API_KEY",
	"DEEPSEEK_MODEL",
	"MOONSHOT_API_KEY",
	"MOONSHOT_MODEL",
	"ZHIPU_API_KEY",
	"ZHIPU_MODEL",
	"OPENCODE_CONFIG_DIR",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
	"CODEX_DISCOVER_TEST_KEY",
];

function cleanEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const key of PROVIDER_ENV_KEYS) delete env[key];
	return env;
}

function assertNoSecrets(...outputs: readonly string[]): void {
	for (const output of outputs) {
		for (const secret of SECRETS) expect(output).not.toContain(secret);
	}
}

async function tempDir(prefix: string): Promise<string> {
	return mkdtemp(join(tmpdir(), prefix));
}

async function put(file: string, text: string): Promise<string> {
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text, "utf8");
	return file;
}

interface CcRow {
	id: string;
	app_type: string;
	name: string;
	settings_config: unknown;
	is_current?: number;
	category?: string;
}

/** A cc-switch v4 SQLite database with the columns the real one has. */
async function writeCcSwitchDb(home: string, rows: readonly CcRow[]): Promise<string> {
	const file = join(home, ".cc-switch", "cc-switch.db");
	await mkdir(dirname(file), { recursive: true });
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(file);
	try {
		db.exec(
			"CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, is_current INTEGER DEFAULT 0, provider_type TEXT, category TEXT, sort_index INTEGER DEFAULT 0)",
		);
		const insert = db.prepare(
			"INSERT INTO providers (id, app_type, name, settings_config, is_current, provider_type, category, sort_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		);
		rows.forEach((row, index) => {
			insert.run(row.id, row.app_type, row.name, JSON.stringify(row.settings_config), row.is_current ?? 0, null, row.category ?? null, index);
		});
	} finally {
		db.close();
	}
	return file;
}

const CODEX_ARK_CONFIG = [
	'model = "codex-model"',
	'model_provider = "custom"',
	"",
	"[model_providers.custom]",
	'name = "ark"',
	'base_url = "https://ark.example.test/api/v3/"',
	'wire_api = "responses"',
].join("\n");

const CODEX_CHAT_CONFIG = [
	'model = "chat-model"',
	'model_provider = "chat"',
	"",
	"[model_providers.chat]",
	'base_url = "https://chat.example.test/v1"',
	'wire_api = "chat"',
].join("\n");

const CODEX_ENV_KEY_CONFIG = [
	'model = "env-model"',
	'model_provider = "envkey"',
	"",
	"[model_providers.envkey]",
	'base_url = "https://envkey.example.test/v1"',
	'wire_api = "responses"',
	'env_key = "CODEX_DISCOVER_TEST_KEY"',
].join("\n");

/**
 * A temp home with every supported source: a cc-switch database (claude + codex rows, current and
 * official ones), a Claude settings file identical to one cc-switch row, a Codex config, a Gemini
 * .env, an OpenCode config and a set of environment variables.
 */
async function scenario(): Promise<{ home: string; env: Record<string, string | undefined> }> {
	const home = await tempDir("anvil-discover-home-");
	await writeCcSwitchDb(home, [
		{
			id: "claude-official",
			app_type: "claude",
			name: "Claude Official",
			settings_config: { env: {} },
			category: "official",
		},
		{
			id: "claude-ark",
			app_type: "claude",
			name: "火山方舟 Ark-one",
			is_current: 1,
			settings_config: {
				env: {
					ANTHROPIC_AUTH_TOKEN: "test-key-claude-1",
					ANTHROPIC_BASE_URL: "https://ark.example.test/api/compatible/",
					ANTHROPIC_MODEL: "model-a",
					ANTHROPIC_DEFAULT_OPUS_MODEL: "model-b",
					ANTHROPIC_DEFAULT_SONNET_MODEL: "model-a",
					ANTHROPIC_DEFAULT_HAIKU_MODEL: "model-c",
					ANTHROPIC_DEFAULT_FABLE_MODEL: "default",
				},
			},
		},
		{
			id: "claude-other",
			app_type: "claude",
			name: "Other",
			settings_config: {
				env: {
					ANTHROPIC_API_KEY: "test-key-claude-2",
					ANTHROPIC_BASE_URL: "https://other.example.test",
					ANTHROPIC_MODEL: "other-model",
				},
			},
		},
		{
			id: "claude-placeholder",
			app_type: "claude",
			name: "Placeholder",
			settings_config: {
				env: {
					ANTHROPIC_AUTH_TOKEN: "test-key-claude-3",
					ANTHROPIC_BASE_URL: "https://placeholder.example.test",
					ANTHROPIC_MODEL: "default",
					ANTHROPIC_DEFAULT_OPUS_MODEL: "",
				},
			},
		},
		{
			id: "codex-official",
			app_type: "codex",
			name: "OpenAI Official",
			settings_config: { auth: {}, config: "" },
			category: "official",
		},
		{
			id: "codex-ark",
			app_type: "codex",
			name: "火山方舟 Ark-one",
			is_current: 1,
			settings_config: {
				auth: { OPENAI_API_KEY: "test-key-codex-1" },
				config: CODEX_ARK_CONFIG,
				modelCatalog: { models: [{ model: "codex-model" }, { model: "codex-extra" }] },
			},
		},
		{
			id: "codex-chat",
			app_type: "codex",
			name: "Chat Only",
			settings_config: {
				auth: { OPENAI_API_KEY: "test-key-codex-2" },
				config: CODEX_CHAT_CONFIG,
			},
		},
		{
			id: "codex-env",
			app_type: "codex",
			name: "Env Keyed",
			settings_config: { auth: {}, config: CODEX_ENV_KEY_CONFIG },
		},
		{
			id: "codex-empty",
			app_type: "codex",
			name: "Empty",
			settings_config: { auth: {}, config: "" },
		},
	]);

	// Identical to the cc-switch claude row: must fold into it instead of appearing twice.
	await put(
		join(home, ".claude", "settings.json"),
		JSON.stringify({
			theme: "dark",
			env: {
				ANTHROPIC_AUTH_TOKEN: "test-key-claude-1",
				ANTHROPIC_BASE_URL: "https://ark.example.test/api/compatible",
				ANTHROPIC_MODEL: "model-a",
				ANTHROPIC_DEFAULT_OPUS_MODEL: "model-b",
				ANTHROPIC_DEFAULT_SONNET_MODEL: "model-a",
				ANTHROPIC_DEFAULT_HAIKU_MODEL: "model-c",
			},
		}),
	);

	// A live Codex config of its own, with a model catalog file beside it.
	await put(join(home, ".codex", "catalog.json"), JSON.stringify({ models: [{ slug: "live-codex-model" }, { slug: "live-codex-extra" }] }));
	await put(
		join(home, ".codex", "config.toml"),
		[
			"# live codex settings",
			'model = "live-codex-model"',
			'model_provider = "live"',
			`model_catalog_json = ${JSON.stringify(join(home, ".codex", "catalog.json"))}`,
			"",
			"[model_providers.live]",
			'name = "live"',
			'base_url = "https://live-codex.example.test/v1/"',
			'wire_api = "responses"',
			'experimental_bearer_token = "test-key-live-codex"',
		].join("\n"),
	);

	await put(join(home, ".gemini", ".env"), "GEMINI_API_KEY=test-key-gemini\nGOOGLE_GEMINI_BASE_URL=https://gemini.example.test/v1beta/\n");
	await put(join(home, ".gemini", "settings.json"), JSON.stringify({ model: { name: "gemini-test-model" } }));

	await put(
		join(home, ".config", "opencode", "opencode.json"),
		JSON.stringify({
			provider: {
				myprov: {
					npm: "@ai-sdk/anthropic",
					name: "My Prov",
					options: { baseURL: "https://opencode.example.test/", apiKey: "test-key-opencode" },
					models: { "oc-model": { name: "OC" } },
				},
				anvil: {
					npm: "@ai-sdk/openai-compatible",
					options: { baseURL: "http://127.0.0.1:8787/v1", apiKey: "anvil" },
					models: { "mock-anthropic": {} },
				},
			},
		}),
	);

	const env: Record<string, string | undefined> = {
		CODEX_DISCOVER_TEST_KEY: "test-key-codex-env",
		// Same base URL and key as the cc-switch claude row: folds into it.
		ANTHROPIC_BASE_URL: "https://ark.example.test/api/compatible",
		ANTHROPIC_AUTH_TOKEN: "test-key-claude-1",
		ANTHROPIC_MODEL: "model-a",
		// Same base URL and key as the cc-switch codex row: folds into it.
		OPENAI_API_KEY: "test-key-codex-1",
		OPENAI_BASE_URL: "https://ark.example.test/api/v3",
		OPENROUTER_API_KEY: "test-key-openrouter",
		OPENROUTER_MODEL: "openrouter-model",
	};
	return { home, env };
}

// The scenario's OPENAI_API_KEY + OPENAI_BASE_URL are identical to the cc-switch codex row, so
// they fold into "cc-switch-codex-ark-one" ("also environment") instead of being listed again.
const EXPECTED_IDS = [
	"cc-switch-claude-ark-one",
	"cc-switch-codex-ark-one",
	"cc-switch-claude-other",
	"cc-switch-claude-placeholder",
	"cc-switch-codex-chat-only",
	"cc-switch-codex-env-keyed",
	"codex-config",
	"gemini-settings",
	"opencode-myprov",
	"env-openrouter",
];

describe("discoverProviders", () => {
	it("reads cc-switch, live configs and the environment, and lists each distinct provider once", async () => {
		const { home, env } = await scenario();
		const providers = await discoverProviders({ home, env });

		expect(providers.map((provider) => provider.id)).toEqual(EXPECTED_IDS);
		// One provider per distinct baseUrl + apiKey: nothing is listed twice.
		expect(new Set(providers.map((provider) => `${provider.baseUrl}|${provider.apiKey}`)).size).toBe(providers.length);
		// Official rows without a base URL or key are skipped.
		expect(providers.some((provider) => provider.id.includes("official") || provider.id.includes("empty"))).toBe(false);
		// Anvil's own routed OpenCode provider ("anvil") is skipped.
		expect(providers.some((provider) => provider.id === "opencode-anvil")).toBe(false);

		const arkClaude = providers.find((provider) => provider.id === "cc-switch-claude-ark-one");
		expect(arkClaude).toMatchObject({
			label: "火山方舟 Ark-one · Claude Code · cc-switch · also environment",
			source: "cc-switch",
			protocol: "anthropic-messages",
			baseUrl: "https://ark.example.test/api/compatible",
			apiKey: "test-key-claude-1",
			models: ["model-a", "model-b", "model-c"],
			defaultModel: "model-a",
			isCurrent: true,
			aliases: { opus: "model-b", sonnet: "model-a", haiku: "model-c" },
		});

		const otherClaude = providers.find((provider) => provider.id === "cc-switch-claude-other");
		expect(otherClaude).toMatchObject({
			source: "cc-switch",
			protocol: "anthropic-messages",
			baseUrl: "https://other.example.test",
			apiKey: "test-key-claude-2",
			models: ["other-model"],
			defaultModel: "other-model",
		});
		expect(otherClaude?.isCurrent).toBeUndefined();

		const placeholder = providers.find((provider) => provider.id === "cc-switch-claude-placeholder");
		expect(placeholder?.models).toEqual([]);
		expect(placeholder?.defaultModel).toBeUndefined();
		expect(placeholder?.warnings?.join(" ")).toContain("model ids unknown");

		const arkCodex = providers.find((provider) => provider.id === "cc-switch-codex-ark-one");
		expect(arkCodex).toMatchObject({
			label: "火山方舟 Ark-one · Codex · cc-switch · also environment",
			source: "cc-switch",
			protocol: "openai-responses",
			baseUrl: "https://ark.example.test/api/v3",
			apiKey: "test-key-codex-1",
			models: ["codex-model", "codex-extra"],
			defaultModel: "codex-model",
			isCurrent: true,
		});

		expect(providers.find((provider) => provider.id === "cc-switch-codex-chat-only")).toMatchObject({
			protocol: "openai-chat-completions",
			baseUrl: "https://chat.example.test/v1",
			models: ["chat-model"],
			defaultModel: "chat-model",
		});

		expect(providers.find((provider) => provider.id === "cc-switch-codex-env-keyed")).toMatchObject({
			protocol: "openai-responses",
			apiKey: "test-key-codex-env",
			apiKeyEnv: "CODEX_DISCOVER_TEST_KEY",
			models: ["env-model"],
			defaultModel: "env-model",
		});

		expect(providers.find((provider) => provider.id === "codex-config")).toMatchObject({
			label: "Codex config",
			source: "codex",
			protocol: "openai-responses",
			baseUrl: "https://live-codex.example.test/v1",
			apiKey: "test-key-live-codex",
			models: ["live-codex-model", "live-codex-extra"],
			defaultModel: "live-codex-model",
		});

		expect(providers.find((provider) => provider.id === "gemini-settings")).toMatchObject({
			label: "Gemini CLI settings",
			source: "gemini",
			protocol: "gemini-generate-content",
			baseUrl: "https://gemini.example.test/v1beta",
			apiKey: "test-key-gemini",
			models: ["gemini-test-model"],
			defaultModel: "gemini-test-model",
		});

		expect(providers.find((provider) => provider.id === "opencode-myprov")).toMatchObject({
			label: "My Prov · OpenCode",
			source: "opencode",
			protocol: "anthropic-messages",
			baseUrl: "https://opencode.example.test",
			apiKey: "test-key-opencode",
			models: ["oc-model"],
		});

		expect(providers.find((provider) => provider.id === "env-openai")).toBeUndefined();

		expect(providers.find((provider) => provider.id === "env-openrouter")).toMatchObject({
			source: "env",
			protocol: "openai-chat-completions",
			baseUrl: "https://openrouter.ai/api/v1",
			apiKey: "test-key-openrouter",
			apiKeyEnv: "OPENROUTER_API_KEY",
			models: ["openrouter-model"],
			defaultModel: "openrouter-model",
		});

		expect(discoveredSources(providers)).toBe("cc-switch / Codex / Gemini CLI / OpenCode / environment");
	});

	it("discovers a Claude Code settings file of its own and skips an Anvil route", async () => {
		const home = await tempDir("anvil-discover-claude-");
		await put(
			join(home, ".claude", "settings.json"),
			JSON.stringify({
				env: {
					ANTHROPIC_BASE_URL: "https://live-claude.example.test",
					ANTHROPIC_AUTH_TOKEN: "test-key-live-claude",
					ANTHROPIC_MODEL: "live-claude-model",
					ANTHROPIC_DEFAULT_HAIKU_MODEL: "live-claude-haiku",
				},
			}),
		);
		const providers = await discoverProviders({ home, env: {} });
		expect(providers).toHaveLength(1);
		expect(providers[0]).toMatchObject({
			id: "claude-settings",
			label: "Claude Code settings",
			source: "claude-code",
			protocol: "anthropic-messages",
			baseUrl: "https://live-claude.example.test",
			apiKey: "test-key-live-claude",
			models: ["live-claude-model", "live-claude-haiku"],
			defaultModel: "live-claude-model",
		});

		// `anvil route claude` writes ANTHROPIC_AUTH_TOKEN "anvil" pointing at Anvil's own gateway.
		const routed = await tempDir("anvil-discover-claude-routed-");
		await put(
			join(routed, ".claude", "settings.json"),
			JSON.stringify({
				env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8787", ANTHROPIC_AUTH_TOKEN: "anvil", ANTHROPIC_MODEL: "mock-anthropic" },
			}),
		);
		expect(await discoverProviders({ home: routed, env: {} })).toEqual([]);
	});

	it("reads a Codex config with its auth file, an env_key, and skips an Anvil route", async () => {
		const base = [
			'model = "m1"',
			'model_provider = "p"',
			"",
			"[model_providers.p]",
			'base_url = "https://codex-auth.example.test/v1"',
			'wire_api = "chat"',
		].join("\n");

		const withAuth = await tempDir("anvil-discover-codex-auth-");
		await put(join(withAuth, ".codex", "config.toml"), base);
		await put(join(withAuth, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: "test-key-live-codex" }));
		const authProviders = await discoverProviders({ home: withAuth, env: {} });
		expect(authProviders).toHaveLength(1);
		expect(authProviders[0]).toMatchObject({
			id: "codex-config",
			source: "codex",
			protocol: "openai-chat-completions",
			baseUrl: "https://codex-auth.example.test/v1",
			apiKey: "test-key-live-codex",
			models: ["m1"],
			defaultModel: "m1",
		});

		const withEnvKey = await tempDir("anvil-discover-codex-env-");
		await put(
			join(withEnvKey, ".codex", "config.toml"),
			[...base.split("\n"), 'env_key = "MY_CODEX_KEY"'].join("\n"),
		);
		const envProviders = await discoverProviders({ home: withEnvKey, env: { MY_CODEX_KEY: "test-key-codex-env" } });
		expect(envProviders).toHaveLength(1);
		expect(envProviders[0]).toMatchObject({
			id: "codex-config",
			apiKey: "test-key-codex-env",
			apiKeyEnv: "MY_CODEX_KEY",
		});

		// `anvil route codex` writes a provider named "anvil" pointing at Anvil's own gateway.
		const routed = await tempDir("anvil-discover-codex-routed-");
		await put(
			join(routed, ".codex", "config.toml"),
			[
				'model = "mock-anthropic"',
				'model_provider = "anvil"',
				"",
				"[model_providers.anvil]",
				'name = "Anvil"',
				'base_url = "http://127.0.0.1:8787/v1"',
				'wire_api = "responses"',
			].join("\n"),
		);
		expect(await discoverProviders({ home: routed, env: {} })).toEqual([]);
	});

	it("finds API keys exported in the environment, warning when no model id is known", async () => {
		const home = await tempDir("anvil-discover-env-");
		expect(await discoverProviders({ home, env: {} })).toEqual([]);

		const providers = await discoverProviders({
			home,
			env: {
				ANTHROPIC_API_KEY: "test-key-env-anthropic",
				ANTHROPIC_MODEL: "claude-env-model",
				DEEPSEEK_API_KEY: "test-key-ark",
				MOONSHOT_API_KEY: "test-key-ark",
				ZHIPU_API_KEY: "test-key-ark",
				GEMINI_API_KEY: "test-key-gemini",
				GEMINI_MODEL: "gemini-2.5-pro",
			},
		});
		const byId = new Map(providers.map((provider) => [provider.id, provider]));
		expect([...byId.keys()]).toEqual([
			"env-anthropic-api-key",
			"env-gemini",
			"env-deepseek",
			"env-moonshot",
			"env-zhipu",
		]);
		expect(byId.get("env-anthropic-api-key")).toMatchObject({
			label: "Anthropic · environment",
			source: "env",
			protocol: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			apiKey: "test-key-env-anthropic",
			apiKeyEnv: "ANTHROPIC_API_KEY",
			models: ["claude-env-model"],
			defaultModel: "claude-env-model",
		});
		expect(byId.get("env-gemini")).toMatchObject({
			protocol: "gemini-generate-content",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			apiKeyEnv: "GEMINI_API_KEY",
			models: ["gemini-2.5-pro"],
		});
		expect(byId.get("env-deepseek")).toMatchObject({
			protocol: "openai-chat-completions",
			baseUrl: "https://api.deepseek.com/v1",
			models: [],
		});
		expect(byId.get("env-deepseek")?.warnings?.join(" ")).toContain("model ids unknown");
		expect(byId.get("env-moonshot")?.baseUrl).toBe("https://api.moonshot.cn/v1");
		expect(byId.get("env-zhipu")?.baseUrl).toBe("https://open.bigmodel.cn/api/paas/v4");

		// ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN is labelled "environment" and carries the model env vars.
		const combo = await discoverProviders({
			home,
			env: {
				ANTHROPIC_BASE_URL: "https://env.example.test/",
				ANTHROPIC_AUTH_TOKEN: "test-key-env-anthropic",
				ANTHROPIC_MODEL: "env-model",
			},
		});
		expect(combo).toHaveLength(1);
		expect(combo[0]).toMatchObject({
			id: "env-anthropic",
			label: "environment",
			source: "env",
			protocol: "anthropic-messages",
			baseUrl: "https://env.example.test",
			apiKey: "test-key-env-anthropic",
			apiKeyEnv: "ANTHROPIC_AUTH_TOKEN",
			models: ["env-model"],
			defaultModel: "env-model",
		});
	});

	it("reads a legacy cc-switch config.json when there is no database", async () => {
		const home = await tempDir("anvil-discover-legacy-");
		await put(
			join(home, ".cc-switch", "config.json"),
			JSON.stringify({
				providers: {
					claude: {
						current: "p1",
						providers: {
							p1: {
								id: "p1",
								name: "Legacy Claude",
								settingsConfig: {
									env: {
										ANTHROPIC_BASE_URL: "https://legacy.example.test",
										ANTHROPIC_AUTH_TOKEN: "test-key-claude-1",
										ANTHROPIC_MODEL: "legacy-model",
									},
								},
							},
						},
					},
				},
			}),
		);
		const providers = await discoverProviders({ home, env: {} });
		expect(providers).toHaveLength(1);
		expect(providers[0]).toMatchObject({
			id: "cc-switch-claude-legacy-claude",
			label: "Legacy Claude · Claude Code · cc-switch",
			source: "cc-switch",
			protocol: "anthropic-messages",
			baseUrl: "https://legacy.example.test",
			apiKey: "test-key-claude-1",
			models: ["legacy-model"],
			defaultModel: "legacy-model",
			isCurrent: true,
		});
	});

	it("reads the cc-switch database from an explicit ccSwitchDb path", async () => {
		const home = await tempDir("anvil-discover-home-empty-");
		const dbDir = await tempDir("anvil-discover-db-");
		const db = await writeCcSwitchDb(dbDir, [
			{
				id: "row-1",
				app_type: "claude",
				name: "Explicit",
				settings_config: {
					env: { ANTHROPIC_BASE_URL: "https://explicit.example.test", ANTHROPIC_AUTH_TOKEN: "test-key-claude-2", ANTHROPIC_MODEL: "explicit-model" },
				},
			},
		]);
		const providers = await discoverProviders({ home, env: {}, ccSwitchDb: db });
		expect(providers.map((provider) => provider.id)).toEqual(["cc-switch-claude-explicit"]);
	});
});

describe("parseMinimalToml", () => {
	it("reads the subset Codex configs use: tables, quoted keys, strings, arrays and inline tables", () => {
		const parsed = parseMinimalToml(
			[
				"# a comment",
				'model = "m1" # trailing comment',
				"model_provider = 'custom'",
				'notify = [ "a", "b\\nc" ]',
				"count = 3",
				"flag = true",
				'inline = { a = 1, b = "two" }',
				"",
				"[model_providers.custom]",
				'name = "ark"',
				'base_url = "https://x.test/v1"',
				"wire_api = \"responses\"",
				"",
				'[plugins."documents@openai-primary-runtime"]',
				"enabled = true",
				"",
				"[hooks.state.'C:\\Users\\me\\hooks.json:session_start:0:0']",
				"enabled = false",
			].join("\n"),
		);
		expect(parsed.model).toBe("m1");
		expect(parsed.model_provider).toBe("custom");
		expect(parsed.notify).toEqual(["a", "b\nc"]);
		expect(parsed.count).toBe(3);
		expect(parsed.flag).toBe(true);
		expect(parsed.model_providers).toEqual({
			custom: { name: "ark", base_url: "https://x.test/v1", wire_api: "responses" },
		});
		expect(parsed.plugins).toEqual({ "documents@openai-primary-runtime": { enabled: true } });
		expect(parsed.hooks).toEqual({
			state: { "C:\\Users\\me\\hooks.json:session_start:0:0": { enabled: false } },
		});
		expect(parsed.inline).toEqual({ a: 1, b: "two" });
	});
});

describe("accountsFromDiscovered", () => {
	it("maps every provider with models to a gateway account and skips the ones without", async () => {
		const { home, env } = await scenario();
		const providers = await discoverProviders({ home, env });
		const accounts = accountsFromDiscovered(providers);

		expect(accounts.map((account) => account.id)).toEqual([
			"cc-switch-claude-ark-one",
			"cc-switch-codex-ark-one",
			"cc-switch-claude-other",
			"cc-switch-codex-chat-only",
			"cc-switch-codex-env-keyed",
			"codex-config",
			"gemini-settings",
			"opencode-myprov",
			"env-openrouter",
		]);
		expect(new Set(accounts.map((account) => account.id)).size).toBe(accounts.length);
		for (const account of accounts) {
			expect(account.models.length).toBeGreaterThan(0);
			expect(account.provider).toBe(account.id);
			expect(account.apiKey).not.toBe("");
		}
		expect(accounts[0]).toEqual({
			id: "cc-switch-claude-ark-one",
			provider: "cc-switch-claude-ark-one",
			protocol: "anthropic-messages",
			baseUrl: "https://ark.example.test/api/compatible",
			apiKey: "test-key-claude-1",
			models: ["model-a", "model-b", "model-c"],
			aliases: { opus: "model-b", sonnet: "model-a", haiku: "model-c" },
		});

		// The accounts are a gateway file parseGatewayFile accepts as-is.
		const parsed = parseGatewayFile(JSON.stringify({ accounts }), {});
		expect(parsed.accounts.map((account) => account.id)).toEqual(accounts.map((account) => account.id));
	});

	it("keeps ids unique, falls back to the default model, and skips providers with nothing to serve", () => {
		const base = { label: "x", source: "env", protocol: "anthropic-messages", baseUrl: "https://x.test/", apiKey: "k" } as const;
		const providers: DiscoveredProvider[] = [
			{ ...base, id: "same", models: ["m1"] },
			{ ...base, id: "same", baseUrl: "https://y.test", models: [] },
			{ ...base, id: "default-only", baseUrl: "https://z.test", models: [], defaultModel: "dm" },
			{ ...base, id: "no-models", baseUrl: "https://w.test", models: [] },
		];
		const accounts = accountsFromDiscovered(providers);
		expect(accounts.map((account) => account.id)).toEqual(["same", "same-2", "default-only"]);
		expect(accounts[1]).toMatchObject({ provider: "same", baseUrl: "https://y.test", models: ["m1"] });
		expect(accounts[2]).toMatchObject({ provider: "default-only", models: ["dm"] });
	});
});

describe("importDiscoveredAccounts and .gitignore", () => {
	it("merges into an existing gateway file, keeping routes, groups and unselected accounts", async () => {
		const cwd = await tempDir("anvil-discover-import-");
		const dir = join(cwd, ".anvil");
		await put(
			join(dir, "gateway.json"),
			JSON.stringify({
				route: "round-robin",
				cooldownSeconds: 12,
				groups: { fast: [{ account: "keep-me", model: "keep-model" }] },
				accounts: [
					{ id: "keep-me", provider: "keep", protocol: "anthropic-messages", baseUrl: "https://keep.test", apiKey: "keep-key", models: ["keep-model"] },
					{ id: "cc-switch-claude-ark-one", provider: "old", protocol: "anthropic-messages", baseUrl: "https://old.test", apiKey: "old-key", models: ["old-model"] },
				],
			}),
		);
		await put(join(dir, ".gitignore"), "custom.txt\n/gateway.json\n");

		const accounts = [
			{
				id: "cc-switch-claude-ark-one",
				provider: "cc-switch-claude-ark-one",
				protocol: "anthropic-messages",
				baseUrl: "https://ark.example.test/api/compatible",
				apiKey: "test-key-claude-1",
				models: ["model-a"],
			},
			{
				id: "codex-config",
				provider: "codex-config",
				protocol: "openai-responses",
				baseUrl: "https://live-codex.example.test/v1",
				apiKey: "test-key-live-codex",
				models: ["live-codex-model"],
			},
		];
		const result = await importDiscoveredAccounts(cwd, accounts);
		expect(result).toEqual({ file: join(dir, "gateway.json"), created: false, accountIds: ["cc-switch-claude-ark-one", "codex-config"] });

		const text = await readFile(join(dir, "gateway.json"), "utf8");
		expect(text.endsWith("\n")).toBe(true);
		expect(text).toContain('\n  "accounts": [');
		const parsed = parseGatewayFile(text, {});
		expect(parsed.route).toBe("round-robin");
		expect(parsed.cooldownSeconds).toBe(12);
		expect(parsed.groups).toEqual({ fast: [{ account: "keep-me", model: "keep-model" }] });
		expect(parsed.accounts.map((account) => account.id)).toEqual(["keep-me", "cc-switch-claude-ark-one", "codex-config"]);
		expect(parsed.accounts[0]?.baseUrl).toBe("https://keep.test");
		expect(parsed.accounts[1]).toMatchObject({ baseUrl: "https://ark.example.test/api/compatible", apiKey: "test-key-claude-1", models: ["model-a"] });
		expect(parsed.accounts[2]).toMatchObject({ baseUrl: "https://live-codex.example.test/v1", models: ["live-codex-model"] });

		const ignore = await readFile(join(dir, ".gitignore"), "utf8");
		expect(ignore.split("\n")).toEqual([
			"custom.txt",
			"/gateway.json",
			"gateway-usage.jsonl",
			"gateway-tokens.json",
			"devices.json",
			"checkpoints/",
			"worktrees/",
			"",
		]);
	});

	it("creates both files from scratch and refuses a gateway file that is not JSON", async () => {
		const cwd = await tempDir("anvil-discover-fresh-");
		const result = await importDiscoveredAccounts(cwd, [
			{ id: "a", provider: "a", protocol: "openai-responses", baseUrl: "https://a.test", apiKey: "test-key-ark", models: ["m"] },
		]);
		expect(result.created).toBe(true);
		const parsed = parseGatewayFile(await readFile(join(cwd, ".anvil", "gateway.json"), "utf8"), {});
		expect(parsed.accounts.map((account) => account.id)).toEqual(["a"]);
		const ignore = await readFile(join(cwd, ".anvil", ".gitignore"), "utf8");
		for (const line of ["gateway.json", "gateway-usage.jsonl", "gateway-tokens.json", "devices.json"]) {
			expect(ignore.split("\n")).toContain(line);
		}

		const ensured = await ensureAnvilGitignore(cwd);
		expect(ensured.added).toEqual([]);

		const broken = await tempDir("anvil-discover-broken-");
		await put(join(broken, ".anvil", "gateway.json"), "{");
		await expect(
			importDiscoveredAccounts(broken, [
				{ id: "a", provider: "a", protocol: "openai-responses", baseUrl: "https://a.test", apiKey: "test-key-ark", models: ["m"] },
			]),
		).rejects.toThrow(/gateway\.json is not valid JSON/);
	});
});

/** The command as a user runs it: its own process, with no provider keys from the real machine. */
function anvil(
	args: readonly string[],
	options: { cwd?: string; env?: Record<string, string | undefined> } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
	// The scenario's fake provider variables are passed explicitly; everything else is stripped.
	const env = { ...cleanEnv(), ...(options.env ?? {}) };
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: options.cwd ?? mkdtempSync(join(tmpdir(), "anvil-discover-cli-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("anvil discover (CLI)", { timeout: 60_000 }, () => {
	it("prints JSON metadata with keys redacted, and a table that never shows a key", async () => {
		const { home, env } = await scenario();

		const json = await anvil(["discover", "--json", "--home", home], { env });
		expect(json.status, json.stderr).toBe(0);
		assertNoSecrets(json.stdout, json.stderr);
		const listed = JSON.parse(json.stdout) as Record<string, unknown>[];
		expect(listed.map((entry) => entry.id)).toEqual(EXPECTED_IDS);
		for (const entry of listed) {
			expect(entry.hasKey).toBe(true);
			expect("apiKey" in entry).toBe(false);
		}
		expect(listed[0]).toMatchObject({ label: "火山方舟 Ark-one · Claude Code · cc-switch · also environment", source: "cc-switch" });

		const table = await anvil(["discover", "--home", home], { env });
		expect(table.status, table.stderr).toBe(0);
		assertNoSecrets(table.stdout, table.stderr);
		expect(table.stdout).toContain("cc-switch-claude-ark-one");
		expect(table.stdout).toContain("火山方舟 Ark-one · Claude Code · cc-switch");
		expect(table.stdout).toContain("anthropic-messages");
		expect(table.stdout).toContain("set");
		expect(table.stdout).not.toContain("apiKey");
		expect(table.stdout).toContain("10 provider(s)");

		const unknown = await anvil(["discover", "--id", "nope", "--home", home], { env });
		expect(unknown.status).toBe(1);
		expect(unknown.stderr).toContain("unknown provider id nope");
	});

	it("imports all discovered accounts into .anvil/gateway.json and keeps what was there", async () => {
		const { home, env } = await scenario();
		const cwd = await tempDir("anvil-discover-cli-import-");
		const dir = join(cwd, ".anvil");
		await put(
			join(dir, "gateway.json"),
			`${JSON.stringify(
				{
					route: "least-used",
					cooldownSeconds: 5,
					groups: { fast: [{ account: "keep-me", model: "keep-model" }] },
					accounts: [
						{ id: "keep-me", provider: "keep", protocol: "anthropic-messages", baseUrl: "https://keep.test", apiKey: "keep-key", models: ["keep-model"] },
						{ id: "cc-switch-claude-ark-one", provider: "old", protocol: "anthropic-messages", baseUrl: "https://old.test", apiKey: "old-key", models: ["old-model"] },
					],
				},
				null,
				2,
			)}\n`,
		);
		await put(join(dir, ".gitignore"), "custom-ignore.txt\n");

		const result = await anvil(["discover", "--home", home, "--cwd", cwd, "--import"], { env });
		expect(result.status, result.stderr).toBe(0);
		assertNoSecrets(result.stdout, result.stderr);
		expect(result.stdout).toContain("imported 9 account(s)");
		expect(result.stdout).toContain("cc-switch-claude-ark-one");

		const text = await readFile(join(dir, "gateway.json"), "utf8");
		expect(text.endsWith("\n")).toBe(true);
		expect(text).toContain('\n  "accounts": [');
		const parsed = parseGatewayFile(text, {});
		expect(parsed.route).toBe("least-used");
		expect(parsed.cooldownSeconds).toBe(5);
		expect(parsed.groups).toEqual({ fast: [{ account: "keep-me", model: "keep-model" }] });
		expect(parsed.accounts.map((account) => account.id)).toEqual([
			"keep-me",
			"cc-switch-claude-ark-one",
			"cc-switch-codex-ark-one",
			"cc-switch-claude-other",
			"cc-switch-codex-chat-only",
			"cc-switch-codex-env-keyed",
			"codex-config",
			"gemini-settings",
			"opencode-myprov",
			"env-openrouter",
		]);
		expect(parsed.accounts[0]?.baseUrl).toBe("https://keep.test");
		expect(parsed.accounts[1]).toMatchObject({
			baseUrl: "https://ark.example.test/api/compatible",
			apiKey: "test-key-claude-1",
			models: ["model-a", "model-b", "model-c"],
		});
		// The pool holds one account per cc-switch row, all serving the same model.
		expect(parsed.accounts.filter((account) => account.models.includes("model-a")).map((account) => account.id)).toEqual([
			"cc-switch-claude-ark-one",
		]);
		expect(parsed.accounts.filter((account) => account.models.includes("codex-model")).map((account) => account.id)).toEqual([
			"cc-switch-codex-ark-one",
		]);

		const ignore = await readFile(join(dir, ".gitignore"), "utf8");
		expect(ignore.split("\n")).toEqual([
			"custom-ignore.txt",
			"gateway.json",
			"gateway-usage.jsonl",
			"gateway-tokens.json",
			"devices.json",
			"checkpoints/",
			"worktrees/",
			"",
		]);
	});

	it("imports only the providers named by --id, and reports JSON when asked", async () => {
		const { home, env } = await scenario();
		const cwd = await tempDir("anvil-discover-cli-selected-");
		const selected = await anvil(["discover", "--home", home, "--cwd", cwd, "--import", "--id", "codex-config", "--id", "gemini-settings"], {
			env,
		});
		expect(selected.status, selected.stderr).toBe(0);
		assertNoSecrets(selected.stdout, selected.stderr);
		const parsed = parseGatewayFile(await readFile(join(cwd, ".anvil", "gateway.json"), "utf8"), {});
		expect(parsed.accounts.map((account) => account.id)).toEqual(["codex-config", "gemini-settings"]);
		expect(await readFile(join(cwd, ".anvil", ".gitignore"), "utf8")).toContain("gateway.json");

		const cwd2 = await tempDir("anvil-discover-cli-json-");
		const json = await anvil(["discover", "--json", "--import", "--home", home, "--cwd", cwd2], { env });
		expect(json.status, json.stderr).toBe(0);
		assertNoSecrets(json.stdout, json.stderr);
		const body = JSON.parse(json.stdout) as {
			providers: Record<string, unknown>[];
			imported: { file: string; created: boolean; accountIds: string[]; accounts: Record<string, unknown>[] };
		};
		expect(body.providers.map((entry) => entry.id)).toEqual(EXPECTED_IDS);
		for (const entry of [...body.providers, ...body.imported.accounts]) {
			expect("apiKey" in entry).toBe(false);
			expect(entry.hasKey).toBe(true);
		}
		expect(body.imported.created).toBe(true);
		expect(body.imported.accountIds).toHaveLength(9);
		const written = parseGatewayFile(await readFile(body.imported.file, "utf8"), {});
		expect(written.accounts.map((account) => account.id)).toEqual(body.imported.accountIds);
	});

	it("fails cleanly when there is nothing importable", async () => {
		const home = await tempDir("anvil-discover-cli-empty-");
		const cwd = await tempDir("anvil-discover-cli-empty-cwd-");
		const none = await anvil(["discover", "--home", home, "--cwd", cwd, "--import"]);
		expect(none.status).toBe(1);
		expect(none.stderr).toContain("no local providers found to import");

		const emptyList = await anvil(["discover", "--json", "--home", home]);
		expect(emptyList.status, emptyList.stderr).toBe(0);
		expect(JSON.parse(emptyList.stdout)).toEqual([]);
	});
});

describe("anvil init with discovery", { timeout: 60_000 }, () => {
	it("imports discovered providers and writes a real model into config.json", async () => {
		const { home, env } = await scenario();
		const cwd = await tempDir("anvil-discover-init-");
		const result = await anvil(["init", "--home", home, "--cwd", cwd], { env });
		expect(result.status, result.stderr).toBe(0);
		assertNoSecrets(result.stdout, result.stderr);

		expect(result.stdout).toContain("[anvil] discovered 10 provider(s) from cc-switch / Codex / Gemini CLI / OpenCode / environment; wrote .anvil/gateway.json (model model-a)");
		const config = parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json");
		expect(config).toMatchObject({ model: "model-a", permission: "auto-edit", memory: true, skills: true });
		const gateway = parseGatewayFile(await readFile(join(cwd, ".anvil", "gateway.json"), "utf8"), {});
		expect(gateway.accounts.map((account) => account.id)).toEqual([
			"cc-switch-claude-ark-one",
			"cc-switch-codex-ark-one",
			"cc-switch-claude-other",
			"cc-switch-codex-chat-only",
			"cc-switch-codex-env-keyed",
			"codex-config",
			"gemini-settings",
			"opencode-myprov",
			"env-openrouter",
		]);
		expect(gateway.accounts[0]?.models).toContain("model-a");
		const ignore = await readFile(join(cwd, ".anvil", ".gitignore"), "utf8");
		for (const line of ["gateway.json", "gateway-usage.jsonl", "gateway-tokens.json", "devices.json"]) {
			expect(ignore.split("\n")).toContain(line);
		}
		expect(await readFile(join(cwd, "AGENTS.md"), "utf8")).toContain("Project instructions");
	});

	it("names cc-switch / Claude Code / Codex in the summary line", async () => {
		const home = await tempDir("anvil-discover-init-sources-");
		await writeCcSwitchDb(home, [
			{
				id: "claude-ark",
				app_type: "claude",
				name: "火山方舟 Ark-yxp",
				is_current: 1,
				settings_config: {
					env: {
						ANTHROPIC_AUTH_TOKEN: "test-key-claude-1",
						ANTHROPIC_BASE_URL: "https://ark.example.test/api/compatible",
						ANTHROPIC_MODEL: "doubao-seed-evolving",
					},
				},
			},
		]);
		await put(
			join(home, ".claude", "settings.json"),
			JSON.stringify({
				env: {
					ANTHROPIC_BASE_URL: "https://live-claude.example.test",
					ANTHROPIC_AUTH_TOKEN: "test-key-live-claude",
					ANTHROPIC_MODEL: "live-claude-model",
				},
			}),
		);
		await put(
			join(home, ".codex", "config.toml"),
			[
				'model = "live-codex-model"',
				'model_provider = "live"',
				"",
				"[model_providers.live]",
				'base_url = "https://live-codex.example.test/v1"',
				'wire_api = "responses"',
				'experimental_bearer_token = "test-key-live-codex"',
			].join("\n"),
		);

		const cwd = await tempDir("anvil-discover-init-sources-cwd-");
		const result = await anvil(["init", "--home", home, "--cwd", cwd]);
		expect(result.status, result.stderr).toBe(0);
		assertNoSecrets(result.stdout, result.stderr);
		expect(result.stdout).toContain(
			"[anvil] discovered 3 provider(s) from cc-switch / Claude Code / Codex; wrote .anvil/gateway.json (model doubao-seed-evolving)",
		);
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json").model).toBe("doubao-seed-evolving");
		const gateway = parseGatewayFile(await readFile(join(cwd, ".anvil", "gateway.json"), "utf8"), {});
		expect(gateway.accounts.map((account) => account.id)).toEqual([
			"cc-switch-claude-ark-yxp",
			"claude-settings",
			"codex-config",
		]);
	});

	it("keeps the mock-anthropic starter when nothing is found or --no-discover is passed", async () => {
		const { home } = await scenario();
		const emptyHome = await tempDir("anvil-discover-init-empty-home-");
		const cwd = await tempDir("anvil-discover-init-empty-");
		const none = await anvil(["init", "--home", emptyHome, "--cwd", cwd]);
		expect(none.status, none.stderr).toBe(0);
		expect(none.stdout).toContain("kept the mock-anthropic starter");
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json").model).toBe("mock-anthropic");
		expect(await readFile(join(cwd, ".anvil", ".gitignore"), "utf8")).toContain("devices.json");

		const cwd2 = await tempDir("anvil-discover-init-nodiscover-");
		const skipped = await anvil(["init", "--no-discover", "--home", home, "--cwd", cwd2]);
		expect(skipped.status, skipped.stderr).toBe(0);
		expect(parseConfig(await readFile(join(cwd2, ".anvil", "config.json"), "utf8"), "config.json").model).toBe("mock-anthropic");
		await expect(readFile(join(cwd2, ".anvil", "gateway.json"), "utf8")).rejects.toThrow();
	});

	it("leaves an existing config alone unless --discover is passed", async () => {
		const { home, env } = await scenario();
		const cwd = await tempDir("anvil-discover-init-existing-");
		await put(join(cwd, ".anvil", "config.json"), `${JSON.stringify({ model: "mock-anthropic", permission: "read-only", memory: false }, null, "\t")}\n`);

		const kept = await anvil(["init", "--home", home, "--cwd", cwd], { env });
		expect(kept.status, kept.stderr).toBe(0);
		assertNoSecrets(kept.stdout, kept.stderr);
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json")).toEqual({
			model: "mock-anthropic",
			permission: "read-only",
			memory: false,
		});
		// The gateway file is still written from what discovery found.
		expect(parseGatewayFile(await readFile(join(cwd, ".anvil", "gateway.json"), "utf8"), {}).accounts.length).toBe(9);
		expect(kept.stdout).toContain("wrote .anvil/gateway.json");
		expect(kept.stdout).toContain("--discover");

		const adopted = await anvil(["init", "--discover", "--home", home, "--cwd", cwd], { env });
		expect(adopted.status, adopted.stderr).toBe(0);
		assertNoSecrets(adopted.stdout, adopted.stderr);
		expect(adopted.stdout).toContain("(model model-a)");
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json")).toEqual({
			model: "model-a",
			permission: "read-only",
			memory: false,
		});
	});

	it("keeps an existing real model on plain init and switches it only with --discover", async () => {
		const { home, env } = await scenario();
		const cwd = await tempDir("anvil-discover-init-real-");
		await put(join(cwd, ".anvil", "config.json"), `${JSON.stringify({ model: "my-chosen-model", permission: "read-only" }, null, "\t")}\n`);

		const kept = await anvil(["init", "--home", home, "--cwd", cwd], { env });
		expect(kept.status, kept.stderr).toBe(0);
		assertNoSecrets(kept.stdout, kept.stderr);
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json")).toEqual({
			model: "my-chosen-model",
			permission: "read-only",
		});

		const adopted = await anvil(["init", "--discover", "--home", home, "--cwd", cwd], { env });
		expect(adopted.status, adopted.stderr).toBe(0);
		assertNoSecrets(adopted.stdout, adopted.stderr);
		expect(adopted.stdout).toContain("(model model-a)");
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf8"), "config.json")).toEqual({
			model: "model-a",
			permission: "read-only",
		});
	});
});
