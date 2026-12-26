/**
 * Onboarding: what a first-time user needs to get a run working, without typing a config file by
 * hand. The GET route shows the providers found on this machine (never their keys), the outside
 * agents Anvil knows and whether each is installed and configured, the gateway state and the active
 * project. A workspace that configures an outside agent whose command is on PATH needs no setup of
 * its own: it can run on that agent without a model.
 *
 * Applying a choice with providers writes `.anvil/gateway.json`, `.anvil/config.json` and
 * `.anvil/.gitignore`, then starts or reloads the gateway so the very next run works. With no
 * providers and only agents it configures those agents and leaves the model and gateway alone.
 */

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { findCommandOnPath, OUTSIDE_AGENT_PRESETS, outsideAgentPreset } from "@anvil-agent/acp-client";
import {
	accountsFromDiscovered,
	ConfigError,
	discoverProviders,
	loadConfig,
	parseConfig,
	setOutsideAgent,
	type DiscoveredProvider,
} from "@anvil-agent/config";
import { HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";
import { projectId, writeFileAtomic, type ProjectView } from "./projects.ts";

const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8787";
const PROBE_TIMEOUT_MS = 500;

/** Where a discovered provider came from. */
export type ProviderSource = "cc-switch" | "claude-code" | "codex" | "gemini" | "opencode" | "env";

/** One provider discovery found, as a client sees it: whether a key exists, never the key or its variable. */
export interface DiscoveredProviderView {
	id: string;
	label: string;
	source: ProviderSource;
	protocol: string;
	baseUrl: string;
	models: string[];
	defaultModel?: string;
	isCurrent?: boolean;
	hasKey: boolean;
}

/** One outside agent Anvil knows: whether its command is on PATH and whether the project configured it. */
export interface AgentChoiceView {
	name: string;
	title: string;
	installed: boolean;
	configured: boolean;
}

/** What `GET /api/onboarding` answers. */
export interface OnboardingView {
	needsSetup: boolean;
	gateway: { url?: string; running: boolean; auto: boolean };
	providers: DiscoveredProviderView[];
	agents: AgentChoiceView[];
	project: ProjectView;
}

/**
 * What `POST /api/onboarding/apply` takes: the providers to add as accounts, optional agents to
 * configure, and a model. `providerIds` may be empty when `agents` names at least one agent, which
 * configures the agents only. `pool` defaults to true (every selected provider becomes an account);
 * false writes only the first selected provider.
 */
export interface ApplyOnboardingInput {
	providerIds: string[];
	agents?: string[];
	model?: string;
	pool?: boolean;
}

/** What `POST /api/onboarding/apply` answers: the onboarding view as it stands now, and the model chosen. */
export interface ApplyOnboardingResult {
	ok: true;
	onboarding: OnboardingView;
	model: string;
}

/** What `.anvil/.gitignore` keeps out of git: secrets and per-machine state. */
const GITIGNORE_ENTRIES = ["gateway.json", "gateway-usage.jsonl", "gateway-tokens.json", "devices.json", "checkpoints/", "worktrees/"];

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The providers discovery finds for this home; a failure to read them is an empty list, never a 500. */
async function discover(ctx: ApiContext): Promise<DiscoveredProvider[]> {
	try {
		return await discoverProviders({ ...(ctx.home === undefined ? {} : { home: ctx.home }) });
	} catch (error) {
		ctx.logger?.(`onboarding: provider discovery failed: ${messageOf(error)}`);
		return [];
	}
}

/** The view of one discovered provider: an allow-list of fields, so no key or key variable can leak. */
function providerView(provider: DiscoveredProvider): DiscoveredProviderView {
	return {
		id: provider.id,
		label: provider.label,
		source: provider.source,
		protocol: provider.protocol,
		baseUrl: provider.baseUrl,
		models: [...provider.models],
		...(provider.defaultModel === undefined ? {} : { defaultModel: provider.defaultModel }),
		...(provider.isCurrent === undefined ? {} : { isCurrent: provider.isCurrent }),
		hasKey: true,
	};
}

async function probeHealth(base: string): Promise<boolean> {
	try {
		const response = await fetch(`${base.replace(/\/+$/, "")}/health`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		if (!response.ok) return false;
		const payload = (await response.json()) as { ok?: unknown };
		return payload.ok === true;
	} catch {
		return false;
	}
}

async function gatewayRunning(ctx: ApiContext): Promise<boolean> {
	if (ctx.gateway !== undefined) return ctx.gateway.running();
	const base = ctx.run.gatewayUrl;
	return base !== undefined && (await probeHealth(base));
}

/** A JSON object from a file, or undefined when the file is missing, empty or not a JSON object. */
async function readJsonObject(file: string, logger?: (message: string) => void): Promise<Record<string, unknown> | undefined> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		logger?.(`onboarding: cannot read ${file}: ${messageOf(error)}`);
		return undefined;
	}
	const body = withoutBom(text);
	if (body.trim().length === 0) return undefined;
	try {
		const parsed: unknown = JSON.parse(body);
		if (isRecord(parsed)) return parsed;
	} catch {
		// Fall through to the warning below.
	}
	logger?.(`onboarding: ${file} is not a JSON object; ignoring it`);
	return undefined;
}

/** Whether the project's gateway file already names at least one account. */
async function gatewayFileHasAccounts(cwd: string, logger?: (message: string) => void): Promise<boolean> {
	const raw = await readJsonObject(join(cwd, ".anvil", "gateway.json"), logger);
	return raw !== undefined && Array.isArray(raw.accounts) && raw.accounts.length > 0;
}

/** The outside agents the project's own `.anvil/config.json` already configures. */
async function configuredAgents(cwd: string, logger?: (message: string) => void): Promise<Set<string>> {
	const raw = await readJsonObject(join(cwd, ".anvil", "config.json"), logger);
	if (raw === undefined || !isRecord(raw.agents)) return new Set();
	return new Set(Object.keys(raw.agents));
}

/**
 * Whether the workspace configures an outside agent whose command is on PATH, which makes it usable
 * without a model of its own. Reads the same merged configuration a run reads (the user's file with
 * the project's laid over it); a missing, unreadable or invalid file counts as no agent.
 */
async function hasReadyConfiguredAgent(ctx: ApiContext): Promise<boolean> {
	let agents: Awaited<ReturnType<typeof loadConfig>>["config"]["agents"];
	try {
		const { config } = await loadConfig(ctx.cwd, ctx.home === undefined ? {} : { homeDir: ctx.home });
		agents = config.agents;
	} catch (error) {
		ctx.logger?.(`onboarding: cannot read the agent configuration: ${messageOf(error)}`);
		return false;
	}
	return Object.values(agents ?? {}).some(
		(agent) => typeof agent.command === "string" && findCommandOnPath(agent.command) !== undefined,
	);
}

async function onboardingView(ctx: ApiContext): Promise<OnboardingView> {
	const discovered = await discover(ctx);
	const configured = await configuredAgents(ctx.cwd, ctx.logger);
	const running = await gatewayRunning(ctx);
	const hasAccounts = await gatewayFileHasAccounts(ctx.cwd, ctx.logger);
	const readyAgent = await hasReadyConfiguredAgent(ctx);
	const url = ctx.run.gatewayUrl;
	const project = ctx.projects?.currentView() ?? {
		id: projectId(ctx.cwd),
		name: basename(ctx.cwd) || ctx.cwd,
		path: ctx.cwd,
		lastOpenedAt: 0,
		isCurrent: true,
	};
	return {
		// A workspace with no accounts, no direct provider and no configured outside agent whose
		// command is on PATH still needs setup, even when a gateway another workspace started answers
		// at the same URL. A ready outside agent is enough to work without a model.
		needsSetup: !hasAccounts && ctx.run.provider === undefined && ctx.demo !== true && !readyAgent,
		gateway: {
			...(url === undefined ? {} : { url }),
			running,
			auto: ctx.gateway?.auto === true,
		},
		providers: discovered.map(providerView),
		agents: OUTSIDE_AGENT_PRESETS.map((preset) => ({
			name: preset.name,
			title: preset.title,
			installed: findCommandOnPath(preset.agent.command) !== undefined,
			configured: configured.has(preset.name),
		})),
		project,
	};
}

function stringArray(value: unknown, name: string): string[] {
	if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.length === 0)) {
		throw new HttpError(400, `${name} must be an array of strings`);
	}
	return value as string[];
}

/** Makes sure `.anvil/.gitignore` names every file that holds a key or belongs to this machine. */
async function ensureGitignore(cwd: string): Promise<void> {
	const file = join(cwd, ".anvil", ".gitignore");
	let text = "";
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const present = new Set(text.split(/\r?\n/).map((line) => line.trim()));
	const missing = GITIGNORE_ENTRIES.filter((entry) => !present.has(entry));
	if (missing.length === 0) return;
	const base = text.length === 0 ? "" : text.endsWith("\n") ? text : `${text}\n`;
	await writeFileAtomic(file, `${base}${missing.join("\n")}\n`);
}

/**
 * Writes the chosen providers as gateway accounts (all of them pooled, or only the first when
 * `pool` is false), keeps any other accounts and the file's top-level settings, and adds the chosen
 * outside agents to the project config. With no providers and at least one agent, only the agents
 * are configured: the model, gateway and config.json are left as they are. Returns the model the
 * project now uses.
 */
async function apply(ctx: ApiContext, body: Record<string, unknown>): Promise<{ model: string }> {
	const providerIds = stringArray(body.providerIds, "providerIds");
	const agentNames = body.agents === undefined ? [] : stringArray(body.agents, "agents");
	if (providerIds.length === 0 && agentNames.length === 0) {
		throw new HttpError(400, "providerIds must name at least one provider unless agents names at least one agent");
	}
	const pool = body.pool === undefined ? true : body.pool;
	if (typeof pool !== "boolean") throw new HttpError(400, "pool must be a boolean");
	for (const name of agentNames) {
		if (outsideAgentPreset(name) === undefined) {
			throw new HttpError(
				400,
				`unknown agent "${name}"; known agents: ${OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ")}`,
			);
		}
	}
	const requestedModel = body.model;
	if (requestedModel !== undefined && (typeof requestedModel !== "string" || requestedModel.trim().length === 0)) {
		throw new HttpError(400, "model must be a non-empty string");
	}

	// setOutsideAgent reads, validates and writes the project config on its own.
	const applyAgents = async (): Promise<void> => {
		for (const name of agentNames) {
			const preset = outsideAgentPreset(name);
			if (preset === undefined) continue;
			try {
				await setOutsideAgent(ctx.cwd, name, {
					command: preset.agent.command,
					...(preset.agent.args === undefined ? {} : { args: preset.agent.args }),
				});
			} catch (error) {
				if (error instanceof ConfigError) throw new HttpError(400, error.message);
				throw error;
			}
		}
	};

	// Agents only: the workspace runs on the outside agents, so no model or gateway is configured.
	if (providerIds.length === 0) {
		await applyAgents();
		return { model: ctx.run.model };
	}

	// Discovery runs again here, never trusting a provider the client remembered from an earlier GET.
	const discovered = await discover(ctx);
	const byId = new Map(discovered.map((provider) => [provider.id, provider]));
	const selected: DiscoveredProvider[] = [];
	for (const id of providerIds) {
		const provider = byId.get(id);
		if (provider !== undefined && !selected.includes(provider)) selected.push(provider);
	}
	const first = selected[0];
	if (first === undefined) {
		throw new HttpError(400, `no discovered provider matches: ${providerIds.join(", ")}`);
	}
	// Pooling writes every selected provider; pool false keeps the choice to the first one selected.
	const accounts = accountsFromDiscovered(pool ? selected : [first]);

	const anvilDir = join(ctx.cwd, ".anvil");
	const gatewayFile = join(anvilDir, "gateway.json");
	const existingGateway = (await readJsonObject(gatewayFile, ctx.logger)) ?? {};

	// A new account replaces an old one with the same id; the rest of the file's accounts stay.
	const merged = new Map<string, Record<string, unknown>>();
	if (Array.isArray(existingGateway.accounts)) {
		for (const entry of existingGateway.accounts) {
			if (isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0) merged.set(entry.id, entry);
		}
	}
	for (const account of accounts) merged.set(account.id, account as unknown as Record<string, unknown>);
	const nextGateway: Record<string, unknown> = {
		...(existingGateway.route === undefined ? {} : { route: existingGateway.route }),
		...(existingGateway.cooldownSeconds === undefined ? {} : { cooldownSeconds: existingGateway.cooldownSeconds }),
		accounts: [...merged.values()],
		...(existingGateway.groups === undefined ? {} : { groups: existingGateway.groups }),
	};
	await writeFileAtomic(gatewayFile, `${JSON.stringify(nextGateway, null, 2)}\n`);
	await ensureGitignore(ctx.cwd);
	await applyAgents();

	const configFile = join(anvilDir, "config.json");
	let existingConfig: Record<string, unknown> = {};
	try {
		const text = await readFile(configFile, "utf8");
		const parsed: unknown = JSON.parse(withoutBom(text));
		if (!isRecord(parsed)) throw new Error("not a JSON object");
		existingConfig = parsed;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw new HttpError(400, `${configFile} is not a valid JSON object: ${messageOf(error)}`);
		}
	}
	const existingGatewayUrl =
		typeof existingConfig.gatewayUrl === "string" && existingConfig.gatewayUrl.length > 0 ? existingConfig.gatewayUrl : undefined;
	const gatewayUrl = existingGatewayUrl ?? ctx.run.gatewayUrl ?? DEFAULT_GATEWAY_URL;
	const chosenModel =
		(typeof requestedModel === "string" ? requestedModel.trim() : undefined) ??
		first.defaultModel ??
		first.models[0] ??
		selected.flatMap((provider) => provider.models)[0] ??
		ctx.run.model;
	// A brand-new workspace asks before edits and commands: the safe default until the person picks
	// another mode in the composer.
	const nextConfig = {
		...existingConfig,
		model: chosenModel,
		gatewayUrl,
		...(existingConfig.permission === undefined ? { permission: "approval-required" } : {}),
	};
	const configText = `${JSON.stringify(nextConfig, null, "\t")}\n`;
	try {
		parseConfig(configText, configFile);
	} catch (error) {
		if (error instanceof ConfigError) throw new HttpError(400, error.message);
		throw error;
	}
	await writeFileAtomic(configFile, configText);

	// Point the running server at what was just configured. A direct `provider` would shadow the
	// gateway, so it is cleared before the reload so the in-process gateway is allowed to start; if
	// no gateway ends up answering (auto-start off, port taken, invalid file), the provider is put
	// back so runs keep working the way they did before.
	const previousProvider = ctx.run.provider;
	if (previousProvider !== undefined) delete ctx.run.provider;
	if (ctx.run.gatewayUrl === undefined) ctx.run.gatewayUrl = gatewayUrl;
	ctx.run.model = chosenModel;
	await ctx.gateway?.reload();
	if (previousProvider !== undefined && !(await gatewayRunning(ctx))) ctx.run.provider = previousProvider;
	return { model: chosenModel };
}

export async function handleOnboarding(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	if (url.pathname === "/api/onboarding") {
		if (req.method !== "GET") return false;
		json(res, 200, await onboardingView(ctx));
		return true;
	}
	if (url.pathname === "/api/onboarding/apply") {
		if (req.method !== "POST") return false;
		const body = await readJson(req);
		const { model } = await apply(ctx, body);
		json(res, 200, { ok: true, onboarding: await onboardingView(ctx), model } satisfies ApplyOnboardingResult);
		return true;
	}
	return false;
}
