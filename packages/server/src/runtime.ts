/**
 * The composition root for one agent run: a model pointed at the gateway, the workspace tools, and a
 * session that records every message the kernel produces.
 */

import { join } from "node:path";
import { promptOutsideAgent, type OutsideAgentConfig } from "@anvil-agent/acp-client";
import {
	Agent,
	type AfterToolCallContext,
	type AgentEvent,
	type AgentTool,
	type BeforeToolCallContext,
	type StreamFn,
} from "@anvil-agent/agent-core";
import { createAskTool, type Asker } from "@anvil-agent/ask";
import { CHECKPOINTED_TOOLS, checkpointDir, createCheckpointStore, withCheckpoints } from "@anvil-agent/checkpoints";
import {
	planCompaction,
	renderSummaryRequest,
	SUMMARY_SYSTEM_PROMPT,
	type TranscriptEntry,
} from "@anvil-agent/compaction";
import { createCodemodeTool } from "@anvil-agent/codemode";
import {
	createDeferralTools,
	type DeferToolsOption,
	renderDeferredPrompt,
	sanitizeToolName,
	splitDeferral,
} from "@anvil-agent/deferral";
import {
	type ExtensionContext,
	type LoadExtensionsOptions,
	loadExtensions,
	renderExtensionPrompts,
	resolveExtensionTools,
} from "@anvil-agent/extensions";
import { firstDenial, runHooks, type HookConfig, type HookPayload, type HookRun } from "@anvil-agent/hooks";
import {
	createStreamFn,
	providerPreset,
	type Api,
	type CanonicalProviderOptions,
	type ClientProtocol,
	type ImageContent,
	type Message,
	type Model,
	type PriceCatalog,
	type Usage,
} from "@anvil-agent/llm";
import { connectMcpServer, loadMcpConfig, type McpClient, type McpServerConfig, mcpPromptTools, mcpResourceTools, mcpTools } from "@anvil-agent/mcp";
import { createLspTool, LspPool, withDiagnostics, type LspServerConfig } from "@anvil-agent/lsp";
import { createRememberTool, loadMemory, type LoadMemoryOptions } from "@anvil-agent/memory";
import {
	type Approver,
	applyPolicy,
	createPolicy,
	type PermissionMode,
	type PolicyDenial,
	type PolicyRule,
	resolveMode,
	type ToolEffect,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import {
	findSandbox,
	planSandbox,
	probeSandbox,
	sandboxPolicy,
	type SandboxKind,
	type SandboxMode,
	type SandboxPlan,
} from "@anvil-agent/sandbox";
import { resolveSessionFile, Session } from "@anvil-agent/session";
import {
	createSkillTool,
	discoverSkills,
	type DiscoverSkillsOptions,
	renderSkillCatalog,
} from "@anvil-agent/skills";
import { loadSubagents, type SubagentProfile } from "@anvil-agent/subagents";
import { createWorkspace, createWorkspaceTools, errorMessage, type WorkspaceHost } from "@anvil-agent/tools";
import { createTodoTool, renderTodos, todosFromMessages, type TodoItem } from "@anvil-agent/todo";
import { createWebTools, type WebToolOptions } from "@anvil-agent/web";
import { gitCommonDir, repoRoot } from "@anvil-agent/worktrees";
import { createOrchestrationTools } from "./orchestration.ts";
import { recordOutsideRun } from "./outside-record.ts";

const SYSTEM_PROMPT = `You are Anvil, a coding agent working inside a workspace directory.
Use the read, write, edit, and bash tools to inspect and change files, and glob and grep to find them.
Read before you edit, keep changes minimal, and answer with a short summary of what you did once the
work is done.`;

/** Appended to the system prompt of a run in plan mode: read, investigate, propose — do not change. */
const PLAN_MODE_PROMPT = `# Plan mode

You are in plan mode: investigate with read-only tools and answer with a concrete step-by-step plan —
files to change, commands to run, risks — instead of making changes. Do not write files or run commands:
tools that would write or execute are refused, so propose the change in your plan instead.`;

/** What a run may spend before it stops. Either limit may be left out. */
export interface RunBudget {
	/** Stop once the run has spent this many tokens. */
	maxTokens?: number;
	/** Stop once the run has spent this many US dollars. */
	maxCostUsd?: number;
}

/** Which limit stopped the run, and what it had spent when it did. */
export interface BudgetStop {
	limit: "tokens" | "cost";
	spent: number;
	limitValue: number;
}

/** USD per million tokens. Without it a run reports no cost and a cost budget never triggers. */
export interface RunModelCost {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export interface RunOptions {
	cwd: string;
	prompt: string;
	/** Images that join the prompt, so the model sees them with the first message. */
	images?: readonly ImageContent[];
	/** Base URL of the gateway the kernel talks to. Required unless `provider` names a provider. */
	gatewayUrl?: string;
	/** A named provider to talk to directly, instead of a gateway. */
	provider?: string;
	/** Model id the gateway serves. */
	model: string;
	/** Protocol the kernel speaks to the gateway. Default: `anthropic-messages`, or the provider's own. */
	protocol?: ClientProtocol;
	/** Defaults to `<cwd>/.anvil/sessions`. */
	sessionDir?: string;
	/** Continue an existing session: an id inside the session directory, or a path to its file. */
	resume?: string;
	/** Start a new session that continues `fork` from `forkEntry` (default: its active leaf). */
	fork?: string;
	/** Branch point of `fork`. Default: the source's active leaf. */
	forkEntry?: string;
	/** Title of the session this run creates or forks. Default: the first 80 characters of the prompt. */
	title?: string;
	/** Append every domain event to `<session>.events.jsonl`. Default: on. */
	events?: boolean;
	/** Called for every domain event the session publishes, in emission order. */
	onDomainEvent?: (event: DomainEvent) => void;
	/** Project and user instructions plus the agent's own notes. Default: on. */
	memory?: boolean | Omit<LoadMemoryOptions, "cwd">;
	/** Skill discovery. Default: on. */
	skills?: boolean | Omit<DiscoverSkillsOptions, "cwd">;
	/** Extension loading. Default: on. */
	extensions?: boolean | Omit<LoadExtensionsOptions, "cwd">;
	/** Reading the web: `web_fetch` and `web_search`. Default: on. */
	web?: boolean | WebToolOptions;
	/** The `code` tool, which runs a program against the run's tools. Default: on. */
	codemode?: boolean;
	/** The `todo_write` tool, which keeps the task list of the run. Default: on. */
	todos?: boolean;
	/** The `ask_user` tool, which stops the run to ask the person a question. Default: on when `onAsk` can answer. */
	ask?: boolean;
	/** Which tools the request lists. Default: every MCP tool is deferred behind `tool_search`. */
	deferTools?: DeferToolsOption;
	/** Compact the transcript when it approaches the context window. Default: on. */
	compaction?: boolean | { reserveTokens?: number; keepRecentTokens?: number };
	/** Mark prompt cache breakpoints on the request. Default: on, with the 5 minute TTL. */
	promptCache?: boolean | { retention?: "short" | "long" };
	/** Hard stop for this run: no further provider request once it is spent. */
	budget?: RunBudget;
	/** Price of the model's tokens, so usage carries a cost and a cost budget can trigger. */
	modelCost?: RunModelCost;
	/** USD per million tokens per model id; `modelCost` wins over the entry for this run's model. */
	prices?: PriceCatalog;
	/** Settings of the upstream's own protocol; a protocol that lacks them ignores them. */
	providerOptions?: CanonicalProviderOptions;
	/** Context window the model is planned against. Default: 200000. */
	contextWindow?: number;
	/** Sub-agents in git worktrees. Default: on when the workspace is inside a git repository. */
	delegate?: boolean;
	/** Outside agents the delegate tool may hand a worktree to, by name. */
	agents?: Record<string, OutsideAgentConfig>;
	/** The subagent profiles the delegate tool may name. Default: the project's `.anvil/subagents`. */
	subagents?: boolean | readonly SubagentProfile[];
	/** Record a checkpoint before every write and edit, so the run can be undone. Default: on. */
	checkpoints?: boolean;
	/** Who owns the workspace's files and shell, when it is not this process. */
	host?: WorkspaceHost;
	/** Send a provider request again when the provider rate limits or fails. Default: on. */
	retry?: boolean | { maxRetries?: number; maxRetryDelayMs?: number };
	/** Commands that run around every tool call and once the run is over. Default: none. */
	hooks?: false | readonly HookConfig[];
	/** MCP servers whose tools join the run. Default: the user's and the project's `.anvil/mcp.json`. */
	mcp?: boolean | { servers?: McpServerConfig[] };
	/** Language servers a run may ask for diagnostics, by name. Default: none, and so no tool. */
	lsp?: false | { servers: Record<string, LspServerConfig>; follow?: boolean };
	/** Permission mode of this run. Default: `ANVIL_PERMISSION_MODE`, else `full-access`. */
	permissionMode?: PermissionMode;
	/** Widest mode this run may use. Default: `ANVIL_PERMISSION_CEILING`, else `full-access`. */
	permissionCeiling?: PermissionMode;
	/** OS sandbox for the shell commands this run executes. Default: `off`. */
	sandbox?: SandboxMode;
	/** Asked before a tool call that the mode does not allow on its own. */
	onApproval?: Approver;
	/** Rules on top of the mode: the first one that matches a call decides. Default: none. */
	rules?: readonly PolicyRule[];
	/** Answered when the run asks the person a question. Without one the run offers no `ask_user` tool. */
	onAsk?: Asker;
	/** Effects of tools this run adds, for tools that do not declare one. */
	toolEffects?: Record<string, ToolEffect>;
	/** The only tools this run offers. A name no tool of the run carries is an error. */
	tools?: readonly string[];
	/** Replaces the built-in system prompt; memory and the skill catalog are still appended. */
	systemPrompt?: string;
	apiKey?: string;
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
	onEvent?: (event: AgentEvent) => void;
	/** Called with the agent of the run as soon as it exists, so a host can queue a message on it. */
	onAgent?: (agent: Agent) => void;
}

export interface RunResult {
	sessionId: string;
	sessionFile: string;
	stopReason: string;
	error?: string;
	/** The assistant text of the run, concatenated. */
	text: string;
	/** Labels of the instruction documents that reached the prompt. */
	memoryFiles: string[];
	/** Names of the skills offered to the model. */
	skills: string[];
	/** Names of the extensions that loaded. */
	extensions: string[];
	/** Everything an extension got wrong, one line each. */
	extensionFailures: string[];
	/** Names of the worktrees delegations created during the run. */
	worktrees: string[];
	/** The task list the run ended with; empty when the run kept none. */
	todos: TodoItem[];
	/** Names of the MCP servers whose tools joined the run. */
	mcpServers: string[];
	/** Names of the tools the request did not list: they sit behind `tool_search` and `tool_call`. */
	deferredTools: string[];
	/** Everything an MCP server or its configuration got wrong, one line each. */
	mcpFailures: string[];
	/** The permission mode the run actually used. */
	permissionMode: PermissionMode;
	/** The sandbox the run's shell commands ran under. */
	sandbox: SandboxKind;
	/** Why no sandbox applied, when there is none. */
	sandboxReason?: string;
	/** Every tool call the policy refused, in order. */
	permissionDenials: PolicyDenial[];
	/** Tokens and cost of this run, summed over every assistant message it produced. */
	usage: Usage;
	/** How many times the run replaced old turns with a summary. */
	compactions: number;
	/** How many checkpoints the run recorded. */
	checkpoints: number;
	/** How many times the run sent a provider request again. */
	retries: number;
	/** Everything a hook got wrong, one line each. */
	hookFailures: string[];
	/** Set when the run stopped because it reached its budget. */
	budgetStop?: BudgetStop;
	/** True when the run continued a session that already existed. */
	resumed: boolean;
	/** The event log next to the session file, when the run wrote one. */
	eventsFile?: string;
	/** Where the session was forked from, when it was forked. */
	forkedFrom?: { sessionId: string; entryId: string | null };
}

/** Answers one host question at a time, in the order they were asked. */
function oneAtATime(): <Request, Answer>(
	answer: (request: Request) => Answer | Promise<Answer>,
) => (request: Request) => Promise<Answer> {
	let queue: Promise<unknown> = Promise.resolve();
	return (answer) => (request) => {
		const decision = queue.then(() => answer(request));
		queue = decision.then(
			() => undefined,
			() => undefined,
		);
		return decision;
	};
}

/**
 * A short thread title from the first prompt: its first line with whitespace collapsed, cut at a
 * word boundary when it is long. An explicit `title` always wins over this.
 */
export function titleFromPrompt(prompt: string, max = 60): string {
	const line = prompt.replace(/\s+/g, " ").trim();
	if (line.length <= max) return line;
	const cut = line.slice(0, max - 1).trimEnd();
	const space = cut.lastIndexOf(" ");
	const head = space > max * 0.5 ? cut.slice(0, space).trimEnd() : cut;
	return `${head}…`;
}

export async function runPrompt(options: RunOptions): Promise<RunResult> {
	const preset = options.provider === undefined ? undefined : providerPreset(options.provider);
	if (options.provider !== undefined && preset === undefined) {
		throw new Error(`unknown provider: ${options.provider}`);
	}
	const protocol = options.protocol ?? preset?.protocol ?? "anthropic-messages";
	const baseUrl = preset?.baseUrl ?? options.gatewayUrl;
	if (baseUrl === undefined) throw new Error("gatewayUrl or provider is required");
	const apiKey = options.apiKey ?? (preset === undefined ? undefined : process.env[preset.apiKeyEnv]);
	const requestedMode = options.permissionMode ?? (process.env.ANVIL_PERMISSION_MODE || undefined);
	const ceilingMode = options.permissionCeiling ?? (process.env.ANVIL_PERMISSION_CEILING || undefined);
	const { mode: permissionMode } = resolveMode({
		...(requestedMode === undefined ? {} : { requested: requestedMode }),
		...(ceilingMode === undefined ? {} : { ceiling: ceilingMode }),
	});
	const permissionDenials: PolicyDenial[] = [];
	const modelCost = options.modelCost ?? options.prices?.[options.model];
	const model: Model<Api> = {
		id: options.model,
		name: options.model,
		api: protocol,
		provider: preset?.id ?? "anvil-gateway",
		baseUrl,
		input: ["text"],
		cost: {
			input: modelCost?.input ?? 0,
			output: modelCost?.output ?? 0,
			cacheRead: modelCost?.cacheRead ?? 0,
			cacheWrite: modelCost?.cacheWrite ?? 0,
		},
		...(preset?.headers === undefined ? {} : { headers: preset.headers }),
		reasoning: false,
		contextWindow: options.contextWindow ?? 200_000,
		maxTokens: 4096,
	};

	const sessionDir = options.sessionDir ?? join(options.cwd, ".anvil", "sessions");
	const recordEvents = options.events !== false;
	if (options.resume !== undefined && options.fork !== undefined) {
		throw new Error("resume and fork cannot be combined: resume continues a session, fork starts a new one");
	}
	const session =
		options.resume !== undefined
			? await Session.open(await resolveSessionFile(sessionDir, options.resume), { events: recordEvents })
			: options.fork !== undefined
				? await Session.fork(await Session.open(await resolveSessionFile(sessionDir, options.fork)), {
						dir: sessionDir,
						...(options.forkEntry === undefined ? {} : { entryId: options.forkEntry }),
						...(options.title === undefined ? {} : { title: options.title }),
						events: recordEvents,
					})
				: await Session.create({
						dir: sessionDir,
						cwd: options.cwd,
						model: { provider: model.provider, model: model.id },
						title: options.title ?? titleFromPrompt(options.prompt),
						events: recordEvents,
					});
	const meta = session.meta();
	session.subscribe((event) => options.onDomainEvent?.(event));

	const hookConfigs = options.hooks === false || options.hooks === undefined ? [] : [...options.hooks];
	const hookFailures: string[] = [];
	/**
	 * Runs the hooks of one event and records whatever they got wrong. A hook never stops the run; a
	 * gate that did not exit cleanly is a decision, reported as a denial instead of a failure.
	 */
	const fireHooks = async (payload: HookPayload, signal?: AbortSignal): Promise<HookRun[]> => {
		const runs = await runHooks({ ...payload, hooks: hookConfigs, ...(signal === undefined ? {} : { signal }) });
		for (const run of runs) {
			if (run.ok || run.hook.gate === true) continue;
			const failure = run.failure ?? "failed";
			hookFailures.push(`${payload.tool === undefined ? payload.event : `${payload.event} ${payload.tool}`}: ${failure}`);
			session.emit({
				type: "hook.failed",
				hook: payload.event,
				...(payload.tool === undefined ? {} : { tool: payload.tool }),
				command: run.hook.command,
				failure,
				durationMs: run.durationMs,
			});
		}
		return runs;
	};

	// Delegations that run side by side would otherwise ask the host at the same moment, and a host
	// that owns one prompt could not read either. Every question goes through this run's queue.
	const hostQueue = oneAtATime();
	const approve: Approver | undefined =
		options.onApproval === undefined ? undefined : hostQueue(options.onApproval);
	const ask: Asker | undefined = options.onAsk === undefined ? undefined : hostQueue(options.onAsk);

	const policy = createPolicy({
		mode: permissionMode,
		...(options.toolEffects === undefined ? {} : { effects: options.toolEffects }),
		...(approve === undefined ? {} : { approve }),
		...(options.rules === undefined ? {} : { rules: options.rules }),
		onDenied: (denial) => {
			permissionDenials.push(denial);
			session.emit({
				type: "policy.denied",
				tool: denial.tool,
				effect: denial.effect,
				mode: denial.mode,
				reason: denial.reason,
				...(denial.rule === undefined ? {} : { rule: denial.rule }),
			});
		},
	});

	const upstream = createStreamFn(protocol, {
		...(preset?.auth === undefined ? {} : { auth: preset.auth }),
		...(options.providerOptions === undefined ? {} : { providerOptions: options.providerOptions }),
	});
	const cacheRetention =
		options.promptCache === false
			? "none"
			: typeof options.promptCache === "object" && options.promptCache.retention !== undefined
				? options.promptCache.retention
				: "short";
	let retries = 0;
	const streamFn: StreamFn = (streamModel, context, streamOptions) =>
		upstream(streamModel, context, {
			...streamOptions,
			cacheRetention,
			sessionId: session.id,
			headers: { ...streamOptions?.headers, "x-anvil-session": session.id },
			...(apiKey === undefined ? {} : { apiKey }),
			...(options.retry === false
				? { maxRetries: 0 }
				: typeof options.retry === "object"
					? options.retry
					: {}),
			onRetry: (info) => {
				retries++;
				session.emit({
					type: "provider.retry",
					attempt: info.attempt,
					delayMs: info.delayMs,
					reason: info.reason,
					...(info.status === undefined ? {} : { status: info.status }),
					...(info.error === undefined ? {} : { error: info.error }),
				});
			},
		});

	const workspace = createWorkspace(options.cwd);
	const sandboxMode = options.sandbox ?? "off";
	const sandbox = await planRunSandbox(sandboxMode, workspace.root, permissionMode);
	const tools: AgentTool<any>[] = [...createWorkspaceTools(workspace, options.host, { sandbox })];
	const promptSections: string[] = [options.systemPrompt ?? SYSTEM_PROMPT];
	if (permissionMode === "plan") promptSections.push(PLAN_MODE_PROMPT);
	const todos: TodoItem[] = options.todos === false ? [] : todosFromMessages(session.messages());
	if (options.todos !== false) {
		tools.push(
			createTodoTool(todos, (items) => {
				session.emit({ type: "todo.updated", items: items.map((item) => ({ ...item })) });
			}),
		);
		if (todos.length > 0) promptSections.push(`# Todo list\n\n${renderTodos(todos)}`);
	}
	const extensionFailures = new Set<string>();
	const extensionHooks: ((event: AgentEvent) => void | Promise<void>)[] = [];

	let memoryFiles: string[] = [];
	if (options.memory !== false) {
		const memory = await loadMemory({
			cwd: options.cwd,
			...(typeof options.memory === "object" ? options.memory : {}),
		});
		memoryFiles = memory.sections.map((section) => section.label);
		if (memory.text !== "") promptSections.push(`# Project instructions\n\n${memory.text}`);
		tools.push(createRememberTool(workspace));
	}

	let skillNames: string[] = [];
	if (options.skills !== false) {
		const skills = await discoverSkills({
			cwd: options.cwd,
			...(typeof options.skills === "object" ? options.skills : {}),
		});
		skillNames = skills.map((skill) => skill.name);
		const catalog = renderSkillCatalog(skills);
		if (catalog !== "") {
			promptSections.push(catalog);
			tools.push(createSkillTool(skills));
		}
	}

	if (options.web !== false) {
		tools.push(...createWebTools(typeof options.web === "object" ? options.web : {}));
	}

	// A host that owns the files keeps them off this machine, where no language server can read them.
	const lspOptions = options.lsp === undefined || options.lsp === false ? undefined : options.lsp;
	const lspServers = lspOptions?.servers ?? {};
	const lspPool =
		options.host === undefined && Object.keys(lspServers).length > 0
			? new LspPool({ cwd: options.cwd, servers: lspServers })
			: undefined;
	if (lspPool !== undefined) tools.push(createLspTool(lspPool));

	// A write or an edit comes back with what the servers say about the file it left behind, so the
	// model reads a type error in the turn that caused it.
	if (lspPool !== undefined && lspOptions?.follow !== false) {
		for (const [index, tool] of tools.entries()) {
			if (tool.name === "write" || tool.name === "edit") tools[index] = withDiagnostics(tool, lspPool);
		}
	}

	// A question needs someone to answer it, so a run with nobody to ask offers no tool to ask with.
	if (options.ask !== false && ask !== undefined) {
		tools.push(createAskTool(ask, (event) => session.emit(event)));
	}

	let extensionNames: string[] = [];
	if (options.extensions !== false) {
		const loaded = await loadExtensions({
			cwd: options.cwd,
			...(typeof options.extensions === "object" ? options.extensions : {}),
		});
		for (const failure of loaded.failures) extensionFailures.add(`${failure.file}: ${failure.error}`);

		const context: ExtensionContext = { cwd: options.cwd, workspace };
		const resolved = await resolveExtensionTools(loaded.extensions, context);
		for (const failure of resolved.failures) extensionFailures.add(`${failure.file}: ${failure.error}`);

		const taken = new Set(tools.map((tool) => tool.name));
		for (const tool of resolved.tools) {
			if (taken.has(tool.name)) {
				extensionFailures.add(`tool "${tool.name}" from an extension collides with an existing tool and was skipped`);
				continue;
			}
			taken.add(tool.name);
			tools.push(tool);
		}

		const prompts = renderExtensionPrompts(loaded.extensions);
		if (prompts !== "") promptSections.push(prompts);
		extensionNames = loaded.extensions.map((entry) => entry.name);
		for (const entry of loaded.extensions) {
			const hook = entry.extension.onEvent;
			if (hook !== undefined) extensionHooks.push((event) => hook(event, context));
		}
	}

	const mcpClients: McpClient[] = [];
	const mcpFailures: string[] = [];
	const mcpServers: string[] = [];
	if (options.mcp !== false) {
		const configured =
			typeof options.mcp === "object" && options.mcp.servers !== undefined
				? { servers: options.mcp.servers, failures: [] as string[] }
				: await loadMcpConfig({ cwd: options.cwd });
		mcpFailures.push(...configured.failures);

		const taken = new Set(tools.map((tool) => tool.name));
		for (const config of configured.servers) {
			try {
				const client = await connectMcpServer(config);
				mcpClients.push(client);
				const offered = [
					...(await mcpTools(client)),
					...(await mcpResourceTools(client)),
					...(await mcpPromptTools(client)),
				];
				for (const tool of offered) {
					if (taken.has(tool.name)) {
						mcpFailures.push(`tool "${tool.name}" from MCP server "${config.name}" collides with an existing tool and was skipped`);
						continue;
					}
					taken.add(tool.name);
					tools.push(tool);
				}
				mcpServers.push(config.name);
			} catch (error) {
				mcpFailures.push(`mcp server "${config.name}": ${errorMessage(error)}`);
			}
		}
	}

	const worktrees: string[] = [];
	const agents = options.agents ?? {};
	// An outside agent has no system prompt of ours to explain plan mode, so plan mode hands it
	// read-only authority: no file writes and no terminals.
	const outsideMode: PermissionMode = permissionMode === "plan" ? "read-only" : permissionMode;
	if (options.delegate !== false && (await insideRepository(options.cwd))) {
		const profiles: readonly SubagentProfile[] =
			options.subagents === false
				? []
				: Array.isArray(options.subagents)
					? (options.subagents as readonly SubagentProfile[])
					: await loadSubagents(options.cwd);
		tools.push(
			...createOrchestrationTools({
				cwd: options.cwd,
				subagents: profiles,
				run: async (input) => {
					const profile = input.profile;
					const systemPrompt =
						profile === undefined
							? options.systemPrompt
							: `${options.systemPrompt ?? SYSTEM_PROMPT}\n\n${profile.instructions}`;
					const result = await runPrompt({
						cwd: input.cwd,
						prompt: input.prompt,
						...(options.gatewayUrl === undefined ? {} : { gatewayUrl: options.gatewayUrl }),
						...(options.provider === undefined ? {} : { provider: options.provider }),
						model: profile?.model ?? options.model,
						delegate: false,
						subagents: false,
						permissionMode,
						permissionCeiling: permissionMode,
						...(approve === undefined ? {} : { onApproval: approve }),
						...(options.rules === undefined ? {} : { rules: options.rules }),
						...(ask === undefined ? {} : { onAsk: ask }),
						...(options.ask === undefined ? {} : { ask: options.ask }),
						...(options.toolEffects === undefined ? {} : { toolEffects: options.toolEffects }),
						...(options.protocol === undefined ? {} : { protocol: options.protocol }),
						...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
						...(systemPrompt === undefined ? {} : { systemPrompt }),
						...(profile?.tools === undefined ? {} : { tools: profile.tools }),
						...(options.memory === undefined ? {} : { memory: options.memory }),
						...(options.skills === undefined ? {} : { skills: options.skills }),
						...(options.extensions === undefined ? {} : { extensions: options.extensions }),
						...(options.web === undefined ? {} : { web: options.web }),
						...(options.codemode === undefined ? {} : { codemode: options.codemode }),
						...(options.deferTools === undefined ? {} : { deferTools: options.deferTools }),
						...(options.promptCache === undefined ? {} : { promptCache: options.promptCache }),
						...(options.providerOptions === undefined ? {} : { providerOptions: options.providerOptions }),
						...(options.mcp === undefined ? {} : { mcp: options.mcp }),
						...(options.lsp === undefined ? {} : { lsp: options.lsp }),
						...(options.retry === undefined ? {} : { retry: options.retry }),
						...(options.hooks === undefined ? {} : { hooks: options.hooks }),
						...(sandboxMode === "off" ? {} : { sandbox: sandboxMode }),
						...(input.signal === undefined ? {} : { signal: input.signal }),
						...(input.onTextDelta === undefined ? {} : { onTextDelta: input.onTextDelta }),
					});
					return {
						text: result.text,
						stopReason: result.stopReason,
						sessionId: result.sessionId,
						sessionFile: result.sessionFile,
						...(result.error === undefined ? {} : { error: result.error }),
					};
				},
				...(Object.keys(agents).length === 0
					? {}
					: {
							agents,
							outside: async (input) => {
								const { result, sessionId, sessionFile } = await recordOutsideRun({
									dir: sessionDir,
									cwd: input.cwd,
									name: input.name,
									prompt: input.prompt,
									mode: permissionMode,
									events: recordEvents,
									run: (callbacks) =>
										promptOutsideAgent({
											agent: input.agent,
											cwd: input.cwd,
											prompt: input.prompt,
											mode: outsideMode,
											...(approve === undefined ? {} : { approve }),
											...(options.rules === undefined ? {} : { rules: options.rules }),
											...(input.signal === undefined ? {} : { signal: input.signal }),
											...(input.onTextDelta === undefined ? {} : { onTextDelta: input.onTextDelta }),
											...callbacks,
										}),
								});
								return {
									text: result.text,
									stopReason: result.stopReason,
									sessionId,
									sessionFile,
									toolCalls: result.toolCalls,
									permissions: result.permissions,
									...(result.error === undefined ? {} : { error: result.error }),
								};
							},
						}),
				onWorktree: (worktree) => worktrees.push(worktree.name),
			}),
		);
	}

	if (options.tools !== undefined) {
		const offered = new Set(tools.map((tool) => tool.name));
		const unknown = options.tools.filter((name) => !offered.has(name));
		if (unknown.length > 0) {
			throw new Error(
				`unknown tool${unknown.length === 1 ? "" : "s"} ${unknown.map((name) => `"${name}"`).join(", ")}: this run offers ${[...offered].join(", ")}`,
			);
		}
		const allowed = new Set(options.tools);
		tools.splice(0, tools.length, ...tools.filter((tool) => allowed.has(tool.name)));
	}

	// Checkpointing wraps the tools before the policy gate, so a call the policy refuses leaves no
	// checkpoint behind. A host that owns the files keeps its own history, and a local copy would
	// not match what it wrote.
	let checkpointCount = 0;
	if (options.checkpoints !== false && options.host?.writeText === undefined) {
		const store = createCheckpointStore(checkpointDir(options.cwd, session.id), workspace);
		for (const [index, tool] of tools.entries()) {
			if (!CHECKPOINTED_TOOLS.has(tool.name)) continue;
			tools[index] = withCheckpoints(tool, store, workspace, () => {
				checkpointCount++;
			});
		}
	}

	const taken = new Set<string>();
	const named = tools.map((tool) => {
		const name = sanitizeToolName(tool.name, (candidate) => taken.has(candidate));
		taken.add(name);
		return name === tool.name ? tool : { ...tool, name };
	});
	const gated = named.map((tool) => applyPolicy(tool, policy));
	const { direct, hidden } = splitDeferral(gated, options.deferTools ?? true);
	const exposed = hidden.length === 0 ? gated : [...direct, ...createDeferralTools({ hidden })];
	if (hidden.length > 0) promptSections.push(renderDeferredPrompt(hidden));
	const deferredTools = hidden.map((tool) => tool.name);
	// The `code` tool is built from the exposed tools, so a program cannot reach past the policy.
	const wantsCode = options.tools === undefined || options.tools.includes("code");
	if (options.codemode !== false && wantsCode) exposed.push(applyPolicy(createCodemodeTool({ tools: [...exposed] }), policy));

	const history = session.messages();
	let text = "";
	let usage = emptyUsage();
	let compactions = 0;
	let budgetStop: BudgetStop | undefined;

	const exceededBudget = (): BudgetStop | undefined => {
		const { maxTokens, maxCostUsd } = options.budget ?? {};
		if (maxTokens !== undefined && usage.totalTokens >= maxTokens) {
			return { limit: "tokens", spent: usage.totalTokens, limitValue: maxTokens };
		}
		if (maxCostUsd !== undefined && usage.cost.total >= maxCostUsd) {
			return { limit: "cost", spent: usage.cost.total, limitValue: maxCostUsd };
		}
		return undefined;
	};

	const agent = new Agent({
		initialState: {
			model,
			tools: exposed,
			systemPrompt: promptSections.join("\n\n"),
			...(history.length === 0 ? {} : { messages: history }),
		},
		streamFn,
		// The budget is checked once a turn and its tool results are complete, so the transcript
		// never ends on an unanswered tool call.
		finishTurn: () => {
			const stop = budgetStop ?? exceededBudget();
			if (stop === undefined) return undefined;
			budgetStop = stop;
			session.emit({ type: "run.budget_exceeded", ...stop });
			return { action: "end" };
		},
		...(hookConfigs.length === 0
			? {}
			: {
					beforeToolCall: async (context: BeforeToolCallContext, signal?: AbortSignal) => {
						const runs = await fireHooks(
							{
								event: "beforeTool",
								sessionId: session.id,
								cwd: options.cwd,
								tool: context.toolCall.name,
								toolCallId: context.toolCall.id,
								args: context.args,
							},
							signal,
						);
						const denial = firstDenial(runs);
						if (denial === undefined) return undefined;
						session.emit({
							type: "hook.denied",
							tool: context.toolCall.name,
							command: denial.hook.command,
							reason: denial.reason,
							durationMs: denial.durationMs,
						});
						return { block: true, reason: `refused by a hook: ${denial.reason}` };
					},
					afterToolCall: async (context: AfterToolCallContext, signal?: AbortSignal) => {
						await fireHooks(
							{
								event: "afterTool",
								sessionId: session.id,
								cwd: options.cwd,
								tool: context.toolCall.name,
								toolCallId: context.toolCall.id,
								args: context.args,
								isError: context.isError,
							},
							signal,
						);
						return undefined;
					},
				}),
	});

	const abort = (): void => agent.abort();
	options.signal?.addEventListener("abort", abort, { once: true });

	/** A one-turn agent with no tools: the model writes the handoff note the session keeps. */
	const summarize = async (dropped: TranscriptEntry[]): Promise<string | undefined> => {
		if (options.signal?.aborted === true) return undefined;
		const summarizer = new Agent({
			initialState: { model, tools: [], systemPrompt: SUMMARY_SYSTEM_PROMPT },
			streamFn,
		});
		await summarizer.prompt(renderSummaryRequest(dropped));
		const last = summarizer.state.messages.toReversed().find((message) => message.role === "assistant");
		if (last?.role !== "assistant" || last.errorMessage !== undefined) return undefined;
		usage = addUsage(usage, last.usage);
		const summary = last.content
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("")
			.trim();
		return summary.length === 0 ? undefined : summary;
	};

	agent.subscribe(async (event) => {
		options.onEvent?.(event);
		for (const hook of extensionHooks) {
			try {
				await hook(event);
			} catch (hookError) {
				extensionFailures.add(`onEvent: ${errorMessage(hookError)}`);
			}
		}
		if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
			text += event.assistantMessageEvent.delta;
			options.onTextDelta?.(event.assistantMessageEvent.delta);
		}
		if (event.type === "tool_execution_start") {
			session.emit({ type: "tool.started", tool: event.toolName, toolCallId: event.toolCallId });
		}
		if (event.type === "tool_execution_end") {
			session.emit({
				type: "tool.finished",
				tool: event.toolName,
				toolCallId: event.toolCallId,
				isError: event.isError,
				...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			});
		}
		if (event.type === "message_end" && event.message.role === "assistant") {
			usage = addUsage(usage, (event.message as Extract<Message, { role: "assistant" }>).usage);
		}
		// The leading system message is rebuilt from the agent's own prompt and tools, so it is not stored.
		if (event.type === "message_end" && event.message.role !== "system") {
			await session.appendMessage(event.message as Message);
		}
		// Only a turn that ended without a tool call may be compacted: nothing is in flight then.
		// A turn that already spent the budget is not summarized either: that would cost more.
		if (
			options.compaction !== false &&
			budgetStop === undefined &&
			exceededBudget() === undefined &&
			event.type === "message_end" &&
			event.message.role === "assistant" &&
			!event.message.content.some((part) => part.type === "toolCall")
		) {
			const plan = planCompaction(session.transcript(), {
				contextWindow: model.contextWindow,
				...(typeof options.compaction === "object" ? options.compaction : {}),
			});
			const firstKept = plan?.kept[0];
			const summary = plan === undefined ? undefined : await summarize(plan.dropped);
			if (plan !== undefined && firstKept !== undefined && summary !== undefined) {
				await session.compact(summary, firstKept.entryId);
				session.emit({
					type: "session.compacted",
					droppedEntries: plan.dropped.length,
					tokensBefore: plan.tokensBefore,
					tokensAfter: plan.tokensAfter,
				});
				agent.state.messages = [
					...agent.state.messages.filter((message) => message.role === "system"),
					...session.messages(),
				];
				compactions++;
			}
		}
	});

	options.onAgent?.(agent);

	session.emit({ type: "run.started", prompt: options.prompt });
	try {
		await agent.prompt(options.prompt, options.images === undefined ? undefined : [...options.images]);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		session.emit({ type: "run.finished", stopReason: "error", error: message });
		await fireHooks({ event: "runFinished", sessionId: session.id, cwd: options.cwd, stopReason: "error", error: message });
		await session.flush();
		throw error;
	} finally {
		options.signal?.removeEventListener("abort", abort);
		await Promise.all(mcpClients.map((client) => client.close().catch(() => undefined)));
		if (lspPool !== undefined) await lspPool.close();
	}

	const last = agent.state.messages.toReversed().find((message) => message.role === "assistant");
	const stopReason = budgetStop !== undefined ? "budget" : last?.role === "assistant" ? last.stopReason : "unknown";
	const error = last?.role === "assistant" ? last.errorMessage : undefined;
	session.emit({
		type: "run.finished",
		stopReason,
		...(error === undefined ? {} : { error }),
	});
	await fireHooks({
		event: "runFinished",
		sessionId: session.id,
		cwd: options.cwd,
		stopReason,
		...(error === undefined ? {} : { error }),
	});
	await session.flush();
	return {
		sessionId: session.id,
		sessionFile: session.file,
		stopReason,
		...(error === undefined ? {} : { error }),
		text,
		memoryFiles,
		skills: skillNames,
		extensions: extensionNames,
		extensionFailures: [...extensionFailures],
		worktrees,
		todos,
		mcpServers,
		mcpFailures,
		deferredTools,
		permissionMode,
		permissionDenials,
		sandbox: sandbox.kind,
		...(sandbox.reason === undefined ? {} : { sandboxReason: sandbox.reason }),
		usage,
		compactions,
		checkpoints: checkpointCount,
		retries,
		hookFailures,
		...(budgetStop === undefined ? {} : { budgetStop }),
		resumed: options.resume !== undefined,
		...(session.eventsFile === undefined ? {} : { eventsFile: session.eventsFile }),
		...(meta.forkedFrom === undefined ? {} : { forkedFrom: meta.forkedFrom }),
	};
}

function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function addUsage(total: Usage, next: Usage | undefined): Usage {
	if (next === undefined) return total;
	return {
		input: total.input + next.input,
		output: total.output + next.output,
		cacheRead: total.cacheRead + next.cacheRead,
		cacheWrite: total.cacheWrite + next.cacheWrite,
		totalTokens: total.totalTokens + next.totalTokens,
		cost: {
			input: total.cost.input + next.cost.input,
			output: total.cost.output + next.cost.output,
			cacheRead: total.cost.cacheRead + next.cost.cacheRead,
			cacheWrite: total.cost.cacheWrite + next.cost.cacheWrite,
			total: total.cost.total + next.cost.total,
		},
	};
}

async function insideRepository(cwd: string): Promise<boolean> {
	try {
		await repoRoot(cwd);
		return true;
	} catch {
		return false;
	}
}

/**
 * The sandbox a run's shell commands run under. A worktree keeps its objects and refs in the
 * repository's shared git directory, so that directory is writable too or a commit inside a
 * delegation fails.
 */
async function planRunSandbox(
	mode: SandboxMode,
	workspace: string,
	permissionMode: PermissionMode,
): Promise<SandboxPlan> {
	if (mode === "off") return { kind: "none", args: [], reason: "sandboxing is off" };
	const writeWorkspace = permissionMode !== "read-only" && permissionMode !== "plan";
	let gitDir: string | undefined;
	if (writeWorkspace) {
		try {
			gitDir = await gitCommonDir(workspace);
		} catch {
			// Not a repository: the workspace is the only tree a command may write.
		}
	}
	return planSandbox(
		{
			mode,
			cwd: workspace,
			policy: sandboxPolicy({
				workspace,
				writeWorkspace,
				network: permissionMode === "full-access",
				...(gitDir === undefined ? {} : { extraWritable: [gitDir] }),
			}),
		},
		await probeSandbox(findSandbox()),
	);
}
