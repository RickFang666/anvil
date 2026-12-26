/**
 * What an outside agent did, as a session of its own: the task it was given, the answer it came
 * back with, and an event log of the tool calls it reported and the permissions it was refused. A
 * delegation to another vendor's agent is then something `anvil sessions`, `anvil events`,
 * `anvil search` and `anvil export` can read like any other run. Every file the agent writes
 * through the client is checkpointed first, so `anvil undo` and `anvil diff` work for it too.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { OutsidePermission, OutsidePromptResult, OutsideToolCall } from "@anvil-agent/acp-client";
import { checkpointDir, createCheckpointStore } from "@anvil-agent/checkpoints";
import type { AssistantMessage, StopReason } from "@anvil-agent/llm";
import type { PermissionMode } from "@anvil-agent/policy";
import { Session } from "@anvil-agent/session";
import { createWorkspace, errorMessage, type Workspace } from "@anvil-agent/tools";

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
	/** Records the file at `absolutePath` as it is before the agent writes it. */
	beforeWrite: (absolutePath: string) => Promise<void>;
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
	/** Everything a checkpoint got wrong, one line each. A failed checkpoint never blocks a write. */
	onError?: (message: string) => void;
	/** Runs the agent. The callbacks report what it does while it runs. */
	run: (callbacks: OutsideRecordCallbacks) => Promise<OutsidePromptResult>;
}

export interface OutsideRecord {
	result: OutsidePromptResult;
	sessionId: string;
	sessionFile: string;
}

/**
 * The file's path under the workspace's canonical root, or undefined when it is outside the
 * workspace. The ACP client resolves the agent's paths against the cwd it was handed, which can go
 * through a symlink (`/var` on macOS); mapping from that cwd keeps the recorded path relative to
 * the canonical root, the way the own agent's tools record it.
 */
function workspacePath(workspace: Workspace, cwd: string, absolutePath: string): string | undefined {
	const fromCwd = relative(resolve(cwd), absolutePath);
	const candidate =
		fromCwd === "" || fromCwd === ".." || fromCwd.startsWith(`..${sep}`) || isAbsolute(fromCwd)
			? absolutePath
			: workspace.resolve(fromCwd);
	try {
		return workspace.assertInside(candidate);
	} catch {
		return undefined;
	}
}

export async function recordOutsideRun(input: OutsideRecordInput): Promise<OutsideRecord> {
	const session = await Session.create({
		dir: input.dir,
		cwd: input.cwd,
		model: { provider: "acp", model: input.name },
		title: `outside: ${input.name} - ${input.prompt.replaceAll(/\s+/g, " ").trim()}`.slice(0, 80),
		events: input.events !== false,
	});
	// The store the own agent uses for a session: `anvil checkpoints`, `anvil diff`, `anvil undo` and
	// the web Changes panel all look under checkpointDir(cwd, sessionId).
	const workspace = createWorkspace(input.cwd);
	const store = createCheckpointStore(checkpointDir(input.cwd, session.id), workspace);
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
		beforeWrite: async (absolutePath) => {
			// A write outside the workspace cannot be restored by undo; the own agent's tools skip it too.
			const path = workspacePath(workspace, input.cwd, absolutePath);
			if (path === undefined) return;
			try {
				await store.record("write", path);
			} catch (error) {
				// A checkpoint that could not be written must not stop the agent's write.
				input.onError?.(`could not checkpoint ${path}: ${errorMessage(error)}`);
			}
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
