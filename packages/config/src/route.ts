/**
 * Pointing an agent that is already installed at Anvil's own gateway, and putting that agent's
 * configuration back afterwards. Only the settings that name the gateway and the model are
 * touched; everything else in the file is left exactly as it was.
 */

import { access, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError } from "./config.ts";

export interface RoutableAgent {
	/** The name `anvil route` takes. */
	name: string;
	title: string;
	/** The agent's own configuration file, under the user's home directory. */
	file: string;
}

export const ROUTABLE_AGENTS: readonly RoutableAgent[] = [
	{ name: "claude", title: "Claude Code", file: join(".claude", "settings.json") },
	{ name: "codex", title: "Codex CLI", file: join(".codex", "config.toml") },
];

export interface RouteOptions {
	/** The gateway's base url; a trailing slash is dropped. */
	url: string;
	/** A model the gateway answers. */
	model: string;
	/** The home directory the agent's configuration lives under. Default: the user's own. */
	home?: string;
}

export interface RouteResult {
	/** The file that was written. */
	file: string;
	/** Where the file's previous content went, when there was one. */
	backup?: string;
	/** What the write set, in the agent's own words. */
	settings: string[];
}

export interface RestoreResult {
	file: string;
	backup: string;
}

/** Where a file's previous content goes before a route writes over it. */
export function routeBackupFile(file: string): string {
	return `${file}.anvil-backup`;
}

export function routableAgent(name: string): RoutableAgent | undefined {
	return ROUTABLE_AGENTS.find((agent) => agent.name === name);
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function requireAgent(name: string): RoutableAgent {
	const agent = routableAgent(name);
	if (agent === undefined) {
		throw new ConfigError(`cannot route "${name}"; agents: ${ROUTABLE_AGENTS.map((entry) => entry.name).join(", ")}`);
	}
	return agent;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The tiers Claude Code picks a model for, all of them named so every request reaches the gateway. */
const CLAUDE_MODEL_KEYS = [
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"CLAUDE_CODE_SUBAGENT_MODEL",
] as const;

function claudeSettings(previous: string | undefined, url: string, model: string): { text: string; settings: string[] } {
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
		text: `${JSON.stringify({ ...settings, env }, null, 2)}\n`,
		settings: [
			`env.ANTHROPIC_BASE_URL = ${url}`,
			"env.ANTHROPIC_AUTH_TOKEN = anvil",
			`env.ANTHROPIC_MODEL = ${model} (and the Opus, Sonnet, Haiku and subagent tiers)`,
		],
	};
}

const CODEX_PROVIDER = "anvil";

function isHeader(line: string): boolean {
	return /^\s*\[/.test(line);
}

function isAnvilProviderHeader(line: string): boolean {
	return /^\s*\[model_providers\.anvil(\.|\])/.test(line);
}

function codexConfig(previous: string | undefined, url: string, model: string): { text: string; settings: string[] } {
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
		text: `${body === "" ? "" : `${body}\n\n`}${block}\n`,
		settings: [
			`model = ${model}`,
			`model_provider = ${CODEX_PROVIDER}`,
			`[model_providers.${CODEX_PROVIDER}] base_url = ${url}/v1, wire_api = responses`,
		],
	};
}

async function readIfThere(file: string): Promise<string | undefined> {
	try {
		return await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new ConfigError(`cannot read ${file}: ${message(error)}`);
	}
}

/** Write the agent's own configuration so its requests reach the gateway, keeping what was there. */
export async function routeAgent(name: string, options: RouteOptions): Promise<RouteResult> {
	const agent = requireAgent(name);
	const url = options.url.replace(/\/+$/, "");
	const file = join(options.home ?? homedir(), agent.file);
	const previous = await readIfThere(file);
	const next = agent.name === "claude" ? claudeSettings(previous, url, options.model) : codexConfig(previous, url, options.model);
	await mkdir(dirname(file), { recursive: true });
	let backup: string | undefined;
	if (previous !== undefined) {
		backup = routeBackupFile(file);
		await copyFile(file, backup);
	}
	await writeFile(file, next.text, "utf8");
	return { file, ...(backup === undefined ? {} : { backup }), settings: next.settings };
}

/** Put back what a route wrote over. */
export async function restoreAgent(name: string, options: { home?: string } = {}): Promise<RestoreResult> {
	const agent = requireAgent(name);
	const file = join(options.home ?? homedir(), agent.file);
	const backup = routeBackupFile(file);
	try {
		await access(backup);
	} catch {
		throw new ConfigError(`no backup at ${backup}; nothing to restore`);
	}
	await copyFile(backup, file);
	return { file, backup };
}
