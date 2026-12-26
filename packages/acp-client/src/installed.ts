/**
 * Which of the agents Anvil knows about are on this machine. A preset has up to two programs behind
 * it: the CLI a person installs and signs in to, and the ACP command Anvil starts (the same program
 * for most agents, a separate adapter package for `claude` and `codex`). Detection looks both up on
 * PATH — following PATHEXT on Windows, where npm puts `claude.cmd` rather than `claude` — without
 * starting anything.
 */

import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { OUTSIDE_AGENT_PRESETS, type OutsideAgentPreset } from "./registry.ts";

export interface InstalledAgent {
	name: string;
	title: string;
	description?: string;
	/** The workspace's configuration has an agent of this name. */
	configured: boolean;
	/** The preset's ACP command is on PATH. */
	installed: boolean;
	/** The CLI a person installs and signs in to is on PATH. */
	cliInstalled: boolean;
	/** The CLI command detection looked for. */
	cli?: string;
	/** How to install the agent, in words or as a line to run. */
	install?: string;
	/** The same install as a program and its arguments, when one command is all it takes. */
	installCommand?: { command: string; args: string[] };
	/** How to sign in to the agent. */
	signIn?: string;
}

export interface DetectInstalledAgentsOptions {
	/** The agents a workspace configured (`.anvil/config.json` `agents`), keyed by name. */
	configured?: Record<string, unknown>;
	/** Environment whose PATH and PATHEXT are searched. Default: `process.env`. */
	env?: NodeJS.ProcessEnv;
	/** PATH to search instead of the one in `env`. */
	pathEnv?: string;
}

/** The CLI behind each preset whose ACP command is an adapter rather than the CLI itself. */
const PRESET_CLIS: Record<string, string> = {
	claude: "claude",
	codex: "codex",
	copilot: "copilot",
	gemini: "gemini",
	goose: "goose",
	opencode: "opencode",
};

/** The CLI command a preset is installed and detected by. */
export function presetCli(preset: OutsideAgentPreset): string {
	return preset.cli ?? PRESET_CLIS[preset.name] ?? preset.agent.command;
}

function isProgramFile(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		// On Windows a file is runnable by its extension; elsewhere it has to carry the execute bit.
		if (process.platform !== "win32") accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/**
 * The file a command names on PATH, the way a shell finds it, or undefined when PATH holds no such
 * program. On Windows each directory is searched for `command` plus every PATHEXT extension first
 * (`.COM`, `.EXE`, `.BAT`, `.CMD`, `.PS1` by default), so a bare `claude` finds `claude.cmd`.
 */
export function findCommandOnPath(
	command: string,
	env: NodeJS.ProcessEnv = process.env,
	pathEnv?: string,
): string | undefined {
	if (command.trim() === "") return undefined;
	if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
		return isProgramFile(command) ? command : undefined;
	}
	const path = pathEnv ?? env.PATH ?? env.Path ?? "";
	const directories = path
		.split(delimiter)
		.map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
		.filter((entry) => entry !== "");
	if (directories.length === 0) return undefined;
	if (process.platform === "win32") {
		const extensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD;.PS1")
			.split(";")
			.map((extension) => extension.trim())
			.filter((extension) => extension !== "");
		const lower = command.toLowerCase();
		const named = extensions.some((extension) => lower.endsWith(extension.toLowerCase()));
		const names = named ? [command] : [...extensions.map((extension) => `${command}${extension.toLowerCase()}`), command];
		for (const directory of directories) {
			for (const name of names) {
				const candidate = join(directory, name);
				if (isProgramFile(candidate)) return candidate;
			}
		}
		return undefined;
	}
	for (const directory of directories) {
		const candidate = join(directory, command);
		if (isProgramFile(candidate)) return candidate;
	}
	return undefined;
}

/** Every preset Anvil knows, with whether this machine and this workspace can use it right now. */
export function detectInstalledAgents(options: DetectInstalledAgentsOptions = {}): InstalledAgent[] {
	const env = options.env ?? process.env;
	const configured = options.configured ?? {};
	return OUTSIDE_AGENT_PRESETS.map((preset) => {
		const cli = presetCli(preset);
		const installed: InstalledAgent = {
			name: preset.name,
			title: preset.title,
			...(preset.agent.description === undefined ? {} : { description: preset.agent.description }),
			configured: Object.hasOwn(configured, preset.name),
			installed: findCommandOnPath(preset.agent.command, env, options.pathEnv) !== undefined,
			cliInstalled: findCommandOnPath(cli, env, options.pathEnv) !== undefined,
			cli,
			install: preset.install,
			...(preset.installCommand === undefined
				? {}
				: { installCommand: { command: preset.installCommand.command, args: [...preset.installCommand.args] } }),
			signIn: preset.signIn,
		};
		return installed;
	});
}
