/**
 * The ACP transport: newline-delimited JSON-RPC 2.0 over a stream pair. One message per line, no
 * Content-Length framing, and nothing but protocol messages on the output stream. Both sides of a
 * conversation use it: an agent answers the requests a client sends, a client answers the requests
 * an agent sends.
 */

import type { Readable, Writable } from "node:stream";

/** The protocol version this wire speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** ACP request ids are `null | integer | string`, and the value is echoed with its type. */
export type AcpId = string | number | null;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
export const RESOURCE_NOT_FOUND = -32002;
/** Outside the reserved ranges: a second prompt for a session that is still working. */
export const TURN_IN_FLIGHT = -31000;

/** An error that answers a request with a JSON-RPC code. */
export class AcpError extends Error {
	readonly code: number;
	readonly data: unknown;

	constructor(code: number, message: string, data?: unknown) {
		super(message);
		this.name = "AcpError";
		this.code = code;
		this.data = data;
	}
}

export interface AcpConnection {
	/** A notification: no id, never answered. */
	notify(method: string, params?: unknown): void;
	/** A request to the other side. Rejects with an AcpError when it answers with an error. */
	request<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface AcpHandlers {
	/** Answers one request. Throwing an AcpError answers with that code. */
	request(method: string, params: unknown): Promise<unknown>;
	/** A notification: never answered, whatever it throws. */
	notification(method: string, params: unknown): void | Promise<void>;
}

export interface AcpServeOptions {
	input?: Readable;
	output?: Writable;
	/** The handlers, built once the connection can talk back. */
	create: (connection: AcpConnection) => AcpHandlers;
	/** Where transport problems go. Default: stderr. */
	logger?: (message: string) => void;
}

export interface AcpServer {
	readonly connection: AcpConnection;
	/** Resolves when the input ends. */
	readonly done: Promise<void>;
}

interface Pending {
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function serveAcp(options: AcpServeOptions): AcpServer {
	const input = options.input ?? process.stdin;
	const output = options.output ?? process.stdout;
	const log = options.logger ?? ((message: string) => void process.stderr.write(`[acp] ${message}\n`));
	const pending = new Map<number, Pending>();
	let nextId = 1;

	const write = (message: unknown): void => {
		output.write(`${JSON.stringify(message)}\n`);
	};

	const connection: AcpConnection = {
		notify(method, params) {
			write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
		},
		request<T = unknown>(method: string, params?: unknown): Promise<T> {
			const id = nextId++;
			const answer = new Promise<unknown>((resolve, reject) => pending.set(id, { resolve, reject }));
			write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
			return answer as Promise<T>;
		},
	};

	const handlers = options.create(connection);

	const answer = (id: AcpId, error: unknown): void => {
		if (error instanceof AcpError) {
			write({
				jsonrpc: "2.0",
				id,
				error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) },
			});
			return;
		}
		write({ jsonrpc: "2.0", id, error: { code: INTERNAL_ERROR, message: errorText(error) } });
	};

	/** An answer to one of our own requests. Ids we never sent are ignored. */
	const settle = (record: Record<string, unknown>): void => {
		const id = record.id;
		if (typeof id !== "number") return;
		const entry = pending.get(id);
		if (entry === undefined) return;
		pending.delete(id);
		if (!("error" in record)) {
			entry.resolve(record.result);
			return;
		}
		const error = (record.error ?? {}) as Record<string, unknown>;
		entry.reject(
			new AcpError(
				typeof error.code === "number" ? error.code : INTERNAL_ERROR,
				typeof error.message === "string" ? error.message : "the other side answered with an error",
				error.data,
			),
		);
	};

	const handle = (message: unknown): void => {
		if (message === null || typeof message !== "object" || Array.isArray(message)) {
			answer(null, new AcpError(INVALID_REQUEST, "not a JSON-RPC message"));
			return;
		}
		const record = message as Record<string, unknown>;
		if ("result" in record || "error" in record) {
			settle(record);
			return;
		}
		const method = record.method;
		if (record.jsonrpc !== "2.0" || typeof method !== "string") {
			answer((record.id ?? null) as AcpId, new AcpError(INVALID_REQUEST, "not a JSON-RPC request"));
			return;
		}
		// A notification carries no id and is never answered, whatever the handler does with it.
		if (!("id" in record) || record.id === undefined) {
			void Promise.resolve()
				.then(() => handlers.notification(method, record.params))
				.catch((error: unknown) => log(`notification ${method} failed: ${errorText(error)}`));
			return;
		}
		const id = record.id as AcpId;
		void Promise.resolve()
			.then(() => handlers.request(method, record.params))
			.then((result) => write({ jsonrpc: "2.0", id, result: result === undefined ? {} : result }))
			.catch((error: unknown) => answer(id, error));
	};

	const handleLine = (line: string): void => {
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			write({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "invalid JSON" } });
			return;
		}
		handle(message);
	};

	input.setEncoding("utf8");
	let buffer = "";
	const done = (async () => {
		for await (const chunk of input) {
			buffer += chunk as string;
			let index = buffer.indexOf("\n");
			while (index >= 0) {
				const line = buffer.slice(0, index).trim();
				buffer = buffer.slice(index + 1);
				index = buffer.indexOf("\n");
				if (line !== "") handleLine(line);
			}
		}
		// A peer that closes without a final newline still sent its last message.
		const rest = buffer.trim();
		if (rest !== "") handleLine(rest);

		const closed = new AcpError(INTERNAL_ERROR, "the other side closed the connection");
		for (const entry of pending.values()) entry.reject(closed);
		pending.clear();
	})();

	return { connection, done };
}
