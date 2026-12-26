#!/usr/bin/env node
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createAcpAgent, serveAcp } from "@anvil-agent/acp";
import { parseAnswer, renderQuestion, type Asker } from "@anvil-agent/ask";
import {
	OUTSIDE_AGENT_PRESETS,
	installOutsideAgent,
	outsideAgentPreset,
	probeOutsideAgent,
	signInToOutsideAgent,
} from "@anvil-agent/acp-client";
import { type AnvilConfig, commandsDir, discoveredSources, fetchPriceSource, formatChecks, hasFailure, initProject, loadCommands, loadConfig, PRICE_SOURCE_URL, priceTableFile, readPriceTable, renderCommand, restoreAgent, routeAgent, ROUTABLE_AGENTS, routableAgent, runDoctor, setOutsideAgent, writePriceTable, type PriceTable, type PromptCommand } from "@anvil-agent/config";
import { diffCheckpoints, type CheckpointStore, checkpointDir, createCheckpointStore } from "@anvil-agent/checkpoints";
import {
	defaultAccounts,
	isRouteStrategy,
	loadAccounts,
	loadGatewayFile,
	quotaWindowName,
	ROUTE_STRATEGIES,
	saveLoginRecord,
	signIn,
	startGateway,
	type AccountQuota,
	type DeviceCode,
	type PoolView,
	type QuotaState,
	type TokenRefresh,
	type UsageSnapshot,
} from "@anvil-agent/gateway";
import { isUpstreamProtocol, mergePriceCatalogs, mergeProviderOptions, priceTokens, pricesFromSource, PROVIDER_PRESETS, providerPreset, type CanonicalProviderOptions, type ImageContent } from "@anvil-agent/llm";
import { probeLspServer } from "@anvil-agent/lsp";
import { createMcpServer, JSON_RPC_INVALID_PARAMS, RpcError, serveStdio, type McpServerPrompt, type McpServerResource, type McpServerResourceTemplate } from "@anvil-agent/mcp";
import { cancelJob, finishJob, jobFile, jobLog, jobsDir, listJobs, newJobId, readJob, readJobLog, startJob, viewOf } from "@anvil-agent/jobs";
import { applyPolicy, createPolicy, isPermissionMode, type PermissionMode } from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { SandboxUnavailableError } from "@anvil-agent/sandbox";
import {
	addScheduleEntry,
	isDue,
	isEnabled,
	nextRunAt,
	readSchedule,
	readScheduleState,
	recordScheduleRun,
	removeScheduleEntry,
	scheduleFile,
} from "@anvil-agent/schedule";
import { runPrompt, type RunBudget, type RunModelCost, type RunOptions, type RunResult } from "@anvil-agent/server";
import { loadSubagents, subagentsDir } from "@anvil-agent/subagents";
import { startUi } from "@anvil-agent/ui";
import { runOutsideAgent } from "../src/agents-run.ts";
import { runShip } from "../src/ship.ts";
import { CHAT_COMMANDS, chat } from "../src/chat.ts";
import { runDemo } from "../src/demo.ts";
import { discoverCommand } from "../src/discover.ts";
import { auditCommand, policyCommand } from "../src/audit.ts";
import { eventFileFor, importSession, listDelegations, listSessions, loadExport, parseImport, readEvents, renderJson, renderMarkdown, resolveSessionFile, searchSessions, transcriptUsage, watchDelegations, createSessionTools, type DelegationRecord, type TranscriptUsage } from "@anvil-agent/session";
import { createWorkspace, createWorkspaceTools, readImageFile } from "@anvil-agent/tools";
import { renderTodos, todoSummary, todosFromMessages } from "@anvil-agent/todo";

const VERSION = "0.2.0";

const USAGE = `anvil - agent kernel with a protocol-translating model gateway

Usage:
  anvil demo [--ui [--port 8788] [--open]]
  anvil gateway [--port 8787] [--host 127.0.0.1] [--upstream http://127.0.0.1:8799]
              [--cwd <dir>] [--accounts <file>] [--usage-file <file>] [--no-usage-file]
              [--tokens-file <file>] [--no-tokens-file]
              [--route order|round-robin|least-used|weighted] [--cooldown <seconds>]
  anvil login <account> [--cwd <dir>] [--accounts <file>] [--tokens-file <file>] [--json]
  anvil usage [--cwd <dir>] [--gateway http://127.0.0.1:8787] [--json]
  anvil pool [--cwd <dir>] [--gateway http://127.0.0.1:8787] [--refresh] [--id <account>] [--json]
  anvil run --cwd <dir> --prompt "<text>" [--gateway http://127.0.0.1:8787] [--provider <id>]
              [--model mock-anthropic] [--protocol anthropic-messages|openai-chat-completions|openai-responses|gemini-generate-content|bedrock-converse|cohere-chat|mistral-chat]
              [--session-dir <dir>] [--resume <id|file>] [--fork <id|file>] [--fork-entry <id>]
              [--title <text>] [--no-events] [--no-memory] [--no-skills] [--no-extensions]
              [--no-codemode] [--no-todos] [--no-ask] [--no-compaction] [--context-window <tokens>] [--keep-recent <tokens>]
              [--no-deferral] [--no-prompt-cache] [--cache-ttl short|long] [--no-delegate] [--no-mcp] [--no-lsp]
              [--no-lsp-follow] [--no-checkpoints] [--budget-tokens <tokens>] [--budget-cost <usd>]
              [--max-retries <n>] [--no-retry] [--no-hooks] [--no-web] [--image <file>]
              [--cost-input <usd-per-million>] [--cost-output <usd-per-million>]
              [--permission read-only|plan|approval-required|auto-edit|full-access]
              [--permission-ceiling read-only|plan|approval-required|auto-edit|full-access]
              [--sandbox off|auto|required]
              [--thinking enabled|disabled] [--thinking-budget <tokens>] [--safe-prompt true|false]
              [--random-seed <n>] [--parallel-tool-calls true|false] [--cached-content <name>]
              [--background]
  anvil jobs [--cwd <dir>] [--json]
  anvil jobs logs <id> [--cwd <dir>] [--follow]
  anvil jobs cancel <id> [--cwd <dir>]
  anvil jobs wait <id> [--cwd <dir>] [--timeout <seconds>] [--json]
  anvil schedule [--cwd <dir>] [--json]
  anvil schedule add <id> --every <15m> --prompt "<text>" [--model <id>] [--permission <mode>] [--cwd <dir>]
  anvil schedule remove <id> [--cwd <dir>]
  anvil schedule run [--cwd <dir>] [--now <iso>] [--loop] [--json]
  anvil chat [--cwd <dir>] [--gateway http://127.0.0.1:8787] [--provider <id>]
              [--model mock-anthropic]
              [--protocol anthropic-messages|openai-chat-completions|openai-responses|gemini-generate-content|bedrock-converse|cohere-chat|mistral-chat] [--session-dir <dir>]
              [--resume <id|file>] [--title <text>] [--no-events] [--no-memory] [--no-skills]
              [--no-extensions] [--no-codemode] [--no-todos] [--no-ask] [--no-compaction] [--context-window <tokens>]
              [--keep-recent <tokens>] [--no-deferral] [--no-prompt-cache] [--cache-ttl short|long]
              [--no-delegate] [--no-mcp] [--no-lsp] [--no-lsp-follow] [--budget-tokens <tokens>] [--budget-cost <usd>]
              [--max-retries <n>] [--no-retry] [--no-hooks] [--no-web] [--image <file>]
              [--cost-input <usd-per-million>] [--cost-output <usd-per-million>]
              [--permission read-only|plan|approval-required|auto-edit|full-access]
              [--permission-ceiling read-only|plan|approval-required|auto-edit|full-access]
              [--sandbox off|auto|required]
              [--thinking enabled|disabled] [--thinking-budget <tokens>] [--safe-prompt true|false]
              [--random-seed <n>] [--parallel-tool-calls true|false] [--cached-content <name>]
  anvil commands [--cwd <dir>] [--json]
  anvil subagents [--cwd <dir>] [--json]
  anvil sessions [--cwd <dir>] [--session-dir <dir>] [--json]
  anvil search <text> [--cwd <dir>] [--session-dir <dir>] [--limit <n>] [--json]
  anvil events <id|file> [--cwd <dir>] [--session-dir <dir>] [--type <event.type>] [--json]
  anvil delegations [id|file] [--cwd <dir>] [--session-dir <dir>] [--json]
  anvil todos [id|file] [--cwd <dir>] [--session-dir <dir>] [--json]
  anvil watch [id|file] [--cwd <dir>] [--session-dir <dir>] [--interval <ms>] [--timeout <seconds>] [--json]
  anvil export <id|file> [--cwd <dir>] [--session-dir <dir>] [--format markdown|json] [--json]
              [--entry <id>] [--no-events] [--out <file>]
  anvil import <file> [--cwd <dir>] [--session-dir <dir>] [--no-events] [--json]
  anvil checkpoints [--cwd <dir>] [--session <id>] [--session-dir <dir>] [--json]
  anvil diff [--cwd <dir>] [--session <id>] [--session-dir <dir>] [--json]
  anvil ship [<session>] [--cwd <dir>] [--worktree <dir>] [--message <text>] [--title <text>] [--body <text>]
              [--base <branch>] [--no-push] [--dry-run] [--session-dir <dir>]
  anvil undo [--cwd <dir>] [--session <id>] [--session-dir <dir>] [--id <n>]
  anvil ui [--cwd <dir>] [--port 8788] [--host 127.0.0.1] [--token <token>] [--pair] [--assets <dir>] [--gateway http://127.0.0.1:8787]
          [--provider <id>] [--model mock-anthropic] [--permission read-only|plan|approval-required|auto-edit|full-access]
  anvil mcp [--cwd <dir>] [--session-dir <dir>] [--permission read-only|plan|approval-required|auto-edit|full-access]
          [--no-sessions] [--no-commands]
  anvil acp [--cwd <dir>] [--gateway http://127.0.0.1:8787] [--provider <id>] [--model mock-anthropic]
          [--protocol anthropic-messages|openai-chat-completions|openai-responses|gemini-generate-content|bedrock-converse|cohere-chat|mistral-chat] [--session-dir <dir>]
          [--permission read-only|plan|approval-required|auto-edit|full-access]
          [--permission-ceiling read-only|plan|approval-required|auto-edit|full-access]
  anvil providers
  anvil prices [--cwd <dir>] [--sync] [--source <url>] [--provider <id[,id]>] [--json]
  anvil agents [--cwd <dir>] [--json]
  anvil agents run <name> --prompt "<text>" [--cwd <dir>] [--permission <mode>] [--session-dir <dir>] [--no-events]
  anvil agents add <preset> [--as <name>] [--cwd <dir>]
  anvil agents install <preset>
  anvil agents login <preset>
  anvil agents check [name] [--cwd <dir>] [--json]
  anvil lsp [--cwd <dir>] [--json]
  anvil route <claude|codex|gemini|opencode> [--gateway http://127.0.0.1:8787] [--model <id>] [--home <dir>] [--restore]
  anvil config [--cwd <dir>] [--json]
  anvil discover [--json] [--home <dir>] [--import] [--id <id>] [--cwd <dir>]
  anvil init [--cwd <dir>] [--home <dir>] [--discover] [--no-discover]
  anvil doctor [--cwd <dir>] [--gateway http://127.0.0.1:8787] [--json]
  anvil audit [--cwd <dir>] [--session <id|file>] [--since <iso|Nd|Nh>] [--session-dir <dir>] [--json] [--fail-on-deny]
  anvil policy templates [--json]
  anvil policy init --template <id> [--template <id>...] [--cwd <dir>] [--replace] [--json]
  anvil policy test --tool <name> [--path <path>] [--command <cmd>] [--mode <mode>] [--cwd <dir>] [--home <dir>] [--json] [--fail-on-deny]

Global flags:
  --debug    print the stack as well when a command refuses to run (or set ANVIL_DEBUG=1)
`;

function parseArgs(argv: readonly string[]): {
	command: string | undefined;
	positionals: string[];
	flags: Record<string, string>;
	/** Every value a flag was given, in order, for the flags that may repeat. */
	repeated: Record<string, string[]>;
} {
	const flags: Record<string, string> = {};
	const repeated: Record<string, string[]> = {};
	const positionals: string[] = [];
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg.startsWith("--")) {
			const name = arg.slice(2);
			const next = argv[index + 1];
			if (next === undefined || next.startsWith("--")) {
				flags[name] = "true";
			} else {
				flags[name] = next;
				repeated[name] = [...(repeated[name] ?? []), next];
				index++;
			}
			continue;
		}
		positionals.push(arg);
	}
	return { command: positionals[0], positionals, flags, repeated };
}

function sessionDirOf(flags: Record<string, string>): string {
	const dir = flags["session-dir"];
	return dir === undefined ? join(resolve(flags.cwd ?? process.cwd()), ".anvil", "sessions") : resolve(dir);
}

function modeFlag(flags: Record<string, string>, name: string): PermissionMode | undefined {
	const value = flags[name];
	if (value === undefined) return undefined;
	if (!isPermissionMode(value)) throw new Error(`unknown --${name} ${value}`);
	return value;
}

function cacheTtlFlag(flags: Record<string, string>): "short" | "long" | undefined {
	const value = flags["cache-ttl"];
	if (value === undefined) return undefined;
	if (value !== "short" && value !== "long") throw new Error(`invalid --cache-ttl ${value}`);
	return value;
}

function sandboxFlag(flags: Record<string, string>, config: AnvilConfig): "off" | "auto" | "required" | undefined {
	const value = flags.sandbox ?? config.sandbox;
	if (value === undefined) return undefined;
	if (value !== "off" && value !== "auto" && value !== "required") throw new Error(`invalid --sandbox ${value}`);
	return value;
}

function booleanFlag(flags: Record<string, string>, name: string): boolean | undefined {
	const value = flags[name];
	if (value === undefined) return undefined;
	if (value !== "true" && value !== "false") throw new Error(`invalid --${name} ${value}; expected true or false`);
	return value === "true";
}

/** The per-protocol settings the flags ask for; a protocol that has none of them ignores them. */
function providerOptionsFlags(flags: Record<string, string>): CanonicalProviderOptions | undefined {
	const thinking = flags.thinking;
	if (thinking !== undefined && thinking !== "enabled" && thinking !== "disabled") {
		throw new Error(`invalid --thinking ${thinking}; expected enabled or disabled`);
	}
	const thinkingBudget = flags["thinking-budget"];
	if (thinkingBudget !== undefined && !/^\d+$/.test(thinkingBudget)) {
		throw new Error(`invalid --thinking-budget ${thinkingBudget}`);
	}
	const safePrompt = booleanFlag(flags, "safe-prompt");
	const randomSeed = flags["random-seed"];
	if (randomSeed !== undefined && !/^\d+$/.test(randomSeed)) throw new Error(`invalid --random-seed ${randomSeed}`);
	const parallelToolCalls = booleanFlag(flags, "parallel-tool-calls");
	const cachedContent = flags["cached-content"];
	const cohere = {
		...(thinking === undefined ? {} : { thinking: thinking === "enabled" }),
		...(thinkingBudget === undefined ? {} : { thinkingTokenBudget: Number(thinkingBudget) }),
	};
	const mistral = {
		...(safePrompt === undefined ? {} : { safePrompt }),
		...(randomSeed === undefined ? {} : { randomSeed: Number(randomSeed) }),
		...(parallelToolCalls === undefined ? {} : { parallelToolCalls }),
	};
	const gemini = { ...(cachedContent === undefined ? {} : { cachedContent }) };
	const options: CanonicalProviderOptions = {
		...(Object.keys(cohere).length === 0 ? {} : { cohere }),
		...(Object.keys(mistral).length === 0 ? {} : { mistral }),
		...(Object.keys(gemini).length === 0 ? {} : { gemini }),
	};
	return Object.keys(options).length === 0 ? undefined : options;
}

function budgetFlags(flags: Record<string, string>): RunBudget | undefined {
	const tokens = flags["budget-tokens"];
	if (tokens !== undefined && !/^\d+$/.test(tokens)) throw new Error(`invalid --budget-tokens ${tokens}`);
	const cost = flags["budget-cost"];
	if (cost !== undefined && !/^\d+(\.\d+)?$/.test(cost)) throw new Error(`invalid --budget-cost ${cost}`);
	if (tokens === undefined && cost === undefined) return undefined;
	return {
		...(tokens === undefined ? {} : { maxTokens: Number(tokens) }),
		...(cost === undefined ? {} : { maxCostUsd: Number(cost) }),
	};
}

function modelCostFlags(flags: Record<string, string>): RunModelCost | undefined {
	const input = flags["cost-input"];
	if (input !== undefined && !/^\d+(\.\d+)?$/.test(input)) throw new Error(`invalid --cost-input ${input}`);
	const output = flags["cost-output"];
	if (output !== undefined && !/^\d+(\.\d+)?$/.test(output)) throw new Error(`invalid --cost-output ${output}`);
	if (input === undefined && output === undefined) return undefined;
	return { input: Number(input ?? 0), output: Number(output ?? 0) };
}

async function gateway(flags: Record<string, string>): Promise<void> {
	const port = Number(flags.port ?? "8787");
	if (!Number.isInteger(port) || port < 0) throw new Error(`invalid --port ${flags.port}`);
	const routeFlag = flags.route;
	if (routeFlag !== undefined && !isRouteStrategy(routeFlag)) {
		throw new Error(`invalid --route ${routeFlag}; expected ${ROUTE_STRATEGIES.join(", ")}`);
	}
	const cooldownFlag = flags.cooldown;
	if (cooldownFlag !== undefined && !/^\d+(\.\d+)?$/.test(cooldownFlag)) throw new Error(`invalid --cooldown ${cooldownFlag}`);
	const cwd = resolve(flags.cwd ?? process.cwd());
	const upstream = flags.upstream ?? "http://127.0.0.1:8799";
	const accountsPath = flags.accounts === undefined ? join(cwd, ".anvil", "gateway.json") : resolve(flags.accounts);
	// The accounts file may also carry the pool's route and cooldown; a flag still wins over the file.
	const fromFile = flags.accounts !== undefined || existsSync(accountsPath);
	const file = fromFile ? await loadGatewayFile(accountsPath) : undefined;
	const accounts = file?.accounts ?? defaultAccounts(upstream);
	const route = routeFlag ?? file?.route;
	const cooldown = cooldownFlag ?? (file?.cooldownSeconds === undefined ? undefined : String(file.cooldownSeconds));
	const usageFile =
		flags["no-usage-file"] === "true"
			? undefined
			: flags["usage-file"] === undefined
				? join(cwd, ".anvil", "gateway-usage.jsonl")
				: resolve(flags["usage-file"]);
	const tokensFile =
		flags["no-tokens-file"] === "true"
			? undefined
			: flags["tokens-file"] === undefined
				? join(cwd, ".anvil", "gateway-tokens.json")
				: resolve(flags["tokens-file"]);
	const { url } = await startGateway({
		port,
		...(flags.host === undefined ? {} : { host: flags.host }),
		accounts,
		...(usageFile === undefined ? {} : { usageFile }),
		...(tokensFile === undefined ? {} : { tokensFile }),
		...(route === undefined ? {} : { strategy: route }),
		...(cooldown === undefined ? {} : { cooldownMs: Number(cooldown) * 1000 }),
		...(file?.groups === undefined ? {} : { groups: file.groups }),
		// A file-backed gateway re-reads its accounts on `POST /admin/reload`, so the console applies an edit live.
		...(fromFile
			? {
					reload: async () => {
						const next = await loadGatewayFile(accountsPath);
						// A flag the gateway was started with still wins over what the file says after an edit.
						const nextRoute = routeFlag ?? next.route ?? "order";
						const nextCooldown = cooldownFlag !== undefined ? Number(cooldownFlag) : (next.cooldownSeconds ?? 30);
						// `groups` is always present so removing every group from the file clears the old ones.
						return { accounts: next.accounts, strategy: nextRoute, cooldownMs: nextCooldown * 1000, groups: next.groups ?? {} };
					},
				}
			: {}),
		logger: (message) => console.log(`[gateway] ${message}`),
	});
	console.log(`[gateway] listening on ${url}, upstream ${upstream}`);
	console.log(`[gateway] accounts: ${accounts.map((account) => `${account.id} (${account.protocol})`).join(", ")}`);
	console.log(`[gateway] pool: ${route ?? "order"}${cooldown === undefined ? "" : `, cooldown ${cooldown}s`}`);
	if (fromFile) console.log("[gateway] reload: POST /admin/reload re-reads the accounts file");
	const aliases = accounts.flatMap((account) =>
		Object.entries(account.aliases ?? {}).map(([name, model]) => `${name} -> ${model} (${account.id})`),
	);
	if (aliases.length > 0) console.log(`[gateway] aliases: ${aliases.join(", ")}`);
	const groupNames = Object.keys(file?.groups ?? {});
	if (groupNames.length > 0) console.log(`[gateway] groups: ${groupNames.map((name) => `group/${name}`).join(", ")}`);
	const minting = accounts.filter((account) => account.tokenCommand !== undefined);
	if (minting.length > 0) console.log(`[gateway] token commands: ${minting.map((account) => account.id).join(", ")}`);
	const signingIn = accounts.filter((account) => account.login !== undefined);
	if (signingIn.length > 0) {
		console.log(`[gateway] sign in with: ${signingIn.map((account) => `anvil login ${account.id}`).join(", ")}`);
	}
	console.log(`[gateway] usage ledger: ${usageFile ?? "in memory"}`);
	console.log(`[gateway] token file: ${tokensFile ?? "in memory"}`);
	const quotas = accounts.flatMap((account) =>
		account.quota === undefined ? [] : [`${account.id} ${quotaText(account.quota)}`],
	);
	if (quotas.length > 0) console.log(`[gateway] quotas: ${quotas.join(", ")}`);
}

/** What an account may spend in one window, in a few words. */
function quotaText(quota: AccountQuota): string {
	const limits = [
		...(quota.maxTokens === undefined ? [] : [`${quota.maxTokens} tokens`]),
		...(quota.maxRequests === undefined ? [] : [`${quota.maxRequests} requests`]),
	];
	return `${limits.join(" and ")} per ${quotaWindowName(quota.windowMs)}`;
}

/** What an account has spent of its quota in the window it is in, in a few words. */
function quotaCell(state: QuotaState | undefined): string {
	if (state === undefined) return "-";
	const parts = [
		...(state.maxTokens === undefined ? [] : [`${state.tokens}/${state.maxTokens} tok`]),
		...(state.maxRequests === undefined ? [] : [`${state.requests}/${state.maxRequests} req`]),
	];
	return `${parts.join(", ")}${state.spent ? " spent" : ""}`;
}

/** The budget a run may spend: a flag wins over the config file, field by field. */
function budgetOf(flags: Record<string, string>, config: AnvilConfig): RunBudget | undefined {
	const fromFlags = budgetFlags(flags);
	const maxTokens = fromFlags?.maxTokens ?? config.budgetTokens;
	const maxCostUsd = fromFlags?.maxCostUsd ?? config.budgetCost;
	if (maxTokens === undefined && maxCostUsd === undefined) return undefined;
	return {
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(maxCostUsd === undefined ? {} : { maxCostUsd }),
	};
}

/** The price of the model's tokens: a flag wins over the config file, field by field. */
function modelCostOf(flags: Record<string, string>, config: AnvilConfig): RunModelCost | undefined {
	const fromFlags = modelCostFlags(flags);
	const input = fromFlags?.input ?? config.costInput;
	const output = fromFlags?.output ?? config.costOutput;
	if (input === undefined && output === undefined) return undefined;
	return { input: input ?? 0, output: output ?? 0 };
}

/** The images `--image` names, read up front so a path that cannot serve one refuses in a line. */
async function imagesOf(repeated: Record<string, string[]>): Promise<ImageContent[] | undefined> {
	const paths = repeated.image ?? [];
	if (paths.length === 0) return undefined;
	return Promise.all(paths.map((path) => readImageFile(resolve(path))));
}

/**
 * Everything `anvil run` and `anvil chat` share: where to talk, what to load, what may be spent.
 * A flag beats the project's `.anvil/config.json`, which beats the user's.
 */
async function runOptionsOf(
	flags: Record<string, string>,
	repeated: Record<string, string[]> = {},
): Promise<Omit<RunOptions, "prompt">> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const { config } = await loadConfig(cwd);
	const prices = mergePriceCatalogs((await readPriceTable(priceTableFile(cwd)))?.prices, config.prices);
	const protocol = flags.protocol ?? config.protocol;
	if (protocol !== undefined && !isUpstreamProtocol(protocol)) {
		throw new Error(`unknown --protocol ${protocol}`);
	}
	const provider = flags.provider ?? config.provider;
	if (provider !== undefined && providerPreset(provider) === undefined) {
		throw new Error(`unknown --provider ${provider}`);
	}
	const contextWindow = flags["context-window"] ?? config.contextWindow?.toString();
	if (contextWindow !== undefined && !/^\d+$/.test(contextWindow)) {
		throw new Error(`invalid --context-window ${contextWindow}`);
	}
	const keepRecent = flags["keep-recent"] ?? config.keepRecent?.toString();
	if (keepRecent !== undefined && !/^\d+$/.test(keepRecent)) {
		throw new Error(`invalid --keep-recent ${keepRecent}`);
	}
	const compaction =
		flags["no-compaction"] === "true" || config.compaction === false
			? false
			: keepRecent === undefined
				? undefined
				: { keepRecentTokens: Number(keepRecent) };
	const permission = modeFlag(flags, "permission") ?? config.permission;
	const ceiling = modeFlag(flags, "permission-ceiling") ?? config.permissionCeiling;
	const sandbox = sandboxFlag(flags, config);
	const cacheTtl = cacheTtlFlag(flags) ?? config.cacheTtl;
	const promptCache =
		flags["no-prompt-cache"] === "true" || config.promptCache === false
			? false
			: cacheTtl === undefined
				? undefined
				: { retention: cacheTtl };
	const off = (name: string, fromConfig: boolean | undefined): boolean | undefined =>
		flags[name] === "true" ? false : fromConfig;
	const maxRetries = flags["max-retries"] ?? config.maxRetries?.toString();
	if (maxRetries !== undefined && !/^\d+$/.test(maxRetries)) {
		throw new Error(`invalid --max-retries ${maxRetries}`);
	}
	const retry =
		flags["no-retry"] === "true" ? false : maxRetries === undefined ? undefined : { maxRetries: Number(maxRetries) };
	const gatewayUrl = flags.gateway ?? config.gatewayUrl ?? (provider === undefined ? "http://127.0.0.1:8787" : undefined);
	const hooks = flags["no-hooks"] === "true" ? false : config.hooks;
	const providerOptions = mergeProviderOptions(config.providerOptions, providerOptionsFlags(flags));
	const model = flags.model ?? config.model ?? "mock-anthropic";
	const images = await imagesOf(repeated);
	return {
		cwd,
		...(images === undefined ? {} : { images }),
		...(gatewayUrl === undefined ? {} : { gatewayUrl }),
		...(provider === undefined ? {} : { provider }),
		model,
		...(protocol === undefined ? {} : { protocol }),
		...(permission === undefined ? {} : { permissionMode: permission }),
		...(ceiling === undefined ? {} : { permissionCeiling: ceiling }),
		...(sandbox === undefined ? {} : { sandbox }),
		...(contextWindow === undefined ? {} : { contextWindow: Number(contextWindow) }),
		...(flags["session-dir"] === undefined ? {} : { sessionDir: resolve(flags["session-dir"]) }),
		...(flags.resume === undefined ? {} : { resume: flags.resume }),
		...(flags.fork === undefined ? {} : { fork: flags.fork }),
		...(flags["fork-entry"] === undefined ? {} : { forkEntry: flags["fork-entry"] }),
		...(flags.title === undefined ? {} : { title: flags.title }),
		events: off("no-events", config.events),
		memory: off("no-memory", config.memory),
		skills: off("no-skills", config.skills),
		extensions: off("no-extensions", config.extensions),
		web: flags["no-web"] === "true" ? false : config.web,
		codemode: off("no-codemode", config.codemode),
		todos: off("no-todos", config.todos),
		ask: off("no-ask", config.ask),
		...(compaction === undefined ? {} : { compaction }),
		deferTools: off("no-deferral", config.deferTools),
		...(promptCache === undefined ? {} : { promptCache }),
		...(budgetOf(flags, config) === undefined ? {} : { budget: budgetOf(flags, config) }),
		...(modelCostOf(flags, config) === undefined ? {} : { modelCost: modelCostOf(flags, config) }),
		...(Object.keys(prices).length === 0 ? {} : { prices }),
		...(providerOptions === undefined ? {} : { providerOptions }),
		delegate: off("no-delegate", config.delegate),
		mcp: off("no-mcp", config.mcp),
		checkpoints: off("no-checkpoints", undefined),
		...(retry === undefined ? {} : { retry }),
		...(hooks === undefined ? {} : { hooks }),
		...(config.rules === undefined ? {} : { rules: config.rules }),
		...(config.agents === undefined ? {} : { agents: config.agents }),
		lsp:
			flags["no-lsp"] === "true" || config.lsp === undefined
				? false
				: { servers: config.lsp, ...(flags["no-lsp-follow"] === "true" ? { follow: false } : {}) },
	};
}

/** The person at the terminal answers what the run asks; a pipe or a background job has nobody to ask. */
function terminalAsker(): { ask: Asker; close: () => void } | undefined {
	if (process.stdin.isTTY !== true) return undefined;
	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	const pending: ((answer: string | undefined) => void)[] = [];
	let closed = false;
	rl.on("close", () => {
		closed = true;
		for (const finish of pending.splice(0)) finish(undefined);
	});
	const ask: Asker = async (request) => {
		if (closed) return undefined;
		const line = await new Promise<string | undefined>((resolve) => {
			let settled = false;
			const finish = (answer: string | undefined): void => {
				if (settled) return;
				settled = true;
				const index = pending.indexOf(finish);
				if (index >= 0) pending.splice(index, 1);
				resolve(answer);
			};
			pending.push(finish);
			rl.question(`\n[anvil] ${renderQuestion(request)}\n> `, (answer) => finish(answer));
		});
		return line === undefined ? undefined : parseAnswer(request, line);
	};
	return { ask, close: () => rl.close() };
}

/**
 * A run with neither `provider` nor a reachable gateway fails on its first request with a bare
 * `fetch failed`. Say in one line what is missing before anything starts.
 */
async function requireModel(options: Omit<RunOptions, "prompt">): Promise<void> {
	if (options.provider !== undefined || options.gatewayUrl === undefined) return;
	const url = `${options.gatewayUrl.replace(/\/+$/, "")}/health`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
		if (response.ok) return;
	} catch {
		// Not answering is the case this message is for.
	}
	throw new Error(
		`no model configured: no gateway answers at ${options.gatewayUrl}. Start one with \`anvil gateway --upstream <url>\`, set "provider" in .anvil/config.json, pass --provider, or run \`anvil demo\` for a turn with no key`,
	);
}

async function runTurn(flags: Record<string, string>, repeated: Record<string, string[]>): Promise<RunResult | undefined> {
	const prompt = flags.prompt;
	if (prompt === undefined || prompt === "true") throw new Error("--prompt is required");
	const options = await runOptionsOf(flags, repeated);
	await requireModel(options);
	const terminal = options.ask === false ? undefined : terminalAsker();
	const result = await runPrompt({
		...options,
		prompt,
		...(terminal === undefined ? {} : { onAsk: terminal.ask }),
		onTextDelta: (delta) => process.stdout.write(delta),
		onDomainEvent: (event) => {
			if (event.type === "todo.updated") console.error(`[todo] ${todoSummary(event.items)}`);
		},
		onEvent: (event) => {
			if (event.type === "tool_execution_start") console.error(`[tool] ${event.toolName}`);
			if (event.type === "tool_execution_end" && event.isError) {
				console.error(`[tool] ${event.toolName} failed`);
			}
		},
	})
		.catch((error: unknown) => {
			// A sandbox the mode demands and the machine lacks is a refusal to start, not a crash.
			if (!(error instanceof SandboxUnavailableError)) throw error;
			console.error(`[anvil] ${error.message}`);
			process.exitCode = 1;
			return undefined;
		})
		.finally(() => terminal?.close());
	if (result === undefined) return;
	console.log(`\n[anvil] session ${result.sessionId} -> ${result.sessionFile}`);
	if (result.resumed) console.error("[anvil] resumed an existing session");
	if (result.forkedFrom !== undefined) {
		console.error(`[anvil] forked from ${result.forkedFrom.sessionId} at ${result.forkedFrom.entryId ?? "leaf"}`);
	}
	if (result.eventsFile !== undefined) console.error(`[anvil] events -> ${result.eventsFile}`);
	if (result.memoryFiles.length > 0) console.error(`[anvil] memory: ${result.memoryFiles.join(", ")}`);
	if (result.skills.length > 0) console.error(`[anvil] skills: ${result.skills.join(", ")}`);
	if (result.extensions.length > 0) console.error(`[anvil] extensions: ${result.extensions.join(", ")}`);
	for (const failure of result.extensionFailures) console.error(`[anvil] extension problem: ${failure}`);
	if (result.worktrees.length > 0) console.error(`[anvil] worktrees: ${result.worktrees.join(", ")}`);
	if (result.mcpServers.length > 0) console.error(`[anvil] mcp servers: ${result.mcpServers.join(", ")}`);
	for (const failure of result.mcpFailures) console.error(`[anvil] mcp problem: ${failure}`);
	if (result.deferredTools.length > 0) {
		console.error(`[anvil] ${result.deferredTools.length} tool(s) deferred behind tool_search: ${result.deferredTools.join(", ")}`);
	}
	console.error(`[anvil] permission mode: ${result.permissionMode}`);
	if (result.sandbox !== "none") console.error(`[anvil] sandbox: ${result.sandbox}`);
	else if (flags.sandbox !== undefined && flags.sandbox !== "off" && result.sandboxReason !== undefined) {
		console.error(`[anvil] no sandbox: ${result.sandboxReason}`);
	}
	if (result.compactions > 0) console.error(`[anvil] compacted the transcript ${result.compactions} time(s)`);
	if (result.retries > 0) console.error(`[anvil] retried ${result.retries} provider request(s)`);
	for (const failure of result.hookFailures) console.error(`[anvil] hook problem: ${failure}`);
	if (result.budgetStop !== undefined) {
		const { limit, spent, limitValue } = result.budgetStop;
		const unit = limit === "tokens" ? "tokens" : "USD";
		console.error(`[anvil] budget reached: spent ${spent} ${unit} of ${limitValue} ${unit}`);
	}
	for (const denial of result.permissionDenials) {
		console.error(`[anvil] denied ${denial.tool} (${denial.effect}): ${denial.reason}`);
	}
	const { usage } = result;
	console.error(
		`[anvil] tokens: ${usage.totalTokens} (in ${usage.input}, out ${usage.output}, cache read ${usage.cacheRead}, cache write ${usage.cacheWrite}), cost $${usage.cost.total.toFixed(4)}`,
	);
	console.log(`[anvil] stop reason: ${result.stopReason}`);
	if (result.error !== undefined) {
		console.error(`[anvil] error: ${result.error}`);
		process.exitCode = 1;
	}
	return result;
}

/** One turn, and how it ended written into the job that runs it. */
async function run(flags: Record<string, string>, repeated: Record<string, string[]>): Promise<void> {
	const file = flags["job-file"];
	if (file === undefined) {
		await runTurn(flags, repeated);
		return;
	}
	try {
		const result = await runTurn(flags, repeated);
		const code = typeof process.exitCode === "number" ? process.exitCode : 0;
		await finishJob(file, {
			status: code === 0 ? "done" : "failed",
			exitCode: code,
			...(result === undefined ? {} : { sessionId: result.sessionId, sessionFile: result.sessionFile }),
			...(result?.error === undefined ? {} : { error: result.error }),
		});
	} catch (error) {
		await finishJob(file, {
			status: "failed",
			exitCode: 1,
			error: error instanceof Error ? error.message : String(error),
		});
		throw error;
	}
}

/** A turn that keeps working after this terminal is gone: a detached process with a record of its own. */
async function startBackgroundRun(flags: Record<string, string>): Promise<void> {
	const prompt = flags.prompt;
	if (prompt === undefined || prompt === "true") throw new Error("--prompt is required");
	const cwd = resolve(flags.cwd ?? process.cwd());
	const id = newJobId();
	const record = await startJob({
		cwd,
		prompt,
		id,
		command: process.execPath,
		args: [...process.execArgv, process.argv[1], ...process.argv.slice(2).filter((arg) => arg !== "--background"), "--job-file", jobFile(cwd, id)],
		env: process.env,
	});
	console.log(`[anvil] job ${record.id} started as pid ${record.pid}`);
	console.log(`[anvil] log ${jobLog(cwd, record.id)}`);
	console.log(`[anvil] follow it with: anvil jobs logs ${record.id} --follow`);
}

/** One session, one turn per line: the terminal in front of `runPrompt`. */
async function chatCommand(flags: Record<string, string>, repeated: Record<string, string[]>): Promise<void> {
	const { resume, ...options } = await runOptionsOf(flags, repeated);
	await requireModel(options);
	const commands = await loadCommands(resolve(flags.cwd ?? process.cwd()));
	const rl = createInterface({
		input: process.stdin,
		crlfDelay: Infinity,
		completer: (line: string): [string[], string] => {
			if (!line.startsWith("/")) return [[], line];
			const names = [
				...CHAT_COMMANDS.map((command) => command.name.split(" ")[0] ?? command.name),
				...commands.map((command) => `/${command.name}`),
			];
			const hits = names.filter((name) => name.startsWith(line));
			return [hits.length > 0 ? hits : names, line];
		},
	});
	rl.setPrompt("anvil> ");
	let controller: AbortController | undefined;
	rl.on("SIGINT", () => {
		// The first interrupt cancels the turn in flight, the next one leaves the chat.
		if (controller !== undefined) {
			controller.abort();
			return;
		}
		rl.close();
	});
	await chat(
		{
			lines: rl,
			write: (text) => process.stdout.write(text),
			beforeInput: process.stdin.isTTY === true ? () => rl.prompt() : undefined,
			turnSignal: () => {
				controller = new AbortController();
				return controller.signal;
			},
			turnEnd: () => {
				controller = undefined;
			},
		},
		{ ...options, commands, ...(resume === undefined ? {} : { resume }) },
	);
}

/** The commands a workspace defines in `.anvil/commands`, and what each one is for. */
async function commandsCommand(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const commands = await loadCommands(cwd);
	if (flags.json === "true") {
		console.log(JSON.stringify(commands, null, 2));
		return;
	}
	if (commands.length === 0) {
		console.log(`no commands in ${commandsDir(cwd)}: add one Markdown file per command`);
		return;
	}
	console.log(`${"command".padEnd(20, " ")} ${"model".padEnd(16, " ")} description`);
	for (const command of commands) {
		const usage = command.argumentHint === undefined ? `/${command.name}` : `/${command.name} ${command.argumentHint}`;
		const description = command.description === "" ? "(no description)" : command.description;
		console.log(`${usage.padEnd(20, " ")} ${(command.model ?? "-").padEnd(16, " ")} ${description}`);
	}
}

/** The subagent profiles a project defines in `.anvil/subagents`, and what each one is for. */
async function subagentsCommand(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const profiles = await loadSubagents(cwd);
	if (flags.json === "true") {
		console.log(JSON.stringify(profiles, null, 2));
		return;
	}
	if (profiles.length === 0) {
		console.log(`no subagents in ${subagentsDir(cwd)}: add one Markdown file per subagent`);
		return;
	}
	console.log(`${"subagent".padEnd(20, " ")} ${"model".padEnd(16, " ")} ${"tools".padEnd(24, " ")} description`);
	for (const profile of profiles) {
		const description = profile.description === "" ? "(no description)" : profile.description;
		const tools = profile.tools === undefined ? "all" : profile.tools.join(",");
		console.log(`${profile.name.padEnd(20, " ")} ${(profile.model ?? "-").padEnd(16, " ")} ${tools.padEnd(24, " ")} ${description}`);
	}
}

/** The runs a workspace left to work on their own: what they are, what they printed, how they ended. */
async function jobsCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const action = positionals[1];
	const id = positionals[2];
	if (action === undefined) {
		const jobs = await listJobs(cwd);
		if (flags.json === "true") {
			console.log(JSON.stringify(jobs, null, 2));
			return;
		}
		if (jobs.length === 0) {
			console.log(`no jobs in ${jobsDir(cwd)}: start one with anvil run --background --prompt "<text>"`);
			return;
		}
		console.log(`${"job".padEnd(24, " ")} ${"status".padEnd(10, " ")} ${"pid".padEnd(8, " ")} ${"session".padEnd(24, " ")} prompt`);
		for (const job of jobs) {
			const prompt = job.prompt.replaceAll(/\s+/g, " ").slice(0, 60);
			console.log(
				`${job.id.padEnd(24, " ")} ${job.status.padEnd(10, " ")} ${String(job.pid).padEnd(8, " ")} ${(job.sessionId ?? "-").padEnd(24, " ")} ${prompt}`,
			);
		}
		return;
	}
	if (id === undefined) throw new Error(`anvil jobs ${action} needs a job id`);
	if (action === "logs") {
		await readJob(cwd, id);
		if (flags.follow !== "true") {
			process.stdout.write(await readJobLog(cwd, id));
			return;
		}
		let printed = 0;
		for (;;) {
			const log = await readJobLog(cwd, id);
			if (log.length > printed) {
				process.stdout.write(log.slice(printed));
				printed = log.length;
			}
			if (!viewOf(await readJob(cwd, id), cwd).alive) {
				const rest = await readJobLog(cwd, id);
				if (rest.length > printed) process.stdout.write(rest.slice(printed));
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
	if (action === "cancel") {
		const record = await cancelJob(cwd, id);
		console.log(`[anvil] job ${record.id} cancelled`);
		return;
	}
	if (action === "wait") {
		const timeout = flags.timeout;
		if (timeout !== undefined && !/^\d+(\.\d+)?$/.test(timeout)) throw new Error(`invalid --timeout ${timeout}`);
		const started = Date.now();
		for (;;) {
			const job = viewOf(await readJob(cwd, id), cwd);
			if (job.status !== "running") {
				console.log(
					flags.json === "true"
						? JSON.stringify(job, null, 2)
						: `[anvil] job ${job.id} ${job.status}${job.exitCode === undefined ? "" : ` (exit ${job.exitCode})`}`,
				);
				if (job.status !== "done") process.exitCode = 1;
				return;
			}
			if (timeout !== undefined && Date.now() - started >= Number(timeout) * 1000) {
				throw new Error(`job ${id} is still running after ${timeout} second(s)`);
			}
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
	throw new Error(
		`unknown jobs action "${action}": try anvil jobs, anvil jobs logs <id>, anvil jobs cancel <id> or anvil jobs wait <id>`,
	);
}

/** How long a pass waits before it looks again at an entry whose last job is still running. */
const BUSY_POLL_MS = 30_000;

/** The runs a project wants on a schedule: what they are, and starting the ones that are due. */
async function scheduleCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const action = positionals[1];
	if (action === undefined) {
		const entries = await readSchedule(cwd);
		const state = await readScheduleState(cwd);
		const now = new Date();
		const rows = entries.map((entry) => ({
			...entry,
			enabled: isEnabled(entry),
			lastRunAt: state[entry.id]?.at,
			nextRunAt: isEnabled(entry) ? nextRunAt(entry, state[entry.id], now).toISOString() : undefined,
		}));
		if (flags.json === "true") {
			console.log(JSON.stringify(rows, null, 2));
			return;
		}
		if (rows.length === 0) {
			console.log(
				`no schedule in ${scheduleFile(cwd)}: add one with anvil schedule add <id> --every 15m --prompt "<text>"`,
			);
			return;
		}
		console.log(`${"id".padEnd(20, " ")} ${"every".padEnd(8, " ")} ${"next run".padEnd(26, " ")} prompt`);
		for (const row of rows) {
			const next = row.enabled ? (row.nextRunAt ?? "-") : "off";
			const prompt = row.prompt.replaceAll(/\s+/g, " ").slice(0, 60);
			console.log(`${row.id.padEnd(20, " ")} ${row.every.padEnd(8, " ")} ${next.padEnd(26, " ")} ${prompt}`);
		}
		return;
	}
	if (action === "add") {
		const id = positionals[2];
		if (id === undefined) throw new Error("anvil schedule add needs an id");
		const prompt = flags.prompt;
		if (prompt === undefined || prompt === "true") throw new Error("--prompt is required");
		const every = flags.every;
		if (every === undefined || every === "true") throw new Error("--every is required");
		const model = flags.model === undefined || flags.model === "true" ? undefined : flags.model;
		const permission = modeFlag(flags, "permission");
		await addScheduleEntry(cwd, {
			id,
			prompt,
			every,
			...(model === undefined ? {} : { model }),
			...(permission === undefined ? {} : { permission }),
		});
		console.log(`[anvil] scheduled ${id} every ${every}`);
		return;
	}
	if (action === "remove") {
		const id = positionals[2];
		if (id === undefined) throw new Error("anvil schedule remove needs an id");
		await removeScheduleEntry(cwd, id);
		console.log(`[anvil] removed ${id} from the schedule`);
		return;
	}
	if (action !== "run") {
		throw new Error(
			`unknown schedule action "${action}": try anvil schedule, anvil schedule add <id>, anvil schedule remove <id> or anvil schedule run`,
		);
	}
	const loop = flags.loop === "true";
	if (loop && (flags.now !== undefined || flags.json === "true")) {
		throw new Error("--loop runs in the foreground with no --now and no --json");
	}
	let fixed: Date | undefined;
	if (flags.now !== undefined && flags.now !== "true") {
		fixed = new Date(flags.now);
		if (Number.isNaN(fixed.getTime())) throw new Error(`invalid --now ${flags.now}`);
	}
	/** One pass over the schedule: starts what is due, and says when to look again. */
	const pass = async (now: Date): Promise<{ started: { id: string; jobId: string }[]; skipped: { id: string; reason: string }[]; next?: Date }> => {
		const entries = (await readSchedule(cwd)).filter(isEnabled);
		const started: { id: string; jobId: string }[] = [];
		const skipped: { id: string; reason: string }[] = [];
		if (entries.length === 0) return { started, skipped };
		const state = await readScheduleState(cwd);
		let next = Number.POSITIVE_INFINITY;
		for (const entry of entries) {
			const last = state[entry.id];
			if (!isDue(entry, last, now)) {
				next = Math.min(next, nextRunAt(entry, last, now).getTime());
				continue;
			}
			if (last?.jobId !== undefined) {
				const job = await readJob(cwd, last.jobId).catch(() => undefined);
				if (job !== undefined && viewOf(job, cwd).status === "running") {
					skipped.push({ id: entry.id, reason: `still running as ${last.jobId}` });
					next = Math.min(next, now.getTime() + BUSY_POLL_MS);
					continue;
				}
			}
			const jobId = newJobId();
			const record = await startJob({
				cwd,
				prompt: entry.prompt,
				id: jobId,
				command: process.execPath,
				args: [
					...process.execArgv,
					process.argv[1],
					"run",
					"--cwd",
					cwd,
					"--prompt",
					entry.prompt,
					...(entry.model === undefined ? [] : ["--model", entry.model]),
					...(entry.permission === undefined ? [] : ["--permission", entry.permission]),
					"--job-file",
					jobFile(cwd, jobId),
				],
				env: process.env,
			});
			await recordScheduleRun(cwd, entry.id, now, record.id);
			started.push({ id: entry.id, jobId: record.id });
			next = Math.min(next, nextRunAt(entry, { at: now.toISOString(), jobId: record.id }, now).getTime());
		}
		return { started, skipped, next: next === Number.POSITIVE_INFINITY ? undefined : new Date(next) };
	};
	const report = (result: { started: { id: string; jobId: string }[]; skipped: { id: string; reason: string }[] }): void => {
		if (flags.json === "true") {
			console.log(JSON.stringify(result, null, 2));
			return;
		}
		for (const entry of result.started) console.log(`[anvil] ${entry.id} started job ${entry.jobId}`);
		for (const entry of result.skipped) console.log(`[anvil] ${entry.id} ${entry.reason}`);
		if (result.started.length === 0 && result.skipped.length === 0) console.log("nothing due");
	};
	if (!loop) {
		report(await pass(fixed ?? new Date()));
		return;
	}
	let result = await pass(new Date());
	while (result.next !== undefined) {
		const next = result.next;
		report(result);
		await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(next.getTime() - Date.now(), 0), 60_000)));
		result = await pass(new Date());
	}
	console.log(`no entry to run in ${scheduleFile(cwd)}`);
}

/** The checkpoint store of one session: the one named, or the newest in the session directory. */
async function checkpointStoreOf(flags: Record<string, string>): Promise<CheckpointStore> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	let id = flags.session;
	if (id !== undefined && !/^[A-Za-z0-9-]+$/.test(id)) throw new Error(`invalid --session ${id}`);
	if (id === undefined) {
		const newest = (await listSessions(sessionDirOf(flags)))[0];
		if (newest === undefined) throw new Error(`no sessions in ${sessionDirOf(flags)}`);
		id = newest.id;
	}
	return createCheckpointStore(checkpointDir(cwd, id), createWorkspace(cwd));
}

/** Every checkpoint a session recorded, oldest first. */
async function checkpointsCommand(flags: Record<string, string>): Promise<void> {
	const store = await checkpointStoreOf(flags);
	const found = await store.list();
	if (flags.json === "true") {
		console.log(JSON.stringify(found, null, 2));
		return;
	}
	if (found.length === 0) {
		console.log(`no checkpoints in ${store.dir}`);
		return;
	}
	for (const entry of found) {
		const created = entry.existed ? "" : "  (created)";
		console.log(
			`${entry.id.padStart(4, " ")}  ${new Date(entry.createdAt).toISOString()}  ${entry.tool.padEnd(6, " ")}  ${entry.path}${created}`,
		);
	}
	console.log(`\n${found.length} checkpoint(s) in ${store.dir}`);
}

/** What a session changed, as a unified diff of every checkpointed path against the file as it is now. */
async function diffCommand(flags: Record<string, string>): Promise<void> {
	const store = await checkpointStoreOf(flags);
	const diffs = await diffCheckpoints(store, createWorkspace(resolve(flags.cwd ?? process.cwd())));
	if (flags.json === "true") {
		console.log(JSON.stringify(diffs, null, 2));
		return;
	}
	if (diffs.length === 0) {
		console.log(`no changes in ${store.dir}`);
		return;
	}
	for (const entry of diffs) {
		const state = entry.created ? "  (created)" : entry.deleted ? "  (deleted)" : "";
		console.log(`${entry.path}  +${entry.added} -${entry.removed}${state}`);
	}
	console.log("");
	for (const entry of diffs) console.log(entry.patch.trimEnd());
	const added = diffs.reduce((total, entry) => total + entry.added, 0);
	const removed = diffs.reduce((total, entry) => total + entry.removed, 0);
	console.log(`\n${diffs.length} file(s) changed, +${added} -${removed}`);
}

/** Put a file back the way a run found it. */
async function undoCommand(flags: Record<string, string>): Promise<void> {
	const store = await checkpointStoreOf(flags);
	const undone = await store.undo(flags.id);
	if (undone === undefined) {
		console.log(flags.id === undefined ? "nothing to undo" : `no checkpoint ${flags.id}`);
		return;
	}
	console.log(
		`${undone.existed ? "Restored" : "Removed"} ${undone.path} (${undone.tool}, checkpoint ${undone.id})`,
	);
}

/** A cost in USD, with enough digits that a small run does not read as free. */
function usd(value: number): string {
	if (value === 0) return "0";
	return value < 0.01 ? value.toFixed(6) : value.toFixed(4);
}

/** What the gateway has spent since it started: every upstream attempt, per account and model. */
async function usageCommand(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const { config } = await loadConfig(cwd);
	const gatewayUrl = (flags.gateway ?? config.gatewayUrl ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
	let snapshot: UsageSnapshot;
	try {
		const response = await fetch(`${gatewayUrl}/usage`);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		snapshot = (await response.json()) as UsageSnapshot;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`no usage from ${gatewayUrl}: ${reason}; start one with \`anvil gateway\``);
	}
	const prices = mergePriceCatalogs((await readPriceTable(priceTableFile(cwd)))?.prices, config.prices);
	const priced = Object.keys(prices).length > 0;
	const costs = snapshot.entries.map((entry) => priceTokens(prices[entry.model], entry));
	const cost = costs.reduce<number>((sum, value) => sum + (value ?? 0), 0);
	const unpriced = costs.filter((value) => value === undefined).length;
	if (flags.json === "true") {
		console.log(
			JSON.stringify(
				priced
					? {
							...snapshot,
							totals: { ...snapshot.totals, cost },
							entries: snapshot.entries.map((entry, index) => ({ ...entry, cost: costs[index] ?? null })),
						}
					: snapshot,
				null,
				2,
			),
		);
		return;
	}
	const since = new Date(snapshot.since).toISOString();
	if (snapshot.entries.length === 0) {
		console.log(`no requests through ${gatewayUrl} since ${since}`);
		return;
	}
	const cell = (value: number | undefined): string => (value === undefined ? "-" : usd(value)).padStart(12, " ");
	console.log(
		`${"account".padEnd(10, " ")} ${"provider".padEnd(16, " ")} ${"model".padEnd(16, " ")} ${"requests".padStart(8, " ")} ${"failures".padStart(8, " ")} ${"in".padStart(9, " ")} ${"out".padStart(9, " ")} ${"cache r".padStart(9, " ")} ${"cache w".padStart(9, " ")} ${"total".padStart(9, " ")}${priced ? ` ${"cost".padStart(12, " ")}` : ""}`,
	);
	for (const [index, entry] of snapshot.entries.entries()) {
		console.log(
			`${entry.accountId.padEnd(10, " ")} ${entry.provider.padEnd(16, " ")} ${entry.model.padEnd(16, " ")} ${String(entry.requests).padStart(8, " ")} ${String(entry.failures).padStart(8, " ")} ${String(entry.inputTokens).padStart(9, " ")} ${String(entry.outputTokens).padStart(9, " ")} ${String(entry.cacheReadTokens).padStart(9, " ")} ${String(entry.cacheWriteTokens).padStart(9, " ")} ${String(entry.totalTokens).padStart(9, " ")}${priced ? ` ${cell(costs[index])}` : ""}`,
		);
	}
	const { totals } = snapshot;
	console.log(
		`\n${totals.requests} request(s), ${totals.failures} failure(s), ${totals.totalTokens} tokens (in ${totals.inputTokens}, out ${totals.outputTokens}, cache read ${totals.cacheReadTokens}, cache write ${totals.cacheWriteTokens}) since ${since}${priced ? `, cost $${usd(cost)}${unpriced === 0 ? "" : ` (${unpriced} unpriced)`}` : ""}`,
	);
}

/** What the gateway's pool looks like right now: who is carrying what, who is benched, and whose key was minted when. */
async function poolCommand(flags: Record<string, string>): Promise<void> {
	const { config } = await loadConfig(resolve(flags.cwd ?? process.cwd()));
	const gatewayUrl = (flags.gateway ?? config.gatewayUrl ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
	if (flags.refresh === "true") {
		const query = flags.id === undefined ? "" : `?id=${encodeURIComponent(flags.id)}`;
		let response: Response;
		try {
			response = await fetch(`${gatewayUrl}/pool/refresh${query}`, { method: "POST" });
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`no pool from ${gatewayUrl}: ${reason}; start one with \`anvil gateway\``);
		}
		if (!response.ok) {
			const body = (await response.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
			throw new Error(body?.error?.message ?? `refreshing the pool failed with HTTP ${response.status}`);
		}
		const { refreshed } = (await response.json()) as { refreshed: TokenRefresh[] };
		if (flags.json === "true") {
			console.log(JSON.stringify(refreshed, null, 2));
			return;
		}
		if (refreshed.length === 0) console.log("no account in this pool can refresh a key");
		for (const entry of refreshed) {
			console.log(entry.ok ? `refreshed the key of ${entry.id}` : `could not refresh the key of ${entry.id}: ${entry.error}`);
		}
	}
	let snapshot: PoolView;
	try {
		const response = await fetch(`${gatewayUrl}/pool`);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		snapshot = (await response.json()) as PoolView;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`no pool from ${gatewayUrl}: ${reason}; start one with \`anvil gateway\``);
	}
	if (flags.json === "true") {
		console.log(JSON.stringify(snapshot, null, 2));
		return;
	}
	console.log(`pool: ${snapshot.strategy}, cooldown ${Math.round(snapshot.cooldownMs / 1000)}s`);
	console.log(
		`${"account".padEnd(12, " ")} ${"provider".padEnd(16, " ")} ${"weight".padStart(6, " ")} ${"in flight".padStart(9, " ")} ${"max".padStart(5, " ")} ${"last status".padStart(11, " ")}  ${"cooling until".padEnd(24, " ")} ${"key".padEnd(14, " ")} quota`,
	);
	for (const account of snapshot.accounts) {
		const cooling = account.coolingUntil > Date.now() ? new Date(account.coolingUntil).toISOString() : "-";
		const token = snapshot.tokens.find((entry) => entry.id === account.id);
		const key =
			token === undefined
				? "-"
				: token.signedIn !== undefined
					? token.signedIn === false
						? "not signed in"
						: token.lastError !== undefined
							? "stale"
							: token.expiresAt !== undefined && token.expiresAt <= Date.now()
								? "expired"
								: "signed in"
					: token.refreshes === 0 && token.lastError === undefined
						? "-"
						: token.lastError === undefined
							? `minted ${token.refreshes}x`
							: "stale";
		console.log(
			`${account.id.padEnd(12, " ")} ${account.provider.padEnd(16, " ")} ${String(account.weight).padStart(6, " ")} ${String(account.inFlight).padStart(9, " ")} ${String(account.maxConcurrent ?? "-").padStart(5, " ")} ${String(account.lastStatus ?? "-").padStart(11, " ")}  ${cooling.padEnd(24, " ")} ${key.padEnd(14, " ")} ${quotaCell(snapshot.quotas.find((entry) => entry.accountId === account.id))}`,
		);
	}
	for (const token of snapshot.tokens) {
		if (token.lastError !== undefined) console.log(`key of ${token.id}: ${token.lastError}`);
	}
	for (const quota of snapshot.quotas) {
		if (quota.spent) console.log(`quota of ${quota.accountId} is spent until ${new Date(quota.resetsAt).toISOString()}`);
	}
}

/**
 * Sign a pooled account in the way its provider asks for it: the device flow prints a code, a person
 * approves it in a browser, and the token the provider issues is kept in the token file the gateway
 * reads. No key is ever printed.
 */
async function loginCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const id = positionals[1];
	if (id === undefined) throw new Error("login needs the id of an account; `anvil login <account>`");
	const cwd = resolve(flags.cwd ?? process.cwd());
	const accountsPath = flags.accounts === undefined ? join(cwd, ".anvil", "gateway.json") : resolve(flags.accounts);
	if (flags.accounts === undefined && !existsSync(accountsPath)) {
		throw new Error(`no accounts file at ${accountsPath}; name one with --accounts <file>`);
	}
	const accounts = await loadAccounts(accountsPath);
	const account = accounts.find((entry) => entry.id === id);
	if (account === undefined) {
		throw new Error(`no account "${id}" in ${accountsPath}; it lists ${accounts.map((entry) => entry.id).join(", ")}`);
	}
	const login = account.login;
	if (login === undefined) {
		throw new Error(`account "${id}" names no login; add a "login" block to it in ${accountsPath}`);
	}
	const file = flags["tokens-file"] === undefined ? join(cwd, ".anvil", "gateway-tokens.json") : resolve(flags["tokens-file"]);
	let code: DeviceCode | undefined;
	const tokens = await signIn(login, {
		onCode: (device) => {
			code = device;
			if (flags.json !== "true") {
				console.log(`open ${device.verificationUriComplete ?? device.verificationUri} and enter the code ${device.userCode}`);
				console.log("waiting for the provider to approve the sign-in...");
			}
		},
	});
	await saveLoginRecord(file, id, {
		accessToken: tokens.accessToken,
		...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
		...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
	});
	if (flags.json === "true") {
		console.log(
			JSON.stringify(
				{
					id,
					signedIn: true,
					tokensFile: file,
					...(code === undefined ? {} : { userCode: code.userCode, verificationUri: code.verificationUri }),
					...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
				},
				null,
				2,
			),
		);
		return;
	}
	console.log(`signed in ${id}; the gateway keeps the token in ${file}`);
}

/** The local web UI: one page in front of the same runs `anvil run` starts. */
async function ui(flags: Record<string, string>): Promise<void> {
	const port = Number(flags.port ?? "8788");
	if (!Number.isInteger(port) || port < 0) throw new Error(`invalid --port ${flags.port}`);
	const { resume: _resume, fork: _fork, forkEntry: _forkEntry, ...run } = await runOptionsOf(flags);
	const assets = flags.assets;
	if (assets !== undefined && !existsSync(resolve(assets))) throw new Error(`no directory ${assets}`);
	const server = await startUi({
		run,
		port,
		...(flags.host === undefined ? {} : { host: flags.host }),
		...(flags.token === undefined ? {} : { token: flags.token }),
		...(flags.pair === "true" ? { pair: true } : {}),
		...(assets === undefined ? {} : { assets: { dir: resolve(assets) } }),
		logger: (message) => console.log(`[ui] ${message}`),
	});
	console.log(`[ui] open ${server.url} in a browser`);
	if (server.client) console.log(`[ui] the client is at ${server.url}/app/`);
	if (server.pair !== undefined) {
		const minutes = Math.max(1, Math.round((server.pair.expiresAt - Date.now()) / 60_000));
		console.log(`[ui] pair: ${server.pair.code} (valid ${minutes} min) at ${server.url}/app/`);
	}
}

const SESSIONS_URI = "anvil://sessions";

/** A workspace's sessions as MCP resources: the list itself, and one transcript per session id. */
function sessionResources(dir: string): {
	resources: McpServerResource[];
	resourceTemplates: McpServerResourceTemplate[];
} {
	return {
		resources: [
			{
				uri: SESSIONS_URI,
				name: "sessions",
				description: "Every Anvil session in this workspace, newest first.",
				mimeType: "application/json",
				read: async () => ({ text: JSON.stringify(await listSessions(dir), null, 2) }),
			},
		],
		resourceTemplates: [
			{
				uriTemplate: `${SESSIONS_URI}/{id}`,
				name: "session",
				description: "The transcript of one session, as Markdown.",
				mimeType: "text/markdown",
				read: async ({ id }) => {
					// Only an id this workspace already lists: a uri must never reach a file outside the session dir.
					const found = (await listSessions(dir)).find((entry) => entry.id === id);
					if (found === undefined) throw new RpcError(JSON_RPC_INVALID_PARAMS, `unknown session ${String(id)}`);
					return { text: renderMarkdown(await loadExport(found.file, { events: false })) };
				},
			},
		],
	};
}

/** A project's slash commands as MCP prompts: the body is the message, and what was typed goes in. */
function commandPrompts(commands: readonly PromptCommand[]): McpServerPrompt[] {
	return commands.map((command) => ({
		name: command.name,
		...(command.description === "" ? {} : { description: command.description }),
		arguments: [
			{
				name: "arguments",
				description: command.argumentHint ?? "What would follow the command name in a chat.",
			},
		],
		messages: (args) => [
			{
				role: "user",
				content: {
					type: "text",
					text: renderCommand(command, (args.arguments ?? "").split(/\s+/).filter((word) => word.length > 0)),
				},
			},
		],
	}));
}

/** Serves the workspace tools, the sessions and the project's commands to another agent over MCP on stdio. */
async function mcp(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const policy = createPolicy({ mode: modeFlag(flags, "permission") ?? "full-access" });
	const dir = sessionDirOf(flags);
	const withSessions = flags["no-sessions"] !== "true";
	const tools = [
		...createWorkspaceTools(createWorkspace(cwd)),
		...(withSessions ? createSessionTools(dir) : []),
	].map((tool) => applyPolicy(tool, policy));
	const served = withSessions ? sessionResources(dir) : undefined;
	let prompts: McpServerPrompt[] | undefined;
	if (flags["no-commands"] !== "true") {
		try {
			const commands = commandPrompts(await loadCommands(cwd));
			if (commands.length > 0) prompts = commands;
		} catch (error) {
			// One unreadable command file must not take the whole server down.
			console.error(`[anvil] no project commands served: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	await serveStdio(
		createMcpServer({
			name: "anvil",
			version: VERSION,
			tools,
			...(served === undefined ? {} : { resources: served.resources, resourceTemplates: served.resourceTemplates }),
			...(prompts === undefined ? {} : { prompts }),
		}),
	);
}

/** The ACP agent: an editor drives Anvil over stdio, so stdout carries protocol frames and nothing else. */
async function acp(flags: Record<string, string>): Promise<void> {
	const {
		cwd,
		resume: _resume,
		fork: _fork,
		forkEntry: _forkEntry,
		title: _title,
		permissionMode,
		...run
	} = await runOptionsOf(flags);
	console.log = (...data: unknown[]) => void process.stderr.write(`${data.map(String).join(" ")}\n`);
	await serveAcp({
		logger: (message) => process.stderr.write(`[acp] ${message}\n`),
		create: (connection) =>
			createAcpAgent({
				connection,
				cwd,
				run,
				version: VERSION,
				...(permissionMode === undefined ? {} : { defaultMode: permissionMode }),
			}),
	}).done;
}

/** Every session whose entries say something the query matches, newest session first. */
async function searchCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const query = positionals.slice(1).join(" ").trim();
	if (query.length === 0) throw new Error("anvil search needs the text to look for");
	const limit = flags.limit === undefined ? undefined : Number(flags.limit);
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error(`invalid --limit ${flags.limit}`);
	const dir = sessionDirOf(flags);
	const matches = await searchSessions(dir, query, limit === undefined ? {} : { limit });
	if (flags.json === "true") {
		console.log(JSON.stringify(matches, null, 2));
		return;
	}
	if (matches.length === 0) {
		console.log(`no session in ${dir} mentions ${JSON.stringify(query)}`);
		return;
	}
	for (const match of matches) {
		console.log(
			`${match.sessionId}  ${new Date(match.timestamp).toISOString()}  ${match.role.padEnd(20, " ")}  ${match.snippet}`,
		);
	}
	const sessions = new Set(matches.map((match) => match.sessionId)).size;
	console.log(`\n${matches.length} match(es) in ${sessions} session(s) in ${dir}`);
}

/** Every session in the session directory, newest first. */
async function sessions(flags: Record<string, string>): Promise<void> {
	const dir = sessionDirOf(flags);
	const found = await listSessions(dir);
	if (flags.json === "true") {
		console.log(JSON.stringify(found, null, 2));
		return;
	}
	if (found.length === 0) {
		console.log(`no sessions in ${dir}`);
		return;
	}
	for (const session of found) {
		const title = session.title ?? "(untitled)";
		const forked = session.forkedFrom === undefined ? "" : `  <- ${session.forkedFrom.sessionId}`;
		console.log(
			`${session.id}  ${new Date(session.updatedAt).toISOString()}  ${session.messages} msgs  ${title}${forked}`,
		);
	}
	console.log(`\n${found.length} session(s) in ${dir}`);
}

function describeEvent(event: DomainEvent): string {
	switch (event.type) {
		case "session.created":
			return `${event.cwd} (${event.model.provider}/${event.model.model})`;
		case "session.forked":
			return `from ${event.from} at ${event.entryId ?? "leaf"}`;
		case "session.compacted":
			return `dropped ${event.droppedEntries} entries, ${event.tokensBefore} -> ${event.tokensAfter} tokens`;
		case "session.entry":
			return `${event.entry.kind} ${event.entry.id}`;
		case "run.started":
			return event.prompt.replaceAll(/\s+/g, " ").slice(0, 80);
		case "run.budget_exceeded":
			return `${event.limit} ${event.spent} of ${event.limitValue}`;
		case "run.finished":
			return event.error === undefined ? event.stopReason : `${event.stopReason}: ${event.error}`;
		case "provider.retry":
			return `attempt ${event.attempt} in ${event.delayMs}ms (${event.status === undefined ? event.reason : `HTTP ${event.status}`})`;
		case "tool.started":
			return `${event.tool} ${event.toolCallId}`;
		case "todo.updated":
			return todoSummary(event.items);
		case "ask.requested":
			return `asked: ${event.question}`;
		case "ask.answered":
			return `answered: ${event.question} -> ${event.answer ?? "(nobody answered)"}`;
		case "tool.finished":
			return `${event.tool} ${event.isError ? "failed" : "ok"}${event.durationMs === undefined ? "" : ` ${event.durationMs}ms`}`;
		case "policy.denied":
			return `${event.tool} (${event.effect}) ${event.reason}${event.rule === undefined ? "" : `: ${event.rule}`}`;
		case "hook.failed":
			return `${event.hook}${event.tool === undefined ? "" : ` ${event.tool}`}: ${event.failure}`;
		case "hook.denied":
			return `${event.tool} refused by a hook: ${event.reason}`;
	}
}

/** The domain events a session recorded, in emission order. */
async function events(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const target = positionals[1];
	if (target === undefined) throw new Error("anvil events needs a session id or file");
	const file = await resolveSessionFile(sessionDirOf(flags), target);
	const found = (await readEvents(eventFileFor(file))).filter(
		(event) => flags.type === undefined || event.type === flags.type,
	);
	if (flags.json === "true") {
		console.log(JSON.stringify(found, null, 2));
		return;
	}
	if (found.length === 0) {
		console.log(`no events recorded for ${file}`);
		return;
	}
	for (const event of found) {
		console.log(
			`#${String(event.seq).padStart(4, " ")}  ${new Date(event.timestamp).toISOString()}  ${event.type.padEnd(16, " ")}  ${describeEvent(event)}`,
		);
	}
}

/** How a delegation ended, how long it took, what it spent and what it was asked to do, as one table row. */
function delegationRow(record: DelegationRecord, usage?: TranscriptUsage): string {
	const who = record.agent ?? "kernel";
	const state = record.failed ? "failed" : (record.stopReason ?? "done");
	const took = record.durationMs === undefined ? "" : `  ${(record.durationMs / 1000).toFixed(1)}s`;
	const task = (record.task ?? "").replaceAll(/\s+/g, " ").slice(0, 60);
	const spent = usage === undefined ? "" : `  ${usage.totalTokens} tok  $${usd(usage.cost)}`;
	return `${(record.name ?? "(no worktree)").padEnd(24, " ")}  ${who.padEnd(12, " ")}  ${state.padEnd(8, " ")}${took}${spent}  ${task}`;
}

/** What each delegation's own session reported it spent, by the tool call that asked for it. */
async function delegationSpend(dir: string, records: readonly DelegationRecord[]): Promise<Map<string, TranscriptUsage>> {
	const spent = new Map<string, TranscriptUsage>();
	for (const record of records) {
		if (record.sessionId === undefined) continue;
		try {
			const own = await loadExport(join(dir, `${record.sessionId}.jsonl`), { events: false });
			const usage = transcriptUsage(own.transcript);
			if (usage !== undefined) spent.set(record.toolCallId, usage);
		} catch {
			// A delegation whose session is gone still lists; it simply has nothing to report.
		}
	}
	return spent;
}

/** Every delegation a session handed out, side by side: who worked where, how it ended, what it spent. */
async function delegationsCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const dir = sessionDirOf(flags);
	const target = positionals[1];
	let file: string;
	if (target === undefined) {
		const newest = (await listSessions(dir))[0];
		if (newest === undefined) throw new Error(`no sessions in ${dir}`);
		file = newest.file;
	} else {
		file = await resolveSessionFile(dir, target);
	}
	const exported = await loadExport(file, { events: false });
	const records = listDelegations(exported.transcript);
	const spent = await delegationSpend(dir, records);
	if (flags.json === "true") {
		console.log(
			JSON.stringify(
				records.map((record) => {
					const usage = spent.get(record.toolCallId);
					return usage === undefined ? record : { ...record, usage };
				}),
				null,
				2,
			),
		);
		return;
	}
	if (records.length === 0) {
		console.log(`no delegations in ${file}`);
		return;
	}
	for (const record of records) console.log(delegationRow(record, spent.get(record.toolCallId)));
	const failed = records.filter((record) => record.failed).length;
	const tokens = [...spent.values()].reduce((sum, usage) => sum + usage.totalTokens, 0);
	const cost = [...spent.values()].reduce((sum, usage) => sum + usage.cost, 0);
	console.log(
		`\n${records.length} delegation(s) in ${exported.id}${failed === 0 ? "" : `, ${failed} failed`}${spent.size === 0 ? "" : `, ${tokens} tokens, cost $${usd(cost)}`}`,
	);
}

/** The todo list a session still holds: the last one it wrote, read back out of its messages. */
async function todosCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const dir = sessionDirOf(flags);
	const target = positionals[1];
	let file: string;
	if (target === undefined) {
		const newest = (await listSessions(dir))[0];
		if (newest === undefined) throw new Error(`no sessions in ${dir}`);
		file = newest.file;
	} else {
		file = await resolveSessionFile(dir, target);
	}
	const exported = await loadExport(file, { events: false });
	const items = todosFromMessages(exported.transcript.map((entry) => entry.message));
	if (flags.json === "true") {
		console.log(JSON.stringify({ session: exported.id, todos: items }, null, 2));
		return;
	}
	if (items.length === 0) {
		console.log(`no todo list in ${file}`);
		return;
	}
	console.log(renderTodos(items));
	console.log(`\n${todoSummary(items)} · ${exported.id}`);
}

/** The delegations of a run as they happen: one line as each starts, one as each ends. */
async function watchCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const interval = flags.interval ?? "500";
	if (!/^\d+$/.test(interval) || Number(interval) < 1) throw new Error(`invalid --interval ${interval}`);
	const timeout = flags.timeout;
	if (timeout !== undefined && !/^\d+(\.\d+)?$/.test(timeout)) throw new Error(`invalid --timeout ${timeout}`);
	const dir = sessionDirOf(flags);
	const target = positionals[1];
	let file: string;
	if (target === undefined) {
		const newest = (await listSessions(dir))[0];
		if (newest === undefined) throw new Error(`no sessions in ${dir}`);
		file = newest.file;
	} else {
		file = await resolveSessionFile(dir, target);
	}
	const json = flags.json === "true";
	console.error(`[anvil] watching ${file}${timeout === undefined ? "; Ctrl-C to stop" : ` for ${timeout}s`}`);
	const controller = new AbortController();
	const timer = timeout === undefined ? undefined : setTimeout(() => controller.abort(), Number(timeout) * 1000);
	await watchDelegations(file, {
		intervalMs: Number(interval),
		signal: controller.signal,
		onStart: (call) => {
			if (json) {
				console.log(JSON.stringify({ event: "started", ...call }));
				return;
			}
			const task = (call.task ?? "").replaceAll(/\s+/g, " ").slice(0, 60);
			console.log(`started   ${(call.agent ?? "kernel").padEnd(12, " ")}  ${task}`);
		},
		onEnd: (record) => {
			console.log(json ? JSON.stringify({ event: "finished", ...record }) : `finished  ${delegationRow(record)}`);
		},
	});
	if (timer !== undefined) clearTimeout(timer);
}

/** One session as something that can be read outside Anvil: a Markdown transcript, or JSON. */
async function exportCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const target = positionals[1];
	if (target === undefined) throw new Error("anvil export needs a session id or file");
	const format = flags.json === "true" ? "json" : (flags.format ?? "markdown");
	if (format !== "markdown" && format !== "json") throw new Error(`unknown --format ${format}`);
	const file = await resolveSessionFile(sessionDirOf(flags), target);
	const exported = await loadExport(file, {
		...(flags.entry === undefined ? {} : { entryId: flags.entry }),
		events: flags["no-events"] !== "true",
	});
	const text = format === "json" ? renderJson(exported) : renderMarkdown(exported);
	if (flags.out === undefined) {
		console.log(text);
		return;
	}
	const out = resolve(flags.out);
	await writeFile(out, `${text}\n`, "utf-8");
	console.error(`[anvil] wrote ${out}`);
}

/** A JSON dump from `anvil export` becomes a session in this workspace, events included. */
async function importCommand(flags: Record<string, string>, positionals: readonly string[]): Promise<void> {
	const target = positionals[1];
	if (target === undefined) throw new Error("anvil import needs the file to read");
	const source = resolve(target);
	const dump = parseImport(await readFile(source, "utf8"), source);
	const imported = await importSession(dump, {
		dir: sessionDirOf(flags),
		...(flags["no-events"] === "true" ? { events: false } : {}),
	});
	if (flags.json === "true") {
		console.log(
			JSON.stringify(
				{
					id: imported.session.id,
					file: imported.session.file,
					entries: imported.entries,
					events: imported.events,
				},
				null,
				2,
			),
		);
		return;
	}
	console.log(`${imported.session.id}  ${imported.entries} entries, ${imported.events} events`);
	console.error(`[anvil] imported ${source} -> ${imported.session.file}`);
}

/** Every provider a run can talk to directly, with the protocol and key variable it needs. */
function providers(): void {
	for (const preset of Object.values(PROVIDER_PRESETS)) {
		console.log(
			`${preset.id.padEnd(24, " ")} ${preset.protocol.padEnd(24, " ")} ${preset.baseUrl}  (${preset.apiKeyEnv})`,
		);
	}
}

/** What each model costs, as the project's price table and its configuration say: USD per million tokens. */
async function pricesCommand(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	if (flags.sync === "true") {
		await syncPrices(cwd, flags);
		return;
	}
	const { config, sources } = await loadConfig(cwd);
	const file = priceTableFile(cwd);
	const table = await readPriceTable(file);
	const catalog = mergePriceCatalogs(table?.prices, config.prices);
	if (flags.json === "true") {
		console.log(JSON.stringify(catalog, null, 2));
		return;
	}
	if (Object.keys(catalog).length === 0) {
		console.log("no prices configured; a run then reports no cost. Read them from a published source:");
		console.log("  anvil prices --sync");
		console.log("or add them to .anvil/config.json:");
		console.log(
			JSON.stringify({ prices: { "model-id": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } } }, null, 2),
		);
		return;
	}
	if (table !== undefined) console.log(`# ${file} (${table.source}, fetched ${table.fetchedAt})`);
	for (const source of sources) console.log(`# ${source}`);
	const cell = (value: number | undefined): string => (value === undefined ? "-" : String(value)).padStart(10, " ");
	console.log(`${"model".padEnd(32, " ")} ${"in".padStart(10, " ")} ${"out".padStart(10, " ")} ${"cache r".padStart(10, " ")} ${"cache w".padStart(10, " ")}`);
	for (const [model, price] of Object.entries(catalog)) {
		console.log(
			`${model.padEnd(32, " ")} ${cell(price.input)} ${cell(price.output)} ${cell(price.cacheRead)} ${cell(price.cacheWrite)}`,
		);
	}
}

/** Read prices from a published source into the project's price table. */
async function syncPrices(cwd: string, flags: Record<string, string>): Promise<void> {
	const source = flags.source ?? PRICE_SOURCE_URL;
	if (!/^https?:\/\/\S+$/.test(source)) throw new Error(`invalid --source ${source}; expected an http or https URL`);
	const providers = flags.provider === undefined ? [] : flags.provider.split(",").map((name) => name.trim()).filter((name) => name.length > 0);
	if (flags.provider !== undefined && providers.length === 0) throw new Error(`invalid --provider ${flags.provider}`);
	const result = pricesFromSource(await fetchPriceSource(source), providers.length === 0 ? {} : { provider: providers });
	if (Object.keys(result.prices).length === 0) throw new Error(`no model in ${source} carries a price`);
	const file = priceTableFile(cwd);
	const table: PriceTable = { source, fetchedAt: new Date().toISOString(), prices: result.prices };
	await writePriceTable(file, table);
	if (flags.json === "true") {
		console.log(JSON.stringify({ file, ...table, models: result.models, ambiguous: result.ambiguous }, null, 2));
		return;
	}
	console.log(`wrote ${file}`);
	console.log(`${result.models} models from ${source} (${result.providers} providers)`);
	if (result.ambiguous.length > 0) {
		console.log(
			`${result.ambiguous.length} ids are priced by more than one provider and kept the first price; --provider <id> reads one provider`,
		);
	}
}

/** Deliver the work a session produced: commit, push and open a pull request (or print the gh command). */
async function shipCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	await runShip({
		cwd,
		...(positionals[1] === undefined ? {} : { session: positionals[1] }),
		sessionDir: sessionDirOf(flags),
		...(flags.worktree === undefined ? {} : { worktree: flags.worktree }),
		...(flags.message === undefined ? {} : { message: flags.message }),
		...(flags.title === undefined ? {} : { title: flags.title }),
		...(flags.body === undefined ? {} : { body: flags.body }),
		...(flags.base === undefined ? {} : { base: flags.base }),
		...(flags["no-push"] === "true" ? { push: false } : {}),
		...(flags["dry-run"] === "true" ? { dryRun: true } : {}),
	});
}

/** Point an agent that is already installed at Anvil's gateway, or put its own configuration back. */
async function routeCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const names = ROUTABLE_AGENTS.map((agent) => agent.name).join(", ");
	const wanted = positionals[1];
	if (wanted === undefined) throw new Error(`name the agent to route; agents: ${names}`);
	const agent = routableAgent(wanted);
	if (agent === undefined) throw new Error(`cannot route "${wanted}"; agents: ${names}`);
	const home = flags.home === undefined ? undefined : resolve(flags.home);
	if (flags.restore === "true") {
		const restored = await restoreAgent(wanted, home === undefined ? {} : { home });
		for (const entry of restored.restored) console.log(`restored ${entry.file} from ${entry.backup}`);
		for (const file of restored.removed) console.log(`removed ${file}, which the route had created`);
		return;
	}

	const { config } = await loadConfig(resolve(flags.cwd ?? process.cwd()));
	const url = (flags.gateway ?? config.gatewayUrl ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
	let models: string[];
	try {
		const health = await fetch(`${url}/health`);
		if (!health.ok) throw new Error(`HTTP ${health.status}`);
		const listed = await fetch(`${url}/v1/models`);
		if (!listed.ok) throw new Error(`HTTP ${listed.status}`);
		const body = (await listed.json()) as { data?: { id?: unknown }[] };
		models = (body.data ?? []).map((entry) => entry.id).filter((id): id is string => typeof id === "string" && id !== "");
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`no Anvil gateway at ${url}: ${reason}; start one with \`anvil gateway\``);
	}
	if (models.length === 0) {
		throw new Error(`the gateway at ${url} serves no model; give it an account in .anvil/gateway.json`);
	}
	const model = flags.model ?? (models.length === 1 ? models[0] : undefined);
	if (model === undefined) throw new Error(`name the model with --model; the gateway serves: ${models.join(", ")}`);
	if (!models.includes(model)) throw new Error(`the gateway does not serve "${model}"; it serves: ${models.join(", ")}`);

	const routed = await routeAgent(wanted, { url, model, ...(home === undefined ? {} : { home }) });
	console.log(`routed ${agent.title} through ${url}`);
	for (const entry of routed.files) {
		console.log(`wrote ${entry.file}${entry.backup === undefined ? " (new)" : ` (was backed up to ${entry.backup})`}`);
	}
	for (const setting of routed.settings) console.log(`  ${setting}`);
	for (const note of routed.notes) console.log(`note: ${note}`);
	console.log(`put it back with: anvil route ${wanted} --restore`);
}

/** The outside agents a delegation can hand a worktree to, and the ones Anvil knows how to start. */
async function agentsCommand(positionals: readonly string[], flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const action = positionals[0];
	if (action === "add") {
		await addAgent(cwd, positionals[1], flags);
		return;
	}
	if (action === "install") {
		await installAgent(positionals[1]);
		return;
	}
	if (action === "login") {
		await loginAgent(positionals[1]);
		return;
	}
	if (action === "check") {
		await checkAgents(cwd, positionals[1], flags);
		return;
	}
	if (action === "run") {
		await runOutsideAgent({
			cwd,
			name: positionals[1],
			prompt: flags.prompt,
			permission: modeFlag(flags, "permission"),
			sessionDir: sessionDirOf(flags),
			events: flags["no-events"] !== "true",
		});
		return;
	}
	if (action !== undefined) {
		throw new Error(
			`unknown agents command "${action}"; try "anvil agents run", "anvil agents install", "anvil agents login", "anvil agents add" or "anvil agents check"`,
		);
	}

	const { config, sources } = await loadConfig(cwd);
	const agents = config.agents ?? {};
	if (flags.json === "true") {
		console.log(JSON.stringify(agents, null, 2));
		return;
	}
	if (Object.keys(agents).length === 0) {
		console.log("no outside agents configured; add one with `anvil agents add <preset>`");
	} else {
		for (const source of sources) console.log(`# ${source}`);
		for (const [name, agent] of Object.entries(agents)) {
			const command = [agent.command, ...(agent.args ?? [])].join(" ");
			console.log(`${name.padEnd(16, " ")} ${command}${agent.description === undefined ? "" : `  - ${agent.description}`}`);
		}
	}
	console.log(`presets: ${OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ")}`);
}

/** Write one preset into the project's configuration, and say how to get the agent running. */
async function addAgent(cwd: string, wanted: string | undefined, flags: Record<string, string>): Promise<void> {
	const names = OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ");
	if (wanted === undefined) throw new Error(`name the agent to add; presets: ${names}`);
	const preset = outsideAgentPreset(wanted);
	if (preset === undefined) throw new Error(`no preset named "${wanted}"; presets: ${names}`);
	const name = flags.as ?? preset.name;
	const { file, replaced } = await setOutsideAgent(cwd, name, preset.agent);
	console.log(`${replaced ? "replaced" : "added"} ${name} in ${file}`);
	console.log(`install: ${preset.install}`);
	console.log(`sign in: ${preset.signIn}`);
	console.log(`check it with: anvil agents check ${name}`);
}

/** Run a preset's install command, and say what is left to do once the agent is there. */
async function installAgent(wanted: string | undefined): Promise<void> {
	const names = OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ");
	if (wanted === undefined) throw new Error(`name the agent to install; presets: ${names}`);
	const preset = outsideAgentPreset(wanted);
	if (preset === undefined) throw new Error(`no preset named "${wanted}"; presets: ${names}`);
	const install = preset.installCommand;
	if (install === undefined) {
		console.log(`${preset.title} does not install with a single command`);
		console.log(`install: ${preset.install}`);
		process.exitCode = 1;
		return;
	}

	const line = [install.command, ...install.args].join(" ");
	console.log(`installing ${preset.title}: ${line}`);
	const outcome = await installOutsideAgent(preset);
	if (outcome.ok) {
		console.log(`installed ${preset.title}`);
		console.log(`sign in: ${preset.signIn}`);
		console.log(`add it with: anvil agents add ${preset.name}`);
		console.log(`check it with: anvil agents check ${preset.name}`);
		return;
	}
	if (outcome.reason === "start-failed") {
		console.log(`could not start ${install.command}: ${outcome.error}`);
	} else if (outcome.reason === "failed") {
		console.log(`${line} exited with code ${outcome.exitCode ?? "none"}`);
	}
	process.exitCode = 1;
}

/** Run a preset's sign-in command with the terminal in the user's hands, then say how to check it. */
async function loginAgent(wanted: string | undefined): Promise<void> {
	const names = OUTSIDE_AGENT_PRESETS.map((preset) => preset.name).join(", ");
	if (wanted === undefined) throw new Error(`name the agent to sign in to; presets: ${names}`);
	const preset = outsideAgentPreset(wanted);
	if (preset === undefined) throw new Error(`no preset named "${wanted}"; presets: ${names}`);
	const signIn = preset.signInCommand;
	if (signIn === undefined) {
		console.log(`${preset.title} does not sign in with a single command`);
		console.log(`sign in: ${preset.signIn}`);
		process.exitCode = 1;
		return;
	}

	const line = [signIn.command, ...signIn.args].join(" ");
	console.log(`signing in to ${preset.title}: ${line}`);
	const outcome = await signInToOutsideAgent(preset);
	if (outcome.ok) {
		console.log(`signed in to ${preset.title}`);
		console.log(`add it with: anvil agents add ${preset.name}`);
		console.log(`check it with: anvil agents check ${preset.name}`);
		return;
	}
	if (outcome.reason === "start-failed") {
		console.log(`could not start ${signIn.command}: ${outcome.error}`);
	} else if (outcome.reason === "failed") {
		console.log(`${line} exited with code ${outcome.exitCode ?? "none"}`);
	}
	process.exitCode = 1;
}

/** Handshake with every configured agent, or with one of them, and report what answered. */
async function checkAgents(cwd: string, only: string | undefined, flags: Record<string, string>): Promise<void> {
	const { config } = await loadConfig(cwd);
	const agents = config.agents ?? {};
	if (only !== undefined && agents[only] === undefined) {
		throw new Error(`no outside agent named "${only}" is configured; see \`anvil agents\``);
	}
	const names = only === undefined ? Object.keys(agents) : [only];
	const reports = [];
	for (const name of names) {
		const agent = agents[name] as (typeof agents)[string];
		const probe = await probeOutsideAgent({ agent, cwd });
		const preset = outsideAgentPreset(name) ?? OUTSIDE_AGENT_PRESETS.find((known) => known.agent.command === agent.command);
		reports.push({ agent: name, ...probe, ...(preset === undefined ? {} : { install: preset.install, signIn: preset.signIn }) });
	}
	if (flags.json === "true") {
		console.log(JSON.stringify(reports, null, 2));
	} else {
		for (const report of reports) {
			const label = report.agent.padEnd(16, " ");
			if (report.ok) {
				const identity = [report.name, report.version].filter((part) => part !== undefined).join(" ");
				console.log(`${label} ok  ACP ${report.protocolVersion ?? "?"}${identity === "" ? "" : `  ${identity}`}`);
				if (report.authMethods !== undefined) console.log(`${" ".repeat(16)} sign-in methods: ${report.authMethods.join(", ")}`);
				continue;
			}
			console.log(`${label} failed  ${report.error ?? "the agent did not answer"}`);
			if (report.install !== undefined) console.log(`${" ".repeat(16)} install: ${report.install}`);
			if (report.signIn !== undefined) console.log(`${" ".repeat(16)} sign in: ${report.signIn}`);
		}
	}
	if (reports.some((report) => !report.ok)) process.exitCode = 1;
}

/** Handshake with every configured language server, and report what answered. */
async function lspCommand(flags: Record<string, string>): Promise<void> {
	const cwd = resolve(flags.cwd ?? process.cwd());
	const { config } = await loadConfig(cwd);
	const servers = config.lsp ?? {};
	const reports = [];
	for (const [name, server] of Object.entries(servers)) {
		reports.push({ server: name, ...(await probeLspServer({ server, cwd })) });
	}
	if (flags.json === "true") {
		console.log(JSON.stringify(reports, null, 2));
	} else if (reports.length === 0) {
		console.log('no language servers configured; add one under "lsp" in .anvil/config.json');
	} else {
		for (const report of reports) {
			const label = report.server.padEnd(16, " ");
			if (report.ok) {
				const identity = [report.name, report.version].filter((part) => part !== undefined).join(" ");
				console.log(`${label} ok  ${identity === "" ? "answered the handshake" : identity}`);
				continue;
			}
			console.log(`${label} failed  ${report.error ?? "the server did not answer"}`);
		}
	}
	if (reports.some((report) => !report.ok)) process.exitCode = 1;
}

/** The settings a run reads here: the user file with the project file laid over it. */
async function configCommand(flags: Record<string, string>): Promise<void> {
	const { config, sources } = await loadConfig(resolve(flags.cwd ?? process.cwd()));
	if (flags.json === "true") {
		console.log(JSON.stringify({ config, sources }, null, 2));
		return;
	}
	if (sources.length === 0) console.log("# no config file; built-in defaults apply");
	for (const source of sources) console.log(`# ${source}`);
	console.log(JSON.stringify(config, null, 2));
}

/** Write the starter files of a project, keeping whatever is already there; import local providers when discovery finds any. */
async function initCommand(flags: Record<string, string>): Promise<void> {
	if (flags.home === "true") throw new Error("--home needs a directory");
	const cwd = resolve(flags.cwd ?? process.cwd());
	const home = flags.home === undefined ? undefined : resolve(flags.home);
	const discover = flags["no-discover"] !== "true";
	const result = await initProject(cwd, {
		discover,
		...(home === undefined ? {} : { home }),
		// --discover also switches an existing config's model to the discovered one.
		...(flags.discover === "true" ? { adoptModel: true } : {}),
	});
	for (const file of result.created) console.log(`created ${file}`);
	for (const file of result.skipped) console.log(`kept ${file}`);
	if (!discover) return;
	const found = result.discovered ?? [];
	if (found.length === 0) {
		console.log(
			"[anvil] no local providers found in cc-switch, Claude Code, Codex, Gemini CLI, OpenCode or the environment; kept the mock-anthropic starter",
		);
		return;
	}
	const imported = result.imported ?? [];
	if (imported.length === 0) {
		console.log(
			`[anvil] discovered ${found.length} provider(s) from ${discoveredSources(found)}, but none has model ids to import; kept the mock-anthropic starter`,
		);
		return;
	}
	console.log(
		`[anvil] discovered ${found.length} provider(s) from ${discoveredSources(found)}; wrote .anvil/gateway.json${result.model === undefined ? "" : ` (model ${result.model})`}`,
	);
	if (result.model === undefined && flags.discover !== "true") {
		console.log("[anvil] kept the model already named in .anvil/config.json; pass --discover to switch a mock-anthropic starter to the discovered model");
	}
}

/** Check what this workspace needs before a run can work. */
async function doctorCommand(flags: Record<string, string>): Promise<void> {
	const checks = await runDoctor({
		cwd: resolve(flags.cwd ?? process.cwd()),
		...(flags.gateway === undefined ? {} : { gatewayUrl: flags.gateway }),
	});
	console.log(flags.json === "true" ? JSON.stringify(checks, null, 2) : formatChecks(checks));
	if (hasFailure(checks)) process.exitCode = 1;
}

const { command, positionals, flags, repeated } = parseArgs(process.argv.slice(2));

async function main(): Promise<void> {
	if (command === undefined || command === "help" || flags.help === "true") {
		console.log(USAGE);
		process.exitCode = command === undefined ? 1 : 0;
	} else if (command === "gateway") {
		await gateway(flags);
	} else if (command === "usage") {
		await usageCommand(flags);
	} else if (command === "pool") {
		await poolCommand(flags);
	} else if (command === "login") {
		await loginCommand(positionals, flags);
	} else if (command === "run" && flags.background === "true") {
		await startBackgroundRun(flags);
	} else if (command === "run") {
		await run(flags, repeated);
	} else if (command === "jobs") {
		await jobsCommand(positionals, flags);
	} else if (command === "schedule") {
		await scheduleCommand(positionals, flags);
	} else if (command === "chat") {
		await chatCommand(flags, repeated);
	} else if (command === "commands") {
		await commandsCommand(flags);
	} else if (command === "subagents") {
		await subagentsCommand(flags);
	} else if (command === "sessions") {
		await sessions(flags);
	} else if (command === "search") {
		await searchCommand(flags, positionals);
	} else if (command === "events") {
		await events(flags, positionals);
	} else if (command === "delegations") {
		await delegationsCommand(flags, positionals);
	} else if (command === "todos") {
		await todosCommand(flags, positionals);
	} else if (command === "watch") {
		await watchCommand(flags, positionals);
	} else if (command === "export") {
		await exportCommand(flags, positionals);
	} else if (command === "import") {
		await importCommand(flags, positionals);
	} else if (command === "checkpoints") {
		await checkpointsCommand(flags);
	} else if (command === "diff") {
		await diffCommand(flags);
	} else if (command === "ship") {
		await shipCommand(positionals, flags);
	} else if (command === "undo") {
		await undoCommand(flags);
	} else if (command === "ui") {
		await ui(flags);
	} else if (command === "mcp") {
		await mcp(flags);
	} else if (command === "acp") {
		await acp(flags);
	} else if (command === "providers") {
		providers();
	} else if (command === "prices") {
		await pricesCommand(flags);
	} else if (command === "agents") {
		await agentsCommand(positionals.slice(1), flags);
	} else if (command === "lsp") {
		await lspCommand(flags);
	} else if (command === "route") {
		await routeCommand(positionals, flags);
	} else if (command === "config") {
		await configCommand(flags);
	} else if (command === "discover") {
		await discoverCommand(flags, repeated);
	} else if (command === "init") {
		await initCommand(flags);
	} else if (command === "doctor") {
		await doctorCommand(flags);
	} else if (command === "audit") {
		await auditCommand(positionals, flags);
	} else if (command === "policy") {
		await policyCommand(positionals, flags, repeated);
	} else if (command === "demo") {
		await runDemo(flags);
	} else {
		console.error(`unknown command: ${command}\n\n${USAGE}`);
		process.exitCode = 1;
	}
}

await main().catch((error: unknown) => {
	// A refusal the user can fix is one line; --debug or ANVIL_DEBUG keeps the stack for a real bug.
	console.error(`[anvil] ${error instanceof Error ? error.message : String(error)}`);
	if (flags.debug === "true" || process.env.ANVIL_DEBUG !== undefined) console.error(error);
	process.exitCode = 1;
});
