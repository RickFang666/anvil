/**
 * The parts of ACP v1 this agent speaks: the protocol version, what a client says it supports, how
 * a prompt becomes text, and how Anvil's permission modes are advertised. Every field name follows
 * the v1 schema; see docs/ACP.md for the sources.
 */

import { PERMISSION_MODES, type PermissionMode } from "@anvil-agent/policy";
import { AcpError, INVALID_PARAMS } from "@anvil-agent/acp-client";

export { ACP_PROTOCOL_VERSION } from "@anvil-agent/acp-client";

export type AcpStopReason = "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";

export type AcpToolKind =
	| "read"
	| "edit"
	| "delete"
	| "move"
	| "search"
	| "execute"
	| "think"
	| "fetch"
	| "switch_mode"
	| "other";

export interface AcpToolCallContent {
	type: "content";
	content: { type: "text"; text: string };
}

export interface AcpClientCapabilities {
	readTextFile: boolean;
	writeTextFile: boolean;
	terminal: boolean;
	plan: boolean;
	notices: boolean;
	compaction: boolean;
	booleanConfigOptions: boolean;
	subagents: boolean;
}

function isObject(value: unknown): boolean {
	return typeof value === "object" && value !== null;
}

/** Omitted means unsupported, so every flag starts out false. */
export function parseClientCapabilities(value: unknown): AcpClientCapabilities {
	const record = (isObject(value) ? value : {}) as Record<string, unknown>;
	const fs = (isObject(record.fs) ? record.fs : {}) as Record<string, unknown>;
	const session = (isObject(record.session) ? record.session : {}) as Record<string, unknown>;
	const configOptions = (isObject(session.configOptions) ? session.configOptions : {}) as Record<string, unknown>;
	return {
		readTextFile: fs.readTextFile === true,
		writeTextFile: fs.writeTextFile === true,
		terminal: record.terminal === true,
		plan: isObject(record.plan),
		notices: isObject(session.notices),
		compaction: isObject(session.compaction),
		booleanConfigOptions: isObject(configOptions.boolean),
		subagents: isObject(record.subagents),
	};
}

/**
 * The prompt as one string. Text, resource links and embedded resources become text; an image or
 * an audio block is refused, because the agent does not advertise those prompt capabilities.
 */
export function renderPrompt(blocks: unknown): string {
	if (!Array.isArray(blocks)) throw new AcpError(INVALID_PARAMS, "prompt must be an array of content blocks");
	const parts: string[] = [];
	for (const block of blocks) {
		const record = (isObject(block) ? block : {}) as Record<string, unknown>;
		switch (record.type) {
			case "text":
				if (typeof record.text === "string") parts.push(record.text);
				break;
			case "resource_link":
				parts.push(`[${String(record.name ?? record.uri ?? "resource")}](${String(record.uri ?? "")})`);
				break;
			case "resource": {
				const resource = (isObject(record.resource) ? record.resource : {}) as Record<string, unknown>;
				const uri = String(resource.uri ?? "");
				parts.push(
					typeof resource.text === "string" ? `--- ${uri}\n${resource.text}\n---` : `[resource](${uri})`,
				);
				break;
			}
			default:
				throw new AcpError(INVALID_PARAMS, `unsupported content block "${String(record.type)}"`);
		}
	}
	const text = parts.join("\n");
	if (text.trim() === "") throw new AcpError(INVALID_PARAMS, "prompt has no text");
	return text;
}

const MODE_NAMES: Record<PermissionMode, string> = {
	"read-only": "Read only",
	plan: "Plan",
	"approval-required": "Approval required",
	"auto-edit": "Auto edit",
	"full-access": "Full access",
};

const MODE_DESCRIPTIONS: Record<PermissionMode, string> = {
	"read-only": "No writes, no commands",
	plan: "Investigate and propose a plan; no writes or commands",
	"approval-required": "Ask before every mutating tool",
	"auto-edit": "Auto-approve file edits, ask for everything else",
	"full-access": "No permission prompts",
};

/** The legacy mode API, which clients may still switch through `session/set_mode`. */
export function modesOf(current: PermissionMode): {
	currentModeId: PermissionMode;
	availableModes: { id: PermissionMode; name: string; description: string }[];
} {
	return {
		currentModeId: current,
		availableModes: PERMISSION_MODES.map((id) => ({ id, name: MODE_NAMES[id], description: MODE_DESCRIPTIONS[id] })),
	};
}

export const MODE_CONFIG_ID = "mode";

/** The preferred config-option API: the same modes as one select option. */
export function configOptionsOf(current: PermissionMode): {
	id: string;
	name: string;
	description: string;
	category: string;
	type: string;
	currentValue: PermissionMode;
	options: { value: PermissionMode; name: string; description: string }[];
}[] {
	return [
		{
			id: MODE_CONFIG_ID,
			name: "Permission mode",
			description: "How Anvil asks for approval",
			category: "mode",
			type: "select",
			currentValue: current,
			options: PERMISSION_MODES.map((value) => ({
				value,
				name: MODE_NAMES[value],
				description: MODE_DESCRIPTIONS[value],
			})),
		},
	];
}

const TOOL_KINDS: Record<string, AcpToolKind> = {
	read: "read",
	write: "edit",
	edit: "edit",
	bash: "execute",
	glob: "search",
	grep: "search",
	skill: "read",
	remember: "edit",
	code: "execute",
	tool_search: "search",
	tool_call: "other",
	delegate: "other",
	worktree_merge: "edit",
	worktree_discard: "delete",
};

export function toolKind(tool: string): AcpToolKind {
	return TOOL_KINDS[tool] ?? "other";
}

/** The text blocks of a tool result, as tool-call content. Anything else is left out. */
export function toolCallContent(result: unknown): AcpToolCallContent[] {
	const blocks = (isObject(result) ? (result as { content?: unknown }).content : undefined);
	if (!Array.isArray(blocks)) return [];
	const content: AcpToolCallContent[] = [];
	for (const block of blocks) {
		const record = (isObject(block) ? block : {}) as Record<string, unknown>;
		if (record.type === "text" && typeof record.text === "string" && record.text !== "") {
			content.push({ type: "content", content: { type: "text", text: record.text } });
		}
	}
	return content;
}
