/**
 * The outside agents a workspace can run: every preset Anvil knows, whether its ACP command and its
 * own CLI are on this machine's PATH, whether the workspace configured it, and how to add or install
 * it. The project's `.anvil/config.json` (with the user's file under it) is read on every call, so an
 * agent added since the server started is seen without a restart.
 *
 * `POST /api/agents/add` writes a preset into the project's configuration once its ACP command is
 * on PATH, and refuses with a 409 and the install hint when it is not; `POST /api/agents/install`
 * runs the preset's single install command and answers with the tail of what it printed. Neither
 * runs anything but the preset's own command.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
	detectInstalledAgents,
	findCommandOnPath,
	OUTSIDE_AGENT_PRESETS,
	outsideAgentPreset,
	spawnProgram,
	type InstalledAgent,
	type OutsideAgentPreset,
} from "@anvil-agent/acp-client";
import { ConfigError, loadConfig, setOutsideAgent } from "@anvil-agent/config";
import { HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

/** One outside agent as the client shows it; the same shape as `OutsideAgentChoice` in `@anvil-agent/client-api`. */
export interface OutsideAgentChoice {
	name: string;
	description?: string;
	title?: string;
	/** True when the project's `.anvil/config.json` configures this agent. */
	configured?: boolean;
	/** True when the preset's ACP command is on PATH. */
	installed?: boolean;
	/** The same value as `installed`: the ACP command is on PATH, so the agent can be added and run. */
	adapterInstalled?: boolean;
	/** True when the CLI a person installs and signs in to is on PATH. */
	cliInstalled?: boolean;
	install?: string;
	installCommand?: { command: string; args: string[] };
	signIn?: string;
	/** Where the agent's documentation lives; presets only. */
	docs?: string;
}

/** How long an install command may run before it is stopped. */
const INSTALL_TIMEOUT_MS = 180_000;
/** How much of an install command's output is kept for the client. */
const INSTALL_OUTPUT_LIMIT = 200_000;

function presetNames(): string {
	return OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ");
}

/** The preset an add or install request names, or a 400 that lists the presets there are. */
async function presetFrom(req: IncomingMessage): Promise<OutsideAgentPreset> {
	const body = await readJson(req);
	const name = body.name;
	if (typeof name !== "string" || name.length === 0) {
		throw new HttpError(400, `name is required; presets: ${presetNames()}`);
	}
	const preset = outsideAgentPreset(name);
	if (preset === undefined) {
		throw new HttpError(400, `no preset named "${name}"; presets: ${presetNames()}`);
	}
	return preset;
}

/** A detected preset as the picker shows it: what it is, where it stands, and how to get it. */
function choiceOf(agent: InstalledAgent): OutsideAgentChoice {
	const docs = outsideAgentPreset(agent.name)?.docs;
	return {
		name: agent.name,
		title: agent.title,
		...(agent.description === undefined ? {} : { description: agent.description }),
		configured: agent.configured,
		installed: agent.installed,
		adapterInstalled: agent.installed,
		cliInstalled: agent.cliInstalled,
		install: agent.install,
		...(agent.installCommand === undefined
			? {}
			: { installCommand: { command: agent.installCommand.command, args: [...agent.installCommand.args] } }),
		signIn: agent.signIn,
		...(docs === undefined ? {} : { docs }),
	};
}

/** Configured first, then presets whose ACP command is on PATH, then the rest; preset order within each group. */
function groupRank(agent: InstalledAgent): number {
	if (agent.configured) return 0;
	if (agent.installed) return 1;
	return 2;
}

/**
 * Every preset with its state on this machine, configured ones first, plus any agent the workspace
 * configured by hand that is not a preset, so a custom command stays visible and pickable.
 */
async function listAgents(ctx: ApiContext): Promise<OutsideAgentChoice[]> {
	const { config } = await loadConfig(ctx.cwd, ctx.home === undefined ? {} : { homeDir: ctx.home });
	const configured = config.agents ?? {};
	const detected = detectInstalledAgents({ configured });
	const presets = detected
		.map((agent, index) => ({ agent, index }))
		.sort((left, right) => groupRank(left.agent) - groupRank(right.agent) || left.index - right.index)
		.map(({ agent }) => choiceOf(agent));
	const known = new Set(detected.map((agent) => agent.name));
	const custom: OutsideAgentChoice[] = Object.entries(configured)
		.filter(([name]) => !known.has(name))
		.map(([name, agent]) => {
			const onPath = findCommandOnPath(agent.command) !== undefined;
			return {
				name,
				...(agent.description === undefined ? {} : { description: agent.description }),
				configured: true,
				installed: onPath,
				adapterInstalled: onPath,
				cliInstalled: onPath,
			};
		});
	return [...presets.filter((agent) => agent.configured === true), ...custom, ...presets.filter((agent) => agent.configured !== true)];
}

interface InstallResult {
	ok: boolean;
	output: string;
}

/**
 * Runs a preset's install command with its output captured. The command is a program and its
 * arguments, never a shell line; on Windows `spawnProgram` goes through cmd.exe only for the `.cmd`
 * shims npm and friends install. A command that cannot start, fails or overruns the timeout is a
 * failed install with whatever it printed.
 */
function runInstallCommand(command: string, args: readonly string[], cwd: string): Promise<InstallResult> {
	return new Promise<InstallResult>((resolve) => {
		let child;
		try {
			child = spawnProgram(command, args, {
				cwd,
				windowsHide: true,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (error) {
			resolve({ ok: false, output: error instanceof Error ? error.message : String(error) });
			return;
		}
		let output = "";
		let settled = false;
		const append = (chunk: Buffer): void => {
			output += chunk.toString("utf8");
			// Keep the tail: a failed install's reason is at the end, and the answer stays bounded.
			if (output.length > INSTALL_OUTPUT_LIMIT) output = output.slice(output.length - INSTALL_OUTPUT_LIMIT);
		};
		child.stdout.on("data", append);
		child.stderr.on("data", append);
		const finish = (result: InstallResult): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const timer = setTimeout(() => {
			child.kill();
			const note = `${command} did not finish within ${Math.round(INSTALL_TIMEOUT_MS / 1000)}s and was stopped`;
			finish({ ok: false, output: output.trim() === "" ? note : `${output.trimEnd()}\n${note}` });
		}, INSTALL_TIMEOUT_MS);
		child.once("error", (error) => {
			finish({ ok: false, output: output.trim() === "" ? error.message : `${output.trimEnd()}\n${error.message}` });
		});
		child.once("close", (code) => finish({ ok: code === 0, output }));
	});
}

export async function handleAgents(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/agents") {
		if (req.method !== "GET") return false;
		json(res, 200, { agents: await listAgents(ctx) });
		return true;
	}
	if (path === "/api/agents/add") {
		if (req.method !== "POST") return false;
		const preset = await presetFrom(req);
		// Adding an agent whose ACP command is not on PATH would only write a config that cannot start.
		if (findCommandOnPath(preset.agent.command) === undefined) {
			throw new HttpError(409, `${preset.agent.command} is not installed; install it first: ${preset.install}`);
		}
		try {
			await setOutsideAgent(ctx.cwd, preset.name, preset.agent);
		} catch (error) {
			if (error instanceof ConfigError) throw new HttpError(400, error.message);
			throw error;
		}
		json(res, 200, { ok: true, agents: await listAgents(ctx) });
		return true;
	}
	if (path === "/api/agents/install") {
		if (req.method !== "POST") return false;
		const preset = await presetFrom(req);
		const install = preset.installCommand;
		if (install === undefined) {
			throw new HttpError(
				400,
				`${preset.title} does not install with a single command; install it with: ${preset.install}`,
			);
		}
		const outcome = await runInstallCommand(install.command, install.args, ctx.cwd);
		json(res, 200, outcome);
		return true;
	}
	return false;
}
