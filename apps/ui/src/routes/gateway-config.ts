/**
 * The control API's view of the gateway's own configuration: reading `.anvil/gateway.json` without
 * ever handing a key back to the browser, saving an edit atomically and asking a running gateway to
 * pick it up, and pointing an installed agent at the gateway or putting it back. Every route here
 * works without a gateway running except the ones that need to reach one, and says so when it does.
 */

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	agentRouteStatus,
	ConfigError,
	restoreAgent,
	routeAgent,
	routableAgent,
	ROUTABLE_AGENTS,
	type RestoreResult,
	type RouteResult,
} from "@anvil-agent/config";
import {
	isRouteStrategy,
	parseGatewayFile,
	ROUTE_STRATEGIES,
	type GatewayAccount,
	type GatewayFile,
	type GatewayGroups,
	type GatewayGroupTarget,
	type RouteStrategy,
} from "@anvil-agent/gateway";
import { PROVIDER_PRESETS } from "@anvil-agent/llm";
import { HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

const HEALTH_TIMEOUT_MS = 1_500;
const PROBE_TIMEOUT_MS = 3_000;
const RELOAD_TIMEOUT_MS = 5_000;
const DEFAULT_ROUTE: RouteStrategy = "order";
const DEFAULT_COOLDOWN_SECONDS = 30;

/** One account as the console shows it: never its key, only whether one is set and where it lives. */
export interface GatewayAccountView {
	id: string;
	provider: string;
	protocol: string;
	baseUrl: string;
	models: string[];
	aliases?: Record<string, string>;
	apiKeyEnv?: string;
	/** `apiKeyEnv` names a variable that is set and non-empty in this process's environment. */
	hasKey: boolean;
	/** The file carries an inline `apiKey`; its value is never returned. */
	hasInlineKey: boolean;
	auth?: "x-api-key" | "bearer" | "x-goog-api-key";
	headers?: Record<string, string>;
	weight?: number;
	maxConcurrent?: number;
	quota?: { window?: string; windowSeconds?: number; maxTokens?: number; maxRequests?: number };
	tokenCommand?: { command: string; args: string[] };
	login?: { deviceUrl: string; tokenUrl: string; clientId: string; scope?: string };
}

export interface ProviderPresetView {
	id: string;
	protocol: string;
	baseUrl: string;
	apiKeyEnv: string;
	auth?: string;
	headers?: Record<string, string>;
}

/** A routing group as the console shows it: a name clients ask for as `group/<name>` and its ordered targets. */
export interface GatewayGroupView {
	name: string;
	targets: GatewayGroupTarget[];
}

export interface GatewayConfigView {
	/** Absolute path of `.anvil/gateway.json`. */
	file: string;
	exists: boolean;
	gatewayUrl?: string;
	running: boolean;
	route: string;
	cooldownSeconds: number;
	accounts: GatewayAccountView[];
	/** Ordered failover chains a client asks for as `group/<name>`. */
	groups: GatewayGroupView[];
	presets: ProviderPresetView[];
}

export interface AgentRouteView {
	name: string;
	title: string;
	files: string[];
	routed: boolean;
}

export interface GatewayAgentsView {
	gatewayUrl?: string;
	running: boolean;
	models: string[];
	agents: AgentRouteView[];
}

/**
 * An environment that answers every name, so a config whose key lives in a variable that is not
 * set on this machine can still be read and validated.
 */
const permissiveEnv: Record<string, string | undefined> = new Proxy(
	{},
	{ get: (_target, property) => (typeof property === "string" ? "x" : undefined) },
);

/** The account fields the file format knows; anything else an input carries is dropped before writing. */
const ACCOUNT_FIELDS = [
	"id",
	"provider",
	"protocol",
	"baseUrl",
	"models",
	"aliases",
	"apiKeyEnv",
	"apiKey",
	"auth",
	"headers",
	"options",
	"weight",
	"maxConcurrent",
	"tokenCommand",
	"login",
	"quota",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function reasonOf(error: unknown): string {
	if (error instanceof Error) {
		const cause = (error as { cause?: unknown }).cause;
		if (cause instanceof Error && cause.message.length > 0) return `${error.message} (${cause.message})`;
		return error.message;
	}
	return String(error);
}

function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function configFile(ctx: ApiContext): string {
	return join(ctx.cwd, ".anvil", "gateway.json");
}

/** The configured gateway URL with trailing slashes dropped, or undefined when this UI has none. */
function gatewayBase(ctx: ApiContext): string | undefined {
	const base = ctx.run.gatewayUrl;
	return base === undefined ? undefined : base.replace(/\/+$/, "");
}

interface LoadedConfig {
	exists: boolean;
	file: string;
	route: RouteStrategy;
	cooldownSeconds: number;
	/** The entries as the file holds them, for fields the parsed account no longer carries (apiKeyEnv, hasInlineKey, raw quota). */
	rawAccounts: Record<string, unknown>[];
	accounts: GatewayAccount[];
	groups: GatewayGroups;
}

/** Reads and validates the gateway file. A missing file has no accounts; an invalid one is a 400. */
async function loadConfig(ctx: ApiContext): Promise<LoadedConfig> {
	const file = configFile(ctx);
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return {
				exists: false,
				file,
				route: DEFAULT_ROUTE,
				cooldownSeconds: DEFAULT_COOLDOWN_SECONDS,
				rawAccounts: [],
				accounts: [],
				groups: {},
			};
		}
		throw new HttpError(500, `cannot read ${file}: ${messageOf(error)}`);
	}
	let parsed: GatewayFile;
	try {
		parsed = parseGatewayFile(text, permissiveEnv);
	} catch (error) {
		throw new HttpError(400, messageOf(error));
	}
	// parseGatewayFile accepted the text, so the top level is an object and every account entry is one too.
	const raw = JSON.parse(withoutBom(text)) as { accounts?: unknown };
	const rawAccounts = Array.isArray(raw.accounts) ? raw.accounts.filter(isRecord) : [];
	return {
		exists: true,
		file,
		route: parsed.route ?? DEFAULT_ROUTE,
		cooldownSeconds: parsed.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS,
		rawAccounts,
		accounts: parsed.accounts,
		groups: parsed.groups ?? {},
	};
}

/** What a save needs from the file it replaces: its route defaults, inline keys, provider options and groups. */
interface PreviousConfig {
	route?: RouteStrategy;
	cooldownSeconds?: number;
	byId: Map<string, Record<string, unknown>>;
	/** The raw `groups` map the file held, kept when a save does not mention groups. */
	groups?: Record<string, unknown>;
}

/**
 * Reads the file being replaced without validating it: a broken file can still be overwritten, and
 * whatever is readable in it (an inline key, a route) is kept where the rules say to keep it.
 */
async function readPrevious(ctx: ApiContext): Promise<PreviousConfig> {
	let text: string;
	try {
		text = await readFile(configFile(ctx), "utf8");
	} catch {
		return { byId: new Map() };
	}
	let raw: unknown;
	try {
		raw = JSON.parse(withoutBom(text));
	} catch {
		return { byId: new Map() };
	}
	if (!isRecord(raw)) return { byId: new Map() };
	const byId = new Map<string, Record<string, unknown>>();
	if (Array.isArray(raw.accounts)) {
		for (const entry of raw.accounts) {
			if (isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0) byId.set(entry.id, entry);
		}
	}
	const cooldown = raw.cooldownSeconds;
	return {
		...(isRouteStrategy(raw.route) ? { route: raw.route } : {}),
		...(typeof cooldown === "number" && Number.isFinite(cooldown) && cooldown >= 0 ? { cooldownSeconds: cooldown } : {}),
		byId,
		...(isRecord(raw.groups) ? { groups: raw.groups } : {}),
	};
}

/** The groups map as the console lists it: one entry per group, targets in the order they are tried. */
function groupViews(groups: GatewayGroups): GatewayGroupView[] {
	return Object.entries(groups).map(([name, targets]) => ({
		name,
		targets: targets.map((target) => ({ account: target.account, model: target.model })),
	}));
}

function accountView(raw: Record<string, unknown>, account: GatewayAccount): GatewayAccountView {
	const apiKeyEnv = nonEmptyString(raw.apiKeyEnv);
	const rawQuota = isRecord(raw.quota) ? raw.quota : {};
	let quota: GatewayAccountView["quota"];
	if (account.quota !== undefined) {
		quota = {
			...(typeof rawQuota.window === "string" ? { window: rawQuota.window } : {}),
			...(typeof rawQuota.windowSeconds === "number" ? { windowSeconds: rawQuota.windowSeconds } : {}),
			...(account.quota.maxTokens === undefined ? {} : { maxTokens: account.quota.maxTokens }),
			...(account.quota.maxRequests === undefined ? {} : { maxRequests: account.quota.maxRequests }),
		};
	}
	return {
		id: account.id,
		provider: account.provider,
		protocol: account.protocol,
		baseUrl: account.baseUrl,
		models: account.models,
		...(account.aliases === undefined ? {} : { aliases: account.aliases }),
		...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
		// The real environment decides this one, not the permissive env the structure was validated with.
		hasKey: apiKeyEnv !== undefined && (process.env[apiKeyEnv] ?? "").length > 0,
		hasInlineKey: nonEmptyString(raw.apiKey) !== undefined,
		...(account.auth === undefined ? {} : { auth: account.auth }),
		...(account.headers === undefined ? {} : { headers: account.headers }),
		...(account.weight === undefined ? {} : { weight: account.weight }),
		...(account.maxConcurrent === undefined ? {} : { maxConcurrent: account.maxConcurrent }),
		...(quota === undefined ? {} : { quota }),
		...(account.tokenCommand === undefined ? {} : { tokenCommand: account.tokenCommand }),
		...(account.login === undefined ? {} : { login: account.login }),
	};
}

function presetViews(): ProviderPresetView[] {
	return Object.values(PROVIDER_PRESETS).map((preset) => ({
		id: preset.id,
		protocol: preset.protocol,
		baseUrl: preset.baseUrl,
		apiKeyEnv: preset.apiKeyEnv,
		...(preset.auth === undefined ? {} : { auth: preset.auth }),
		...(preset.headers === undefined ? {} : { headers: preset.headers }),
	}));
}

async function gatewayHealth(base: string, timeoutMs: number): Promise<boolean> {
	try {
		const response = await fetch(`${base}/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!response.ok) return false;
		const payload = (await response.json()) as { ok?: unknown };
		return payload.ok === true;
	} catch {
		return false;
	}
}

async function gatewayRunning(ctx: ApiContext): Promise<boolean> {
	const base = gatewayBase(ctx);
	return base !== undefined && (await gatewayHealth(base, HEALTH_TIMEOUT_MS));
}

async function configView(ctx: ApiContext): Promise<GatewayConfigView> {
	const loaded = await loadConfig(ctx);
	const base = ctx.run.gatewayUrl;
	const running = await gatewayRunning(ctx);
	const accounts = loaded.accounts.map((account, index) => accountView(loaded.rawAccounts[index] ?? {}, account));
	return {
		file: loaded.file,
		exists: loaded.exists,
		...(base === undefined ? {} : { gatewayUrl: base }),
		running,
		route: loaded.route,
		cooldownSeconds: loaded.cooldownSeconds,
		accounts,
		groups: groupViews(loaded.groups),
		presets: presetViews(),
	};
}

type ReloadOutcome = { applied: true } | { applied: false; message: string };

function gatewayErrorText(status: number, text: string): string {
	try {
		const parsed = JSON.parse(text) as unknown;
		if (isRecord(parsed)) {
			if (typeof parsed.error === "string" && parsed.error.length > 0) return parsed.error;
			if (isRecord(parsed.error) && typeof parsed.error.message === "string" && parsed.error.message.length > 0) {
				return parsed.error.message;
			}
		}
	} catch {
		// Not JSON: fall back to the raw text below.
	}
	const trimmed = text.trim();
	return trimmed.length === 0
		? `the gateway answered HTTP ${status}`
		: `the gateway answered HTTP ${status}: ${trimmed.slice(0, 300)}`;
}

async function requestReload(base: string): Promise<ReloadOutcome> {
	let response: Response;
	try {
		response = await fetch(`${base}/admin/reload`, {
			method: "POST",
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(RELOAD_TIMEOUT_MS),
		});
	} catch (error) {
		return { applied: false, message: `the gateway did not answer: ${reasonOf(error)}` };
	}
	const text = await response.text().catch(() => "");
	if (response.ok) return { applied: true };
	if (response.status === 404) {
		return { applied: false, message: "this gateway cannot reload; restart it to apply the change" };
	}
	return { applied: false, message: gatewayErrorText(response.status, text) };
}

/** Ask a running gateway to reload; any failure means the edit is saved but needs a restart. */
async function applyReload(ctx: ApiContext): Promise<boolean> {
	const base = gatewayBase(ctx);
	if (base === undefined) return false;
	if (!(await gatewayHealth(base, HEALTH_TIMEOUT_MS))) return false;
	return (await requestReload(base)).applied;
}

function resolveRoute(value: unknown, previous: PreviousConfig): RouteStrategy {
	if (value === undefined) return previous.route ?? DEFAULT_ROUTE;
	if (!isRouteStrategy(value)) {
		throw new HttpError(
			400,
			`gateway file: route ${JSON.stringify(value)} is not a route strategy; expected ${ROUTE_STRATEGIES.join(", ")}`,
		);
	}
	return value;
}

function resolveCooldown(value: unknown, previous: PreviousConfig): number {
	if (value === undefined) return previous.cooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new HttpError(400, `gateway file: cooldownSeconds must be a finite number >= 0, got ${JSON.stringify(value)}`);
	}
	return value;
}

/** Only the fields the file format knows, with the UI-only flags (`hasKey`, `hasInlineKey`) dropped. */
function cleanAccount(entry: unknown): unknown {
	if (!isRecord(entry)) return entry;
	const clean: Record<string, unknown> = {};
	for (const field of ACCOUNT_FIELDS) {
		if (entry[field] !== undefined) clean[field] = entry[field];
	}
	return clean;
}

/**
 * The routing groups a save sends, as the file's map. The console sends an array of `{ name, targets }`;
 * a map keyed by group name is accepted too. Omitted groups keep what the file already held.
 */
function groupsInput(value: unknown, previous: PreviousConfig): GatewayGroups | undefined {
	if (value === undefined) {
		return previous.groups === undefined ? undefined : (previous.groups as GatewayGroups);
	}
	if (Array.isArray(value)) {
		const entries: Array<[string, unknown]> = [];
		const seen = new Set<string>();
		for (const [index, entry] of value.entries()) {
			if (!isRecord(entry)) throw new HttpError(400, `gateway file: group #${index + 1} must be { name, targets }`);
			const name = entry.name;
			if (typeof name !== "string" || name.length === 0) {
				throw new HttpError(400, `gateway file: group #${index + 1} needs a name`);
			}
			if (seen.has(name)) throw new HttpError(400, `gateway file: two groups share the name "${name}"`);
			seen.add(name);
			entries.push([name, entry.targets]);
		}
		return Object.fromEntries(entries) as GatewayGroups;
	}
	if (isRecord(value)) return value as GatewayGroups;
	throw new HttpError(400, "gateway file: groups must be an array of { name, targets } or a map of group names to targets");
}

async function writeAtomically(file: string, content: string): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	const temp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
	try {
		await writeFile(temp, content, "utf8");
		await rename(temp, file);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
}

async function saveConfig(ctx: ApiContext, body: Record<string, unknown>, res: ServerResponse): Promise<void> {
	if (!Array.isArray(body.accounts)) {
		throw new HttpError(400, 'gateway accounts: expected a non-empty "accounts" array');
	}
	const previous = await readPrevious(ctx);
	const route = resolveRoute(body.route, previous);
	const cooldownSeconds = resolveCooldown(body.cooldownSeconds, previous);
	const accounts = body.accounts.map((entry) => {
		const clean = cleanAccount(entry);
		if (!isRecord(clean)) return clean;
		const id = nonEmptyString(clean.id);
		const kept = id === undefined ? undefined : previous.byId.get(id);
		// Editing an account's other fields must not wipe the inline key it already had.
		if (
			kept !== undefined &&
			nonEmptyString(clean.apiKey) === undefined &&
			nonEmptyString(clean.apiKeyEnv) === undefined &&
			clean.tokenCommand === undefined &&
			clean.login === undefined
		) {
			const inline = nonEmptyString(kept.apiKey);
			if (inline !== undefined) clean.apiKey = inline;
		}
		// A blank password field in the form means "no new key", not "write an empty key".
		if (clean.apiKey === "") delete clean.apiKey;
		// The console does not show provider options, so an account keeps the ones the file already had.
		if (kept !== undefined && clean.options === undefined && kept.options !== undefined) clean.options = kept.options;
		return clean;
	});
	// Validate against a permissive env: a key that lives in an unset variable is still a valid entry.
	// Groups are validated beside the submitted accounts, so every target must name an account being
	// saved and a model that account serves.
	const groups = groupsInput(body.groups, previous);
	let parsed: GatewayFile;
	try {
		parsed = parseGatewayFile(JSON.stringify({ accounts, ...(groups === undefined ? {} : { groups }) }), permissiveEnv);
	} catch (error) {
		throw new HttpError(400, messageOf(error));
	}
	const savedGroups = parsed.groups;
	const content = `${JSON.stringify(
		{
			route,
			cooldownSeconds,
			accounts,
			...(savedGroups === undefined || Object.keys(savedGroups).length === 0 ? {} : { groups: savedGroups }),
		},
		null,
		2,
	)}\n`;
	await writeAtomically(configFile(ctx), content);
	const applied = await applyReload(ctx);
	json(res, 200, { config: await configView(ctx), applied });
}

async function agentViews(ctx: ApiContext): Promise<AgentRouteView[]> {
	const home = ctx.home ?? homedir();
	const statuses = await Promise.all(ROUTABLE_AGENTS.map((agent) => agentRouteStatus(agent.name, { home })));
	return statuses.map((status) => ({ name: status.name, title: status.title, files: status.files, routed: status.routed }));
}

/** The models the config file's accounts serve, with alias names, for when no gateway answers. */
async function configuredModels(ctx: ApiContext): Promise<string[]> {
	let text: string;
	try {
		text = await readFile(configFile(ctx), "utf8");
	} catch {
		return [];
	}
	let parsed: GatewayFile;
	try {
		parsed = parseGatewayFile(text, permissiveEnv);
	} catch {
		return [];
	}
	const models = new Set<string>();
	for (const account of parsed.accounts) {
		for (const model of account.models) models.add(model);
		for (const alias of Object.keys(account.aliases ?? {})) models.add(alias);
	}
	for (const name of Object.keys(parsed.groups ?? {})) models.add(`group/${name}`);
	return [...models];
}

async function gatewayModels(base: string): Promise<string[] | undefined> {
	try {
		const response = await fetch(`${base}/v1/models`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		if (!response.ok) return undefined;
		const payload = (await response.json()) as { data?: unknown };
		if (!Array.isArray(payload.data)) return undefined;
		return payload.data
			.filter((entry): entry is { id: string } => isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0)
			.map((entry) => entry.id);
	} catch {
		return undefined;
	}
}

async function agentsView(ctx: ApiContext): Promise<GatewayAgentsView> {
	const base = ctx.run.gatewayUrl;
	const normalized = gatewayBase(ctx);
	const running = normalized !== undefined && (await gatewayHealth(normalized, HEALTH_TIMEOUT_MS));
	let models = running && normalized !== undefined ? await gatewayModels(normalized) : undefined;
	if (models === undefined) models = await configuredModels(ctx);
	return {
		...(base === undefined ? {} : { gatewayUrl: base }),
		running,
		models,
		agents: await agentViews(ctx),
	};
}

type Probe = { ok: true; models: string[] } | { ok: false; reason: string };

/** Checks that the gateway answers its health route and asks which models it serves. */
async function probeGateway(base: string): Promise<Probe> {
	let health: Response;
	try {
		health = await fetch(`${base}/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
	} catch (error) {
		return { ok: false, reason: reasonOf(error) };
	}
	await health.text().catch(() => "");
	if (!health.ok) return { ok: false, reason: `health answered HTTP ${health.status}` };
	let response: Response;
	try {
		response = await fetch(`${base}/v1/models`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
	} catch (error) {
		return { ok: false, reason: reasonOf(error) };
	}
	if (!response.ok) {
		await response.text().catch(() => {});
		return { ok: false, reason: `models answered HTTP ${response.status}` };
	}
	try {
		const payload = (await response.json()) as { data?: unknown };
		if (!Array.isArray(payload.data)) return { ok: false, reason: "models answered without a data array" };
		const models = payload.data
			.filter((entry): entry is { id: string } => isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0)
			.map((entry) => entry.id);
		return { ok: true, models };
	} catch (error) {
		return { ok: false, reason: reasonOf(error) };
	}
}

async function routeAgentRequest(ctx: ApiContext, name: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
	if (routableAgent(name) === undefined) {
		throw new HttpError(404, `cannot route "${name}"; agents: ${ROUTABLE_AGENTS.map((agent) => agent.name).join(", ")}`);
	}
	const body = await readJson(req);
	const model = typeof body.model === "string" ? body.model.trim() : "";
	if (model.length === 0) throw new HttpError(400, "model must be a non-empty string");
	const base = ctx.run.gatewayUrl;
	if (base === undefined) throw new HttpError(503, "this UI was started without a gateway");
	const probe = await probeGateway(base.replace(/\/+$/, ""));
	if (!probe.ok) throw new HttpError(502, `no Anvil gateway at ${base}: ${probe.reason}`);
	if (!probe.models.includes(model)) {
		const serves = probe.models.length === 0 ? "nothing" : probe.models.join(", ");
		throw new HttpError(400, `the gateway does not serve "${model}"; it serves: ${serves}`);
	}
	let result: RouteResult;
	try {
		result = await routeAgent(name, { url: base, model, ...(ctx.home === undefined ? {} : { home: ctx.home }) });
	} catch (error) {
		if (error instanceof ConfigError) throw new HttpError(400, error.message);
		throw error;
	}
	json(res, 200, { result, agents: await agentViews(ctx) });
}

async function restoreAgentRequest(ctx: ApiContext, name: string, res: ServerResponse): Promise<void> {
	let result: RestoreResult;
	try {
		result = await restoreAgent(name, ctx.home === undefined ? {} : { home: ctx.home });
	} catch (error) {
		if (error instanceof ConfigError) throw new HttpError(400, error.message);
		throw error;
	}
	json(res, 200, { result, agents: await agentViews(ctx) });
}

async function reloadRequest(ctx: ApiContext, res: ServerResponse): Promise<void> {
	const base = gatewayBase(ctx);
	if (base === undefined) throw new HttpError(503, "this UI was started without a gateway");
	json(res, 200, await requestReload(base));
}

function decodeSegment(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

export async function handleGatewayConfig(
	ctx: ApiContext,
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/gateway/config") {
		if (req.method === "GET") {
			json(res, 200, await configView(ctx));
			return true;
		}
		if (req.method === "PUT") {
			await saveConfig(ctx, await readJson(req), res);
			return true;
		}
		return false;
	}
	if (path === "/api/gateway/agents") {
		if (req.method !== "GET") return false;
		json(res, 200, await agentsView(ctx));
		return true;
	}
	if (path === "/api/gateway/reload") {
		if (req.method !== "POST") return false;
		await reloadRequest(ctx, res);
		return true;
	}
	const action = /^\/api\/gateway\/agents\/([^/]+)\/(route|restore)$/.exec(path);
	if (action !== null) {
		if (req.method !== "POST") return false;
		const name = decodeSegment(action[1] ?? "");
		if (action[2] === "route") await routeAgentRequest(ctx, name, req, res);
		else await restoreAgentRequest(ctx, name, res);
		return true;
	}
	return false;
}
