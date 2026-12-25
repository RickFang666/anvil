/**
 * What an outside agent did, as a session of its own: the task it was given, the answer it came
 * back with, and an event log of the tool calls it reported and the permissions it was refused. A
 * delegation to another vendor's agent is then something `anvil sessions`, `anvil events`,
 * `anvil search` and `anvil export` can read like any other run.
 */

import type { OutsidePermission, OutsidePromptResult, OutsideToolCall } from "@anvil-agent/acp-client";
import type { AssistantMessage, StopReason } from "@anvil-agent/llm";
import type { PermissionMode } from "@anvil-agent/policy";
import { Session } from "@anvil-agent/session";

/** The ACP stop reasons Anvil's transcripts know; anything else is recorded as a finished turn. */
const STOP_REASONS: Record<string, StopReason> = {
	end_turn: "stop",
	max_tokens: "length",
	max_turn_requests: "stop",
	refusal: "stop",
	cancelled: "aborted",
	error: "error",
};

/** Statuses an agent reports once a tool call is over. */
const ENDED = new Set(["completed", "failed"]);

export interface OutsideRecordCallbacks {
	onToolCall: (call: OutsideToolCall) => void;
	onToolCallUpdate: (call: OutsideToolCall) => void;
	onPermission: (permission: OutsidePermission) => void;
}

export interface OutsideRecordInput {
	/** Session directory of the run that delegated. */
	dir: string;
	/** Directory the agent works in. */
	cwd: string;
	/** The name the delegation asked for the agent by. */
	name: string;
	prompt: string;
	/** Permission mode the delegation ran under; a refusal is recorded against it. */
	mode: PermissionMode;
	/** Also append the event log next to the session file. Default: on. */
	events?: boolean;
	/** Runs the agent. The callbacks report what it does while it runs. */
	run: (callbacks: OutsideRecordCallbacks) => Promise<OutsidePromptResult>;
}

export interface OutsideRecord {
	result: OutsidePromptResult;
	sessionId: string;
	sessionFile: string;
}

export async function recordOutsideRun(input: OutsideRecordInput): Promise<OutsideRecord> {
	const session = await Session.create({
		dir: input.dir,
		cwd: input.cwd,
		model: { provider: "acp", model: input.name },
		title: `outside: ${input.name} - ${input.prompt.replaceAll(/\s+/g, " ").trim()}`.slice(0, 80),
		events: input.events !== false,
	});
	session.emit({ type: "run.started", prompt: input.prompt });
	await session.appendMessage({ role: "user", content: input.prompt, timestamp: Date.now() });

	// A tool call the agent never reported an end for stays open: the log says what was reported.
	const open = new Set<string>();
	const result = await input.run({
		onToolCall: (call) => {
			open.add(call.id);
			session.emit({ type: "tool.started", tool: call.title, toolCallId: call.id });
		},
		onToolCallUpdate: (call) => {
			if (!ENDED.has(call.status) || !open.delete(call.id)) return;
			session.emit({ type: "tool.finished", tool: call.title, toolCallId: call.id, isError: call.status === "failed" });
		},
		onPermission: (permission) => {
			if (permission.decision !== "deny") return;
			session.emit({
				type: "policy.denied",
				tool: permission.title,
				effect: permission.effect,
				mode: input.mode,
				reason: "the run that delegated refused it",
				...(permission.rule === undefined ? {} : { rule: permission.rule }),
			});
		},
	});

	const answer: AssistantMessage = {
		role: "assistant",
		content: [{ type: "text", text: result.text }],
		api: "acp",
		provider: "acp",
		model: input.name,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: result.error === undefined ? (STOP_REASONS[result.stopReason] ?? "stop") : "error",
		...(result.error === undefined ? {} : { errorMessage: result.error }),
		timestamp: Date.now(),
	};
	await session.appendMessage(answer);
	session.emit({
		type: "run.finished",
		stopReason: result.stopReason,
		...(result.error === undefined ? {} : { error: result.error }),
	});
	await session.flush();
	return { result, sessionId: session.id, sessionFile: session.file };
}
