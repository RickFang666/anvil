/**
 * Local provider discovery: finds the model providers a person already configured in cc-switch,
 * Claude Code, Codex, Gemini CLI, OpenCode and the environment, so a gateway can be filled from
 * what is on the machine instead of typed by hand. Secrets stay in the returned objects and in
 * `.anvil/gateway.json`; nothing here prints them.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { PROVIDER_PRESETS, type UpstreamProtocolId } from "@anvil-agent/llm";

export type DiscoveredSource = "cc-switch" | "claude-code" | "codex" | "gemini" | "opencode" | "env";

export interface DiscoveredProvider {
	/** Stable unique slug, e.g. "cc-switch-claude-ark-yxp", "claude-settings", "codex-config", "env-anthropic". */
	id: string;
	/** Human label, e.g. "火山方舟 Ark-yxp · Claude Code · cc-switch". */
	label: string;
	source: DiscoveredSource;
	protocol: UpstreamProtocolId;
	baseUrl: string;
	/** Secret; local only. API layers must redact it. */
	apiKey: string;
	/** Set when the key came from an environment variable. */
	apiKeyEnv?: string;
	models: string[];
	defaultModel?: string;
	isCurrent?: boolean;
	warnings?: string[];
	/** Extra names a client may ask for, each mapped to a model this provider serves. */
	aliases?: Record<string, string>;
}

export interface DiscoverOptions {
	/** Home directory the local configurations live under. Default: the user's own. */
	home?: string;
	/** Environment variables to read. Default: `process.env`. */
	env?: Record<string, string | undefined>;
	/** cc-switch database file. Default: `<home>/.cc-switch/cc-switch.db`. */
	ccSwitchDb?: string;
}

export interface DiscoveredAccount {
	id: string;
	provider: string;
	protocol: string;
	baseUrl: string;
	apiKey: string;
	models: string[];
	aliases?: Record<string, string>;
}

/** One account as `.anvil/gateway.json` holds it; the shape `parseGatewayFile` accepts. */
export interface ImportAccountsResult {
	file: string;
	/** Whether the gateway file did not exist before. */
	created: boolean;
	/** Account ids written, in order. */
	accountIds: string[];
}

const UNKNOWN_MODEL_WARNING = "model ids unknown; add models in the gateway console";

const ANTHROPIC_MODEL_KEYS = [
	"ANTHROPIC_MODEL",
	"ANTHROPIC_DEFAULT_OPUS_MODEL",
	"ANTHROPIC_DEFAULT_SONNET_MODEL",
	"ANTHROPIC_DEFAULT_HAIKU_MODEL",
	"ANTHROPIC_DEFAULT_FABLE_MODEL",
] as const;

/** Claude Code's tier variables as gateway aliases: asking for "opus" reaches the Opus model. */
const ANTHROPIC_TIER_ALIASES: readonly (readonly [alias: string, envKey: string])[] = [
	["opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"],
	["sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"],
	["haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"],
	["fable", "ANTHROPIC_DEFAULT_FABLE_MODEL"],
];

/** Values a template or an official entry leaves in place of a real model id. */
const PLACEHOLDER_MODELS = new Set(["default", "none", "null", "undefined", "n/a", "placeholder", "your-model"]);

/** What `.anvil/.gitignore` must list so the gateway's local files never reach a commit. */
const GATEWAY_IGNORE_LINES = [
	"gateway.json",
	"gateway-usage.jsonl",
	"gateway-tokens.json",
	"devices.json",
	"checkpoints/",
	"worktrees/",
];

/** The full starter ignore list, written when `.anvil/.gitignore` does not exist yet. */
const STARTER_IGNORE_LINES = ["sessions/", "jobs/", "schedule-state.json", ...GATEWAY_IGNORE_LINES];

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withoutBom(raw: string): string {
	return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function text(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

function modelId(value: unknown): string | undefined {
	const id = text(value);
	if (id === undefined || PLACEHOLDER_MODELS.has(id.toLowerCase())) return undefined;
	return id;
}

function trimBaseUrl(value: unknown): string | undefined {
	const raw = text(value);
	if (raw === undefined) return undefined;
	const trimmed = raw.replace(/\/+$/, "");
	return trimmed === "" ? undefined : trimmed;
}

function uniqueModels(values: readonly (string | undefined)[]): string[] {
	const seen = new Set<string>();
	const models: string[] = [];
	for (const value of values) {
		if (value === undefined || seen.has(value)) continue;
		seen.add(value);
		models.push(value);
	}
	return models;
}

/** Lowercase ASCII slug: "火山方舟 Ark-yxp" becomes "ark-yxp". */
function slugify(value: string): string {
	return value
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
}

function truthy(value: unknown): boolean {
	return value === true || value === 1 || value === "1" || value === "true";
}

function parseSettingsConfig(value: unknown): Record<string, unknown> | undefined {
	if (isRecord(value)) return value;
	if (typeof value !== "string" || value.trim() === "") return undefined;
	try {
		const parsed: unknown = JSON.parse(value);
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

// ---------------------------------------------------------------------------
// Minimal TOML: the subset a Codex config uses (tables, dotted/quoted keys,
// strings, numbers, booleans, arrays, inline tables).
// ---------------------------------------------------------------------------

type TomlTable = Record<string, unknown>;

/**
 * Parse the subset of TOML a Codex `config.toml` uses. It is deliberately forgiving: a line it
 * cannot understand is skipped instead of throwing, so one unusual key never hides a provider.
 */
export function parseMinimalToml(source: string): TomlTable {
	const root: TomlTable = {};
	let current: TomlTable = root;
	const n = source.length;
	let i = 0;

	const skipInline = (): void => {
		while (i < n && (source[i] === " " || source[i] === "\t")) i++;
	};

	const skipTrivia = (): void => {
		for (;;) {
			while (i < n && (source[i] === " " || source[i] === "\t" || source[i] === "\r" || source[i] === "\n")) i++;
			if (source[i] === "#") {
				while (i < n && source[i] !== "\n") i++;
				continue;
			}
			break;
		}
	};

	const endStatement = (): void => {
		while (i < n && source[i] !== "\n") {
			if (source[i] === "#") {
				while (i < n && source[i] !== "\n") i++;
				break;
			}
			i++;
		}
		if (source[i] === "\n") i++;
	};

	const parseEscape = (): string => {
		const ch = source[i];
		if (ch === undefined) return "";
		i++;
		switch (ch) {
			case "n":
				return "\n";
			case "t":
				return "\t";
			case "r":
				return "\r";
			case "b":
				return "\b";
			case "f":
				return "\f";
			case '"':
				return '"';
			case "\\":
				return "\\";
			case "u": {
				const hex = source.slice(i, i + 4);
				if (/^[0-9a-fA-F]{4}$/.test(hex)) {
					i += 4;
					return String.fromCharCode(parseInt(hex, 16));
				}
				return "u";
			}
			case "U": {
				const hex = source.slice(i, i + 8);
				if (/^[0-9a-fA-F]{8}$/.test(hex)) {
					i += 8;
					return String.fromCodePoint(parseInt(hex, 16));
				}
				return "U";
			}
			default:
				return ch;
		}
	};

	const parseBasicString = (): string => {
		let out = "";
		i++;
		while (i < n) {
			const ch = source[i] as string;
			if (ch === '"') {
				i++;
				return out;
			}
			if (ch === "\n" || ch === "\r") return out;
			if (ch === "\\") {
				i++;
				out += parseEscape();
				continue;
			}
			out += ch;
			i++;
		}
		return out;
	};

	const parseMultilineBasicString = (): string => {
		i += 3;
		if (source[i] === "\r") i++;
		if (source[i] === "\n") i++;
		let out = "";
		while (i < n) {
			if (source.startsWith('"""', i)) {
				i += 3;
				return out;
			}
			const ch = source[i] as string;
			if (ch === "\\") {
				i++;
				if (source[i] === "\n") {
					i++;
					continue;
				}
				if (source[i] === "\r" && source[i + 1] === "\n") {
					i += 2;
					continue;
				}
				out += parseEscape();
				continue;
			}
			out += ch;
			i++;
		}
		return out;
	};

	const parseLiteralString = (): string => {
		let out = "";
		i++;
		while (i < n) {
			const ch = source[i] as string;
			if (ch === "'") {
				i++;
				return out;
			}
			if (ch === "\n" || ch === "\r") return out;
			out += ch;
			i++;
		}
		return out;
	};

	const parseMultilineLiteralString = (): string => {
		i += 3;
		if (source[i] === "\r") i++;
		if (source[i] === "\n") i++;
		let out = "";
		while (i < n) {
			if (source.startsWith("'''", i)) {
				i += 3;
				return out;
			}
			out += source[i] as string;
			i++;
		}
		return out;
	};

	const parseKeySegment = (): string | undefined => {
		skipInline();
		const ch = source[i];
		if (ch === '"') {
			if (source.startsWith('"""', i)) return parseMultilineBasicString();
			return parseBasicString();
		}
		if (ch === "'") {
			if (source.startsWith("'''", i)) return parseMultilineLiteralString();
			return parseLiteralString();
		}
		const start = i;
		while (i < n && /[A-Za-z0-9_-]/.test(source[i] as string)) i++;
		return i > start ? source.slice(start, i) : undefined;
	};

	const parseKeyPath = (): string[] => {
		const parts: string[] = [];
		for (;;) {
			const segment = parseKeySegment();
			if (segment === undefined) break;
			parts.push(segment);
			skipInline();
			if (source[i] === ".") {
				i++;
				continue;
			}
			break;
		}
		return parts;
	};

	const assign = (table: TomlTable, path: readonly string[], value: unknown): void => {
		let target = table;
		for (let index = 0; index < path.length - 1; index++) {
			const key = path[index] as string;
			const next = target[key];
			if (isRecord(next)) {
				target = next;
			} else {
				const created: TomlTable = {};
				target[key] = created;
				target = created;
			}
		}
		const last = path[path.length - 1];
		if (last !== undefined) target[last] = value;
	};

	const parseArray = (): unknown[] => {
		const items: unknown[] = [];
		i++;
		for (;;) {
			skipTrivia();
			if (i >= n) return items;
			if (source[i] === "]") {
				i++;
				return items;
			}
			const before = i;
			items.push(parseValue());
			if (i === before) {
				i++;
				continue;
			}
			skipTrivia();
			if (source[i] === ",") {
				i++;
				continue;
			}
			if (source[i] === "]") {
				i++;
				return items;
			}
			return items;
		}
	};

	const parseInlineTable = (): TomlTable => {
		const table: TomlTable = {};
		i++;
		for (;;) {
			skipInline();
			if (i >= n) return table;
			if (source[i] === "}") {
				i++;
				return table;
			}
			const path = parseKeyPath();
			skipInline();
			if (path.length === 0 || source[i] !== "=") {
				if (i < n && source[i] !== "}") i++;
				continue;
			}
			i++;
			assign(table, path, parseValue());
			skipInline();
			if (source[i] === ",") i++;
		}
	};

	const parseValue = (): unknown => {
		skipInline();
		const ch = source[i];
		if (ch === '"') return source.startsWith('"""', i) ? parseMultilineBasicString() : parseBasicString();
		if (ch === "'") return source.startsWith("'''", i) ? parseMultilineLiteralString() : parseLiteralString();
		if (ch === "[") return parseArray();
		if (ch === "{") return parseInlineTable();
		const start = i;
		while (i < n && !",]}#\r\n".includes(source[i] as string)) i++;
		const token = source.slice(start, i).trim();
		if (token === "true") return true;
		if (token === "false") return false;
		if (/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(token)) return Number(token);
		if (/^0x[0-9a-fA-F]+$/.test(token)) return parseInt(token, 16);
		return token;
	};

	const tableAt = (path: readonly string[], arrayTable: boolean): TomlTable => {
		let target: TomlTable = root;
		for (let index = 0; index < path.length; index++) {
			const key = path[index] as string;
			const last = index === path.length - 1;
			const existing = target[key];
			if (last && arrayTable) {
				const list = Array.isArray(existing) ? existing : [];
				const created: TomlTable = {};
				list.push(created);
				target[key] = list;
				return created;
			}
			if (last) {
				if (isRecord(existing)) return existing;
				const created: TomlTable = {};
				target[key] = created;
				return created;
			}
			if (isRecord(existing)) {
				target = existing;
				continue;
			}
			if (Array.isArray(existing) && existing.length > 0 && isRecord(existing[existing.length - 1])) {
				target = existing[existing.length - 1] as TomlTable;
				continue;
			}
			const created: TomlTable = {};
			target[key] = created;
			target = created;
		}
		return target;
	};

	while (i < n) {
		skipTrivia();
		if (i >= n) break;
		const before = i;
		if (source[i] === "[") {
			const arrayTable = source[i + 1] === "[";
			i += arrayTable ? 2 : 1;
			const path = parseKeyPath();
			skipInline();
			if (source[i] === "]") i++;
			if (arrayTable && source[i] === "]") i++;
			if (path.length > 0) current = tableAt(path, arrayTable);
			endStatement();
			continue;
		}
		const path = parseKeyPath();
		skipInline();
		if (path.length === 0 || source[i] !== "=") {
			if (i === before) i++;
			endStatement();
			continue;
		}
		i++;
		const value = parseValue();
		assign(current, path, value);
		endStatement();
	}
	return root;
}

// ---------------------------------------------------------------------------
// Mapping each tool's settings into a provider.
// ---------------------------------------------------------------------------

interface ClaudeMapped {
	protocol: "anthropic-messages";
	baseUrl: string;
	apiKey: string;
	models: string[];
	defaultModel?: string;
	aliases?: Record<string, string>;
}

function claudeFromEnv(env: Record<string, unknown>): ClaudeMapped | undefined {
	const baseUrl = trimBaseUrl(env.ANTHROPIC_BASE_URL);
	const authToken = text(env.ANTHROPIC_AUTH_TOKEN);
	const apiKey = authToken ?? text(env.ANTHROPIC_API_KEY);
	if (baseUrl === undefined || apiKey === undefined) return undefined;
	const explicit = modelId(env.ANTHROPIC_MODEL);
	const models = uniqueModels(ANTHROPIC_MODEL_KEYS.map((key) => modelId(env[key])));
	const defaultModel = explicit ?? models[0];
	const aliases: Record<string, string> = {};
	for (const [alias, key] of ANTHROPIC_TIER_ALIASES) {
		const target = modelId(env[key]);
		if (target !== undefined && models.includes(target) && !models.includes(alias)) aliases[alias] = target;
	}
	return {
		protocol: "anthropic-messages",
		baseUrl,
		apiKey,
		models,
		...(defaultModel === undefined ? {} : { defaultModel }),
		...(Object.keys(aliases).length === 0 ? {} : { aliases }),
	};
}

interface CodexMapped {
	protocol: UpstreamProtocolId;
	baseUrl: string;
	apiKey: string;
	apiKeyEnv?: string;
	models: string[];
	defaultModel?: string;
	providerId?: string;
}

function codexProtocol(wireApi: unknown): UpstreamProtocolId {
	const value = typeof wireApi === "string" ? wireApi.trim().toLowerCase() : "";
	if (value === "chat" || value === "chat_completions" || value === "chat-completions") return "openai-chat-completions";
	return "openai-responses";
}

function codexFromParsed(
	parsed: TomlTable,
	options: { authKey?: string; env: Record<string, string | undefined>; catalog?: readonly unknown[] },
): CodexMapped | undefined {
	const model = modelId(parsed.model);
	const providerName = text(parsed.model_provider);
	const providers = isRecord(parsed.model_providers) ? parsed.model_providers : {};
	let entry: Record<string, unknown> | undefined;
	if (providerName !== undefined && isRecord(providers[providerName])) entry = providers[providerName] as Record<string, unknown>;
	if (entry === undefined) {
		const candidates = Object.values(providers).filter((value): value is Record<string, unknown> => isRecord(value));
		if (candidates.length === 1) entry = candidates[0];
	}
	if (entry === undefined) return undefined;
	const baseUrl = trimBaseUrl(entry.base_url);
	if (baseUrl === undefined) return undefined;
	let apiKey = text(entry.experimental_bearer_token);
	let apiKeyEnv: string | undefined;
	if (apiKey === undefined) {
		const envKey = text(entry.env_key);
		if (envKey !== undefined) {
			const fromEnv = text(options.env[envKey]);
			if (fromEnv !== undefined) {
				apiKey = fromEnv;
				apiKeyEnv = envKey;
			}
		}
	}
	if (apiKey === undefined) apiKey = text(options.authKey);
	if (apiKey === undefined) return undefined;
	const catalogModels: (string | undefined)[] = [];
	for (const item of options.catalog ?? []) {
		if (isRecord(item)) catalogModels.push(modelId(item.model) ?? modelId(item.slug) ?? modelId(item.id));
	}
	const models = uniqueModels([model, ...catalogModels]);
	return {
		protocol: codexProtocol(entry.wire_api),
		baseUrl,
		apiKey,
		...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
		models,
		...(model === undefined ? {} : { defaultModel: model }),
		...(providerName === undefined ? {} : { providerId: providerName }),
	};
}

function parseDotEnv(raw: string): Record<string, string> {
	const values: Record<string, string> = {};
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
		if (match === null) continue;
		const key = match[1] as string;
		let value = (match[2] as string).trim();
		if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
			value = value.slice(1, -1);
		} else {
			const comment = value.indexOf(" #");
			if (comment >= 0) value = value.slice(0, comment).trim();
		}
		values[key] = value;
	}
	return values;
}

// ---------------------------------------------------------------------------
// cc-switch.
// ---------------------------------------------------------------------------

interface CcSwitchRow {
	id?: unknown;
	app_type?: unknown;
	name?: unknown;
	settings_config?: unknown;
	is_current?: unknown;
}

async function readCcSwitchRows(dbPath: string): Promise<CcSwitchRow[]> {
	if (!existsSync(dbPath)) return [];
	try {
		// node:sqlite is experimental and only present on newer Node releases; a machine without it
		// simply has no cc-switch providers.
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(dbPath, { readOnly: true });
		try {
			return db.prepare("SELECT * FROM providers").all() as unknown as CcSwitchRow[];
		} finally {
			db.close();
		}
	} catch {
		return [];
	}
}

/** cc-switch v3 kept its providers in `~/.cc-switch/config.json`; v4 moved them into SQLite. */
async function readLegacyCcSwitchRows(home: string): Promise<CcSwitchRow[]> {
	const file = join(home, ".cc-switch", "config.json");
	if (!existsSync(file)) return [];
	try {
		const parsed: unknown = JSON.parse(withoutBom(await readFile(file, "utf8")));
		if (!isRecord(parsed)) return [];
		const sections = isRecord(parsed.providers) ? parsed.providers : parsed;
		const rows: CcSwitchRow[] = [];
		for (const appType of ["claude", "codex"] as const) {
			const section = isRecord(sections[appType]) ? sections[appType] : undefined;
			if (section === undefined) continue;
			const current = text(section.current);
			const map = isRecord(section.providers) ? section.providers : section;
			for (const [key, raw] of Object.entries(map)) {
				if (!isRecord(raw)) continue;
				const id = text(raw.id) ?? key;
				rows.push({
					id,
					app_type: appType,
					name: raw.name ?? id,
					settings_config: raw.settingsConfig ?? raw.settings_config ?? raw,
					is_current: truthy(raw.isCurrent) || (current !== undefined && current === id),
				});
			}
		}
		return rows;
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------------------
// Discovery.
// ---------------------------------------------------------------------------

type ProviderDraft = Omit<DiscoveredProvider, "warnings"> & { warnings?: string[] };

function mergeLabelHint(provider: DiscoveredProvider, hint: string): void {
	if (provider.label.toLowerCase().includes(hint.toLowerCase())) return;
	provider.label = `${provider.label} · also ${hint}`;
}

function sourceTitle(source: DiscoveredSource): string {
	switch (source) {
		case "cc-switch":
			return "cc-switch";
		case "claude-code":
			return "Claude Code";
		case "codex":
			return "Codex";
		case "gemini":
			return "Gemini CLI";
		case "opencode":
			return "OpenCode";
		case "env":
			return "environment";
	}
}

/**
 * The human names of the sources that produced these providers, in discovery order, e.g.
 * "cc-switch / Claude Code / Codex".
 */
export function discoveredSources(providers: readonly DiscoveredProvider[]): string {
	const titles: string[] = [];
	for (const provider of providers) {
		const title = sourceTitle(provider.source);
		if (!titles.includes(title)) titles.push(title);
	}
	return titles.join(" / ");
}

async function readCodexCatalog(
	dir: string,
	home: string,
	parsed: TomlTable,
): Promise<readonly unknown[] | undefined> {
	const ref = text(parsed.model_catalog_json);
	if (ref === undefined) return undefined;
	let file = ref.startsWith("~/") || ref.startsWith("~\\") ? join(home, ref.slice(2)) : ref;
	if (!isAbsolute(file)) file = join(dir, file);
	if (!existsSync(file)) return undefined;
	try {
		const catalog: unknown = JSON.parse(withoutBom(await readFile(file, "utf8")));
		if (Array.isArray(catalog)) return catalog;
		if (isRecord(catalog) && Array.isArray(catalog.models)) return catalog.models;
	} catch {
		// A catalog file that cannot be read only leaves the provider with its single model.
	}
	return undefined;
}

async function discoverGemini(home: string, env: Record<string, string | undefined>): Promise<ProviderDraft | undefined> {
	const dir = join(home, ".gemini");
	let dotenv: Record<string, string> = {};
	try {
		dotenv = parseDotEnv(await readFile(join(dir, ".env"), "utf8"));
	} catch {
		dotenv = {};
	}
	const apiKey = text(dotenv.GEMINI_API_KEY) ?? text(dotenv.GOOGLE_API_KEY);
	// "anvil" is the marker `anvil route gemini` writes; that route points at Anvil's own gateway.
	if (apiKey === undefined || apiKey === "anvil") return undefined;
	let settings: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(withoutBom(await readFile(join(dir, "settings.json"), "utf8")));
		if (isRecord(parsed)) settings = parsed;
	} catch {
		settings = {};
	}
	const baseUrl =
		trimBaseUrl(dotenv.GOOGLE_GEMINI_BASE_URL) ??
		trimBaseUrl(env.GOOGLE_GEMINI_BASE_URL) ??
		trimBaseUrl(PROVIDER_PRESETS.gemini.baseUrl);
	if (baseUrl === undefined) return undefined;
	const modelField = settings.model;
	const configured = modelId(typeof modelField === "string" ? modelField : isRecord(modelField) ? modelField.name : undefined);
	const fromEnv = modelId(dotenv.GEMINI_MODEL ?? env.GEMINI_MODEL);
	const models = uniqueModels([configured, fromEnv]);
	const defaultModel = configured ?? fromEnv ?? models[0];
	return {
		id: "gemini-settings",
		label: "Gemini CLI settings",
		source: "gemini",
		protocol: "gemini-generate-content",
		baseUrl,
		apiKey,
		models,
		...(defaultModel === undefined ? {} : { defaultModel }),
	};
}

async function discoverOpenCode(home: string, env: Record<string, string | undefined>): Promise<ProviderDraft[]> {
	const explicit = text(env.OPENCODE_CONFIG_DIR);
	const xdg = text(env.XDG_CONFIG_HOME);
	const dir = explicit ?? join(xdg ?? join(home, ".config"), "opencode");
	let config: Record<string, unknown>;
	try {
		const parsed: unknown = JSON.parse(withoutBom(await readFile(join(dir, "opencode.json"), "utf8")));
		if (!isRecord(parsed)) return [];
		config = parsed;
	} catch {
		return [];
	}
	const configured = isRecord(config.provider) ? config.provider : {};
	const dataHome = text(env.XDG_DATA_HOME) ?? join(home, ".local", "share");
	let auth: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(withoutBom(await readFile(join(dataHome, "opencode", "auth.json"), "utf8")));
		if (isRecord(parsed)) auth = parsed;
	} catch {
		auth = {};
	}
	const providers: ProviderDraft[] = [];
	for (const [key, raw] of Object.entries(configured)) {
		// "anvil" is the provider `anvil route opencode` writes; it points at Anvil's own gateway.
		if (key === "anvil" || !isRecord(raw)) continue;
		const options = isRecord(raw.options) ? raw.options : {};
		const baseUrl = trimBaseUrl(options.baseURL ?? options.baseUrl);
		const authEntry = isRecord(auth[key]) ? auth[key] : undefined;
		const apiKey = text(options.apiKey) ?? text(authEntry?.key);
		if (baseUrl === undefined || apiKey === undefined || apiKey === "anvil") continue;
		const npm = text(raw.npm) ?? "";
		const protocol: UpstreamProtocolId = npm.includes("anthropic")
			? "anthropic-messages"
			: npm.includes("google") || npm.includes("gemini")
				? "gemini-generate-content"
				: npm === "@ai-sdk/openai"
					? "openai-responses"
					: "openai-chat-completions";
		const models = isRecord(raw.models) ? uniqueModels(Object.keys(raw.models).map((model) => modelId(model))) : [];
		const slug = slugify(key) || "provider";
		providers.push({
			id: `opencode-${slug}`,
			label: `${text(raw.name) ?? key} · OpenCode`,
			source: "opencode",
			protocol,
			baseUrl,
			apiKey,
			models,
		});
	}
	return providers;
}

function envProviders(env: Record<string, string | undefined>): ProviderDraft[] {
	const providers: ProviderDraft[] = [];
	const anthropicBase = trimBaseUrl(env.ANTHROPIC_BASE_URL);
	const anthropicToken = text(env.ANTHROPIC_AUTH_TOKEN);
	const anthropicKey = text(env.ANTHROPIC_API_KEY);
	if (anthropicBase !== undefined && (anthropicToken !== undefined || anthropicKey !== undefined)) {
		const mapped = claudeFromEnv(env);
		if (mapped !== undefined) {
			providers.push({
				id: "env-anthropic",
				label: "environment",
				source: "env",
				protocol: mapped.protocol,
				baseUrl: mapped.baseUrl,
				apiKey: mapped.apiKey,
				apiKeyEnv: anthropicToken !== undefined ? "ANTHROPIC_AUTH_TOKEN" : "ANTHROPIC_API_KEY",
				models: mapped.models,
				...(mapped.defaultModel === undefined ? {} : { defaultModel: mapped.defaultModel }),
				...(mapped.aliases === undefined ? {} : { aliases: mapped.aliases }),
			});
		}
	} else if (anthropicKey !== undefined) {
		const models = uniqueModels(ANTHROPIC_MODEL_KEYS.map((key) => modelId(env[key])));
		const explicit = modelId(env.ANTHROPIC_MODEL);
		const defaultModel = explicit ?? models[0];
		const aliases: Record<string, string> = {};
		for (const [alias, key] of ANTHROPIC_TIER_ALIASES) {
			const target = modelId(env[key]);
			if (target !== undefined && models.includes(target) && !models.includes(alias)) aliases[alias] = target;
		}
		providers.push({
			id: "env-anthropic-api-key",
			label: "Anthropic · environment",
			source: "env",
			protocol: "anthropic-messages",
			baseUrl: trimBaseUrl(PROVIDER_PRESETS.anthropic.baseUrl) as string,
			apiKey: anthropicKey,
			apiKeyEnv: "ANTHROPIC_API_KEY",
			models,
			...(defaultModel === undefined ? {} : { defaultModel }),
			...(Object.keys(aliases).length === 0 ? {} : { aliases }),
		});
	}
	const others: { keyEnv: string; id: string; label: string; preset: string; modelEnv: string; baseEnv?: string }[] = [
		{ keyEnv: "OPENAI_API_KEY", id: "env-openai", label: "OpenAI · environment", preset: "openai", modelEnv: "OPENAI_MODEL", baseEnv: "OPENAI_BASE_URL" },
		{ keyEnv: "GEMINI_API_KEY", id: "env-gemini", label: "Gemini · environment", preset: "gemini", modelEnv: "GEMINI_MODEL", baseEnv: "GOOGLE_GEMINI_BASE_URL" },
		{ keyEnv: "OPENROUTER_API_KEY", id: "env-openrouter", label: "OpenRouter · environment", preset: "openrouter", modelEnv: "OPENROUTER_MODEL" },
		{ keyEnv: "DEEPSEEK_API_KEY", id: "env-deepseek", label: "DeepSeek · environment", preset: "deepseek", modelEnv: "DEEPSEEK_MODEL" },
		{ keyEnv: "MOONSHOT_API_KEY", id: "env-moonshot", label: "Moonshot · environment", preset: "moonshot", modelEnv: "MOONSHOT_MODEL" },
		{ keyEnv: "ZHIPU_API_KEY", id: "env-zhipu", label: "Zhipu · environment", preset: "zhipu", modelEnv: "ZHIPU_MODEL" },
		{ keyEnv: "ARK_API_KEY", id: "env-ark", label: "Volcengine Ark · environment", preset: "volcengine-ark", modelEnv: "ARK_MODEL" },
	];
	for (const item of others) {
		const apiKey = text(env[item.keyEnv]);
		if (apiKey === undefined) continue;
		const preset = PROVIDER_PRESETS[item.preset];
		if (preset === undefined) continue;
		const baseUrl = (item.baseEnv === undefined ? undefined : trimBaseUrl(env[item.baseEnv])) ?? trimBaseUrl(preset.baseUrl);
		if (baseUrl === undefined) continue;
		const model = modelId(env[item.modelEnv]);
		providers.push({
			id: item.id,
			label: item.label,
			source: "env",
			protocol: preset.protocol,
			baseUrl,
			apiKey,
			apiKeyEnv: item.keyEnv,
			models: model === undefined ? [] : [model],
			...(model === undefined ? {} : { defaultModel: model }),
		});
	}
	return providers;
}

/**
 * Every local provider Anvil can find: cc-switch rows (all of them, current first), the live
 * Claude Code / Codex / Gemini CLI / OpenCode configurations, and API keys present in the
 * environment. A provider identical to one already found (same base URL and key) is folded into
 * it, so live settings that mirror a cc-switch row do not appear twice. Nothing throws for a
 * missing or unreadable source.
 */
export async function discoverProviders(options: DiscoverOptions = {}): Promise<DiscoveredProvider[]> {
	const home = options.home ?? homedir();
	const env = options.env ?? process.env;
	const providers: DiscoveredProvider[] = [];
	const seen = new Map<string, DiscoveredProvider>();
	const usedIds = new Set<string>();

	const add = (draft: ProviderDraft, hint?: string): void => {
		const baseUrl = draft.baseUrl.trim().replace(/\/+$/, "");
		const apiKey = draft.apiKey.trim();
		if (baseUrl === "" || apiKey === "") return;
		const dedupeKey = `${baseUrl}|${apiKey}`;
		const existing = seen.get(dedupeKey);
		if (existing !== undefined) {
			if (hint !== undefined) mergeLabelHint(existing, hint);
			return;
		}
		const baseId = slugify(draft.id) || "provider";
		let id = baseId;
		if (usedIds.has(id)) {
			let n = 2;
			while (usedIds.has(`${baseId}-${n}`)) n++;
			id = `${baseId}-${n}`;
		}
		usedIds.add(id);
		const { warnings: draftWarnings, ...rest } = draft;
		const warnings = [...(draftWarnings ?? [])];
		const models = uniqueModels(draft.models.map((model) => modelId(model)));
		if (models.length === 0 && !warnings.includes(UNKNOWN_MODEL_WARNING)) warnings.push(UNKNOWN_MODEL_WARNING);
		const provider: DiscoveredProvider = {
			...rest,
			id,
			baseUrl,
			apiKey,
			models,
			...(warnings.length === 0 ? {} : { warnings }),
		};
		providers.push(provider);
		seen.set(dedupeKey, provider);
	};

	const addCcSwitchRow = (row: CcSwitchRow): void => {
		const appType = text(row.app_type);
		if (appType !== "claude" && appType !== "codex") return;
		const config = parseSettingsConfig(row.settings_config);
		if (config === undefined) return;
		const name = text(row.name) ?? text(row.id) ?? "provider";
		const isCurrent = truthy(row.is_current);
		if (appType === "claude") {
			const mapped = claudeFromEnv(isRecord(config.env) ? config.env : {});
			if (mapped === undefined) return;
			add({
				id: `cc-switch-claude-${slugify(name) || slugify(String(row.id ?? "")) || "provider"}`,
				label: `${name} · Claude Code · cc-switch`,
				source: "cc-switch",
				protocol: mapped.protocol,
				baseUrl: mapped.baseUrl,
				apiKey: mapped.apiKey,
				models: mapped.models,
				...(mapped.defaultModel === undefined ? {} : { defaultModel: mapped.defaultModel }),
				...(mapped.aliases === undefined ? {} : { aliases: mapped.aliases }),
				...(isCurrent ? { isCurrent: true } : {}),
			});
			return;
		}
		const authKey = isRecord(config.auth) ? text(config.auth.OPENAI_API_KEY) : undefined;
		const catalog =
			isRecord(config.modelCatalog) && Array.isArray(config.modelCatalog.models)
				? config.modelCatalog.models
				: Array.isArray(config.modelCatalog)
					? config.modelCatalog
					: undefined;
		const mapped = codexFromParsed(parseMinimalToml(typeof config.config === "string" ? config.config : ""), {
			...(authKey === undefined ? {} : { authKey }),
			env,
			...(catalog === undefined ? {} : { catalog }),
		});
		if (mapped === undefined) return;
		add({
			id: `cc-switch-codex-${slugify(name) || slugify(String(row.id ?? "")) || "provider"}`,
			label: `${name} · Codex · cc-switch`,
			source: "cc-switch",
			protocol: mapped.protocol,
			baseUrl: mapped.baseUrl,
			apiKey: mapped.apiKey,
			...(mapped.apiKeyEnv === undefined ? {} : { apiKeyEnv: mapped.apiKeyEnv }),
			models: mapped.models,
			...(mapped.defaultModel === undefined ? {} : { defaultModel: mapped.defaultModel }),
			...(isCurrent ? { isCurrent: true } : {}),
		});
	};

	// (a) cc-switch: current rows first, then the rest in database order.
	const dbPath = options.ccSwitchDb ?? join(home, ".cc-switch", "cc-switch.db");
	const rows = await readCcSwitchRows(dbPath);
	const ordered = [...rows].sort((a, b) => Number(truthy(b.is_current)) - Number(truthy(a.is_current)));
	for (const row of ordered) addCcSwitchRow(row);
	if (providers.length === 0) {
		for (const row of await readLegacyCcSwitchRows(home)) addCcSwitchRow(row);
	}

	// (b) live configurations. Each folds into an identical cc-switch provider instead of repeating it.
	try {
		const file = join(home, ".claude", "settings.json");
		if (existsSync(file)) {
			const parsed: unknown = JSON.parse(withoutBom(await readFile(file, "utf8")));
			if (isRecord(parsed) && isRecord(parsed.env)) {
				const mapped = claudeFromEnv(parsed.env);
				// "anvil" is the token `anvil route claude` writes; that settings file points at Anvil's own gateway.
				if (mapped !== undefined && mapped.apiKey !== "anvil") {
					add(
						{
							id: "claude-settings",
							label: "Claude Code settings",
							source: "claude-code",
							protocol: mapped.protocol,
							baseUrl: mapped.baseUrl,
							apiKey: mapped.apiKey,
							models: mapped.models,
							...(mapped.defaultModel === undefined ? {} : { defaultModel: mapped.defaultModel }),
							...(mapped.aliases === undefined ? {} : { aliases: mapped.aliases }),
						},
						"Claude Code",
					);
				}
			}
		}
	} catch {
		// A settings file that is not JSON has no provider to offer.
	}

	try {
		const dir = join(home, ".codex");
		const file = join(dir, "config.toml");
		if (existsSync(file)) {
			const parsed = parseMinimalToml(await readFile(file, "utf8"));
			let authKey: string | undefined;
			try {
				const auth: unknown = JSON.parse(withoutBom(await readFile(join(dir, "auth.json"), "utf8")));
				if (isRecord(auth)) authKey = text(auth.OPENAI_API_KEY);
			} catch {
				authKey = undefined;
			}
			const catalog = await readCodexCatalog(dir, home, parsed);
			const mapped = codexFromParsed(parsed, {
				...(authKey === undefined ? {} : { authKey }),
				env,
				...(catalog === undefined ? {} : { catalog }),
			});
			// "anvil" is the provider `anvil route codex` writes; it points at Anvil's own gateway.
			if (mapped !== undefined && mapped.providerId !== "anvil") {
				add(
					{
						id: "codex-config",
						label: "Codex config",
						source: "codex",
						protocol: mapped.protocol,
						baseUrl: mapped.baseUrl,
						apiKey: mapped.apiKey,
						...(mapped.apiKeyEnv === undefined ? {} : { apiKeyEnv: mapped.apiKeyEnv }),
						models: mapped.models,
						...(mapped.defaultModel === undefined ? {} : { defaultModel: mapped.defaultModel }),
					},
					"Codex",
				);
			}
		}
	} catch {
		// A config file that cannot be read has no provider to offer.
	}

	try {
		const gemini = await discoverGemini(home, env);
		if (gemini !== undefined) add(gemini, "Gemini CLI");
	} catch {
		// Gemini CLI settings that cannot be read have no provider to offer.
	}

	try {
		for (const provider of await discoverOpenCode(home, env)) add(provider, "OpenCode");
	} catch {
		// OpenCode settings that cannot be read have no provider to offer.
	}

	// (c) API keys already exported in the environment.
	for (const provider of envProviders(env)) add(provider, "environment");

	return providers;
}

/**
 * The gateway accounts for discovered providers, one per provider, ready for `.anvil/gateway.json`.
 * A provider with no model id (and no default model) is skipped, because a gateway account must
 * serve at least one model — unless an earlier provider with the same id slug already listed
 * models, in which case it joins that pool and serves the same models. Ids are unique: a repeated
 * slug gets a `-2`, `-3`, ... suffix.
 */
export function accountsFromDiscovered(providers: readonly DiscoveredProvider[]): DiscoveredAccount[] {
	const accounts: DiscoveredAccount[] = [];
	const usedIds = new Set<string>();
	// The models and aliases each provider slug already serves, so a later provider with the same
	// slug and no model list of its own becomes another account in the same pool.
	const pools = new Map<string, { models: string[]; aliases?: Record<string, string> }>();
	for (const provider of providers) {
		const baseUrl = trimBaseUrl(provider.baseUrl);
		const apiKey = provider.apiKey.trim();
		if (baseUrl === undefined || apiKey === "") continue;
		const providerSlug = slugify(provider.id) || "provider";
		const defaultModel = modelId(provider.defaultModel);
		let models = uniqueModels([defaultModel, ...provider.models.map((model) => modelId(model))]);
		let sourceAliases: Record<string, string> = provider.aliases ?? {};
		if (models.length === 0) {
			const pool = pools.get(providerSlug);
			if (pool === undefined) continue;
			models = [...pool.models];
			if (Object.keys(sourceAliases).length === 0 && pool.aliases !== undefined) sourceAliases = pool.aliases;
		}
		let id = providerSlug;
		if (usedIds.has(id)) {
			let n = 2;
			while (usedIds.has(`${providerSlug}-${n}`)) n++;
			id = `${providerSlug}-${n}`;
		}
		usedIds.add(id);
		const aliases: Record<string, string> = {};
		for (const [name, target] of Object.entries(sourceAliases)) {
			const model = modelId(target);
			if (model === undefined || !models.includes(model) || models.includes(name) || name === "") continue;
			aliases[name] = model;
		}
		accounts.push({
			id,
			provider: providerSlug,
			protocol: provider.protocol,
			baseUrl,
			apiKey,
			models,
			...(Object.keys(aliases).length === 0 ? {} : { aliases }),
		});
		if (!pools.has(providerSlug)) {
			pools.set(providerSlug, { models: [...models], ...(Object.keys(aliases).length === 0 ? {} : { aliases }) });
		}
	}
	return accounts;
}

// ---------------------------------------------------------------------------
// Writing the gateway file.
// ---------------------------------------------------------------------------

/**
 * Make `.anvil/.gitignore` exist and list the gateway's local files. An existing file is only
 * appended to: every line already there stays, and missing gateway lines are added at the end.
 */
export async function ensureAnvilGitignore(cwd: string): Promise<{ file: string; added: string[] }> {
	const dir = join(cwd, ".anvil");
	const file = join(dir, ".gitignore");
	await mkdir(dir, { recursive: true });
	let existing: string | undefined;
	try {
		existing = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (existing === undefined) {
		await writeFile(file, `${STARTER_IGNORE_LINES.join("\n")}\n`, "utf8");
		return { file, added: [...STARTER_IGNORE_LINES] };
	}
	const present = new Set(existing.split(/\r?\n/).map((line) => line.trim().replace(/^\/+/, "")));
	const missing = GATEWAY_IGNORE_LINES.filter((line) => !present.has(line));
	if (missing.length === 0) return { file, added: [] };
	let next = existing;
	if (next.length > 0 && !next.endsWith("\n")) next += "\n";
	next += `${missing.join("\n")}\n`;
	await writeFile(file, next, "utf8");
	return { file, added: missing };
}

/**
 * Merge discovered accounts into `<cwd>/.anvil/gateway.json`. Everything else the file holds —
 * `route`, `cooldownSeconds`, `groups` and accounts whose id was not selected — is kept; a selected
 * account replaces the one with its id, and new accounts are appended. The file is written as
 * 2-space JSON with a trailing newline, and `.anvil/.gitignore` is made to list it.
 */
export async function importDiscoveredAccounts(
	cwd: string,
	accounts: readonly DiscoveredAccount[],
): Promise<ImportAccountsResult> {
	const dir = join(cwd, ".anvil");
	const file = join(dir, "gateway.json");
	if (accounts.length === 0) return { file, created: false, accountIds: [] };
	let raw: string | undefined;
	try {
		raw = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	let existing: Record<string, unknown> = {};
	if (raw !== undefined) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(withoutBom(raw));
		} catch (error) {
			throw new Error(`${file} is not valid JSON: ${message(error)}`);
		}
		if (!isRecord(parsed)) throw new Error(`${file} must hold a JSON object`);
		existing = parsed;
	}
	const existingAccounts = existing.accounts === undefined ? [] : existing.accounts;
	if (!Array.isArray(existingAccounts)) throw new Error(`${file}: "accounts" must be an array`);
	const selected = new Map(accounts.map((account) => [account.id, account]));
	const merged: unknown[] = [];
	const written = new Set<string>();
	for (const entry of existingAccounts) {
		const id = isRecord(entry) && typeof entry.id === "string" ? entry.id : undefined;
		if (id !== undefined && selected.has(id)) {
			if (!written.has(id)) {
				merged.push(selected.get(id));
				written.add(id);
			}
			continue;
		}
		merged.push(entry);
	}
	for (const account of accounts) {
		if (written.has(account.id)) continue;
		merged.push(account);
		written.add(account.id);
	}
	const next = { ...existing, accounts: merged };
	await mkdir(dir, { recursive: true });
	await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
	await ensureAnvilGitignore(cwd);
	return { file, created: raw === undefined, accountIds: accounts.map((account) => account.id) };
}
