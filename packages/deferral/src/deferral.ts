/**
 * Deferred tool exposure. A run with many tools pays for every schema in every request, and the
 * schemas crowd out the conversation. Here the model sees a fixed, small tool set instead: the
 * tools it may call directly, plus `tool_search` to find a hidden one and `tool_call` to run it.
 * Hidden means unlisted, never unreachable: `tool_call` validates the arguments against the
 * target's own schema and runs the target itself, so a tool that was gated by the policy stays
 * gated.
 */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { type JsonObject, validateToolArguments } from "@anvil-agent/llm";
import { obj, str, unknown } from "@anvil-agent/schema";
import { errorMessage, errorResult, textResult } from "@anvil-agent/tools";

export const TOOL_SEARCH_NAME = "tool_search";
export const TOOL_CALL_NAME = "tool_call";
/** Tools from an MCP server are named `mcp__<server>__<tool>` and are deferred by default. */
export const MCP_TOOL_PREFIX = "mcp__";

const DEFAULT_MAX_RESULTS = 10;
const DEFAULT_SCHEMA_BUDGET_BYTES = 8 * 1024;
const TRUNCATED_DESCRIPTION_CHARS = 200;

export interface DeferralOptions {
	/** Tools the request must not list. They stay callable through {@link TOOL_CALL_NAME}. */
	hidden: readonly AgentTool<any>[];
	/** How many hits one search returns. Default: 10. */
	maxResults?: number;
	/** Bytes one search answer may spend on input schemas. Default: 8192. */
	schemaBudgetBytes?: number;
}

export interface ToolSearchDetails {
	query: string;
	matches: string[];
	/** How many matches came back with their input schema. */
	withSchema: number;
}

export interface ToolCallDetails {
	tool: string;
	/** Set when the call never reached the tool. */
	stage?: "unknown_tool" | "bad_arguments" | "validation";
}

export type DeferToolsOption = boolean | { direct?: readonly string[]; hidden?: readonly string[] };

export interface DeferralSplit {
	direct: AgentTool<any>[];
	hidden: AgentTool<any>[];
}

const searchParameters = obj({
	query: str({ description: "Words to look for in a deferred tool's name and description." }),
});

const callParameters = obj({
	name: str({ description: `Exact name of a deferred tool, as ${TOOL_SEARCH_NAME} returned it.` }),
	arguments: unknown({ description: "JSON object of arguments for that tool, matching its inputSchema." }),
});

function byName(left: AgentTool<any>, right: AgentTool<any>): number {
	return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

/** An exact name wins outright; a name match outranks a description match. */
function score(tool: AgentTool<any>, query: string): number {
	const name = tool.name.toLowerCase();
	if (name === query) return 100;
	let value = 0;
	if (name.includes(query)) value += 3;
	if (tool.description.toLowerCase().includes(query)) value += 1;
	return value;
}

function rank(hidden: readonly AgentTool<any>[], query: string): AgentTool<any>[] {
	const trimmed = query.trim().toLowerCase();
	if (trimmed === "") return [...hidden].sort(byName);
	return hidden
		.map((tool) => ({ tool, score: score(tool, trimmed) }))
		.filter((entry) => entry.score > 0)
		.sort((left, right) => right.score - left.score || byName(left.tool, right.tool))
		.map((entry) => entry.tool);
}

/** The longest form of a hit that still fits: schema, description, cut description, bare name. */
function fit(tool: AgentTool<any>, budget: number): string | undefined {
	const candidates = [
		`- ${tool.name}: ${tool.description}\n  inputSchema: ${JSON.stringify(tool.parameters)}`,
		`- ${tool.name}: ${tool.description}`,
		`- ${tool.name}: ${tool.description.slice(0, TRUNCATED_DESCRIPTION_CHARS)}`,
		`- ${tool.name}`,
	];
	return candidates.find((line) => line.length <= budget);
}

function nameLines(tools: readonly AgentTool<any>[], budget: number): string {
	const names: string[] = [];
	let used = 0;
	for (const tool of tools) {
		if (used + tool.name.length + 2 > budget) break;
		used += tool.name.length + 2;
		names.push(tool.name);
	}
	return names.join(", ");
}

export function createDeferralTools(options: DeferralOptions): AgentTool<any>[] {
	const hidden = [...options.hidden];
	const registry = new Map(hidden.map((tool) => [tool.name, tool]));
	const maxResults = options.maxResults ?? DEFAULT_MAX_RESULTS;
	const schemaBudgetBytes = options.schemaBudgetBytes ?? DEFAULT_SCHEMA_BUDGET_BYTES;

	const search: AgentTool<typeof searchParameters, ToolSearchDetails> = {
		name: TOOL_SEARCH_NAME,
		label: "Search tools",
		description:
			`Search the ${hidden.length} tools that are not listed in this request, and get back their names, descriptions and input schemas. ` +
			`Call one with ${TOOL_CALL_NAME}({ name, arguments }). ` +
			"An exact tool name matches best, then a name that contains the query, then a description that does.",
		parameters: searchParameters,
		async execute(_toolCallId, params) {
			const matches = rank(hidden, params.query).slice(0, maxResults);
			if (matches.length === 0) {
				return textResult(
					`No deferred tool matches "${params.query}". Deferred tools: ${nameLines([...hidden].sort(byName), schemaBudgetBytes)}.`,
					{ query: params.query, matches: [], withSchema: 0 } satisfies ToolSearchDetails,
				);
			}

			const lines: string[] = [];
			const matched: string[] = [];
			let used = 0;
			let withSchema = 0;
			for (const tool of matches) {
				const line = fit(tool, schemaBudgetBytes - used);
				if (line === undefined) break;
				if (line.includes("inputSchema:")) withSchema++;
				used += line.length;
				lines.push(line);
				matched.push(tool.name);
			}
			const header =
				`${lines.length} of ${hidden.length} deferred tools match "${params.query}". ` +
				`Call one with ${TOOL_CALL_NAME}({ name, arguments }).` +
				(withSchema < lines.length ? " Schemas that did not fit the byte budget were left out; search again with a narrower query." : "");
			return textResult(`${header}\n\n${lines.join("\n")}`, {
				query: params.query,
				matches: matched,
				withSchema,
			} satisfies ToolSearchDetails);
		},
	};

	const call: AgentTool<typeof callParameters, ToolCallDetails> = {
		name: TOOL_CALL_NAME,
		label: "Call a deferred tool",
		description:
			"Call a tool that tool_search returned. The arguments are validated against that tool's input schema, " +
			"and the tool runs exactly as a direct call would, permission mode included.",
		parameters: callParameters,
		async execute(toolCallId, params, signal, onUpdate): Promise<AgentToolResult<ToolCallDetails>> {
			const name = params.name;
			const unknown = (): AgentToolResult<ToolCallDetails> =>
				errorResult(
					`"${name}" is not a deferred tool. Deferred tools: ${nameLines([...hidden].sort(byName), schemaBudgetBytes)}.`,
					{ tool: name, stage: "unknown_tool" },
				);
			if (name === TOOL_SEARCH_NAME || name === TOOL_CALL_NAME) {
				return errorResult(`"${name}" is not deferred: call it directly.`, { tool: name, stage: "unknown_tool" });
			}
			const tool = registry.get(name);
			if (tool === undefined) return unknown();

			const raw = params.arguments;
			if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
				return errorResult(
					`The arguments of "${name}" must be a JSON object.\n\nIts inputSchema:\n${JSON.stringify(tool.parameters, null, 2)}`,
					{ tool: name, stage: "bad_arguments" },
				);
			}
			let args: unknown;
			try {
				args = validateToolArguments(tool, { type: "toolCall", id: toolCallId, name, arguments: raw as JsonObject });
			} catch (error) {
				return errorResult(
					`${errorMessage(error)}\n\nThe inputSchema of "${name}":\n${JSON.stringify(tool.parameters, null, 2)}`,
					{ tool: name, stage: "validation" },
				);
			}
			return tool.execute(toolCallId, args as any, signal, onUpdate);
		},
	};

	return [search, call];
}

/**
 * Which tools the request lists. By default every MCP tool is deferred and everything else stays
 * direct; `{ hidden }` and `{ direct }` name the tools themselves, and `false` defers nothing.
 */
export function splitDeferral(tools: readonly AgentTool<any>[], option: DeferToolsOption = true): DeferralSplit {
	if (option === false) return { direct: [...tools], hidden: [] };
	const explicit = option === true ? {} : option;
	const directNames = explicit.direct;
	const hiddenNames = new Set(
		explicit.hidden ??
			(directNames === undefined
				? tools.filter((tool) => tool.name.startsWith(MCP_TOOL_PREFIX)).map((tool) => tool.name)
				: tools.filter((tool) => !directNames.includes(tool.name)).map((tool) => tool.name)),
	);
	const directSet = directNames === undefined ? undefined : new Set(directNames);
	const hidden = tools.filter((tool) => hiddenNames.has(tool.name) && directSet?.has(tool.name) !== true);
	const hiddenSet = new Set(hidden.map((tool) => tool.name));
	return { direct: tools.filter((tool) => !hiddenSet.has(tool.name)), hidden };
}

/** The system-prompt section that tells the model the hidden tools exist and how to reach them. */
export function renderDeferredPrompt(hidden: readonly AgentTool<any>[]): string {
	return [
		"# Deferred tools",
		"",
		`${hidden.length} tools are not listed in this request, because their schemas would crowd out the conversation. ` +
			`Find them with \`${TOOL_SEARCH_NAME}({ query })\`, which answers with names, descriptions and the input schemas that fit its byte budget, ` +
			`then call one with \`${TOOL_CALL_NAME}({ name, arguments })\`. ` +
			`\`${TOOL_CALL_NAME}\` validates the arguments against the tool's schema and runs the tool exactly as a direct call would, permission mode included.`,
	].join("\n");
}
