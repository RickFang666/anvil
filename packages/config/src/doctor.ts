/**
 * `anvil doctor`: what a workspace needs before a run works, checked one item at a time so a
 * failure names the thing to fix rather than surfacing later as a stack trace.
 */

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";
import { providerPreset } from "@anvil-agent/llm";
import { loadMcpConfig } from "@anvil-agent/mcp";
import { findSandbox, probeSandbox } from "@anvil-agent/sandbox";
import { type AnvilConfig, loadConfig } from "./config.ts";
import { agentRouteStatus, ROUTABLE_AGENTS } from "./route.ts";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
	name: string;
	status: CheckStatus;
	detail: string;
}

export interface DoctorOptions {
	cwd: string;
	env?: Record<string, string | undefined>;
	/** Where the user files live. Default: the home directory. */
	homeDir?: string;
	/** The gateway URL to check. Default: the config's `gatewayUrl`, else http://127.0.0.1:8787. */
	gatewayUrl?: string;
	/** Used to reach the gateway. Default: the global `fetch`. */
	fetchImpl?: typeof fetch;
	/** How long a network or subprocess check may take. Default: 3000 ms. */
	timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8787";
const GATEWAY_HINT = 'start one with `anvil gateway`, or set "gatewayUrl" in .anvil/config.json if it runs elsewhere';

/** Where the gateway should be: an explicit option wins over the config file, which wins over the default. */
function gatewayUrlOf(config: AnvilConfig, options: DoctorOptions): string {
	return (options.gatewayUrl ?? config.gatewayUrl ?? DEFAULT_GATEWAY_URL).replace(/\/+$/, "");
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function gitVersion(timeoutMs: number): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile("git", ["--version"], { timeout: timeoutMs }, (error, stdout) => {
			resolve(error === null ? String(stdout).trim() : undefined);
		});
	});
}

async function checkWorkspace(cwd: string): Promise<Check> {
	try {
		const stats = await stat(cwd);
		if (!stats.isDirectory()) return { name: "workspace", status: "fail", detail: `${cwd} is not a directory` };
		await access(cwd, constants.W_OK);
		return { name: "workspace", status: "ok", detail: `${cwd} is a writable directory` };
	} catch (error) {
		return { name: "workspace", status: "fail", detail: `cannot use ${cwd}: ${message(error)}` };
	}
}

/** Whether a gateway answers at the configured URL: its health route, then the models it serves. */
async function checkGateway(config: AnvilConfig, options: DoctorOptions, timeoutMs: number): Promise<Check> {
	const url = gatewayUrlOf(config, options);
	const fetchImpl = options.fetchImpl ?? fetch;
	let health: Response;
	try {
		health = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
	} catch {
		return { name: "gateway", status: "warn", detail: `no gateway at ${url}; ${GATEWAY_HINT}` };
	}
	if (!health.ok) {
		return { name: "gateway", status: "warn", detail: `gateway at ${url} answered HTTP ${health.status} on /health; ${GATEWAY_HINT}` };
	}
	let listed: Response;
	try {
		listed = await fetchImpl(`${url}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
	} catch {
		return { name: "gateway", status: "warn", detail: `gateway at ${url} answered /health but not /v1/models; ${GATEWAY_HINT}` };
	}
	if (!listed.ok) {
		return {
			name: "gateway",
			status: "warn",
			detail: `gateway at ${url} answered HTTP ${listed.status} on /v1/models; ${GATEWAY_HINT}`,
		};
	}
	let body: { data?: unknown };
	try {
		body = (await listed.json()) as { data?: unknown };
	} catch {
		return { name: "gateway", status: "warn", detail: `gateway at ${url} answered /v1/models with a body that is not JSON; ${GATEWAY_HINT}` };
	}
	const models = Array.isArray(body.data) ? body.data.length : 0;
	return { name: "gateway", status: "ok", detail: `gateway at ${url} answers /health and serves ${models} model(s)` };
}

/** Which of the agents `anvil route` knows already point at Anvil, read from their own configuration files. */
async function checkRoutes(options: DoctorOptions): Promise<Check> {
	const routed: string[] = [];
	const notRouted: string[] = [];
	for (const agent of ROUTABLE_AGENTS) {
		const status = await agentRouteStatus(agent.name, options.homeDir === undefined ? {} : { home: options.homeDir });
		(status.routed ? routed : notRouted).push(status.title);
	}
	if (routed.length === 0) {
		return {
			name: "routes",
			status: "warn",
			detail: `none routed; point one with \`anvil route claude --model <id>\` (${ROUTABLE_AGENTS.map((agent) => agent.name).join(", ")})`,
		};
	}
	return {
		name: "routes",
		status: "ok",
		detail: `routed to Anvil: ${routed.join(", ")}${notRouted.length === 0 ? "" : `; not routed: ${notRouted.join(", ")}`}`,
	};
}

async function checkModelAccess(
	config: AnvilConfig,
	options: DoctorOptions,
	timeoutMs: number,
): Promise<Check> {
	const env = options.env ?? process.env;
	if (config.provider !== undefined) {
		const preset = providerPreset(config.provider);
		if (preset === undefined) return { name: "model", status: "fail", detail: `unknown provider ${config.provider}` };
		return env[preset.apiKeyEnv] === undefined || env[preset.apiKeyEnv] === ""
			? { name: "model", status: "fail", detail: `${preset.apiKeyEnv} is not set, so ${preset.id} cannot be reached` }
			: { name: "model", status: "ok", detail: `${preset.id} (${preset.protocol}), key in ${preset.apiKeyEnv}` };
	}
	const url = gatewayUrlOf(config, options);
	const fetchImpl = options.fetchImpl ?? fetch;
	try {
		const response = await fetchImpl(`${url}/v1/models`, { signal: AbortSignal.timeout(timeoutMs) });
		if (!response.ok) return { name: "model", status: "warn", detail: `gateway at ${url} answered ${response.status}` };
		const body = (await response.json()) as { data?: unknown[] };
		return { name: "model", status: "ok", detail: `gateway at ${url} serves ${body.data?.length ?? 0} model(s)` };
	} catch {
		return {
			name: "model",
			status: "warn",
			detail: `no gateway at ${url}; start one with \`anvil gateway\` or set "provider" in .anvil/config.json`,
		};
	}
}

export async function runDoctor(options: DoctorOptions): Promise<Check[]> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const [major, minor] = process.versions.node.split(".").map(Number);
	const checks: Check[] = [
		{
			name: "node",
			status: major > 22 || (major === 22 && minor >= 17) ? "ok" : "fail",
			detail: `${process.versions.node} (anvil needs 22.17 or newer)`,
		},
		await checkWorkspace(options.cwd),
	];

	let config: AnvilConfig = {};
	try {
		const loaded = await loadConfig(options.cwd, {
			...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
		});
		config = loaded.config;
		checks.push({
			name: "config",
			status: "ok",
			detail: loaded.sources.length === 0 ? "no config file; built-in defaults apply" : loaded.sources.join(", "),
		});
	} catch (error) {
		checks.push({ name: "config", status: "fail", detail: message(error) });
	}

	checks.push(await checkGateway(config, options, timeoutMs));
	checks.push(await checkModelAccess(config, options, timeoutMs));
	checks.push(await checkRoutes(options));

	const git = await gitVersion(timeoutMs);
	checks.push(
		git === undefined
			? { name: "git", status: "warn", detail: "git was not found; worktree delegation needs it" }
			: { name: "git", status: "ok", detail: git },
	);

	const sandbox = await probeSandbox(findSandbox(), { timeoutMs });
	checks.push(
		sandbox.kind === "none"
			? {
					name: "sandbox",
					status: "warn",
					detail: `${sandbox.reason ?? "no sandbox is available"}; --sandbox auto leaves commands with your own permissions`,
				}
			: { name: "sandbox", status: "ok", detail: `${sandbox.kind} through ${sandbox.program}` },
	);

	try {
		const loaded = await loadMcpConfig({
			cwd: options.cwd,
			...(options.homeDir === undefined ? {} : { userFile: join(options.homeDir, ".anvil", "mcp.json") }),
		});
		checks.push(
			loaded.failures.length > 0
				? { name: "mcp", status: "warn", detail: loaded.failures.join("; ") }
				: { name: "mcp", status: "ok", detail: `${loaded.servers.length} server(s) configured` },
		);
	} catch (error) {
		checks.push({ name: "mcp", status: "warn", detail: message(error) });
	}

	return checks;
}

/** One line per check, statuses aligned. */
export function formatChecks(checks: readonly Check[]): string {
	const width = Math.max(...checks.map((check) => check.name.length));
	return checks.map((check) => `${check.status.padEnd(4, " ")}  ${check.name.padEnd(width, " ")}  ${check.detail}`).join("\n");
}

/** True when at least one check failed. Warnings do not fail a run. */
export function hasFailure(checks: readonly Check[]): boolean {
	return checks.some((check) => check.status === "fail");
}
