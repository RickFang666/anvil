/**
 * How an outside agent's calls land on the policy of the run that delegated: what a call does, and
 * what the run's mode allows without asking. An outside agent gets the same verdicts Anvil's own
 * tools get, so a delegation can never widen the authority it was given.
 */

import type { PermissionMode, ToolEffect } from "@anvil/policy";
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
	if (mode === "read-only") return "deny";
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
