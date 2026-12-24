/**
 * Commands a workspace runs around the agent's own lifecycle: before and after every tool call, and
 * once the run is over. A hook observes — it cannot block a tool call or fail a run — so a hook that
 * breaks is reported and skipped. A `beforeTool` hook that asks to be a gate is the one exception:
 * it may refuse the call.
 */

import { spawn, type ChildProcess } from "node:child_process";

export const HOOK_EVENTS = ["beforeTool", "afterTool", "runFinished"] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export function isHookEvent(value: unknown): value is HookEvent {
	return typeof value === "string" && (HOOK_EVENTS as readonly string[]).includes(value);
}

export interface HookConfig {
	event: HookEvent;
	/** Shell command the hook runs. It reads the payload as JSON on stdin. */
	command: string;
	/** Run only for these tools. Tool events only: a `runFinished` hook always runs. */
	tools?: readonly string[];
	/** Kill the hook after this many seconds. Default: {@link DEFAULT_HOOK_TIMEOUT_SECONDS}. */
	timeoutSeconds?: number;
	/**
	 * A `beforeTool` hook that may refuse the call: when it exits non-zero, cannot start or times
	 * out, the tool never runs and the model is told what the hook said. Without it a hook only
	 * observes.
	 */
	gate?: boolean;
}

export const DEFAULT_HOOK_TIMEOUT_SECONDS = 30;

/** How much of what a hook printed is kept. */
export const MAX_HOOK_OUTPUT_BYTES = 8 * 1024;

/** What a hook reads on stdin and finds in its environment. */
export interface HookPayload {
	event: HookEvent;
	sessionId: string;
	cwd: string;
	tool?: string;
	toolCallId?: string;
	args?: unknown;
	isError?: boolean;
	stopReason?: string;
	error?: string;
}

export interface HookRun {
	hook: HookConfig;
	ok: boolean;
	/** What the hook wrote to stdout and stderr, bounded to {@link MAX_HOOK_OUTPUT_BYTES}. */
	output: string;
	/** Why the hook failed, when it did. */
	failure?: string;
	durationMs: number;
}

/** The gate hook that refused a `beforeTool` event, and what the model is told about it. */
export interface HookDenial {
	hook: HookConfig;
	/** What the hook printed, or why it did not exit cleanly when it printed nothing. */
	reason: string;
	/** Why the hook did not exit cleanly, when it did not. */
	failure?: string;
	durationMs: number;
}

/**
 * The first gate hook that refused the call. A gate that failed, timed out or could not start
 * refuses as well: a gate that cannot answer must not let the call through.
 */
export function firstDenial(runs: readonly HookRun[]): HookDenial | undefined {
	for (const run of runs) {
		if (run.hook.gate !== true || run.ok) continue;
		const printed = run.output.trim();
		return {
			hook: run.hook,
			reason: printed === "" ? (run.failure ?? "failed") : printed,
			...(run.failure === undefined ? {} : { failure: run.failure }),
			durationMs: run.durationMs,
		};
	}
	return undefined;
}

export interface HookInvocation extends HookPayload {
	hooks: readonly HookConfig[];
	/** Stops the hooks that have not finished yet. An aborted hook leaves no record. */
	signal?: AbortSignal;
}

/** The hooks of `event`, in configuration order. A hook that names tools only runs for one of them. */
export function selectHooks(hooks: readonly HookConfig[], event: HookEvent, tool?: string): HookConfig[] {
	return hooks.filter((hook) => {
		if (hook.event !== event) return false;
		if (hook.tools === undefined) return true;
		if (event === "runFinished" || tool === undefined) return false;
		return hook.tools.includes(tool);
	});
}

/**
 * Runs the hooks of one event, one after another, and reports what each of them did. Never throws:
 * a hook that cannot start, fails, or hangs is one failed {@link HookRun}.
 */
export async function runHooks(invocation: HookInvocation): Promise<HookRun[]> {
	const { hooks, signal, ...payload } = invocation;
	const selected = selectHooks(hooks, payload.event, payload.tool);
	if (selected.length === 0) return [];

	let input: string;
	try {
		input = JSON.stringify(payload);
	} catch (error) {
		const failure = `payload is not JSON: ${message(error)}`;
		return selected.map((hook) => ({ hook, ok: false, output: "", failure, durationMs: 0 }));
	}

	const runs: HookRun[] = [];
	for (const hook of selected) {
		if (signal?.aborted === true) break;
		const run = await runHook(hook, input, payload, signal);
		if (run !== undefined) runs.push(run);
	}
	return runs;
}

/**
 * The `hooks` setting of a configuration file. Throws an error that names the hook and the field
 * that is wrong, so the caller can put it in front of the user.
 */
export function parseHookConfigs(value: unknown): HookConfig[] {
	if (!Array.isArray(value)) throw new Error("an array of hook objects");
	return value.map((entry, index) => {
		const at = `hook ${index + 1}`;
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			throw new Error(`${at} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (!HOOK_FIELDS.includes(key)) throw new Error(`${at} has an unknown field "${key}"`);
		}
		if (!isHookEvent(record.event)) {
			throw new Error(`${at}: "event" must be ${HOOK_EVENTS.join(", ")}`);
		}
		if (typeof record.command !== "string" || record.command.trim() === "") {
			throw new Error(`${at}: "command" must be a command to run`);
		}
		const hook: HookConfig = { event: record.event, command: record.command };
		if (record.tools !== undefined) {
			if (!Array.isArray(record.tools) || record.tools.some((tool) => typeof tool !== "string" || tool === "")) {
				throw new Error(`${at}: "tools" must be a list of tool names`);
			}
			hook.tools = [...(record.tools as string[])];
		}
		if (record.timeoutSeconds !== undefined) {
			const seconds = record.timeoutSeconds;
			if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
				throw new Error(`${at}: "timeoutSeconds" must be a number above 0`);
			}
			hook.timeoutSeconds = seconds;
		}
		if (record.gate !== undefined) {
			if (typeof record.gate !== "boolean") throw new Error(`${at}: "gate" must be true or false`);
			if (record.gate && record.event !== "beforeTool") {
				throw new Error(`${at}: "gate" is only for a beforeTool hook`);
			}
			hook.gate = record.gate;
		}
		return hook;
	});
}

const HOOK_FIELDS = ["event", "command", "tools", "timeoutSeconds", "gate"];

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function runHook(
	hook: HookConfig,
	input: string,
	payload: HookPayload,
	signal: AbortSignal | undefined,
): Promise<HookRun | undefined> {
	const started = Date.now();
	const timeoutSeconds = hook.timeoutSeconds ?? DEFAULT_HOOK_TIMEOUT_SECONDS;
	return new Promise((resolve) => {
		let child: ChildProcess;
		try {
			child = spawn(hook.command, {
				shell: true,
				cwd: payload.cwd,
				windowsHide: true,
				env: {
					...process.env,
					ANVIL_HOOK_EVENT: payload.event,
					ANVIL_SESSION_ID: payload.sessionId,
					ANVIL_CWD: payload.cwd,
					...(payload.tool === undefined ? {} : { ANVIL_TOOL: payload.tool }),
					...(payload.toolCallId === undefined ? {} : { ANVIL_TOOL_CALL_ID: payload.toolCallId }),
				},
			});
		} catch (error) {
			resolve(failed(hook, `cannot start: ${message(error)}`, "", started));
			return;
		}

		let output = "";
		let truncated = false;
		const collect = (chunk: Buffer): void => {
			if (truncated) return;
			output += chunk.toString("utf-8");
			if (Buffer.byteLength(output) > MAX_HOOK_OUTPUT_BYTES) {
				output = `${output.slice(0, MAX_HOOK_OUTPUT_BYTES)}\n… (truncated)`;
				truncated = true;
			}
		};
		child.stdout?.on("data", collect);
		child.stderr?.on("data", collect);
		// A hook that exits without reading its payload closes the pipe under us.
		child.stdin?.on("error", () => undefined);

		let settled = false;
		let timer: NodeJS.Timeout | undefined;
		const finish = (run: HookRun | undefined): void => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolve(run);
		};
		const onAbort = (): void => {
			kill(child);
			finish(undefined);
		};
		timer = setTimeout(() => {
			kill(child);
			finish(failed(hook, `timed out after ${timeoutSeconds}s`, output, started));
		}, Math.round(timeoutSeconds * 1000));
		signal?.addEventListener("abort", onAbort, { once: true });

		child.on("error", (error) => finish(failed(hook, `cannot start: ${message(error)}`, output, started)));
		child.on("close", (code, signalName) => {
			if (code === 0) {
				finish({ hook, ok: true, output, durationMs: Date.now() - started });
				return;
			}
			const reason = signalName === null ? `exited with code ${code}` : `was killed by ${signalName}`;
			finish(failed(hook, reason, output, started));
		});
		child.stdin?.end(input);
	});
}

function failed(hook: HookConfig, failure: string, output: string, started: number): HookRun {
	return { hook, ok: false, output, failure, durationMs: Date.now() - started };
}

/** On Windows a shell spawns the command as a child of its own, so killing the shell leaves it behind. */
function kill(child: ChildProcess): void {
	if (process.platform === "win32" && child.pid !== undefined) {
		try {
			spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => undefined);
		} catch {
			// The shell is killed below whatever happens here.
		}
	}
	child.kill();
}
