/**
 * The accounts a gateway serves, read from a JSON file: which upstream each one talks to, in which
 * protocol, and which models it serves. A key is named by `apiKeyEnv` and read from the environment,
 * so the file itself holds no secret; `apiKey` takes one inline for a local setup, a `tokenCommand`
 * mints one on demand, and a `login` block lets the provider sign the account in, in which case the
 * account needs no key at all.
 */

import { readFile } from "node:fs/promises";
import { isUpstreamProtocol, parseProviderOptions, UPSTREAM_PROTOCOLS } from "@anvil-agent/llm";
import {
	upstreamModel,
	type AccountLogin,
	type AccountQuota,
	type GatewayAccount,
	type GatewayGroups,
	type GatewayGroupTarget,
	type TokenCommand,
} from "./accounts.ts";
import { isRouteStrategy, ROUTE_STRATEGIES, type RouteStrategy } from "./pool.ts";
import { isQuotaWindow, QUOTA_WINDOWS } from "./quota.ts";

function fail(message: string): never {
	throw new Error(`gateway accounts: ${message}`);
}

function fileFail(message: string): never {
	throw new Error(`gateway file: ${message}`);
}

/** Windows editors write a byte order mark; JSON.parse does not accept one. */
function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function requiredString(value: unknown, message: string): string {
	if (typeof value !== "string" || value.length === 0) fail(message);
	return value;
}

function positiveInteger(value: unknown, message: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) fail(message);
	return value;
}

function positiveNumber(value: unknown, message: string): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail(message);
	return value;
}

function keyOf(raw: Record<string, unknown>, id: string, env: Record<string, string | undefined>, mints: boolean): string {
	const named = typeof raw.apiKeyEnv === "string" && raw.apiKeyEnv.length > 0 ? raw.apiKeyEnv : undefined;
	const fromEnv = named === undefined ? undefined : env[named];
	if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;
	if (named !== undefined) {
		fail(`account "${id}" names the environment variable ${named}, which is not set`);
	}
	const inline = typeof raw.apiKey === "string" && raw.apiKey.length > 0 ? raw.apiKey : undefined;
	if (inline === undefined && !mints) {
		fail(`account "${id}" needs an apiKey, an apiKeyEnv, a tokenCommand or a login`);
	}
	return inline ?? "";
}

function tokenCommandOf(raw: Record<string, unknown>, id: string): TokenCommand | undefined {
	const value = raw.tokenCommand;
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(`account "${id}" has a tokenCommand that is not { command, args? }`);
	}
	const { command, args } = value as { command?: unknown; args?: unknown };
	if (typeof command !== "string" || command.length === 0) {
		fail(`account "${id}" needs a tokenCommand with a command to run`);
	}
	if (args !== undefined && (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))) {
		fail(`account "${id}" has tokenCommand args that are not an array of strings`);
	}
	return { command, args: (args ?? []) as string[] };
}

function loginUrl(value: unknown, id: string, name: string): string {
	if (typeof value !== "string" || value.length === 0) fail(`account "${id}" needs a login with a ${name}`);
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		fail(`account "${id}" has a login ${name} that is not a URL: ${value}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		fail(`account "${id}" has a login ${name} that is not http(s): ${value}`);
	}
	return value;
}

function loginOf(raw: Record<string, unknown>, id: string): AccountLogin | undefined {
	const value = raw.login;
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(`account "${id}" has a login that is not { deviceUrl, tokenUrl, clientId, scope? }`);
	}
	const { deviceUrl, tokenUrl, clientId, scope } = value as {
		deviceUrl?: unknown;
		tokenUrl?: unknown;
		clientId?: unknown;
		scope?: unknown;
	};
	if (typeof clientId !== "string" || clientId.length === 0) fail(`account "${id}" needs a login with a clientId`);
	if (scope !== undefined && (typeof scope !== "string" || scope.length === 0)) {
		fail(`account "${id}" has a login scope that is not a non-empty string`);
	}
	return {
		deviceUrl: loginUrl(deviceUrl, id, "deviceUrl"),
		tokenUrl: loginUrl(tokenUrl, id, "tokenUrl"),
		clientId,
		...(scope === undefined ? {} : { scope }),
	};
}

function quotaOf(raw: Record<string, unknown>, id: string): AccountQuota | undefined {
	const value = raw.quota;
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(`account "${id}" has a quota that is not { window | windowSeconds, maxTokens?, maxRequests? }`);
	}
	const { window, windowSeconds, maxTokens, maxRequests } = value as {
		window?: unknown;
		windowSeconds?: unknown;
		maxTokens?: unknown;
		maxRequests?: unknown;
	};
	if (window !== undefined && windowSeconds !== undefined) {
		fail(`account "${id}" names both a quota window and a quota windowSeconds`);
	}
	let windowMs: number;
	if (window !== undefined) {
		if (!isQuotaWindow(window)) {
			fail(`account "${id}" has a quota window ${JSON.stringify(window)} that is not ${Object.keys(QUOTA_WINDOWS).join(", ")}`);
		}
		windowMs = QUOTA_WINDOWS[window];
	} else if (windowSeconds !== undefined) {
		if (typeof windowSeconds !== "number" || !Number.isFinite(windowSeconds) || windowSeconds < 1) {
			fail(`account "${id}" has a quota windowSeconds that is not at least 1 second`);
		}
		windowMs = Math.round(windowSeconds * 1000);
	} else {
		fail(`account "${id}" needs a quota with a window or a windowSeconds`);
	}
	const tokens = positiveNumber(maxTokens, `account "${id}" has a quota maxTokens that is not a positive number`);
	const requests = positiveNumber(maxRequests, `account "${id}" has a quota maxRequests that is not a positive number`);
	if (tokens === undefined && requests === undefined) {
		fail(`account "${id}" needs a quota with a maxTokens or a maxRequests`);
	}
	return {
		windowMs,
		...(tokens === undefined ? {} : { maxTokens: tokens }),
		...(requests === undefined ? {} : { maxRequests: requests }),
	};
}

function aliasesOf(raw: Record<string, unknown>, id: string, models: readonly string[]): Record<string, string> | undefined {
	const value = raw.aliases;
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(`account "${id}" has aliases that are not a map of names to models`);
	}
	const aliases: Record<string, string> = {};
	for (const [name, model] of Object.entries(value)) {
		if (typeof model !== "string" || model.length === 0) {
			fail(`account "${id}" has an alias "${name}" that is not a non-empty model id`);
		}
		if (models.includes(name)) {
			fail(`account "${id}" has an alias "${name}" that is also one of its models`);
		}
		if (!models.includes(model)) {
			fail(`account "${id}" has an alias "${name}" for "${model}", which it does not serve`);
		}
		aliases[name] = model;
	}
	return aliases;
}

function accountOf(
	value: unknown,
	index: number,
	env: Record<string, string | undefined>,
	seen: Set<string>,
): GatewayAccount {
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`account #${index + 1} is not an object`);
	const raw = value as Record<string, unknown>;
	const id = requiredString(raw.id, `account #${index + 1} needs an id`);
	if (seen.has(id)) fail(`two accounts share the id "${id}"`);
	seen.add(id);
	const provider = requiredString(raw.provider, `account "${id}" needs a provider`);
	const protocol = raw.protocol;
	if (typeof protocol !== "string" || !isUpstreamProtocol(protocol)) {
		fail(`account "${id}" has an unknown protocol ${JSON.stringify(protocol)}; expected ${UPSTREAM_PROTOCOLS.join(", ")}`);
	}
	const baseUrl = requiredString(raw.baseUrl, `account "${id}" needs a baseUrl`);
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		fail(`account "${id}" has a baseUrl that is not a URL: ${baseUrl}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		fail(`account "${id}" has a baseUrl that is not http(s): ${baseUrl}`);
	}
	const models = raw.models;
	if (!Array.isArray(models) || models.length === 0 || models.some((model) => typeof model !== "string" || model.length === 0)) {
		fail(`account "${id}" needs a non-empty "models" array of model ids`);
	}
	const auth = raw.auth;
	if (auth !== undefined && auth !== "x-api-key" && auth !== "bearer" && auth !== "x-goog-api-key") {
		fail(`account "${id}" has an unknown auth ${JSON.stringify(auth)}; expected x-api-key, bearer or x-goog-api-key`);
	}
	const headers = raw.headers;
	if (
		headers !== undefined &&
		(typeof headers !== "object" || headers === null || Array.isArray(headers) || Object.values(headers).some((header) => typeof header !== "string"))
	) {
		fail(`account "${id}" has headers that are not a map of strings`);
	}
	let options: GatewayAccount["options"];
	if (raw.options !== undefined) {
		try {
			options = parseProviderOptions(raw.options);
		} catch (error) {
			fail(`account "${id}" has options that are not ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const weight = positiveInteger(raw.weight, `account "${id}" has a weight that is not a positive integer`);
	const maxConcurrent = positiveInteger(raw.maxConcurrent, `account "${id}" has a maxConcurrent that is not a positive integer`);
	const tokenCommand = tokenCommandOf(raw, id);
	const login = loginOf(raw, id);
	const quota = quotaOf(raw, id);
	const aliases = aliasesOf(raw, id, models as string[]);
	return {
		id,
		provider,
		protocol,
		baseUrl: baseUrl.replace(/\/+$/, ""),
		apiKey: keyOf(raw, id, env, tokenCommand !== undefined || login !== undefined),
		models: models as string[],
		...(auth === undefined ? {} : { auth }),
		...(headers === undefined ? {} : { headers: headers as Record<string, string> }),
		...(options === undefined ? {} : { options }),
		...(weight === undefined ? {} : { weight }),
		...(maxConcurrent === undefined ? {} : { maxConcurrent }),
		...(tokenCommand === undefined ? {} : { tokenCommand }),
		...(login === undefined ? {} : { login }),
		...(quota === undefined ? {} : { quota }),
		...(aliases === undefined ? {} : { aliases }),
	};
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(withoutBom(text));
	} catch {
		fail("the file is not JSON");
	}
}

function accountsFrom(parsed: unknown, env: Record<string, string | undefined>): GatewayAccount[] {
	const accounts = typeof parsed === "object" && parsed !== null ? (parsed as { accounts?: unknown }).accounts : undefined;
	if (!Array.isArray(accounts) || accounts.length === 0) fail('expected a non-empty "accounts" array');
	const seen = new Set<string>();
	return accounts.map((account, index) => accountOf(account, index, env, seen));
}

/** The accounts a JSON file describes: `{ "accounts": [ { id, provider, protocol, baseUrl, models, apiKeyEnv | apiKey | tokenCommand | login, options?, weight?, maxConcurrent?, quota?, aliases? } ] }`. */
export function parseAccounts(text: string, env: Record<string, string | undefined> = process.env): GatewayAccount[] {
	return accountsFrom(parseJson(text), env);
}

export async function loadAccounts(path: string, env: Record<string, string | undefined> = process.env): Promise<GatewayAccount[]> {
	return parseAccounts(await readFile(path, "utf8"), env);
}

/** A routing group name is what follows `group/`: it starts with a letter or digit and holds no spaces. */
const GROUP_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * The routing groups a file declares, checked against the accounts beside them: every target names
 * an account in the file and a model that account serves, directly or under an alias.
 */
function groupsOf(value: unknown, accounts: readonly GatewayAccount[]): GatewayGroups | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fileFail("groups must be a map of group names to arrays of { account, model } targets");
	}
	const byId = new Map(accounts.map((account) => [account.id, account]));
	const groups: GatewayGroups = {};
	for (const [name, targets] of Object.entries(value as Record<string, unknown>)) {
		if (!GROUP_NAME.test(name)) {
			fileFail(
				`group name ${JSON.stringify(name)} must start with a letter or digit and contain only letters, digits, ".", "_" or "-"`,
			);
		}
		if (!Array.isArray(targets) || targets.length === 0) {
			fileFail(`group "${name}" must be a non-empty array of { account, model } targets`);
		}
		groups[name] = targets.map((target, index): GatewayGroupTarget => {
			const where = `group "${name}" target #${index + 1}`;
			if (typeof target !== "object" || target === null || Array.isArray(target)) {
				fileFail(`${where} must be { account, model }`);
			}
			const raw = target as { account?: unknown; model?: unknown };
			if (typeof raw.account !== "string" || raw.account.length === 0) fileFail(`${where} needs an account id`);
			if (typeof raw.model !== "string" || raw.model.length === 0) fileFail(`${where} needs a model id`);
			const account = byId.get(raw.account);
			if (account === undefined) fileFail(`${where} names account "${raw.account}", which is not in this file`);
			if (upstreamModel(account, raw.model) === undefined) {
				fileFail(`${where} names model "${raw.model}", which account "${raw.account}" does not serve`);
			}
			return { account: raw.account, model: raw.model };
		});
	}
	return groups;
}

/**
 * What `.anvil/gateway.json` holds: the accounts a gateway serves, and optionally the route strategy,
 * cooldown and routing groups. Every top-level key beyond `accounts` is optional, so a file written
 * before they existed keeps working.
 */
export interface GatewayFile {
	accounts: GatewayAccount[];
	route?: RouteStrategy;
	cooldownSeconds?: number;
	/** Ordered failover chains a client asks for as `group/<name>`. */
	groups?: GatewayGroups;
}

/** Parse a gateway file: `{ route?, cooldownSeconds?, groups?, accounts: [ ... ] }`. */
export function parseGatewayFile(text: string, env: Record<string, string | undefined> = process.env): GatewayFile {
	const parsed = parseJson(text);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail('expected a non-empty "accounts" array');
	const raw = parsed as Record<string, unknown>;
	const route = raw.route;
	if (route !== undefined && !isRouteStrategy(route)) {
		fileFail(`route ${JSON.stringify(route)} is not a route strategy; expected ${ROUTE_STRATEGIES.join(", ")}`);
	}
	const cooldownSeconds = raw.cooldownSeconds;
	if (cooldownSeconds !== undefined && (typeof cooldownSeconds !== "number" || !Number.isFinite(cooldownSeconds) || cooldownSeconds < 0)) {
		fileFail(`cooldownSeconds must be a finite number >= 0, got ${JSON.stringify(cooldownSeconds)}`);
	}
	const accounts = accountsFrom(parsed, env);
	const groups = groupsOf(raw.groups, accounts);
	return {
		accounts,
		...(route === undefined ? {} : { route: route as RouteStrategy }),
		...(cooldownSeconds === undefined ? {} : { cooldownSeconds: cooldownSeconds as number }),
		...(groups === undefined ? {} : { groups }),
	};
}

export async function loadGatewayFile(path: string, env: Record<string, string | undefined> = process.env): Promise<GatewayFile> {
	return parseGatewayFile(await readFile(path, "utf8"), env);
}
