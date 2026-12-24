import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, restoreAgent, routeAgent, routeBackupFile, routableAgent, ROUTABLE_AGENTS } from "@anvil/config";
import { defaultAccounts, GatewayState, startGateway, type GatewayAccount } from "@anvil/gateway";

const root = process.cwd();
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function home(): Promise<string> {
	return mkdtemp(join(tmpdir(), "anvil-route-"));
}

async function fileIn(dir: string, name: string, text: string): Promise<string> {
	const file = join(dir, name);
	await mkdir(join(dir, ".claude"), { recursive: true });
	await mkdir(join(dir, ".codex"), { recursive: true });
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

		expect(routed.file).toBe(file);
		expect(routed.backup).toBe(routeBackupFile(file));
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

		expect(restored).toEqual({ file, backup: routeBackupFile(file) });
		expect(await readFile(file, "utf8")).toBe(before);
	});

	it("writes a fresh file with nothing to back up, and says so when asked to restore it", async () => {
		const dir = await home();

		const routed = await routeAgent("claude", { url: "http://gw.test", model: "m", home: dir });

		expect(routed.backup).toBeUndefined();
		expect(routed.settings).toContain("env.ANTHROPIC_BASE_URL = http://gw.test");
		await expect(restoreAgent("claude", { home: dir })).rejects.toThrow(ConfigError);
		await expect(restoreAgent("claude", { home: dir })).rejects.toThrow(/nothing to restore/);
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

		expect(routed.file).toBe(file);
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

		expect(routed.backup).toBeUndefined();
		expect(await readFile(routed.file, "utf8")).toBe(
			'model = "m"\nmodel_provider = "anvil"\n\n[model_providers.anvil]\nname = "Anvil"\nbase_url = "http://gw.test/v1"\nwire_api = "responses"\n',
		);
	});
});

describe("routing an agent Anvil does not know", () => {
	it("names the agents it can route", async () => {
		expect(ROUTABLE_AGENTS.map((agent) => agent.name)).toEqual(["claude", "codex"]);
		expect(routableAgent("ghost")).toBeUndefined();
		await expect(routeAgent("ghost", { url: "http://gw.test", model: "m", home: await home() })).rejects.toThrow(
			'cannot route "ghost"; agents: claude, codex',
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
			expect(refused.stderr).toContain('[anvil] cannot route "ghost"; agents: claude, codex');
			expect(unnamed.status).toBe(1);
			expect(unnamed.stderr).toContain("[anvil] name the agent to route; agents: claude, codex");
		},
		120_000,
	);
});
