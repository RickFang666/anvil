/**
 * Project and user configuration. A run reads `.anvil/config.json` from the user's home directory
 * and from the workspace, so the settings that do not change between runs do not have to be typed
 * as flags. Precedence: a command-line flag beats the project file, which beats the user file.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseOutsideAgents, type OutsideAgentConfig } from "@anvil-agent/acp-client";
import { parseHookConfigs, type HookConfig } from "@anvil-agent/hooks";
import {
	isUpstreamProtocol,
	parsePriceCatalog,
	parseProviderOptions,
	providerPreset,
	UPSTREAM_PROTOCOLS,
	type CanonicalProviderOptions,
	type PriceCatalog,
	type UpstreamProtocolId,
} from "@anvil-agent/llm";
import { parseLspServers, type LspServerConfig } from "@anvil-agent/lsp";
import { isPermissionMode, parsePolicyRules, type PermissionMode, type PolicyRule } from "@anvil-agent/policy";
import type { SandboxMode } from "@anvil-agent/sandbox";
import { parseWebConfig, type WebConfig } from "@anvil-agent/web";

export interface AnvilConfig {
	model?: string;
	provider?: string;
	gatewayUrl?: string;
	protocol?: UpstreamProtocolId;
	permission?: PermissionMode;
	permissionCeiling?: PermissionMode;
	/** OS sandbox for the shell commands a run executes. Default: `off`. */
	sandbox?: SandboxMode;
	contextWindow?: number;
	keepRecent?: number;
	compaction?: boolean;
	promptCache?: boolean;
	cacheTtl?: "short" | "long";
	memory?: boolean;
	skills?: boolean;
	extensions?: boolean;
	/** Which search backend a run may ask, and how far a fetch may reach. */
	web?: WebConfig;
	codemode?: boolean;
	todos?: boolean;
	/** Whether a run may stop and ask the person a question. Default: on when someone can answer. */
	ask?: boolean;
	deferTools?: boolean;
	delegate?: boolean;
	mcp?: boolean;
	events?: boolean;
	budgetTokens?: number;
	budgetCost?: number;
	costInput?: number;
	costOutput?: number;
	/** USD per million tokens, per model id. A run prices the model it uses from here. */
	prices?: PriceCatalog;
	/** Settings of the upstream's own protocol; a protocol that lacks them ignores them. */
	providerOptions?: CanonicalProviderOptions;
	maxRetries?: number;
	hooks?: HookConfig[];
	/** Rules that refuse, ask about or wave through single tool calls, on top of the mode. */
	rules?: PolicyRule[];
	/** Outside agents a delegation can hand a worktree to, by name. */
	agents?: Record<string, OutsideAgentConfig>;
	/** Language servers a run may ask for diagnostics, by name. */
	lsp?: Record<string, LspServerConfig>;
}

/** A configuration file that cannot be read, parsed, or understood. */
export class ConfigError extends Error {}

type Kind =
	| "string"
	| "boolean"
	| "positiveInteger"
	| "nonNegativeInteger"
	| "nonNegativeNumber"
	| "protocol"
	| "provider"
	| "permission"
	| "sandbox"
	| "cacheTtl"
	| "hooks"
	| "rules"
	| "prices"
	| "providerOptions"
	| "agents"
	| "lsp"
	| "web";

const KINDS: Record<keyof AnvilConfig, Kind> = {
	model: "string",
	provider: "provider",
	gatewayUrl: "string",
	protocol: "protocol",
	permission: "permission",
	permissionCeiling: "permission",
	sandbox: "sandbox",
	contextWindow: "positiveInteger",
	keepRecent: "nonNegativeInteger",
	compaction: "boolean",
	promptCache: "boolean",
	cacheTtl: "cacheTtl",
	memory: "boolean",
	skills: "boolean",
	extensions: "boolean",
	web: "web",
	codemode: "boolean",
	todos: "boolean",
	ask: "boolean",
	deferTools: "boolean",
	delegate: "boolean",
	mcp: "boolean",
	events: "boolean",
	budgetTokens: "positiveInteger",
	budgetCost: "nonNegativeNumber",
	costInput: "nonNegativeNumber",
	costOutput: "nonNegativeNumber",
	prices: "prices",
	providerOptions: "providerOptions",
	maxRetries: "nonNegativeInteger",
	hooks: "hooks",
	rules: "rules",
	agents: "agents",
	lsp: "lsp",
};

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function check(kind: Kind, value: unknown, key: string, source: string): unknown {
	const fail = (expected: string): never => {
		throw new ConfigError(`${source}: "${key}" must be ${expected}`);
	};
	switch (kind) {
		case "string":
			return typeof value === "string" && value.length > 0 ? value : fail("a non-empty string");
		case "boolean":
			return typeof value === "boolean" ? value : fail("true or false");
		case "positiveInteger":
			return typeof value === "number" && Number.isInteger(value) && value >= 1
				? value
				: fail("a whole number of at least 1");
		case "nonNegativeInteger":
			return typeof value === "number" && Number.isInteger(value) && value >= 0
				? value
				: fail("a whole number of at least 0");
		case "nonNegativeNumber":
			return typeof value === "number" && Number.isFinite(value) && value >= 0
				? value
				: fail("a number of at least 0");
		case "protocol":
			return typeof value === "string" && isUpstreamProtocol(value)
				? value
				: fail(UPSTREAM_PROTOCOLS.join(", "));
		case "provider":
			return typeof value === "string" && providerPreset(value) !== undefined
				? value
				: fail("a provider id anvil knows (see `anvil providers`)");
		case "permission":
			return typeof value === "string" && isPermissionMode(value)
				? value
				: fail("read-only, plan, approval-required, auto-edit, or full-access");
		case "sandbox":
			return value === "off" || value === "auto" || value === "required"
				? value
				: fail('"off", "auto" or "required"');
		case "cacheTtl":
			return value === "short" || value === "long" ? value : fail('"short" or "long"');
		case "hooks":
			try {
				return parseHookConfigs(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "rules":
			try {
				return parsePolicyRules(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "prices":
			try {
				return parsePriceCatalog(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "providerOptions":
			try {
				return parseProviderOptions(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "agents":
			try {
				return parseOutsideAgents(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "lsp":
			try {
				return parseLspServers(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
		case "web":
			try {
				return parseWebConfig(value);
			} catch (error) {
				throw new ConfigError(`${source}: "${key}" must be ${message(error)}`);
			}
	}
}

/** One configuration file's text into a validated config. `source` names the file in every error. */
export function parseConfig(text: string, source: string): AnvilConfig {
	let parsed: unknown;
	try {
		// Windows editors write a byte order mark that `JSON.parse` refuses.
		parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch (error) {
		throw new ConfigError(`${source} is not valid JSON: ${message(error)}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ConfigError(`${source} must hold a JSON object`);
	}
	const config: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(parsed)) {
		const kind = KINDS[key as keyof AnvilConfig];
		if (kind === undefined) {
			throw new ConfigError(`${source}: unknown setting "${key}"; known settings: ${Object.keys(KINDS).join(", ")}`);
		}
		config[key] = check(kind, value, key, source);
	}
	return config as AnvilConfig;
}

export interface LoadedConfig {
	/** The user file with the project file laid over it. */
	config: AnvilConfig;
	/** The files that were read, user file first. */
	sources: string[];
}

export interface LoadConfigOptions {
	/** Where the user file lives. Default: the home directory. */
	homeDir?: string;
}

/** The user and project configuration for a workspace. A missing file is not an error. */
export async function loadConfig(cwd: string, options: LoadConfigOptions = {}): Promise<LoadedConfig> {
	const files = [join(options.homeDir ?? homedir(), ".anvil", "config.json"), join(cwd, ".anvil", "config.json")];
	const sources: string[] = [];
	let config: AnvilConfig = {};
	for (const file of files) {
		let text: string;
		try {
			text = await readFile(file, "utf-8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw new ConfigError(`cannot read ${file}: ${message(error)}`);
		}
		config = { ...config, ...parseConfig(text, file) };
		sources.push(file);
	}
	return { config, sources };
}

export interface SetOutsideAgentResult {
	/** The project file that was written. */
	file: string;
	/** Whether an agent of this name was already configured there. */
	replaced: boolean;
}

/** Add one outside agent to a project's configuration file, keeping every other setting. */
export async function setOutsideAgent(
	cwd: string,
	name: string,
	agent: OutsideAgentConfig,
): Promise<SetOutsideAgentResult> {
	const file = join(cwd, ".anvil", "config.json");
	let settings: Record<string, unknown> = {};
	try {
		const text = await readFile(file, "utf-8");
		const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			throw new ConfigError(`${file} must hold a JSON object`);
		}
		settings = parsed as Record<string, unknown>;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw error instanceof ConfigError ? error : new ConfigError(`${file} is not valid JSON: ${message(error)}`);
		}
	}
	const agents = settings.agents === undefined ? {} : parseOutsideAgents(settings.agents);
	const replaced = Object.hasOwn(agents, name);
	const text = `${JSON.stringify({ ...settings, agents: { ...agents, [name]: agent } }, null, "\t")}\n`;
	// The file is rewritten as a whole, so it has to be a configuration a run can read back.
	parseConfig(text, file);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text, "utf-8");
	return { file, replaced };
}
