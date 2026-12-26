import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	detectInstalledAgents,
	findCommandOnPath,
	OUTSIDE_AGENT_PRESETS,
	outsideAgentPreset,
	presetCli,
} from "@anvil-agent/acp-client";

const dirs: string[] = [];

afterEach(() => {
	dirs.length = 0;
});

async function tempDir(prefix = "anvil-installed-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

/**
 * A program on a temporary PATH, named the way the platform names programs: `name.cmd` on Windows,
 * where npm installs shims, and an executable `name` elsewhere.
 */
async function program(dir: string, name: string): Promise<string> {
	const file = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
	await writeFile(file, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
	if (process.platform !== "win32") await chmod(file, 0o755);
	return file;
}

/** An environment that looks only at the given directories, never at the developer's own PATH. */
function envOf(...directories: string[]): { env: NodeJS.ProcessEnv; pathEnv: string } {
	return {
		env: { PATH: directories.join(delimiter), PATHEXT: ".COM;.EXE;.BAT;.CMD;.PS1" },
		pathEnv: directories.join(delimiter),
	};
}

function byName<T extends { name: string }>(agents: readonly T[], name: string): T {
	const found = agents.find((agent) => agent.name === name);
	if (found === undefined) throw new Error(`no agent ${name}`);
	return found;
}

describe("finding programs on PATH", () => {
	it("finds an executable in one of the PATH directories and ignores empty ones", async () => {
		const empty = await tempDir();
		const bin = await tempDir();
		const file = await program(bin, "anvil-tool");
		const pathEnv = [empty, "", bin].join(delimiter);
		expect(findCommandOnPath("anvil-tool", { PATH: pathEnv, PATHEXT: ".CMD;.EXE" }, pathEnv)).toBe(file);
	});

	it("finds a command given as a path, and not a directory or a missing file", async () => {
		const bin = await tempDir();
		const file = await program(bin, "anvil-tool");
		expect(findCommandOnPath(file)).toBe(file);
		expect(findCommandOnPath(join(bin, "missing"))).toBeUndefined();
		await mkdir(join(bin, "anvil-dir"));
		expect(findCommandOnPath(join(bin, "anvil-dir"))).toBeUndefined();
	});

	it("returns undefined for an empty command or an empty PATH", async () => {
		const bin = await tempDir();
		expect(findCommandOnPath("", envOf(bin).env, bin)).toBeUndefined();
		expect(findCommandOnPath("   ", envOf(bin).env, bin)).toBeUndefined();
		expect(findCommandOnPath("anvil-tool", { PATH: "" }, "")).toBeUndefined();
		expect(findCommandOnPath("anvil-tool", {}, undefined)).toBeUndefined();
	});

	it.runIf(process.platform === "win32")("finds a .cmd shim through PATHEXT on Windows", async () => {
		const bin = await tempDir();
		const file = await program(bin, "claude");
		expect(file.endsWith("claude.cmd")).toBe(true);
		expect(findCommandOnPath("claude", envOf(bin).env, bin)).toBe(file);
		// A command that already names its extension is looked up as written.
		expect(findCommandOnPath("claude.cmd", envOf(bin).env, bin)).toBe(file);
		// Without the extension in PATHEXT the shim is invisible, as it would be to a shell.
		expect(findCommandOnPath("claude", { PATH: bin, PATHEXT: ".EXE" }, bin)).toBeUndefined();
	});

	it.runIf(process.platform !== "win32")("needs the execute bit outside Windows", async () => {
		const bin = await tempDir();
		const file = join(bin, "claude");
		await writeFile(file, "#!/bin/sh\n", "utf8");
		await chmod(file, 0o644);
		expect(findCommandOnPath("claude", envOf(bin).env, bin)).toBeUndefined();
		await chmod(file, 0o755);
		expect(findCommandOnPath("claude", envOf(bin).env, bin)).toBe(file);
	});
});

describe("detecting installed agents", () => {
	it("reports an agent whose ACP command is on PATH as installed, and its CLI as installed too", async () => {
		const bin = await tempDir();
		await program(bin, "claude-agent-acp");
		await program(bin, "claude");
		const agents = detectInstalledAgents(envOf(bin));

		expect(byName(agents, "claude")).toMatchObject({
			name: "claude",
			title: "Claude Code",
			configured: false,
			installed: true,
			cliInstalled: true,
			cli: "claude",
		});
		// Nothing else was put on this PATH.
		expect(byName(agents, "codex")).toMatchObject({ installed: false, cliInstalled: false, configured: false });
	});

	it("reports a machine with only the CLI as cliInstalled, not installed", async () => {
		const bin = await tempDir();
		await program(bin, "claude");
		const agents = detectInstalledAgents(envOf(bin));

		expect(byName(agents, "claude")).toMatchObject({ installed: false, cliInstalled: true });
		expect(byName(agents, "claude").installCommand).toEqual({
			command: "npm",
			args: ["install", "-g", "@agentclientprotocol/claude-agent-acp"],
		});
		// An agent whose CLI and ACP command are the same program is either both or neither.
		expect(byName(agents, "gemini")).toMatchObject({ installed: false, cliInstalled: false });
	});

	it("treats a preset whose CLI is the ACP command as installed by that one program", async () => {
		const bin = await tempDir();
		await program(bin, "gemini");
		await program(bin, "cursor-agent");
		const agents = detectInstalledAgents(envOf(bin));

		expect(byName(agents, "gemini")).toMatchObject({ installed: true, cliInstalled: true, cli: "gemini" });
		expect(byName(agents, "cursor")).toMatchObject({ installed: true, cliInstalled: true, cli: "cursor-agent" });
		// A different adapter preset is not fooled by its CLI alone.
		expect(byName(agents, "codex")).toMatchObject({ installed: false, cliInstalled: false });
	});

	it("marks the agents the workspace configured", async () => {
		const bin = await tempDir();
		const agents = detectInstalledAgents({
			configured: { codex: { command: "codex-acp" }, custom: { command: "my-agent" } },
			...envOf(bin),
		});

		expect(byName(agents, "codex").configured).toBe(true);
		expect(byName(agents, "claude").configured).toBe(false);
		expect(byName(agents, "opencode").configured).toBe(false);
		// A custom agent is not a preset, so it is not in the list; its name still does not leak into another entry.
		expect(agents.some((agent) => agent.name === "custom")).toBe(false);
		expect(agents.filter((agent) => agent.configured).map((agent) => agent.name)).toEqual(["codex"]);
	});

	it("does not crash and reports nothing installed when PATH is empty or missing", async () => {
		const bin = await tempDir();
		for (const options of [
			{ env: { PATH: bin }, pathEnv: bin },
			{ env: { PATH: "" }, pathEnv: "" },
			{ env: {} },
			{ pathEnv: join(bin, "does-not-exist") },
		]) {
			const agents = detectInstalledAgents(options);
			expect(agents).toHaveLength(OUTSIDE_AGENT_PRESETS.length);
			expect(agents.every((agent) => agent.installed === false && agent.cliInstalled === false)).toBe(true);
			expect(agents.every((agent) => agent.configured === false)).toBe(true);
		}
	});

	it("describes every preset with its title, description, install and sign-in hints", async () => {
		const bin = await tempDir();
		const agents = detectInstalledAgents({ ...envOf(bin), configured: { kimi: { command: "kimi" } } });

		expect(agents.map((agent) => agent.name)).toEqual(OUTSIDE_AGENT_PRESETS.map((preset) => preset.name));
		for (const preset of OUTSIDE_AGENT_PRESETS) {
			const agent = byName(agents, preset.name);
			expect(agent.title).toBe(preset.title);
			expect(agent.description).toBe(preset.agent.description);
			expect(agent.description).toBeTruthy();
			expect(agent.install).toBe(preset.install);
			expect(agent.signIn).toBe(preset.signIn);
			expect(agent.configured).toBe(preset.name === "kimi");
			if (preset.installCommand === undefined) expect(agent.installCommand).toBeUndefined();
			else expect(agent.installCommand).toEqual(preset.installCommand);
		}
	});
});

describe("the outside-agent presets", () => {
	const ORIGINAL: [string, string, string[]][] = [
		["claude", "claude-agent-acp", []],
		["codex", "codex-acp", []],
		["copilot", "copilot", ["--acp"]],
		["gemini", "gemini", ["--acp"]],
		["goose", "goose", ["acp"]],
		["opencode", "opencode", ["acp"]],
	];

	// Commands and arguments taken from Orca's per-agent ACP launch specs.
	const ADDED: [string, string, string[], string][] = [
		["qwen", "qwen", ["--acp"], "qwen"],
		["kimi", "kimi", ["acp"], "kimi"],
		["cursor", "cursor-agent", ["--disable-auto-update", "acp"], "cursor-agent"],
		["cline", "cline", ["--acp"], "cline"],
		["hermes", "hermes", ["acp"], "hermes"],
		["kiro", "kiro-cli", ["acp", "--agent-engine", "v3", "--auth-method", "cli"], "kiro-cli"],
		["auggie", "auggie", ["--acp"], "auggie"],
		["kilo", "kilo", ["acp"], "kilo"],
		["droid", "droid", ["exec", "--output-format", "acp"], "droid"],
		["codebuddy", "codebuddy", ["--acp"], "codebuddy"],
		["dsh", "dsh", ["--profile", "acp"], "dsh"],
		["devin", "devin", ["acp", "--process-model", "in-process"], "devin"],
	];

	it("keeps the original six names and commands unchanged", () => {
		for (const [name, command, args] of ORIGINAL) {
			const preset = outsideAgentPreset(name);
			expect(preset, name).toBeDefined();
			expect(preset?.agent.command).toBe(command);
			expect(preset?.agent.args ?? []).toEqual(args);
		}
	});

	it("includes the added agents with the commands and arguments their launch specs use", () => {
		for (const [name, command, args, cli] of ADDED) {
			const preset = outsideAgentPreset(name);
			expect(preset, name).toBeDefined();
			expect(preset?.agent.command).toBe(command);
			expect(preset?.agent.args ?? []).toEqual(args);
			expect(presetCli(preset as NonNullable<typeof preset>)).toBe(cli);
		}
		// Settings the CLIs need to stay in ACP mode without prompting or self-updating.
		expect(outsideAgentPreset("kimi")?.agent.env).toEqual({ KIMI_CODE_NO_AUTO_UPDATE: "1" });
		expect(outsideAgentPreset("cline")?.agent.env).toEqual({ CLINE_SESSION_BACKEND_MODE: "local" });
		expect(outsideAgentPreset("kilo")?.agent.env).toEqual({ KILO_ENABLE_QUESTION_TOOL: "false" });
	});

	it("maps the original six to the CLI each is installed and signed in with", () => {
		for (const [name] of ORIGINAL) {
			const preset = outsideAgentPreset(name);
			expect(presetCli(preset as NonNullable<typeof preset>)).toBe(name);
		}
	});

	it("gives every preset a unique name, a title, an install hint, a sign-in hint and docs", () => {
		const names = OUTSIDE_AGENT_PRESETS.map((preset) => preset.name);
		expect(new Set(names).size).toBe(names.length);
		expect(names).toEqual(expect.arrayContaining([...ORIGINAL, ...ADDED].map(([name]) => name)));
		for (const preset of OUTSIDE_AGENT_PRESETS) {
			expect(preset.name, JSON.stringify(preset)).toMatch(/^[a-z][a-z0-9-]*$/);
			expect(preset.title.trim()).not.toBe("");
			expect(preset.agent.command.trim()).not.toBe("");
			expect(preset.agent.description?.trim() ?? "").not.toBe("");
			expect(preset.install.trim()).not.toBe("");
			expect(preset.signIn.trim()).not.toBe("");
			expect(preset.docs).toMatch(/^https:\/\//);
			for (const arg of preset.agent.args ?? []) expect(typeof arg).toBe("string");
			if (preset.installCommand !== undefined) {
				expect(preset.installCommand.command.trim()).not.toBe("");
				expect(preset.installCommand.args.every((arg) => typeof arg === "string")).toBe(true);
			}
		}
	});
});
