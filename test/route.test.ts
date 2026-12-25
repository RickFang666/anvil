import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ConfigError,
	restoreAgent,
	routeAbsentFile,
	routeAgent,
	routeBackupFile,
	routableAgent,
	ROUTABLE_AGENTS,
} from "@anvil-agent/config";
import { defaultAccounts, GatewayState, startGateway, type GatewayAccount } from "@anvil-agent/gateway";

const root = process.cwd();
const servers: Server[] = [];

beforeEach(() => {
	// OpenCode's own folder comes from the environment, so a machine that sets it must not decide where a test writes.
	vi.stubEnv("OPENCODE_CONFIG_DIR", "");
	vi.stubEnv("XDG_CONFIG_HOME", "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function home(): Promise<string> {
	return mkdtemp(join(tmpdir(), "anvil-route-"));
}

async function fileIn(dir: string, name: string, text: string): Promise<string> {
	const file = join(dir, name);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text, "utf8");
	return file;
}

/** A gateway that answers its own routes and refuses everything upstream. */
async function gateway(accounts: readonly GatewayAccount[] = defaultAccounts("http://upstream.test")): Promise<string> {
	const started = await startGateway({
		port: 0,
		accounts: [...accounts],
		state: new GatewayState(),
		fetch: (async () => {
			throw new Error("no upstream in this test");
		}) as typeof globalThis.fetch,
	});
	servers.push(started.server);
	return started.url;
}

/** The command as a user runs it: its own process, in an empty directory. */
function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	delete env.OPENCODE_CONFIG_DIR;
	delete env.XDG_CONFIG_HOME;
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-route-cli-")), windowsHide: true, env },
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

describe("routing Claude Code", () => {
	it("points every tier at the gateway and keeps the rest of the settings", async () => {
		const dir = await home();
		const file = await fileIn(
			dir,
			join(".claude", "settings.json"),
			JSON.stringify({
				permissions: { allow: ["read"] },
				env: { ANTHROPIC_BASE_URL: "https://before.test", OTHER: "keep" },
			}),
		);

		const routed = await routeAgent("claude", { url: "http://127.0.0.1:8787/", model: "mock-anthropic", home: dir });

		expect(routed.files).toEqual([{ file, backup: routeBackupFile(file), created: false }]);
		const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
		expect(settings.permissions).toEqual({ allow: ["read"] });
		expect(settings.env).toEqual({
			ANTHROPIC_BASE_URL: "http://127.0.0.1:8787",
			ANTHROPIC_AUTH_TOKEN: "anvil",
			ANTHROPIC_MODEL: "mock-anthropic",
			ANTHROPIC_DEFAULT_OPUS_MODEL: "mock-anthropic",
			ANTHROPIC_DEFAULT_SONNET_MODEL: "mock-anthropic",
			ANTHROPIC_DEFAULT_HAIKU_MODEL: "mock-anthropic",
			CLAUDE_CODE_SUBAGENT_MODEL: "mock-anthropic",
			OTHER: "keep",
		});
		expect(routed.settings[0]).toBe("env.ANTHROPIC_BASE_URL = http://127.0.0.1:8787");
		expect(await readFile(routeBackupFile(file), "utf8")).toContain("https://before.test");
	});

	it("puts the settings back from the backup", async () => {
		const dir = await home();
		const before = '{"env":{"ANTHROPIC_BASE_URL":"https://before.test"}}\n';
		const file = await fileIn(dir, join(".claude", "settings.json"), before);
		await routeAgent("claude", { url: "http://gw.test", model: "m", home: dir });

		const restored = await restoreAgent("claude", { home: dir });

		expect(restored).toEqual({ restored: [{ file, backup: routeBackupFile(file) }], removed: [] });
		expect(await readFile(file, "utf8")).toBe(before);
	});

	it("takes away a file it created, and says there is nothing to restore when it routed nothing", async () => {
		const dir = await home();

		const routed = await routeAgent("claude", { url: "http://gw.test", model: "m", home: dir });

		expect(routed.files).toEqual([{ file: join(dir, ".claude", "settings.json"), created: true }]);
		expect(routed.settings).toContain("env.ANTHROPIC_BASE_URL = http://gw.test");
		const restored = await restoreAgent("claude", { home: dir });
		expect(restored.removed).toEqual([join(dir, ".claude", "settings.json")]);
		await expect(readFile(join(dir, ".claude", "settings.json"), "utf8")).rejects.toThrow();
		await expect(readFile(routeAbsentFile(join(dir, ".claude", "settings.json")), "utf8")).rejects.toThrow();
		await expect(restoreAgent("claude", { home: dir })).rejects.toThrow(ConfigError);
		await expect(restoreAgent("claude", { home: dir })).rejects.toThrow(/nothing to restore/);
	});

	it("keeps the backup of the first route when it routes again", async () => {
		const dir = await home();
		const before = '{"env":{"ANTHROPIC_BASE_URL":"https://before.test"}}\n';
		const file = await fileIn(dir, join(".claude", "settings.json"), before);
		await routeAgent("claude", { url: "http://gw.test", model: "first", home: dir });

		const again = await routeAgent("claude", { url: "http://gw.test", model: "second", home: dir });

		expect(again.files).toEqual([{ file, backup: routeBackupFile(file), created: false }]);
		expect(await readFile(routeBackupFile(file), "utf8")).toBe(before);
		await restoreAgent("claude", { home: dir });
		expect(await readFile(file, "utf8")).toBe(before);
	});

	it("refuses settings that are not JSON and leaves the file alone", async () => {
		const dir = await home();
		const file = await fileIn(dir, join(".claude", "settings.json"), "{ not json");

		await expect(routeAgent("claude", { url: "http://gw.test", model: "m", home: dir })).rejects.toThrow(/not JSON/);

		expect(await readFile(file, "utf8")).toBe("{ not json");
		await expect(readFile(routeBackupFile(file), "utf8")).rejects.toThrow();
	});

	it("refuses settings that are not an object", async () => {
		const dir = await home();
		await fileIn(dir, join(".claude", "settings.json"), "[1, 2]");

		await expect(routeAgent("claude", { url: "http://gw.test", model: "m", home: dir })).rejects.toThrow(
			/not a JSON object/,
		);
	});
});

describe("routing Codex", () => {
	it("keeps the top-level keys above every table and replaces an older Anvil provider", async () => {
		const dir = await home();
		const file = await fileIn(
			dir,
			join(".codex", "config.toml"),
			[
				'model = "old-model"',
				'model_provider = "openai"',
				'approval_policy = "on-request"',
				"",
				"[model_providers.anvil]",
				'name = "Old"',
				'base_url = "http://old.test/v1"',
				"",
				"[profiles.work]",
				'model = "gpt-5"',
				'model_provider = "openai"',
				"",
			].join("\n"),
		);

		const routed = await routeAgent("codex", { url: "http://127.0.0.1:8787/", model: "mock-responses", home: dir });

		expect(routed.files[0].file).toBe(file);
		const text = await readFile(file, "utf8");
		const lines = text.split("\n");
		expect(lines.slice(0, 3)).toEqual([
			'model = "mock-responses"',
			'model_provider = "anvil"',
			'approval_policy = "on-request"',
		]);
		expect(text).toContain("[model_providers.anvil]\nname = \"Anvil\"\nbase_url = \"http://127.0.0.1:8787/v1\"\nwire_api = \"responses\"");
		expect(text).not.toContain("old.test");
		expect(text).not.toContain("Old");
		// A bare key inside a table belongs to that table, so it stays.
		expect(lines.filter((line) => line === 'model = "gpt-5"')).toHaveLength(1);
		expect(lines.filter((line) => line === 'model_provider = "openai"')).toHaveLength(1);
		expect(lines.filter((line) => line === "[model_providers.anvil]")).toHaveLength(1);
		expect(routed.settings[2]).toBe("[model_providers.anvil] base_url = http://127.0.0.1:8787/v1, wire_api = responses");
	});

	it("writes a whole config when there was none", async () => {
		const dir = await home();

		const routed = await routeAgent("codex", { url: "http://gw.test", model: "m", home: dir });

		expect(routed.files).toEqual([{ file: join(dir, ".codex", "config.toml"), created: true }]);
		expect(await readFile(join(dir, ".codex", "config.toml"), "utf8")).toBe(
			'model = "m"\nmodel_provider = "anvil"\n\n[model_providers.anvil]\nname = "Anvil"\nbase_url = "http://gw.test/v1"\nwire_api = "responses"\n',
		);
	});
});

describe("routing Gemini CLI", () => {
	it("points the settings and the .env at the gateway and keeps the rest of both files", async () => {
		const dir = await home();
		const file = await fileIn(
			dir,
			join(".gemini", "settings.json"),
			JSON.stringify({
				theme: "GitHub",
				security: { auth: { selectedType: "oauth-personal" }, folderTrust: { enabled: true } },
				model: { name: "gemini-2.5-pro", chatCompression: "0.5" },
			}),
		);
		const env = await fileIn(
			dir,
			join(".gemini", ".env"),
			["# mine", "OTHER=keep", "GOOGLE_GEMINI_BASE_URL=https://before.test", "GOOGLE_API_KEY=mine", ""].join("\n"),
		);

		const routed = await routeAgent("gemini", { url: "http://127.0.0.1:8787/", model: "mock-gemini", home: dir });

		expect(routed.files).toEqual([
			{ file, backup: routeBackupFile(file), created: false },
			{ file: env, backup: routeBackupFile(env), created: false },
		]);
		const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
		expect(settings.theme).toBe("GitHub");
		expect(settings.security).toEqual({
			auth: { selectedType: "gemini-api-key" },
			folderTrust: { enabled: true },
		});
		expect(settings.model).toEqual({ name: "mock-gemini", chatCompression: "0.5" });
		expect(await readFile(env, "utf8")).toBe(
			[
				"# mine",
				"OTHER=keep",
				"GOOGLE_API_KEY=mine",
				"GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8787",
				"GEMINI_API_KEY=anvil",
				"",
			].join("\n"),
		);
		expect(routed.settings[0]).toBe("security.auth.selectedType = gemini-api-key");
		expect(routed.notes.join("\n")).toContain("GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8787");
		expect(await readFile(routeBackupFile(env), "utf8")).toContain("https://before.test");
	});

	it("writes both files when there were none, and takes them away again", async () => {
		const dir = await home();
		const settingsFile = join(dir, ".gemini", "settings.json");
		const envFile = join(dir, ".gemini", ".env");

		const routed = await routeAgent("gemini", { url: "http://gw.test", model: "m", home: dir });

		expect(routed.files).toEqual([
			{ file: settingsFile, created: true },
			{ file: envFile, created: true },
		]);
		expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({
			security: { auth: { selectedType: "gemini-api-key" } },
			model: { name: "m" },
		});
		expect(await readFile(envFile, "utf8")).toBe(
			"GOOGLE_GEMINI_BASE_URL=http://gw.test\nGEMINI_API_KEY=anvil\n",
		);

		const restored = await restoreAgent("gemini", { home: dir });

		expect(restored).toEqual({ restored: [], removed: [settingsFile, envFile] });
		await expect(readFile(settingsFile, "utf8")).rejects.toThrow();
		await expect(readFile(envFile, "utf8")).rejects.toThrow();
	});

	it("refuses settings that are not JSON and writes nothing", async () => {
		const dir = await home();
		const file = await fileIn(dir, join(".gemini", "settings.json"), "{ not json");

		await expect(routeAgent("gemini", { url: "http://gw.test", model: "m", home: dir })).rejects.toThrow(/not JSON/);

		expect(await readFile(file, "utf8")).toBe("{ not json");
		await expect(readFile(join(dir, ".gemini", ".env"), "utf8")).rejects.toThrow();
		await expect(readFile(routeBackupFile(file), "utf8")).rejects.toThrow();
	});
});

describe("routing OpenCode", () => {
	it("adds an Anvil provider beside the ones already there and keeps the rest of the file", async () => {
		const dir = await home();
		const file = await fileIn(
			dir,
			join(".config", "opencode", "opencode.json"),
			JSON.stringify({
				$schema: "https://opencode.ai/config.json",
				theme: "system",
				model: "anthropic/claude",
				provider: { mine: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://mine.test/v1" } } },
			}),
		);

		const routed = await routeAgent("opencode", { url: "http://127.0.0.1:8787/", model: "mock-openai", home: dir });

		expect(routed.files).toEqual([{ file, backup: routeBackupFile(file), created: false }]);
		const config = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
		expect(config.$schema).toBe("https://opencode.ai/config.json");
		expect(config.theme).toBe("system");
		expect(config.model).toBe("anvil/mock-openai");
		expect(config.provider).toEqual({
			mine: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://mine.test/v1" } },
			anvil: {
				npm: "@ai-sdk/openai-compatible",
				name: "Anvil",
				options: { baseURL: "http://127.0.0.1:8787/v1", apiKey: "anvil" },
				models: { "mock-openai": { name: "mock-openai" } },
			},
		});
		expect(routed.settings[0]).toBe("model = anvil/mock-openai");
	});

	it("writes a configuration when there was none, and takes it away again", async () => {
		const dir = await home();
		const file = join(dir, ".config", "opencode", "opencode.json");

		const routed = await routeAgent("opencode", { url: "http://gw.test", model: "m", home: dir });

		expect(routed.files).toEqual([{ file, created: true }]);
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
			model: "anvil/m",
			provider: {
				anvil: {
					npm: "@ai-sdk/openai-compatible",
					name: "Anvil",
					options: { baseURL: "http://gw.test/v1", apiKey: "anvil" },
					models: { m: { name: "m" } },
				},
			},
		});

		const restored = await restoreAgent("opencode", { home: dir });

		expect(restored).toEqual({ restored: [], removed: [file] });
		await expect(readFile(file, "utf8")).rejects.toThrow();
	});

	it("reads the folder its own environment names", async () => {
		const dir = await home();
		vi.stubEnv("XDG_CONFIG_HOME", join(dir, "xdg"));
		const xdg = await routeAgent("opencode", { url: "http://gw.test", model: "m", home: dir });
		expect(xdg.files[0].file).toBe(join(dir, "xdg", "opencode", "opencode.json"));

		vi.stubEnv("OPENCODE_CONFIG_DIR", join(dir, "explicit"));
		const explicit = await routeAgent("opencode", { url: "http://gw.test", model: "m", home: dir });
		expect(explicit.files[0].file).toBe(join(dir, "explicit", "opencode.json"));
	});

	it("leaves a .jsonc configuration alone, since OpenCode would read it over what Anvil writes", async () => {
		const dir = await home();
		await fileIn(dir, join(".config", "opencode", "opencode.jsonc"), "{ // mine\n}\n");

		await expect(routeAgent("opencode", { url: "http://gw.test", model: "m", home: dir })).rejects.toThrow(
			/opencode\.jsonc/,
		);

		await expect(readFile(join(dir, ".config", "opencode", "opencode.json"), "utf8")).rejects.toThrow();
		expect(await readFile(join(dir, ".config", "opencode", "opencode.jsonc"), "utf8")).toBe("{ // mine\n}\n");
	});

	it("refuses a configuration that is not JSON and leaves the file alone", async () => {
		const dir = await home();
		const file = await fileIn(dir, join(".config", "opencode", "opencode.json"), "{ not json");

		await expect(routeAgent("opencode", { url: "http://gw.test", model: "m", home: dir })).rejects.toThrow(/not JSON/);

		expect(await readFile(file, "utf8")).toBe("{ not json");
		await expect(readFile(routeBackupFile(file), "utf8")).rejects.toThrow();
	});
});

describe("routing an agent Anvil does not know", () => {
	it("names the agents it can route", async () => {
		expect(ROUTABLE_AGENTS.map((agent) => agent.name)).toEqual(["claude", "codex", "gemini", "opencode"]);
		expect(routableAgent("ghost")).toBeUndefined();
		await expect(routeAgent("ghost", { url: "http://gw.test", model: "m", home: await home() })).rejects.toThrow(
			'cannot route "ghost"; agents: claude, codex, gemini, opencode',
		);
	});
});

describe("anvil route", () => {
	it(
		"routes an installed agent through a running gateway and puts it back",
		async () => {
			const url = await gateway();
			const dir = await home();
			const file = await fileIn(
				dir,
				join(".claude", "settings.json"),
				'{"env":{"ANTHROPIC_BASE_URL":"https://before.test"}}\n',
			);

			const routed = await anvil(["route", "claude", "--gateway", url, "--home", dir, "--model", "mock-anthropic"]);

			expect(routed.status).toBe(0);
			expect(routed.stdout).toContain(`routed Claude Code through ${url}`);
			expect(routed.stdout).toContain("was backed up to");
			expect(routed.stdout).toContain("put it back with: anvil route claude --restore");
			const settings = JSON.parse(await readFile(file, "utf8")) as { env: Record<string, string> };
			expect(settings.env.ANTHROPIC_BASE_URL).toBe(url);
			expect(settings.env.ANTHROPIC_MODEL).toBe("mock-anthropic");

			const restored = await anvil(["route", "claude", "--home", dir, "--restore"]);

			expect(restored.status).toBe(0);
			expect(restored.stdout).toContain(`restored ${file}`);
			expect(await readFile(file, "utf8")).toBe('{"env":{"ANTHROPIC_BASE_URL":"https://before.test"}}\n');
		},
		120_000,
	);

	it(
		"routes OpenCode through a running gateway and takes the file away again",
		async () => {
			const url = await gateway();
			const dir = await home();
			const file = join(dir, ".config", "opencode", "opencode.json");

			const routed = await anvil(["route", "opencode", "--gateway", url, "--home", dir, "--model", "mock-openai"]);

			expect(routed.status).toBe(0);
			expect(routed.stdout).toContain(`routed OpenCode through ${url}`);
			expect(routed.stdout).toContain(`wrote ${file} (new)`);
			const config = JSON.parse(await readFile(file, "utf8")) as { model: string };
			expect(config.model).toBe("anvil/mock-openai");

			const restored = await anvil(["route", "opencode", "--home", dir, "--restore"]);

			expect(restored.status).toBe(0);
			expect(restored.stdout).toContain(`removed ${file}`);
			await expect(readFile(file, "utf8")).rejects.toThrow();
		},
		120_000,
	);

	it(
		"routes Gemini CLI through a running gateway and says what it could not write for it",
		async () => {
			const url = await gateway();
			const dir = await home();
			const settingsFile = join(dir, ".gemini", "settings.json");
			const envFile = join(dir, ".gemini", ".env");

			const routed = await anvil(["route", "gemini", "--gateway", url, "--home", dir, "--model", "mock-anthropic"]);

			expect(routed.status).toBe(0);
			expect(routed.stdout).toContain(`routed Gemini CLI through ${url}`);
			expect(routed.stdout).toContain("note: Gemini CLI loads the first .env it finds");
			expect(await readFile(envFile, "utf8")).toContain(`GOOGLE_GEMINI_BASE_URL=${url}`);

			const restored = await anvil(["route", "gemini", "--home", dir, "--restore"]);

			expect(restored.status).toBe(0);
			expect(restored.stdout).toContain(`removed ${settingsFile}`);
			await expect(readFile(envFile, "utf8")).rejects.toThrow();
		},
		120_000,
	);

	it(
		"takes the only model a gateway serves without being told",
		async () => {
			const url = await gateway([
				{
					id: "acct-one",
					provider: "mock",
					protocol: "anthropic-messages",
					baseUrl: "http://upstream.test",
					apiKey: "key",
					models: ["only-model"],
				},
			]);
			const dir = await home();

			const routed = await anvil(["route", "codex", "--gateway", url, "--home", dir]);

			expect(routed.status).toBe(0);
			expect(routed.stdout).toContain("routed Codex CLI through");
			expect(await readFile(join(dir, ".codex", "config.toml"), "utf8")).toContain('model = "only-model"');
		},
		120_000,
	);

	it(
		"refuses when the gateway serves several models and none was named",
		async () => {
			const url = await gateway();
			const dir = await home();

			const refused = await anvil(["route", "claude", "--gateway", url, "--home", dir]);

			expect(refused.status).toBe(1);
			expect(refused.stdout).toBe("");
			expect(refused.stderr).toContain("name the model with --model; the gateway serves: mock-anthropic");
			await expect(readFile(join(dir, ".claude", "settings.json"), "utf8")).rejects.toThrow();
		},
		120_000,
	);

	it(
		"refuses a model the gateway does not serve",
		async () => {
			const url = await gateway();
			const dir = await home();

			const refused = await anvil(["route", "claude", "--gateway", url, "--home", dir, "--model", "ghost"]);

			expect(refused.status).toBe(1);
			expect(refused.stderr).toContain('the gateway does not serve "ghost"; it serves: mock-anthropic');
		},
		120_000,
	);

	it(
		"refuses to write a configuration that points at nothing",
		async () => {
			const dir = await home();

			const refused = await anvil(["route", "claude", "--gateway", "http://127.0.0.1:1", "--home", dir]);

			expect(refused.status).toBe(1);
			expect(refused.stderr).toContain("no Anvil gateway at http://127.0.0.1:1");
			expect(refused.stderr).toContain("start one with `anvil gateway`");
			await expect(readFile(join(dir, ".claude", "settings.json"), "utf8")).rejects.toThrow();
		},
		120_000,
	);

	it(
		"refuses an agent it cannot route, before touching anything",
		async () => {
			const dir = await home();

			const refused = await anvil(["route", "ghost", "--home", dir]);
			const unnamed = await anvil(["route", "--home", dir]);

			expect(refused.status).toBe(1);
			expect(refused.stderr).toContain('[anvil] cannot route "ghost"; agents: claude, codex, gemini, opencode');
			expect(unnamed.status).toBe(1);
			expect(unnamed.stderr).toContain("[anvil] name the agent to route; agents: claude, codex, gemini, opencode");
		},
		120_000,
	);
});
