import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	ConfigError,
	formatChecks,
	hasFailure,
	initProject,
	loadConfig,
	parseConfig,
	routeAgent,
	runDoctor,
} from "@anvil-agent/config";

async function workspace(): Promise<{ cwd: string; home: string }> {
	const root = await mkdtemp(join(tmpdir(), "anvil-config-"));
	const cwd = join(root, "project");
	const home = join(root, "home");
	await mkdir(cwd, { recursive: true });
	await mkdir(join(home, ".anvil"), { recursive: true });
	return { cwd, home };
}

const noGateway = async (): Promise<Response> => {
	throw new Error("connect refused");
};

describe("config files", () => {
	it("accepts a valid file and names the file in every error", () => {
		expect(parseConfig('{"model":"m","permission":"auto-edit","keepRecent":0}', "cfg.json")).toEqual({
			model: "m",
			permission: "auto-edit",
			keepRecent: 0,
		});
		const broken: [string, RegExp][] = [
			["{", /cfg\.json is not valid JSON/],
			["[]", /must hold a JSON object/],
			['{"permissionMode":"auto-edit"}', /unknown setting "permissionMode"/],
			['{"model":""}', /"model" must be a non-empty string/],
			['{"memory":"yes"}', /"memory" must be true or false/],
			['{"contextWindow":0}', /"contextWindow" must be a whole number of at least 1/],
			['{"keepRecent":-1}', /"keepRecent" must be a whole number of at least 0/],
			['{"budgetCost":-1}', /"budgetCost" must be a number of at least 0/],
			['{"permission":"sudo"}', /"permission" must be read-only/],
			['{"protocol":"grpc"}', /"protocol" must be anthropic-messages/],
			['{"provider":"nope"}', /"provider" must be a provider id/],
			['{"cacheTtl":"forever"}', /"cacheTtl" must be "short" or "long"/],
		];
		for (const [text, expected] of broken) {
			expect(() => parseConfig(text, "cfg.json"), text).toThrow(ConfigError);
			expect(() => parseConfig(text, "cfg.json"), text).toThrow(expected);
		}
	});

	it("reads the outside agents a delegation may hand a worktree to", () => {
		expect(
			parseConfig('{"agents":{"codex":{"command":"codex","args":["acp"],"description":"reviews"}}}', "cfg.json"),
		).toEqual({ agents: { codex: { command: "codex", args: ["acp"], description: "reviews" } } });
		expect(() => parseConfig('{"agents":{"codex":{"args":["acp"]}}}', "cfg.json")).toThrow(
			/cfg\.json: "agents" must be agent "codex": "command" must be a program to start/,
		);
	});

	it("reads the rules a run puts on top of its permission mode", () => {
		expect(parseConfig('{"rules":[{"tool":"bash","command":"rm *","effect":"deny"}]}', "cfg.json")).toEqual({
			rules: [{ tool: "bash", command: "rm *", effect: "deny" }],
		});
		expect(() => parseConfig('{"rules":[{"tool":"bash"}]}', "cfg.json")).toThrow(
			/cfg\.json: "rules" must be rule 1: "effect" must be allow, deny, ask/,
		);
		expect(() => parseConfig('{"rules":{"tool":"bash"}}', "cfg.json")).toThrow(
			/cfg\.json: "rules" must be an array of rule objects/,
		);
	});

	it("lays the project file over the user file", async () => {
		const { cwd, home } = await workspace();
		await writeFile(join(home, ".anvil", "config.json"), '{"model":"user-model","permission":"read-only","memory":false}');
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), '{"model":"project-model","skills":false}');

		const loaded = await loadConfig(cwd, { homeDir: home });
		expect(loaded.config).toEqual({
			model: "project-model",
			permission: "read-only",
			memory: false,
			skills: false,
		});
		expect(loaded.sources).toEqual([join(home, ".anvil", "config.json"), join(cwd, ".anvil", "config.json")]);
	});

	it("reads nothing when neither file exists and refuses a broken one", async () => {
		const { cwd, home } = await workspace();
		expect(await loadConfig(cwd, { homeDir: home })).toEqual({ config: {}, sources: [] });

		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), '{"model":');
		await expect(loadConfig(cwd, { homeDir: home })).rejects.toThrow(/is not valid JSON/);
	});
});

describe("anvil init", () => {
	it("writes the starter files once and never overwrites", async () => {
		const { cwd } = await workspace();

		const first = await initProject(cwd);
		expect(first.created).toHaveLength(3);
		expect(first.skipped).toEqual([]);
		expect(parseConfig(await readFile(join(cwd, ".anvil", "config.json"), "utf-8"), "config.json")).toMatchObject({
			permission: "auto-edit",
		});
		expect(await readFile(join(cwd, ".anvil", ".gitignore"), "utf-8")).toContain("sessions/");
		expect(await readFile(join(cwd, ".anvil", ".gitignore"), "utf-8")).toContain("jobs/");

		await writeFile(join(cwd, "AGENTS.md"), "mine\n");
		const second = await initProject(cwd);
		expect(second.created).toEqual([]);
		expect(second.skipped).toHaveLength(3);
		expect(await readFile(join(cwd, "AGENTS.md"), "utf-8")).toBe("mine\n");
	});
});

describe("anvil doctor", () => {
	it("checks node, the workspace, config, the gateway, model access, agent routes, git, the sandbox and mcp", async () => {
		const { cwd, home } = await workspace();
		const checks = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });

		expect(checks.map((check) => check.name)).toEqual([
			"node",
			"workspace",
			"config",
			"gateway",
			"model",
			"routes",
			"git",
			"sandbox",
			"mcp",
		]);
		expect(checks[0].status).toBe("ok");
		expect(checks[1].status).toBe("ok");
		expect(checks[2].detail).toContain("no config file");
		expect(checks[3]).toMatchObject({ status: "warn", detail: expect.stringContaining("http://127.0.0.1:8787") });
		expect(checks[4].status).toBe("warn");
		expect(checks[5]).toMatchObject({ status: "warn", detail: expect.stringContaining("none routed") });
		// Whether a sandbox exists depends on the machine, so the check may only warn about it.
		expect(["ok", "warn"]).toContain(checks[7].status);
		expect(checks[7].detail).not.toBe("");
		expect(hasFailure(checks)).toBe(false);
		expect(formatChecks(checks).split("\n")).toHaveLength(9);
	});

	it("fails without the provider key the config asks for", async () => {
		const { cwd, home } = await workspace();
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), '{"provider":"openai"}');

		const missing = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });
		expect(missing.find((check) => check.name === "model")).toMatchObject({
			status: "fail",
			detail: expect.stringContaining("OPENAI_API_KEY"),
		});
		expect(hasFailure(missing)).toBe(true);

		const keyed = await runDoctor({ cwd, homeDir: home, env: { OPENAI_API_KEY: "sk-test" }, fetchImpl: noGateway });
		expect(keyed.find((check) => check.name === "model")?.status).toBe("ok");
		expect(hasFailure(keyed)).toBe(false);
	});

	it("counts the models a gateway serves and warns when none answers", async () => {
		const { cwd, home } = await workspace();
		const answering = await runDoctor({
			cwd,
			homeDir: home,
			env: {},
			fetchImpl: async () =>
				new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }] }), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
		});
		expect(answering.find((check) => check.name === "model")).toMatchObject({
			status: "ok",
			detail: expect.stringContaining("2 model(s)"),
		});

		const silent = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });
		expect(silent.find((check) => check.name === "model")?.status).toBe("warn");
		expect(hasFailure(silent)).toBe(false);
	});

	it("reports a gateway that answers /health and /v1/models, at the configured URL", async () => {
		const { cwd, home } = await workspace();
		const asked: string[] = [];
		const gateway = async (input: Parameters<typeof fetch>[0]): Promise<Response> => {
			const url = String(input);
			asked.push(url);
			if (url.endsWith("/health")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
			return new Response(JSON.stringify({ data: [{ id: "a" }, { id: "b" }, { id: "c" }] }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};

		const checks = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: gateway });
		expect(checks.find((check) => check.name === "gateway")).toMatchObject({
			status: "ok",
			detail: expect.stringContaining("http://127.0.0.1:8787"),
		});
		expect(checks.find((check) => check.name === "gateway")?.detail).toContain("3 model(s)");
		// The gateway check asks /health then /v1/models; the model check reads the same list.
		expect(asked).toEqual([
			"http://127.0.0.1:8787/health",
			"http://127.0.0.1:8787/v1/models",
			"http://127.0.0.1:8787/v1/models",
		]);

		// The gateway URL in the config file is the one checked; an explicit option wins over it.
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), '{"gatewayUrl":"http://127.0.0.1:9999/"}');
		asked.length = 0;
		const fromConfig = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: gateway });
		expect(fromConfig.find((check) => check.name === "gateway")).toMatchObject({
			status: "ok",
			detail: expect.stringContaining("http://127.0.0.1:9999"),
		});
		expect(asked).toEqual([
			"http://127.0.0.1:9999/health",
			"http://127.0.0.1:9999/v1/models",
			"http://127.0.0.1:9999/v1/models",
		]);

		asked.length = 0;
		const fromOption = await runDoctor({
			cwd,
			homeDir: home,
			env: {},
			gatewayUrl: "http://127.0.0.1:7777",
			fetchImpl: gateway,
		});
		expect(fromOption.find((check) => check.name === "gateway")?.detail).toContain("http://127.0.0.1:7777");
		expect(asked).toEqual([
			"http://127.0.0.1:7777/health",
			"http://127.0.0.1:7777/v1/models",
			"http://127.0.0.1:7777/v1/models",
		]);
	});

	it("warns when the gateway is not healthy or does not list its models", async () => {
		const { cwd, home } = await workspace();
		const unhealthy = await runDoctor({
			cwd,
			homeDir: home,
			env: {},
			fetchImpl: async () => new Response("down", { status: 503 }),
		});
		expect(unhealthy.find((check) => check.name === "gateway")).toMatchObject({
			status: "warn",
			detail: expect.stringContaining("503"),
		});
		expect(hasFailure(unhealthy)).toBe(false);

		const noModels = await runDoctor({
			cwd,
			homeDir: home,
			env: {},
			fetchImpl: async (input: Parameters<typeof fetch>[0]) =>
				String(input).endsWith("/health")
					? new Response(JSON.stringify({ ok: true }), { status: 200 })
					: new Response("nope", { status: 404 }),
		});
		expect(noModels.find((check) => check.name === "gateway")).toMatchObject({
			status: "warn",
			detail: expect.stringContaining("/v1/models"),
		});
		expect(hasFailure(noModels)).toBe(false);
	});

	it("lists the agents routed to Anvil, and says how to route one when none is", async () => {
		const { cwd, home } = await workspace();
		const before = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });
		expect(before.find((check) => check.name === "routes")).toMatchObject({
			status: "warn",
			detail: expect.stringContaining("anvil route claude --model <id>"),
		});

		await routeAgent("claude", { url: "http://127.0.0.1:8787", model: "demo", home });
		await routeAgent("codex", { url: "http://127.0.0.1:8787", model: "demo", home });
		const after = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });
		const routes = after.find((check) => check.name === "routes");
		expect(routes?.status).toBe("ok");
		expect(routes?.detail).toContain("Claude Code");
		expect(routes?.detail).toContain("Codex CLI");
		expect(routes?.detail).toContain("Gemini CLI");
		expect(routes?.detail).toContain("OpenCode");
		expect(routes?.detail).toMatch(/routed to Anvil: .*Claude Code/);
	});

	it("fails when a config file is broken", async () => {
		const { cwd, home } = await workspace();
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), '{"model":1}');

		const checks = await runDoctor({ cwd, homeDir: home, env: {}, fetchImpl: noGateway });
		expect(checks.find((check) => check.name === "config")?.status).toBe("fail");
		expect(hasFailure(checks)).toBe(true);
	});
});
