/**
 * The delegations a session handed out, as one list. A run answers each `delegate` call with a
 * report of its own; read side by side they say what was asked of whom, and how each one ended.
 */

import type { Message } from "@anvil/llm";

export interface DelegationRecord {
	toolCallId: string;
	/** The task as the model wrote it. */
	task?: string;
	/** The worktree the sub-agent worked in. */
	name?: string;
	path?: string;
	branch?: string;
	/** The outside agent that did the work; absent when Anvil's own kernel did it. */
	agent?: string;
	/** How the sub-agent's own run ended. */
	stopReason?: string;
	/** The session that recorded what the sub-agent did. */
	sessionId?: string;
	/** True when the delegation failed: the sub-agent failed, or no worktree could be made. */
	failed: boolean;
	/** Milliseconds the delegation took. */
	durationMs?: number;
}

const DELEGATE = "delegate";

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optional<TKey extends string>(key: TKey, value: string | undefined): Partial<Record<TKey, string>> {
	return value === undefined ? {} : ({ [key]: value } as Record<TKey, string>);
}

/** Every `delegate` call in a transcript, in the order the results came back. */
export function listDelegations(transcript: readonly { message: Message }[]): DelegationRecord[] {
	const calls = new Map<string, { task?: string; agent?: string }>();
	const records: DelegationRecord[] = [];
	for (const { message } of transcript) {
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type !== "toolCall" || part.name !== DELEGATE) continue;
				calls.set(part.id, { task: text(part.arguments.task), agent: text(part.arguments.agent) });
			}
			continue;
		}
		if (message.role !== "toolResult" || message.toolName !== DELEGATE) continue;
		const call = calls.get(message.toolCallId);
		const details = (message.details ?? {}) as Record<string, unknown>;
		records.push({
			toolCallId: message.toolCallId,
			...optional("task", call?.task),
			...optional("name", text(details.name)),
			...optional("path", text(details.path)),
			...optional("branch", text(details.branch)),
			...optional("agent", text(details.agent)),
			...optional("stopReason", text(details.stopReason)),
			...optional("sessionId", text(details.sessionId)),
			failed: message.isError,
			...(message.durationMs === undefined ? {} : { durationMs: message.durationMs }),
		});
	}
	return records;
}
