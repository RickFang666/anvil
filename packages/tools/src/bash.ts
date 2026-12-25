import { type ChildProcess, spawn } from "node:child_process";
import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { sandboxedShell, type SandboxPlan } from "@anvil-agent/sandbox";
import { int, obj, opt, str } from "@anvil-agent/schema";
import type { HostCommandResult, WorkspaceHost } from "./host.ts";
import { errorMessage, errorResult, textResult } from "./result.ts";
import { truncateTail } from "./vendor/truncate.ts";
import type { Workspace } from "./workspace.ts";

const parameters = obj({
	command: str({ description: "Shell command to run with the workspace root as its working directory." }),
	timeout: opt(int({ minimum: 1, maximum: 600_000, description: "Timeout in milliseconds. Default: 120000." })),
});

export interface BashDetails {
	command: string;
	exitCode: number | null;
	signal: string | null;
	timedOut: boolean;
	truncated: boolean;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 100 * 1024;

/** Kill the shell and everything it started; a shell's children survive a plain `child.kill()`. */
function killTree(child: ChildProcess): void {
	if (process.platform === "win32") {
		if (child.pid !== undefined) {
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
		}
		return;
	}
	child.kill("SIGKILL");
}

/** The tool result of a finished command, wherever it ran. */
function bashResult(
	command: string,
	timeoutMs: number,
	outcome: HostCommandResult & { spawnError?: string },
): AgentToolResult<BashDetails> {
	const combined = [outcome.stdout, outcome.stderr].filter((part) => part.length > 0).join("\n");
	const tail = truncateTail(combined, { maxBytes: MAX_OUTPUT_BYTES });
	const header = [
		`exit code: ${outcome.exitCode ?? "null"}`,
		...(outcome.signal === null ? [] : [`signal: ${outcome.signal}`]),
		...(outcome.timedOut ? [`timed out after ${timeoutMs}ms`] : []),
		...(outcome.spawnError === undefined ? [] : [`error: ${outcome.spawnError}`]),
	].join(", ");
	const details: BashDetails = {
		command,
		exitCode: outcome.exitCode,
		signal: outcome.signal,
		timedOut: outcome.timedOut,
		truncated: tail.truncated,
	};
	const body = tail.content.length > 0 ? `${header}\n${tail.content}` : header;
	return outcome.exitCode === 0 && !outcome.timedOut ? textResult(body, details) : errorResult(body, details);
}

export interface BashToolOptions {
	/** Wraps the command in an OS sandbox. A plan of kind `none` runs it the way it always did. */
	sandbox?: SandboxPlan;
}

export function createBashTool(
	workspace: Workspace,
	host?: WorkspaceHost,
	options: BashToolOptions = {},
): AgentTool<typeof parameters, BashDetails> {
	return {
		name: "bash",
		label: "Bash",
		description: "Run a shell command in the workspace root and return its combined output.",
		parameters,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal) {
			const timeoutMs = params.timeout ?? DEFAULT_TIMEOUT_MS;
			if (host?.run !== undefined) {
				try {
					return bashResult(
						params.command,
						timeoutMs,
						await host.run({
							command: params.command,
							cwd: workspace.root,
							timeoutMs,
							...(signal === undefined ? {} : { signal }),
						}),
					);
				} catch (error) {
					return errorResult(`Could not run ${params.command}: ${errorMessage(error)}`, {
						command: params.command,
						exitCode: null,
						signal: null,
						timedOut: false,
						truncated: false,
					});
				}
			}
			return await new Promise((resolve) => {
				// A host that owns the shell runs the command itself, so only the local shell is wrapped.
				const sandbox = options.sandbox;
				const spec =
					sandbox === undefined || sandbox.kind === "none"
						? undefined
						: sandboxedShell(sandbox, "/bin/sh", params.command);
				const child =
					spec === undefined
						? spawn(params.command, { shell: true, cwd: workspace.root, windowsHide: true })
						: spawn(spec.file, spec.args, { cwd: workspace.root, windowsHide: true });
				let stdout = "";
				let stderr = "";
				let timedOut = false;
				let settled = false;
				let spawnError: string | undefined;

				const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
					const text = chunk.toString("utf-8");
					if (target === "stdout") stdout += text;
					else stderr += text;
				};

				child.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk));
				child.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk));

				const timer = setTimeout(() => {
					timedOut = true;
					killTree(child);
				}, timeoutMs);
				const onAbort = (): void => killTree(child);
				signal?.addEventListener("abort", onAbort, { once: true });

				const finish = (exitCode: number | null, exitSignal: string | null): void => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					resolve(
						bashResult(params.command, timeoutMs, {
							stdout,
							stderr,
							exitCode,
							signal: exitSignal,
							timedOut,
							...(spawnError === undefined ? {} : { spawnError }),
						}),
					);
				};

				child.on("error", (error) => {
					spawnError = error.message;
					finish(null, null);
				});
				child.on("close", (code, exitSignal) => finish(code, exitSignal));
			});
		},
	};
}
