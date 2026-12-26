/**
 * How an outside agent's calls land on the policy of the run that delegated: what a call does, and
 * what the run's mode and rules allow without asking. An outside agent gets the same verdicts
 * Anvil's own tools get, so a delegation can never widen the authority it was given.
 */

import {
	describeRule,
	matchRule,
	type Approver,
	type PermissionMode,
	type PolicyRule,
	type ToolEffect,
} from "@anvil-agent/policy";
import { recordOf } from "./record.ts";

const EFFECTS: Record<string, ToolEffect> = {
	read: "read",
	search: "read",
	fetch: "read",
	think: "read",
	edit: "write",
	delete: "write",
	move: "write",
	execute: "execute",
	switch_mode: "execute",
	other: "execute",
};

export const ALLOW_KINDS = ["allow_once", "allow_always"];
export const REJECT_KINDS = ["reject_once", "reject_always"];

/** What a tool call does, from the kind the agent gave it. An unknown kind executes. */
export function effectOf(kind: unknown): ToolEffect {
	return (typeof kind === "string" ? EFFECTS[kind] : undefined) ?? "execute";
}

/** The same verdicts the policy gate gives Anvil's own tools. */
export function disposition(mode: PermissionMode, effect: ToolEffect): "allow" | "approve" | "deny" {
	if (effect === "read" || mode === "full-access") return "allow";
	if (mode === "read-only" || mode === "plan") return "deny";
	if (mode === "auto-edit" && effect === "write") return "allow";
	return "approve";
}

/** The first option of the wanted kinds, in the order they are preferred. */
export function optionFor(options: unknown[], kinds: string[]): string | undefined {
	for (const kind of kinds) {
		for (const option of options) {
			const record = recordOf(option);
			if (record.kind === kind && typeof record.optionId === "string") return record.optionId;
		}
	}
	return undefined;
}

export interface OutsideDecision {
	decision: "allow" | "deny";
	/** What the rule that decided the call says about itself, when one did. */
	rule?: string;
}

export interface OutsideDecisionInput {
	mode: PermissionMode;
	effect: ToolEffect;
	/** The name a rule's `tool` matches against. */
	tool: string;
	/** What the approver is shown. */
	params: unknown;
	/** What a rule's `path` and `command` match against. Defaults to `params`. */
	match?: unknown;
	rules?: readonly PolicyRule[];
	approve?: Approver;
}

/**
 * The verdict for one call an outside agent asks for. A `deny` rule refuses it whatever the mode,
 * an `ask` rule asks even where the mode would allow it on its own, and an `allow` rule only skips
 * the question the mode would ask — so no rule widens a mode, and read-only still refuses.
 */
export async function decide(input: OutsideDecisionInput): Promise<OutsideDecision> {
	const rule = matchRule(input.rules ?? [], input.tool, input.match ?? input.params);
	const verdict = disposition(input.mode, input.effect);
	const asks = rule?.effect === "ask" || (verdict === "approve" && rule?.effect !== "allow");

	let decision: "allow" | "deny";
	if (rule?.effect === "deny" || verdict === "deny") decision = "deny";
	else if (!asks) decision = "allow";
	else if (input.approve === undefined) decision = "deny";
	else {
		const answer = await input.approve({
			tool: input.tool,
			effect: input.effect,
			mode: input.mode,
			params: input.params,
		});
		decision = answer === "allow" ? "allow" : "deny";
	}
	return { decision, ...(rule === undefined ? {} : { rule: describeRule(rule) }) };
}
