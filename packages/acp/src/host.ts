/**
 * The client's own files and terminal as a host for the workspace tools: an editor that says it can
 * read text files, write text files or run a terminal takes those calls over from Anvil's local
 * filesystem and shell, so a read sees the editor's unsaved buffer and a write lands in its history.
 */

import type { WorkspaceHost } from "@anvil-agent/tools";
import type { AcpConnection } from "@anvil-agent/acp-client";
import type { AcpClientCapabilities } from "./protocol.ts";

/** ACP takes a program and its arguments, so a shell command line goes through the platform shell. */
const SHELL =
	process.platform === "win32"
		? { command: "cmd.exe", args: ["/d", "/s", "/c"] }
		: { command: "/bin/sh", args: ["-c"] };

const OUTPUT_BYTE_LIMIT = 100 * 1024;

type Outcome =
	| { kind: "exit"; value: unknown }
	| { kind: "failed"; error: unknown }
	| { kind: "stopped"; reason: "timeout" | "abort" };

function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function createClientHost(
	connection: AcpConnection,
	sessionId: string,
	capabilities: AcpClientCapabilities,
): WorkspaceHost | undefined {
	const host: WorkspaceHost = {};

	if (capabilities.readTextFile) {
		host.readText = async (absolutePath) => {
			const answer = recordOf(await connection.request("fs/read_text_file", { sessionId, path: absolutePath }));
			if (typeof answer.content !== "string") throw new Error("the client read the file without content");
			return answer.content;
		};
	}

	if (capabilities.writeTextFile) {
		host.writeText = async (absolutePath, content) => {
			await connection.request("fs/write_text_file", { sessionId, path: absolutePath, content });
		};
	}

	if (capabilities.terminal) {
		host.run = async ({ command, cwd, timeoutMs, signal }) => {
			const created = recordOf(
				await connection.request("terminal/create", {
					sessionId,
					command: SHELL.command,
					args: [...SHELL.args, command],
					cwd,
					outputByteLimit: OUTPUT_BYTE_LIMIT,
				}),
			);
			const terminalId = created.terminalId;
			if (typeof terminalId !== "string") throw new Error("the client created no terminal");

			let cancelStop: (() => void) | undefined;
			const exit: Promise<Outcome> = connection
				.request("terminal/wait_for_exit", { sessionId, terminalId })
				// The race may leave this pending or failing; neither may surface as an unhandled rejection.
				.then((value) => ({ kind: "exit", value }), (error: unknown) => ({ kind: "failed", error }));
			const stop: Promise<Outcome> = new Promise((resolve) => {
				const timer = setTimeout(() => resolve({ kind: "stopped", reason: "timeout" }), timeoutMs);
				const onAbort = (): void => {
					clearTimeout(timer);
					resolve({ kind: "stopped", reason: "abort" });
				};
				signal?.addEventListener("abort", onAbort, { once: true });
				cancelStop = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				// A turn cancelled before this call never fires the event again.
				if (signal?.aborted === true) onAbort();
			});
			const outcome = await Promise.race([exit, stop]);
			cancelStop?.();

			if (outcome.kind === "stopped") {
				await connection.request("terminal/kill", { sessionId, terminalId }).catch(() => undefined);
			}
			// The output has to be read before the terminal is released.
			const output = recordOf(
				await connection.request("terminal/output", { sessionId, terminalId }).catch(() => ({})),
			);
			await connection.request("terminal/release", { sessionId, terminalId }).catch(() => undefined);
			if (outcome.kind === "failed") throw outcome.error;

			const status = recordOf(outcome.kind === "exit" ? recordOf(outcome.value).exitStatus : output.exitStatus);
			return {
				stdout: typeof output.output === "string" ? output.output : "",
				stderr: "",
				exitCode: typeof status.exitCode === "number" ? status.exitCode : null,
				signal: typeof status.signal === "string" ? status.signal : null,
				timedOut: outcome.kind === "stopped" && outcome.reason === "timeout",
			};
		};
	}

	return host.readText === undefined && host.writeText === undefined && host.run === undefined ? undefined : host;
}
