import { type ChildProcess, spawn } from "node:child_process";
import type { AgentTool } from "@anvil/agent-core";
import { int, obj, opt, str } from "@anvil/schema";
import { errorResult, textResult } from "./result.ts";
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

export function createBashTool(workspace: Workspace): AgentTool<typeof parameters, BashDetails> {
	return {
		name: "bash",
		label: "Bash",
		description: "Run a shell command in the workspace root and return its combined output.",
		parameters,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal) {
			const timeoutMs = params.timeout ?? DEFAULT_TIMEOUT_MS;
			return await new Promise((resolve) => {
				const child = spawn(params.command, { shell: true, cwd: workspace.root, windowsHide: true });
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
					const combined = [stdout, stderr].filter((part) => part.length > 0).join("\n");
					const tail = truncateTail(combined, { maxBytes: MAX_OUTPUT_BYTES });
					const header = [
						`exit code: ${exitCode ?? "null"}`,
						...(exitSignal === null ? [] : [`signal: ${exitSignal}`]),
						...(timedOut ? [`timed out after ${timeoutMs}ms`] : []),
						...(spawnError === undefined ? [] : [`error: ${spawnError}`]),
					].join(", ");
					const details: BashDetails = {
						command: params.command,
						exitCode,
						signal: exitSignal,
						timedOut,
						truncated: tail.truncated,
					};
					const body = tail.content.length > 0 ? `${header}\n${tail.content}` : header;
					resolve(exitCode === 0 && !timedOut ? textResult(body, details) : errorResult(body, details));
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
