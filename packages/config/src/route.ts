/**
 * Pointing an agent that is already installed at Anvil's own gateway, and putting that agent's
 * configuration back afterwards. Only the settings that name the gateway and the model are
 * touched; everything else in the file is left exactly as it was.
 */

import { access, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError } from "./config.ts";

/** One file a route writes, and what it will hold. */
export interface RouteWrite {
	file: string;
	text: string;
}

export interface RoutePlan {
	writes: RouteWrite[];
	/** What the writes set, in the agent's own words. */
	settings: string[];
	/** What the agent reads from somewhere a route cannot write, and what the user has to know about it. */
	notes?: string[];
}

export interface RoutableAgent {
	/** The name `anvil route` takes. */
	name: string;
	title: string;
	/** The agent's own configuration files, under a home directory. */
	files(home: string): string[];
	/** What a route writes, read from what is there now. It writes nothing itself, so a configuration it cannot read is left alone. */
	plan(home: string, url: string, model: string): Promise<RoutePlan>;
}

export interface RouteOptions {
	/** The gateway's base url; a trailing slash is dropped. */
	url: string;
	/** A model the gateway answers. */
	model: string;
	/** The home directory the agent's configuration lives under. Default: the user's own. */
	home?: string;
}

export interface RouteResult {
	/** Every file that was written, and where its previous content went when it had one. */
	files: { file: string; backup?: string; created: boolean }[];
	/** What the writes set, in the agent's own words. */
	settings: string[];
	/** What the agent reads from somewhere a route cannot write, and what the user has to know about it. */
	notes: string[];
}

export interface RestoreResult {
	/** Every file that was put back, and the backup it came from. */
	restored: { file: string; backup: string }[];
	/** The files a route had created, which are gone again. */
	removed: string[];
}

/** Where a file's previous content goes before a route writes over it. */
export function routeBackupFile(file: string): string {
	return `${file}.anvil-backup`;
}

/** Where a route notes that it created a file, so a restore can take it away again. */
export function routeAbsentFile(file: string): string {
	return `${file}.anvil-absent`;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readIfThere(file: string): Promise<string | undefined> {
	try {
		return await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new ConfigError(`cannot read ${file}: ${message(error)}`);
	}
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
}

/** The tiers Claude Code picks a model for, all of them named so every request reaches the gateway. */
const CLAUDE_MODEL_KEYS = [
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"CLAUDE_CODE_SUBAGENT_MODEL",
] as const;

const claude: RoutableAgent = {
	name: "claude",
	title: "Claude Code",
	files: (home) => [join(home, ".claude", "settings.json")],
	async plan(home, url, model) {
		const file = join(home, ".claude", "settings.json");
		const previous = await readIfThere(file);
		let settings: Record<string, unknown> = {};
		if (previous !== undefined && previous.trim() !== "") {
			let parsed: unknown;
			try {
				parsed = JSON.parse(previous);
			} catch (error) {
				throw new ConfigError(`cannot route Claude Code: its settings are not JSON (${message(error)})`);
			}
			if (!isRecord(parsed)) throw new ConfigError("cannot route Claude Code: its settings are not a JSON object");
			settings = parsed;
		}
		const env = isRecord(settings.env) ? { ...settings.env } : {};
		env.ANTHROPIC_BASE_URL = url;
		// The gateway asks for no key of its own, but Claude Code only talks to a base url when it may send one.
		env.ANTHROPIC_AUTH_TOKEN = "anvil";
		for (const key of CLAUDE_MODEL_KEYS) env[key] = model;
		return {
			writes: [{ file, text: `${JSON.stringify({ ...settings, env }, null, 2)}\n` }],
			settings: [
				`env.ANTHROPIC_BASE_URL = ${url}`,
				"env.ANTHROPIC_AUTH_TOKEN = anvil",
				`env.ANTHROPIC_MODEL = ${model} (and the Opus, Sonnet, Haiku and subagent tiers)`,
			],
		};
	},
};

const CODEX_PROVIDER = "anvil";

function isHeader(line: string): boolean {
	return /^\s*\[/.test(line);
}

function isAnvilProviderHeader(line: string): boolean {
	return /^\s*\[model_providers\.anvil(\.|\])/.test(line);
}

const codex: RoutableAgent = {
	name: "codex",
	title: "Codex CLI",
	files: (home) => [join(home, ".codex", "config.toml")],
	async plan(home, url, model) {
		const file = join(home, ".codex", "config.toml");
		const previous = await readIfThere(file);
		const lines = (previous ?? "").split(/\r?\n/);
		const firstHeader = lines.findIndex(isHeader);
		// A bare key belongs to the table above it, so the two keys that pick the provider stay above every header.
		const top = (firstHeader === -1 ? lines : lines.slice(0, firstHeader)).filter(
			(line) => !/^\s*(model|model_provider)\s*=/.test(line),
		);
		const head = [`model = ${JSON.stringify(model)}`, `model_provider = "${CODEX_PROVIDER}"`, ...top];

		const tables: string[] = [];
		let replacing = false;
		for (const line of firstHeader === -1 ? [] : lines.slice(firstHeader)) {
			if (isHeader(line)) replacing = isAnvilProviderHeader(line);
			if (!replacing) tables.push(line);
		}

		const body = [...head, ...tables].join("\n").replace(/\s+$/, "");
		const block = [
			`[model_providers.${CODEX_PROVIDER}]`,
			'name = "Anvil"',
			`base_url = ${JSON.stringify(`${url}/v1`)}`,
			'wire_api = "responses"',
		].join("\n");
		return {
			writes: [{ file, text: `${body === "" ? "" : `${body}\n\n`}${block}\n` }],
			settings: [
				`model = ${model}`,
				`model_provider = ${CODEX_PROVIDER}`,
				`[model_providers.${CODEX_PROVIDER}] base_url = ${url}/v1, wire_api = responses`,
			],
		};
	},
};

/** The variables Gemini CLI reads its endpoint and its key from; its settings file names neither. */
const GEMINI_ENV_KEYS = ["GOOGLE_GEMINI_BASE_URL", "GEMINI_API_KEY"] as const;

/** The lines of a .env file that assign none of the keys, so what was put there for other tools stays. */
function withoutEnvKeys(text: string, keys: readonly string[]): string[] {
	const assigned = new RegExp(`^\\s*(?:export\\s+)?(?:${keys.join("|")})\\s*=`);
	return text.split(/\r?\n/).filter((line) => !assigned.test(line));
}

const gemini: RoutableAgent = {
	name: "gemini",
	title: "Gemini CLI",
	files: (home) => [join(home, ".gemini", "settings.json"), join(home, ".gemini", ".env")],
	async plan(home, url, model) {
		const dir = join(home, ".gemini");
		const settingsFile = join(dir, "settings.json");
		const previous = await readIfThere(settingsFile);
		let settings: Record<string, unknown> = {};
		if (previous !== undefined && previous.trim() !== "") {
			let parsed: unknown;
			try {
				parsed = JSON.parse(previous);
			} catch (error) {
				throw new ConfigError(`cannot route Gemini CLI: its settings are not JSON (${message(error)})`);
			}
			if (!isRecord(parsed)) throw new ConfigError("cannot route Gemini CLI: its settings are not a JSON object");
			settings = parsed;
		}
		// Without an auth type Gemini CLI signs in with Google, or refuses with "Invalid auth method selected".
		const security = isRecord(settings.security) ? { ...settings.security } : {};
		const auth = isRecord(security.auth) ? { ...security.auth } : {};
		auth.selectedType = "gemini-api-key";
		security.auth = auth;
		const modelSettings = isRecord(settings.model) ? { ...settings.model } : {};
		modelSettings.name = model;

		const envFile = join(dir, ".env");
		const envBefore = await readIfThere(envFile);
		const kept = envBefore === undefined ? [] : withoutEnvKeys(envBefore, GEMINI_ENV_KEYS);
		while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();
		const env = [...kept, `GOOGLE_GEMINI_BASE_URL=${url}`, "GEMINI_API_KEY=anvil"].join("\n");

		return {
			writes: [
				{
					file: settingsFile,
					text: `${JSON.stringify({ ...settings, security, model: modelSettings }, null, 2)}\n`,
				},
				{ file: envFile, text: `${env}\n` },
			],
			settings: [
				"security.auth.selectedType = gemini-api-key",
				`model.name = ${model}`,
				`~/.gemini/.env: GOOGLE_GEMINI_BASE_URL = ${url}, GEMINI_API_KEY = anvil`,
			],
			notes: [
				"Gemini CLI loads the first .env it finds from the folder it runs in upwards and only then ~/.gemini/.env, so a .env in your project is read instead of the one Anvil wrote",
				"a variable already set in the shell is never overridden, and GOOGLE_API_KEY wins over GEMINI_API_KEY",
				`if Gemini CLI still reaches Google, export GOOGLE_GEMINI_BASE_URL=${url} and GEMINI_API_KEY=anvil in the shell you start it from`,
			],
		};
	},
};

/** The folder OpenCode reads its own configuration from: OPENCODE_CONFIG_DIR, else XDG_CONFIG_HOME, else ~/.config. */
function openCodeDir(home: string): string {
	const explicit = process.env.OPENCODE_CONFIG_DIR;
	if (explicit !== undefined && explicit.trim() !== "") return explicit;
	const xdg = process.env.XDG_CONFIG_HOME;
	return join(xdg !== undefined && xdg.trim() !== "" ? xdg : join(home, ".config"), "opencode");
}

const OPENCODE_PROVIDER = "anvil";

const opencode: RoutableAgent = {
	name: "opencode",
	title: "OpenCode",
	files: (home) => [join(openCodeDir(home), "opencode.json")],
	async plan(home, url, model) {
		const dir = openCodeDir(home);
		const file = join(dir, "opencode.json");
		// OpenCode reads a .jsonc beside the .json and merges the two, so a route that wrote one of them
		// could be undone by the other; Anvil leaves a file it cannot rewrite alone.
		if (await exists(join(dir, "opencode.jsonc"))) {
			throw new ConfigError(
				`cannot route OpenCode: it also reads ${join(dir, "opencode.jsonc")}, which Anvil does not rewrite; move its settings into opencode.json first`,
			);
		}
		const previous = await readIfThere(file);
		let config: Record<string, unknown> = {};
		if (previous !== undefined && previous.trim() !== "") {
			let parsed: unknown;
			try {
				parsed = JSON.parse(previous);
			} catch (error) {
				throw new ConfigError(`cannot route OpenCode: its configuration is not JSON (${message(error)})`);
			}
			if (!isRecord(parsed)) throw new ConfigError("cannot route OpenCode: its configuration is not a JSON object");
			config = parsed;
		}
		// OpenCode 1's spelling, which OpenCode 2 reads and migrates as well.
		const provider = isRecord(config.provider) ? { ...config.provider } : {};
		provider[OPENCODE_PROVIDER] = {
			npm: "@ai-sdk/openai-compatible",
			name: "Anvil",
			options: { baseURL: `${url}/v1`, apiKey: "anvil" },
			models: { [model]: { name: model } },
		};
		const next = { ...config, model: `${OPENCODE_PROVIDER}/${model}`, provider };
		return {
			writes: [{ file, text: `${JSON.stringify(next, null, 2)}\n` }],
			settings: [
				`model = ${OPENCODE_PROVIDER}/${model}`,
				`provider.${OPENCODE_PROVIDER}.npm = @ai-sdk/openai-compatible, options.baseURL = ${url}/v1`,
				`provider.${OPENCODE_PROVIDER}.models.${model}`,
			],
		};
	},
};

export const ROUTABLE_AGENTS: readonly RoutableAgent[] = [claude, codex, gemini, opencode];

export function routableAgent(name: string): RoutableAgent | undefined {
	return ROUTABLE_AGENTS.find((agent) => agent.name === name);
}

function requireAgent(name: string): RoutableAgent {
	const agent = routableAgent(name);
	if (agent === undefined) {
		throw new ConfigError(`cannot route "${name}"; agents: ${ROUTABLE_AGENTS.map((entry) => entry.name).join(", ")}`);
	}
	return agent;
}

/** Where an installed agent stands: the files a route would write, and whether they already point at Anvil. */
export interface AgentRouteStatus {
	name: string;
	title: string;
	/** The agent's own configuration files, absolute. */
	files: string[];
	/** Whether any of those files carries the marker a route writes for this agent. */
	routed: boolean;
}

/**
 * Whether a file carries the marker a route writes for this agent. Each agent gets its own check, so
 * an unrelated mention of "anvil" in someone's settings does not read as routed.
 */
function holdsAnvilMarker(name: string, text: string): boolean {
	switch (name) {
		case "claude": {
			try {
				const parsed: unknown = JSON.parse(text);
				const env = isRecord(parsed) && isRecord(parsed.env) ? parsed.env : undefined;
				return env?.ANTHROPIC_AUTH_TOKEN === "anvil";
			} catch {
				return /"ANTHROPIC_AUTH_TOKEN"\s*:\s*"anvil"/.test(text);
			}
		}
		case "codex":
			return text.split(/\r?\n/).some(isAnvilProviderHeader);
		case "gemini":
			// The settings file only names the auth type; the .env is where the route leaves its marker.
			return text.split(/\r?\n/).some((line) => /^\s*(?:export\s+)?GEMINI_API_KEY\s*=\s*"?anvil"?\s*$/.test(line));
		case "opencode": {
			try {
				const parsed: unknown = JSON.parse(text);
				return isRecord(parsed) && isRecord(parsed.provider) && isRecord(parsed.provider.anvil);
			} catch {
				return /"anvil"\s*:/.test(text);
			}
		}
		default:
			return false;
	}
}

/**
 * Whether an installed agent is currently routed through Anvil, read from the files a route writes.
 * A file that is missing, unreadable or unparseable counts as not routed: this never throws for it.
 * When `url` is given, the file must also name that gateway, so a route left pointing at an old
 * gateway does not count.
 */
export async function agentRouteStatus(
	name: string,
	options: { home?: string; url?: string } = {},
): Promise<AgentRouteStatus> {
	const agent = requireAgent(name);
	const home = options.home ?? homedir();
	const files = agent.files(home);
	const wanted = options.url?.replace(/\/+$/, "");
	let routed = false;
	for (const file of files) {
		let text: string;
		try {
			text = await readFile(file, "utf8");
		} catch {
			continue;
		}
		if (wanted !== undefined && wanted.length > 0 && !text.includes(wanted)) continue;
		if (holdsAnvilMarker(agent.name, text)) {
			routed = true;
			break;
		}
	}
	return { name: agent.name, title: agent.title, files, routed };
}

/** Write the agent's own configuration so its requests reach the gateway, keeping what was there. */
export async function routeAgent(name: string, options: RouteOptions): Promise<RouteResult> {
	const agent = requireAgent(name);
	const url = options.url.replace(/\/+$/, "");
	const home = options.home ?? homedir();
	const plan = await agent.plan(home, url, options.model);
	const files: RouteResult["files"] = [];
	for (const write of plan.writes) {
		await mkdir(dirname(write.file), { recursive: true });
		const backup = routeBackupFile(write.file);
		const absent = routeAbsentFile(write.file);
		// What was there before the first route is what a restore goes back to, so a second route
		// leaves the backup it finds alone instead of overwriting it with Anvil's own writing.
		if (await exists(backup)) {
			files.push({ file: write.file, backup, created: false });
		} else if (await exists(write.file)) {
			await copyFile(write.file, backup);
			await rm(absent, { force: true });
			files.push({ file: write.file, backup, created: false });
		} else {
			await writeFile(absent, "", "utf8");
			files.push({ file: write.file, created: true });
		}
		await writeFile(write.file, write.text, "utf8");
	}
	return { files, settings: plan.settings, notes: plan.notes ?? [] };
}

/** Put back what a route wrote over, and take away the files it created. */
export async function restoreAgent(name: string, options: { home?: string } = {}): Promise<RestoreResult> {
	const agent = requireAgent(name);
	const home = options.home ?? homedir();
	const restored: RestoreResult["restored"] = [];
	const removed: string[] = [];
	for (const file of agent.files(home)) {
		const backup = routeBackupFile(file);
		const absent = routeAbsentFile(file);
		if (await exists(backup)) {
			await mkdir(dirname(file), { recursive: true });
			await copyFile(backup, file);
			restored.push({ file, backup });
		} else if (await exists(absent)) {
			await rm(file, { force: true });
			await rm(absent, { force: true });
			removed.push(file);
		}
	}
	if (restored.length === 0 && removed.length === 0) {
		throw new ConfigError(`no backup at ${routeBackupFile(agent.files(home)[0])}; nothing to restore`);
	}
	return { restored, removed };
}
