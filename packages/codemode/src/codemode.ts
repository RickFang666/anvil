/**
 * Code mode: one tool call that runs a small program against the run's own tools, so a multi-step
 * job costs one model turn instead of one per step. The program runs in a worker thread that is
 * terminated when it runs out of time; it has the same authority as the bash tool and is not a
 * sandbox.
 */

import { Worker } from "node:worker_threads";
import type { AgentTool } from "@anvil-agent/agent-core";
import { int, obj, opt, str } from "@anvil-agent/schema";
import { errorMessage, errorResult, textResult, truncateTail } from "@anvil-agent/tools";

const WORKER_URL = new URL("./worker.mjs", import.meta.url);
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

const parameters = obj({
	code: str({
		description: "Body of an async function: `await anvil.<tool>(args)`, `console.log(...)`, `return value`.",
	}),
	timeout: opt(int({ minimum: 1, maximum: 600_000, description: "Wall-clock limit in milliseconds. Default: 30000." })),
});

export interface CodemodeCall {
	name: string;
	isError: boolean;
	durationMs: number;
}

export interface CodemodeDetails {
	calls: CodemodeCall[];
	logs: string[];
	timedOut: boolean;
	/** Whether the program returned a value. */
	returned: boolean;
}

export interface CodemodeOptions {
	/** Tools the program may call. */
	tools: readonly AgentTool<any>[];
	/** Wall-clock limit for one program. Default: 30000. */
	timeoutMs?: number;
	/** Byte cap for the rendered result. Default: 65536. */
	maxOutputBytes?: number;
}

function render(details: CodemodeDetails, ok: boolean, text: string, maxBytes: number): string {
	const parts: string[] = [];
	if (details.logs.length > 0) parts.push(details.logs.join("\n"));
	if (!ok) parts.push(details.timedOut ? text : `error: ${text}`);
	else if (details.returned) parts.push(`result: ${text}`);
	const trace = details.calls.map((call) => `${call.name} ${call.isError ? "error" : "ok"} ${call.durationMs}ms`);
	parts.push(`calls: ${trace.length === 0 ? "(none)" : trace.join(", ")}`);
	return truncateTail(parts.join("\n\n"), { maxBytes }).content;
}

function snapshot(details: CodemodeDetails): CodemodeDetails {
	return { ...details, calls: [...details.calls], logs: [...details.logs] };
}

export function createCodemodeTool(options: CodemodeOptions): AgentTool<typeof parameters, CodemodeDetails> {
	const byName = new Map(options.tools.map((tool) => [tool.name, tool]));
	const names = [...byName.keys()];
	const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;

	return {
		name: "code",
		label: "Run code",
		description:
			"Run a short JavaScript program that calls Anvil's tools directly, so a multi-step job costs one tool call instead of one per step. " +
			"The program is the body of an async function: `await anvil.<tool>(args)` returns the tool's text output and throws when the tool fails, " +
			"`anvil.call(name, args)` reaches a tool whose name is not an identifier, `console.log` is captured, and the returned value is appended to the result. " +
			`Tools: ${names.join(", ")}. The program runs with the same authority as the bash tool; it is not a sandbox.`,
		parameters,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, onUpdate) {
			const limitMs = params.timeout ?? defaultTimeoutMs;
			const details: CodemodeDetails = { calls: [], logs: [], timedOut: false, returned: false };
			const controller = new AbortController();
			const worker = new Worker(WORKER_URL, { workerData: { code: params.code, toolNames: names } });
			let active = true;

			const handleCall = async (message: { id: number; name: string; args: unknown }): Promise<void> => {
				const started = performance.now();
				const tool = byName.get(message.name);
				let ok = true;
				let text: string;
				if (tool === undefined) {
					ok = false;
					text = `Unknown tool "${message.name}". Available: ${names.join(", ")}`;
				} else {
					try {
						const result = await tool.execute(`code-${message.id}`, message.args as any, controller.signal);
						text = result.content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
						ok = result.isError !== true;
					} catch (error) {
						ok = false;
						text = errorMessage(error);
					}
				}
				details.calls.push({ name: message.name, isError: !ok, durationMs: Math.round(performance.now() - started) });
				if (!active) return;
				onUpdate?.(textResult(render(snapshot(details), true, "", maxOutputBytes), snapshot(details)));
				worker.postMessage({ type: "result", id: message.id, ok, text });
			};

			const outcome = await new Promise<{ ok: boolean; text: string }>((resolve) => {
				let settled = false;
				const finish = (ok: boolean, text: string): void => {
					if (settled) return;
					settled = true;
					active = false;
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					resolve({ ok, text });
				};
				const onAbort = (): void => {
					controller.abort();
					finish(false, "program aborted");
				};
				const timer = setTimeout(() => {
					details.timedOut = true;
					controller.abort();
					finish(false, `program timed out after ${limitMs}ms and was terminated`);
				}, limitMs);
				signal?.addEventListener("abort", onAbort, { once: true });

				worker.on("message", (message: unknown) => {
					if (message === null || typeof message !== "object") return;
					const record = message as { type?: unknown; id?: unknown; name?: unknown; args?: unknown; ok?: unknown; text?: unknown; logs?: unknown; hasValue?: unknown };
					if (record.type === "call") {
						void handleCall({
							id: Number(record.id),
							name: String(record.name),
							args: record.args,
						}).catch((error: unknown) => finish(false, `tool call failed: ${errorMessage(error)}`));
						return;
					}
					if (record.type === "done") {
						if (Array.isArray(record.logs)) details.logs.push(...record.logs.map(String));
						details.returned = record.hasValue === true;
						finish(record.ok === true, typeof record.text === "string" ? record.text : "");
					}
				});
				worker.on("error", (error) => finish(false, `program crashed: ${errorMessage(error)}`));
				worker.on("exit", (code) => finish(false, `program exited with code ${code}`));
			});

			await worker.terminate();
			const body = render(details, outcome.ok, outcome.text, maxOutputBytes);
			return outcome.ok ? textResult(body, details) : errorResult(body, details);
		},
	};
}
