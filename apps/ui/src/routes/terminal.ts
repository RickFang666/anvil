/**
 * The one-shot terminal of the control API: one shell command run in the workspace (or in the
 * directory the named session ran in), answered with its combined output, exit code and how long it
 * took. Output keeps the tail when it is long, and a command that runs too long is killed.
 */

import { spawn, type ChildProcess } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { decodeId, HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";
import { directoryFor } from "./git.ts";

const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_CHARS = 200_000;

/** What `POST /api/terminal/run` answers. */
export interface TerminalResult {
	ok: boolean;
	exitCode: number | null;
	output: string;
	durationMs: number;
	cwd: string;
	timedOut: boolean;
}

/** Kills the shell and everything it started; a shell's children survive a plain `child.kill()`. */
function killTree(child: ChildProcess): void {
	if (process.platform === "win32") {
		if (child.pid !== undefined) {
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
		}
		return;
	}
	try {
		// The shell leads its own process group (detached), so the negative pid names the whole tree.
		if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
		else child.kill("SIGKILL");
	} catch {
		child.kill("SIGKILL");
	}
}

function runInShell(command: string, cwd: string, timeoutMs: number): Promise<TerminalResult> {
	return new Promise((resolvePromise) => {
		const startedAt = Date.now();
		let output = "";
		let timedOut = false;
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const append = (text: string): void => {
			output += text;
			if (output.length > MAX_OUTPUT_CHARS) output = output.slice(-MAX_OUTPUT_CHARS);
		};
		const finish = (exitCode: number | null): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			resolvePromise({
				ok: exitCode === 0 && !timedOut,
				exitCode,
				output,
				durationMs: Date.now() - startedAt,
				cwd,
				timedOut,
			});
		};

		let child: ChildProcess;
		try {
			child = spawn(command, {
				shell: true,
				cwd,
				env: process.env,
				windowsHide: true,
				// On POSIX a detached shell leads its own process group, so a timeout can kill its children too.
				detached: process.platform !== "win32",
			});
		} catch (error) {
			append(error instanceof Error ? error.message : String(error));
			finish(null);
			return;
		}

		child.stdout?.on("data", (chunk: Buffer) => append(chunk.toString("utf-8")));
		child.stderr?.on("data", (chunk: Buffer) => append(chunk.toString("utf-8")));
		timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, timeoutMs);
		child.on("error", (error) => {
			if (output.length > 0 && !output.endsWith("\n")) append("\n");
			append(error.message);
			finish(null);
		});
		child.on("close", (code) => finish(code));
	});
}

export async function handleTerminal(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	if (url.pathname !== "/api/terminal/run" || req.method !== "POST") return false;
	const body = await readJson(req);
	const command = body.command;
	if (typeof command !== "string" || command.trim().length === 0) throw new HttpError(400, "command is required");
	let session: string | undefined;
	if (body.session !== undefined && body.session !== null && body.session !== "") {
		if (typeof body.session !== "string") throw new HttpError(400, "session must be a session id");
		session = decodeId(body.session);
	}
	let timeoutMs = DEFAULT_TIMEOUT_MS;
	if (body.timeoutMs !== undefined) {
		if (typeof body.timeoutMs !== "number" || !Number.isFinite(body.timeoutMs)) {
			throw new HttpError(400, "timeoutMs must be a number");
		}
		timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.floor(body.timeoutMs)));
	}
	const cwd = await directoryFor(ctx, session);
	json(res, 200, await runInShell(command, cwd, timeoutMs));
	return true;
}
