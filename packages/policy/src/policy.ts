/**
 * Permission modes: one knob that decides which tool calls run, which need a human, and which are
 * refused. A run never gains authority from the run that delegated to it: an inherited mode is
 * narrowed to the ceiling, while a mode that is asked for above the ceiling is refused outright.
 * Rules narrow a mode further, or ask about a call the mode would allow on its own.
 *
 * `plan` is read-only for tools — it allows reads and refuses writes and commands — and exists so a
 * run investigates and proposes a plan instead of making changes. Its authority ranks with
 * read-only: a read-only ceiling narrows it to read-only, and no rule widens it.
 */

import type { AgentTool } from "@anvil-agent/agent-core";
import { errorResult } from "@anvil-agent/tools";
import { describeRule, matchRule, type PolicyRule } from "./rules.ts";

export const PERMISSION_MODES = ["read-only", "plan", "approval-required", "auto-edit", "full-access"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export type ToolEffect = "read" | "write" | "execute";

export type ApprovalDecision = "allow" | "deny";

export type DenialReason = "mode_read_only" | "approval_denied" | "no_approver" | "rule_denied";

export interface ApprovalRequest {
	tool: string;
	effect: ToolEffect;
	mode: PermissionMode;
	params: unknown;
}

export type Approver = (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;

export interface PolicyDenial {
	tool: string;
	effect: ToolEffect;
	mode: PermissionMode;
	reason: DenialReason;
	/** What the rule that refused the call says about itself. Set only for a `deny` rule. */
	rule?: string;
}

export interface PolicyOptions {
	mode: PermissionMode;
	/** Effects of tools the caller knows about. A tool's own `effect` field wins over this. */
	effects?: Record<string, ToolEffect>;
	/** Asked whenever a call needs approval. Without one, a call that needs approval is refused. */
	approve?: Approver;
	/** Rules read from the configuration, tried in order. The first one that matches decides. */
	rules?: readonly PolicyRule[];
	onDenied?: (denial: PolicyDenial) => void;
}

export interface Policy {
	readonly mode: PermissionMode;
	readonly rules: readonly PolicyRule[];
	disposition(effect: ToolEffect): "allow" | "approve" | "deny";
	effectOf(tool: { name: string; effect?: unknown }): ToolEffect;
	/** The reason the call is refused, or undefined when it may run. */
	check(tool: { name: string; effect?: unknown }, params: unknown): Promise<DenialReason | undefined>;
}

const BUILT_IN_EFFECTS: Record<string, ToolEffect> = {
	read: "read",
	glob: "read",
	grep: "read",
	skill: "read",
	web_fetch: "read",
	web_search: "read",
	todo_write: "read",
	ask_user: "read",
	remember: "write",
	write: "write",
	edit: "write",
	delegate: "write",
	worktree_merge: "write",
	worktree_discard: "write",
	bash: "execute",
	code: "execute",
};

const DENIAL_TEXT: Record<DenialReason, string> = {
	mode_read_only: "read-only mode forbids it",
	approval_denied: "the approval was denied",
	no_approver: "no approver is available",
	rule_denied: "a rule forbids it",
};

/**
 * What a mode does with a call of the given effect, before rules are consulted. `plan` allows reads
 * only: a write or a command is refused outright, never offered for approval.
 */
export function disposition(mode: PermissionMode, effect: ToolEffect): "allow" | "approve" | "deny" {
	if (effect === "read" || mode === "full-access") return "allow";
	if (mode === "read-only" || mode === "plan") return "deny";
	if (mode === "auto-edit" && effect === "write") return "allow";
	return "approve";
}

/** What the model reads when the mode itself refuses a call; plan mode tells it to propose instead. */
function modeDenialText(mode: PermissionMode, reason: DenialReason, effect: ToolEffect): string {
	if (mode === "plan" && reason === "mode_read_only") {
		return effect === "execute"
			? "plan mode allows reads only; propose the command in your plan instead of running it"
			: "plan mode allows reads only; propose the change in your plan instead of making it";
	}
	return DENIAL_TEXT[reason];
}

export function createPolicy(options: PolicyOptions): Policy {
	const mode = options.mode;
	const rules = options.rules ?? [];
	const policy: Policy = {
		mode,
		rules,
		disposition: (effect) => disposition(mode, effect),
		effectOf(tool) {
			const declared = tool.effect;
			if (declared === "read" || declared === "write" || declared === "execute") return declared;
			return options.effects?.[tool.name] ?? BUILT_IN_EFFECTS[tool.name] ?? "write";
		},
		async check(tool, params) {
			const effect = policy.effectOf(tool);
			const rule = matchRule(rules, tool.name, params);
			const verdict = disposition(mode, effect);

			let reason: DenialReason | undefined;
			if (rule?.effect === "deny") reason = "rule_denied";
			else if (verdict === "deny") reason = "mode_read_only";
			else if (rule?.effect === "ask" || (verdict === "approve" && rule?.effect !== "allow")) {
				if (options.approve === undefined) reason = "no_approver";
				else if ((await options.approve({ tool: tool.name, effect, mode, params })) !== "allow") {
					reason = "approval_denied";
				}
			}
			if (reason === undefined) return undefined;
			options.onDenied?.({
				tool: tool.name,
				effect,
				mode,
				reason,
				...(reason === "rule_denied" && rule !== undefined ? { rule: describeRule(rule) } : {}),
			});
			return reason;
		},
	};
	return policy;
}

/** Wraps a tool so every call passes the policy first; a refused call never reaches the tool. */
export function applyPolicy(tool: AgentTool<any>, policy: Policy): AgentTool<any> {
	return {
		...tool,
		async execute(toolCallId, params, signal, onUpdate) {
			const reason = await policy.check(tool, params);
			if (reason === undefined) return tool.execute(toolCallId, params, signal, onUpdate);
			const rule = reason === "rule_denied" ? matchRule(policy.rules, tool.name, params) : undefined;
			const denial: PolicyDenial = {
				tool: tool.name,
				effect: policy.effectOf(tool),
				mode: policy.mode,
				reason,
				...(rule === undefined ? {} : { rule: describeRule(rule) }),
			};
			return errorResult(
				rule === undefined
					? `The ${denial.effect} tool "${tool.name}" was refused in ${policy.mode} mode: ${modeDenialText(policy.mode, reason, denial.effect)}.`
					: `The ${denial.effect} tool "${tool.name}" was refused by a rule that forbids ${denial.rule}.`,
				denial,
			);
		},
	};
}

export interface ResolveModeInput {
	/** A mode the caller asked for by name. Above the ceiling it is refused rather than narrowed. */
	requested?: string;
	/** The widest mode this run may use. Default: `full-access`. */
	ceiling?: string;
	/** The mode of the run that delegated here. Default: `full-access`. */
	inherited?: string;
}

export interface ResolvedMode {
	mode: PermissionMode;
	/** Set when an inherited mode was wider than the ceiling and had to be narrowed. */
	clamped?: { from: PermissionMode; to: PermissionMode };
}

export function isPermissionMode(value: unknown): value is PermissionMode {
	return typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value);
}

function parseMode(value: string, label: string): PermissionMode {
	if (!isPermissionMode(value)) {
		throw new Error(`unknown ${label} permission mode "${value}"; expected one of ${PERMISSION_MODES.join(", ")}`);
	}
	return value;
}

const MODE_RANK: Record<PermissionMode, number> = {
	"read-only": 0,
	plan: 0,
	"approval-required": 1,
	"auto-edit": 2,
	"full-access": 3,
};

/**
 * How wide a mode is, for ceilings. `plan` has the authority of read-only — it allows reads and
 * refuses changes — so it ranks beside read-only rather than above it: a read-only ceiling narrows
 * a plan run to read-only, and a plan ceiling narrows every wider mode to plan.
 */
export function modeRank(mode: PermissionMode): number {
	return MODE_RANK[mode];
}

export function resolveMode(input: ResolveModeInput): ResolvedMode {
	const ceiling = input.ceiling === undefined ? "full-access" : parseMode(input.ceiling, "ceiling");
	if (input.requested !== undefined) {
		const requested = parseMode(input.requested, "requested");
		if (modeRank(requested) > modeRank(ceiling)) {
			throw new Error(`permission mode "${requested}" is above the ceiling "${ceiling}"`);
		}
		// A read-only ceiling narrows plan to read-only: the same tool authority, without the plan prompt.
		if (requested === "plan" && ceiling === "read-only") return { mode: "read-only" };
		return { mode: requested };
	}
	const inherited = input.inherited === undefined ? "full-access" : parseMode(input.inherited, "inherited");
	// Plan and read-only share an authority rank, so a read-only ceiling has to narrow plan by name.
	if (inherited === "plan" && ceiling === "read-only") {
		return { mode: "read-only", clamped: { from: "plan", to: "read-only" } };
	}
	if (modeRank(inherited) > modeRank(ceiling)) return { mode: ceiling, clamped: { from: inherited, to: ceiling } };
	return { mode: inherited };
}
