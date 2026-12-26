/**
 * `anvil agents run`: one prompt handed straight to a configured outside agent over ACP, under the
 * project's permission mode and rules, and recorded as a session of the workspace like any other
 * run, so `anvil sessions`, `anvil events` and `anvil export` read it back.
 */

import { createInterface } from "node:readline";
import { promptOutsideAgent } from "@anvil-agent/acp-client";
import { loadConfig } from "@anvil-agent/config";
import type { Approver, PermissionMode } from "@anvil-agent/policy";
import { recordOutsideRun, type OutsideRecord } from "@anvil-agent/server";

export interface AgentsRunOptions {
	/** Workspace the agent works in and whose configuration names it. */
	cwd: string;
	/** Name of the outside agent in the configuration. */
	name: string | undefined;
	prompt: string | undefined;
	/** The mode `--permission` named, already validated; a flag beats the config file. */
	permission?: PermissionMode;
	/** Directory the run's session file is written to. */
	sessionDir: string;
	/** Whether to also write the run's event log next to the session file. */
	events: boolean;
}

/**
 * The person at the terminal answers an approval the mode or a rule leaves open, with the same
 * `[y/N]` question the chat asks. A pipe or a background job has nobody to ask, so there is no
 * approver and the policy refuses what it cannot decide on its own.
 */
function terminalApprover(): { approve: Approver; close: () => void } | undefined {
	if (process.stdin.isTTY !== true) return undefined;
	const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
	const pending: ((decision: "allow" | "deny") => void)[] = [];
	let closed = false;
	rl.on("close", () => {
		closed = true;
		for (const finish of pending.splice(0)) finish("deny");
	});
	const approve: Approver = (request) => {
		if (closed) return "deny";
		return new Promise((resolve) => {
			let settled = false;
			const finish = (decision: "allow" | "deny"): void => {
				if (settled) return;
				settled = true;
				const index = pending.indexOf(finish);
				if (index >= 0) pending.splice(index, 1);
				resolve(decision);
			};
			pending.push(finish);
			rl.question(`\n[anvil] allow ${request.tool} (${request.effect})? [y/N] `, (answer) => {
				finish(/^(y|yes)$/i.test(answer.trim()) ? "allow" : "deny");
			});
		});
	};
	return { approve, close: () => rl.close() };
}

/**
 * Runs one prompt through a configured outside agent: the agent's words stream to stdout, the
 * run's tool calls and outcome go to stderr, and the whole turn lands in a session file. Returns
 * the recorded session; a run that ended in an error sets the exit code.
 */
export async function runOutsideAgent(options: AgentsRunOptions): Promise<OutsideRecord> {
	const { config } = await loadConfig(options.cwd);
	const name = options.name;
	if (name === undefined) {
		throw new Error("name the agent to run; list them with `anvil agents` or add one with `anvil agents add <preset>`");
	}
	const agent = config.agents?.[name];
	if (agent === undefined) {
		throw new Error(
			`agent "${name}" is not configured; add one with \`anvil agents add <preset>\` or list them with \`anvil agents\``,
		);
	}
	const prompt = options.prompt;
	if (prompt === undefined || prompt === "true" || prompt.trim() === "") throw new Error("--prompt is required");
	// An outside run is never more permissive than the project asks for: approval first unless told otherwise.
	const mode = options.permission ?? config.permission ?? "approval-required";
	const terminal = terminalApprover();
	try {
		const record = await recordOutsideRun({
			dir: options.sessionDir,
			cwd: options.cwd,
			name,
			prompt,
			mode,
			events: options.events,
			run: (callbacks) =>
				promptOutsideAgent({
					agent,
					cwd: options.cwd,
					prompt,
					mode,
					...(terminal === undefined ? {} : { approve: terminal.approve }),
					...(config.rules === undefined ? {} : { rules: config.rules }),
					onTextDelta: (delta) => process.stdout.write(delta),
					logger: (message) => console.error(`[agent] ${message}`),
					...callbacks,
					onToolCall: (call) => {
						console.error(`[agent] tool: ${call.title}`);
						callbacks.onToolCall(call);
					},
				}),
		});
		const { result, sessionId, sessionFile } = record;
		console.error(`[anvil] session ${sessionId} -> ${sessionFile}`);
		console.error(`[anvil] permission mode: ${mode}`);
		console.error(`[anvil] stop reason: ${result.stopReason}`);
		if (result.error !== undefined) {
			console.error(`[anvil] error: ${result.error}`);
			process.exitCode = 1;
		}
		return record;
	} finally {
		terminal?.close();
	}
}
