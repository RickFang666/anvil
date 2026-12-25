/**
 * The client side of ACP's terminal methods: a command an outside agent asks for runs in the
 * directory the delegation was given, its newest output is kept up to a byte limit, and the policy
 * of the run that delegated decides whether it may start at all — a command is an execute, whatever
 * the agent calls it. Nothing a delegation started outlives it.
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute, resolve } from "node:path";
import type { Approver, PermissionMode, PolicyRule } from "@anvil-agent/policy";
import type { OutsidePermission } from "./client.ts";
import { AcpError, errorText, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND } from "./connection.ts";
import { decide } from "./permissions.ts";
import { recordOf } from "./record.ts";
import { spawnProgram } from "./spawn.ts";

/** Newest output kept for one terminal when the agent names no limit. */
const DEFAULT_OUTPUT_BYTE_LIMIT = 100 * 1024;

interface Terminal {
	child: ChildProcessWithoutNullStreams;
	/** The newest output, at most `limit` bytes of it. */
	chunks: Buffer[];
	size: number;
	truncated: boolean;
	limit: number;
	status: { exitCode?: number; signal?: string } | undefined;
	exited: Promise<void>;
}

export interface TerminalHostOptions {
	/** Directory the delegation works in; a relative cwd resolves against it. */
	cwd: string;
	mode: PermissionMode;
	/** Asked when the mode does not allow a command on its own. Without one such a command is refused. */
	approve?: Approver;
	/** Rules of the run that delegated, tried in order. A rule's `command` matches the whole line. */
	rules?: readonly PolicyRule[];
	/** False in read-only mode: the client offers no terminal at all. */
	enabled: boolean;
	onPermission: (permission: OutsidePermission) => void;
}

export interface TerminalHost {
	/** Answers one `terminal/*` request. */
	handle(method: string, params: Record<string, unknown>): Promise<unknown>;
	/** Kills whatever is still running. */
	close(): void;
}

/** ACP passes the environment as a list of `{ name, value }`. */
function envOf(value: unknown): Record<string, string> {
	if (!Array.isArray(value)) return {};
	const env: Record<string, string> = {};
	for (const entry of value) {
		const record = recordOf(entry);
		if (typeof record.name === "string" && typeof record.value === "string") env[record.name] = record.value;
	}
	return env;
}

export function createTerminalHost(options: TerminalHostOptions): TerminalHost {
	const terminals = new Map<string, Terminal>();
	let nextId = 1;

	async function create(params: Record<string, unknown>): Promise<unknown> {
		const command = params.command;
		if (typeof command !== "string" || command === "") throw new AcpError(INVALID_PARAMS, "command is required");
		const args = Array.isArray(params.args) ? params.args.filter((arg): arg is string => typeof arg === "string") : [];
		const cwd =
			typeof params.cwd === "string" && params.cwd !== ""
				? isAbsolute(params.cwd)
					? params.cwd
					: resolve(options.cwd, params.cwd)
				: options.cwd;
		const limit =
			typeof params.outputByteLimit === "number" && params.outputByteLimit > 0
				? Math.floor(params.outputByteLimit)
				: DEFAULT_OUTPUT_BYTE_LIMIT;

		const line = [command, ...args].join(" ");
		const { decision, rule } = await decide({
			mode: options.mode,
			effect: "execute",
			tool: "bash",
			params: { command, args, cwd },
			match: { command: line },
			...(options.rules === undefined ? {} : { rules: options.rules }),
			...(options.approve === undefined ? {} : { approve: options.approve }),
		});
		options.onPermission({ title: line, effect: "execute", decision, ...(rule === undefined ? {} : { rule }) });
		if (decision === "deny") throw new AcpError(INVALID_REQUEST, "the run that delegated refused this command");

		let child: ChildProcessWithoutNullStreams;
		try {
			child = spawnProgram(command, args, {
				cwd,
				env: { ...process.env, ...envOf(params.env) },
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch (error) {
			throw new AcpError(INVALID_REQUEST, `could not start ${command}: ${errorText(error)}`);
		}
		// A command that cannot be started must not take the turn down with an unhandled stream error.
		child.stdout.on("error", () => {});
		child.stderr.on("error", () => {});
		const started = new Promise<void>((resolveStarted, rejectStarted) => {
			child.once("spawn", () => resolveStarted());
			child.once("error", (error) => rejectStarted(error));
		});

		const terminal: Terminal = { child, chunks: [], size: 0, truncated: false, limit, status: undefined, exited: Promise.resolve() };
		const append = (chunk: Buffer): void => {
			terminal.chunks.push(chunk);
			terminal.size += chunk.length;
			while (terminal.size > terminal.limit && terminal.chunks.length > 0) {
				const first = terminal.chunks[0] as Buffer;
				const excess = terminal.size - terminal.limit;
				if (first.length <= excess) {
					terminal.chunks.shift();
					terminal.size -= first.length;
				} else {
					terminal.chunks[0] = first.subarray(excess);
					terminal.size -= excess;
				}
				terminal.truncated = true;
			}
		};
		child.stdout.on("data", append);
		child.stderr.on("data", append);

		try {
			await started;
		} catch (error) {
			throw new AcpError(INVALID_REQUEST, `could not start ${command}: ${error instanceof Error ? error.message : String(error)}`);
		}
		// A later failure of a running command is reported through its exit status, not as a stream error.
		child.on("error", () => {});
		terminal.exited = new Promise<void>((resolveExit) => {
			child.once("exit", (code, signal) => {
				terminal.status = {
					...(code === null ? {} : { exitCode: code }),
					...(signal === null ? {} : { signal }),
				};
				resolveExit();
			});
		});

		const terminalId = `terminal-${nextId++}`;
		terminals.set(terminalId, terminal);
		return { terminalId };
	}

	function need(params: Record<string, unknown>): Terminal {
		const terminalId = params.terminalId;
		const terminal = typeof terminalId === "string" ? terminals.get(terminalId) : undefined;
		if (terminal === undefined) throw new AcpError(INVALID_PARAMS, `unknown terminal ${String(terminalId)}`);
		return terminal;
	}

	return {
		async handle(method, params) {
			if (!options.enabled) {
				throw new AcpError(METHOD_NOT_FOUND, `this client runs no commands in ${options.mode} mode`);
			}
			switch (method) {
				case "terminal/create":
					return await create(params);
				case "terminal/wait_for_exit": {
					const terminal = need(params);
					await terminal.exited;
					return { exitStatus: terminal.status ?? {} };
				}
				case "terminal/output": {
					const terminal = need(params);
					return {
						output: Buffer.concat(terminal.chunks).toString("utf8"),
						truncated: terminal.truncated,
						...(terminal.status === undefined ? {} : { exitStatus: terminal.status }),
					};
				}
				case "terminal/kill":
					need(params).child.kill();
					return {};
				case "terminal/release": {
					const terminal = need(params);
					if (terminal.status === undefined) terminal.child.kill();
					terminals.delete(String(params.terminalId));
					return {};
				}
				default:
					throw new AcpError(METHOD_NOT_FOUND, `this client does not serve ${method}`);
			}
		},
		close() {
			for (const terminal of terminals.values()) {
				if (terminal.status === undefined) terminal.child.kill();
			}
			terminals.clear();
		},
	};
}
