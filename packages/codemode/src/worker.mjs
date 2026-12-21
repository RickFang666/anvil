/**
 * The other side of the `code` tool: a worker thread that runs the model's program and forwards
 * every tool call back to the main thread, so a program that never returns can still be killed.
 */

import { parentPort, workerData } from "node:worker_threads";
import { inspect } from "node:util";

if (parentPort === null) throw new Error("the codemode worker only runs as a worker thread");
const port = parentPort;

const format = (value) => (typeof value === "string" ? value : inspect(value, { depth: 4, breakLength: 120 }));

const logs = [];
const record = (...values) => {
	logs.push(values.map(format).join(" "));
};
const capture = { log: record, info: record, warn: record, error: record, debug: record };
globalThis.console = capture;

const pending = new Map();
let nextId = 0;

port.on("message", (message) => {
	if (message === null || typeof message !== "object" || message.type !== "result") return;
	const entry = pending.get(message.id);
	if (entry === undefined) return;
	pending.delete(message.id);
	if (message.ok) entry.resolve(message.text);
	else entry.reject(new Error(message.text));
});

function call(name, args = {}) {
	return new Promise((resolve, reject) => {
		const id = ++nextId;
		pending.set(id, { resolve, reject });
		port.postMessage({ type: "call", id, name, args });
	});
}

const anvil = { call, names: workerData.toolNames };
for (const name of workerData.toolNames) {
	if (/^[A-Za-z_$][\w$]*$/.test(name)) anvil[name] = (args) => call(name, args);
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

try {
	const program = new AsyncFunction("anvil", "console", workerData.code);
	const value = await program(anvil, capture);
	port.postMessage({
		type: "done",
		ok: true,
		hasValue: value !== undefined,
		text: value === undefined ? "" : format(value),
		logs,
	});
} catch (error) {
	port.postMessage({
		type: "done",
		ok: false,
		text: error instanceof Error ? (error.stack ?? error.message) : String(error),
		logs,
	});
}
