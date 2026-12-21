/**
 * The composition root for one agent run: a model pointed at the gateway, the workspace tools, and a
 * session that records every message the kernel produces.
 */

import { join } from "node:path";
import { Agent, type AgentEvent, type AgentTool, type StreamFn } from "@anvil/agent-core";
import { createCodemodeTool } from "@anvil/codemode";
import {
	type ExtensionContext,
	type LoadExtensionsOptions,
	loadExtensions,
	renderExtensionPrompts,
	resolveExtensionTools,
} from "@anvil/extensions";
import { createStreamFn, type Api, type ClientProtocol, type Message, type Model } from "@anvil/llm";
import { createRememberTool, loadMemory, type LoadMemoryOptions } from "@anvil/memory";
import { Session } from "@anvil/session";
import {
	createSkillTool,
	discoverSkills,
	type DiscoverSkillsOptions,
	renderSkillCatalog,
} from "@anvil/skills";
import { createWorkspace, createWorkspaceTools, errorMessage } from "@anvil/tools";

const SYSTEM_PROMPT = `You are Anvil, a coding agent working inside a workspace directory.
Use the read, write, edit, and bash tools to inspect and change files. Read before you edit, keep
changes minimal, and answer with a short summary of what you did once the work is done.`;

export interface RunOptions {
	cwd: string;
	prompt: string;
	/** Base URL of the gateway the kernel talks to. */
	gatewayUrl: string;
	/** Model id the gateway serves. */
	model: string;
	/** Protocol the kernel speaks to the gateway. Default: `anthropic-messages`. */
	protocol?: ClientProtocol;
	/** Defaults to `<cwd>/.anvil/sessions`. */
	sessionDir?: string;
	/** Project and user instructions plus the agent's own notes. Default: on. */
	memory?: boolean | Omit<LoadMemoryOptions, "cwd">;
	/** Skill discovery. Default: on. */
	skills?: boolean | Omit<DiscoverSkillsOptions, "cwd">;
	/** Extension loading. Default: on. */
	extensions?: boolean | Omit<LoadExtensionsOptions, "cwd">;
	/** The `code` tool, which runs a program against the run's tools. Default: on. */
	codemode?: boolean;
	/** Replaces the built-in system prompt; memory and the skill catalog are still appended. */
	systemPrompt?: string;
	apiKey?: string;
	signal?: AbortSignal;
	onTextDelta?: (delta: string) => void;
	onEvent?: (event: AgentEvent) => void;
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
}

export async function runPrompt(options: RunOptions): Promise<RunResult> {
	const protocol = options.protocol ?? "anthropic-messages";
	const model: Model<Api> = {
		id: options.model,
		name: options.model,
		api: protocol === "anthropic-messages" ? "anthropic-messages" : "openai-completions",
		provider: "anvil-gateway",
		baseUrl: options.gatewayUrl,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: 200_000,
		maxTokens: 4096,
	};

	const session = await Session.create({
		dir: options.sessionDir ?? join(options.cwd, ".anvil", "sessions"),
		cwd: options.cwd,
		model: { provider: model.provider, model: model.id },
		title: options.prompt.slice(0, 80),
	});

	const upstream = createStreamFn(protocol);
	const streamFn: StreamFn = (streamModel, context, streamOptions) =>
		upstream(streamModel, context, {
			...streamOptions,
			headers: { ...streamOptions?.headers, "x-anvil-session": session.id },
			...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
		});

	const workspace = createWorkspace(options.cwd);
	const tools: AgentTool<any>[] = [...createWorkspaceTools(workspace)];
	const promptSections: string[] = [options.systemPrompt ?? SYSTEM_PROMPT];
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

	if (options.codemode !== false) tools.push(createCodemodeTool({ tools: [...tools] }));

	const agent = new Agent({
		initialState: {
			model,
			tools,
			systemPrompt: promptSections.join("\n\n"),
		},
		streamFn,
	});

	const abort = (): void => agent.abort();
	options.signal?.addEventListener("abort", abort, { once: true });

	let text = "";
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
		// The leading system message is rebuilt from the agent's own prompt and tools, so it is not stored.
		if (event.type === "message_end" && event.message.role !== "system") {
			await session.appendMessage(event.message as Message);
		}
	});

	session.emit({ type: "run.started", prompt: options.prompt });
	try {
		await agent.prompt(options.prompt);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		session.emit({ type: "run.finished", stopReason: "error", error: message });
		throw error;
	} finally {
		options.signal?.removeEventListener("abort", abort);
	}

	const last = agent.state.messages.toReversed().find((message) => message.role === "assistant");
	const stopReason = last?.role === "assistant" ? last.stopReason : "unknown";
	const error = last?.role === "assistant" ? last.errorMessage : undefined;
	session.emit({
		type: "run.finished",
		stopReason,
		...(error === undefined ? {} : { error }),
	});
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
	};
}
