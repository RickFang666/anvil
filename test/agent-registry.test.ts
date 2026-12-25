import { existsSync } from "node:fs";
import type { SpawnOptions } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	OUTSIDE_AGENT_PRESETS,
	installOutsideAgent,
	outsideAgentPreset,
	parseOutsideAgents,
	probeOutsideAgent,
	signInToOutsideAgent,
	spawnProgram,
} from "@anvil-agent/acp-client";
import { loadConfig, setOutsideAgent } from "@anvil-agent/config";

const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

async function workspace(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-registry-"));
}

describe("the outside agent registry", () => {
	it("knows how to start, install and sign in to each agent it lists", () => {
		const names = OUTSIDE_AGENT_PRESETS.map((preset) => preset.name);
		expect(new Set(names).size).toBe(names.length);
		for (const preset of OUTSIDE_AGENT_PRESETS) {
			// A preset has to be a configuration a run accepts as it stands.
			expect(parseOutsideAgents({ [preset.name]: preset.agent })).toEqual({ [preset.name]: preset.agent });
			expect(preset.install.length).toBeGreaterThan(0);
			expect(preset.signIn.length).toBeGreaterThan(0);
			expect(preset.docs).toMatch(/^https:\/\//);
			// What `anvil agents install` runs has to be the very command the preset tells a reader to run.
			if (preset.installCommand !== undefined) {
				expect([preset.installCommand.command, ...preset.installCommand.args].join(" ")).toBe(preset.install);
			}
			// The same goes for `anvil agents login`, which every agent the registry lists can be put through.
			expect(preset.signInCommand).toBeDefined();
			const signIn = preset.signInCommand;
			if (signIn !== undefined) expect(preset.signIn).toContain([signIn.command, ...signIn.args].join(" "));
		}
		expect(outsideAgentPreset("gemini")?.agent.command).toBe("gemini");
		expect(outsideAgentPreset("gemini")?.agent.args).toEqual(["--acp"]);
		expect(outsideAgentPreset("no-such-agent")).toBeUndefined();
	});
});

describe("installing an outside agent", () => {
	it("runs the install command a preset carries and reports how it ended", async () => {
		const install = { command: process.execPath, args: ["-e", "process.exit(0)"] };
		expect(await installOutsideAgent({ installCommand: install })).toEqual({ ok: true });

		const failed = await installOutsideAgent({ installCommand: { ...install, args: ["-e", "process.exit(3)"] } });
		expect(failed).toEqual({ ok: false, reason: "failed", exitCode: 3 });
	}, 30_000);

	it("says when a preset has no single install command, or nothing that can run it", async () => {
		expect(outsideAgentPreset("goose")?.installCommand).toBeUndefined();
		expect(await installOutsideAgent({})).toEqual({ ok: false, reason: "no-installer" });

		const missing = await installOutsideAgent({ installCommand: { command: "anvil-no-such-installer", args: [] } });
		expect(missing).toEqual({
			ok: false,
			reason: "start-failed",
			error: expect.stringContaining("anvil-no-such-installer"),
		});
	}, 30_000);
});

describe("signing in to an outside agent", () => {
	it("runs the sign-in command a preset carries and reports how it ended", async () => {
		const signIn = { command: process.execPath, args: ["-e", "process.exit(0)"] };
		expect(await signInToOutsideAgent({ signInCommand: signIn })).toEqual({ ok: true });

		const failed = await signInToOutsideAgent({ signInCommand: { ...signIn, args: ["-e", "process.exit(3)"] } });
		expect(failed).toEqual({ ok: false, reason: "failed", exitCode: 3 });
	}, 30_000);

	it("says when a preset has no single sign-in command, or nothing that can run it", async () => {
		expect(await signInToOutsideAgent({})).toEqual({ ok: false, reason: "no-command" });

		const missing = await signInToOutsideAgent({ signInCommand: { command: "anvil-no-such-login", args: [] } });
		expect(missing).toEqual({
			ok: false,
			reason: "start-failed",
			error: expect.stringContaining("anvil-no-such-login"),
		});
	}, 30_000);
});

describe("checking an outside agent", () => {
	it("proves an agent answers the handshake and opens a session, without prompting it", async () => {
		const cwd = await workspace();
		const probe = await probeOutsideAgent({ agent: { command: process.execPath, args: [AGENT] }, cwd });

		expect(probe).toEqual({ ok: true, protocolVersion: 1 });
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
	}, 30_000);

	it("says why an agent cannot be used", async () => {
		const cwd = await workspace();
		const other = await probeOutsideAgent({
			agent: { command: process.execPath, args: [AGENT], env: { FAKE_ACP_VERSION: "2" } },
			cwd,
		});
		expect(other.ok).toBe(false);
		expect(other.error).toContain("the agent speaks ACP version 2");

		const missing = await probeOutsideAgent({ agent: { command: "anvil-no-such-agent" }, cwd });
		expect(missing.ok).toBe(false);
		expect(missing.error).toContain("anvil-no-such-agent");
	}, 30_000);

	it("gives up on an agent that never answers", async () => {
		const cwd = await workspace();
		const probe = await probeOutsideAgent({
			agent: { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] },
			cwd,
			timeoutMs: 300,
		});

		expect(probe.ok).toBe(false);
		expect(probe.error).toContain("did not answer initialize");
	}, 30_000);
});

describe("writing an agent into a project's configuration", () => {
	it("adds one, keeps every other setting, and replaces one of the same name", async () => {
		const cwd = await workspace();
		const file = join(cwd, ".anvil", "config.json");
		const added = await setOutsideAgent(cwd, "gemini", { command: "gemini", args: ["--acp"] });
		expect(added).toEqual({ file, replaced: false });

		await writeFile(file, JSON.stringify({ model: "mock-anthropic", agents: { mine: { command: "mine" } } }), "utf8");
		const second = await setOutsideAgent(cwd, "gemini", { command: "gemini", args: ["--acp"] });
		expect(second.replaced).toBe(false);
		expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
			model: "mock-anthropic",
			agents: { mine: { command: "mine" }, gemini: { command: "gemini", args: ["--acp"] } },
		});

		const again = await setOutsideAgent(cwd, "gemini", { command: "gemini", args: ["--acp", "--debug"] });
		expect(again.replaced).toBe(true);
		const { config } = await loadConfig(cwd, { homeDir: cwd });
		expect(config.model).toBe("mock-anthropic");
		expect(config.agents?.gemini?.args).toEqual(["--acp", "--debug"]);
		expect(config.agents?.mine?.command).toBe("mine");
	});

	it("refuses to rewrite a configuration file it cannot read", async () => {
		const cwd = await workspace();
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), "{ not json", "utf8");

		await expect(setOutsideAgent(cwd, "gemini", { command: "gemini" })).rejects.toThrow(/not valid JSON/);
	});
});

describe.runIf(process.platform === "win32")("starting a Windows shim", () => {
	it("goes through cmd.exe and keeps an argument with a space in one piece", async () => {
		const dir = await workspace();
		await writeFile(join(dir, "anvil-shim.cmd"), "@echo off\r\necho ran %~1\r\n", "utf8");
		const options: SpawnOptions = {
			env: { ...process.env, PATH: `${dir};${process.env.PATH ?? ""}` },
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		};

		const child = spawnProgram("anvil-shim", ["hello world"], options);
		let output = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			output += chunk;
		});
		const code = await new Promise<number | null>((resolveExit) => child.once("exit", (exit) => resolveExit(exit)));

		expect(code).toBe(0);
		expect(output.trim()).toBe("ran hello world");
		expect(() => spawnProgram("anvil-shim", ["a&b"], options)).toThrow(/cmd\.exe/);
	}, 30_000);
});
