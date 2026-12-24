/**
 * One language server on stdio: the handshake, a document opened long enough to be diagnosed, and
 * a shutdown that leaves no process behind. A server is asked for what it published about a file
 * rather than for a pull, because every server that answers at all publishes on `didOpen`.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
	frame,
	languageIdOf,
	MessageReader,
	parseDiagnostics,
	uriOf,
	type LspDiagnostic,
} from "./protocol.ts";
import type { LspServerConfig } from "./servers.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
const STOP_GRACE_MS = 2_000;
const STDERR_TAIL = 2_000;

export interface LspClientOptions {
	server: LspServerConfig;
	/** Directory the server works in, and the root it is told about. */
	root: string;
	/** How long a request or a publish may take. Default: 15000. */
	timeoutMs?: number;
	logger?: (message: string) => void;
}

export interface LspServerInfo {
	name?: string;
	version?: string;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
}

interface Waiter {
	resolve: (diagnostics: LspDiagnostic[]) => void;
	reject: (error: Error) => void;
}

/** The answer to one request or publish, or a failure once the server has had its time. */
async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => reject(new Error(`${what} within ${ms}ms`)), ms);
	});
	try {
		return await Promise.race([promise, late]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
		void promise.catch(() => undefined);
	}
}

function errorText(error: unknown): string {
	if (typeof error !== "object" || error === null) return String(error);
	const record = error as Record<string, unknown>;
	return typeof record.message === "string" ? record.message : JSON.stringify(record);
}

export class LspClient {
	readonly info: LspServerInfo = {};
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly reader = new MessageReader();
	private readonly pending = new Map<number, Pending>();
	private readonly waiters = new Map<string, Waiter[]>();
	private readonly exit: Promise<void>;
	private readonly root: string;
	private readonly timeoutMs: number;
	private readonly logger: ((message: string) => void) | undefined;
	private tail = "";
	private nextId = 1;
	private gone = false;
	private stopped = false;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(options: LspClientOptions) {
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		this.logger = options.logger;
		const { server, root } = options;
		this.root = root;
		this.child = spawn(server.command, server.args ?? [], {
			cwd: root,
			env: { ...process.env, ...server.env },
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.exit = new Promise<void>((settled) => {
			this.child.once("exit", () => settled());
			this.child.once("error", () => settled());
		});
		this.child.stdin.on("error", () => undefined);
		this.child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
		this.child.stderr.on("data", (chunk: Buffer) => {
			this.tail = `${this.tail}${chunk.toString("utf-8")}`.slice(-STDERR_TAIL);
		});
		this.child.on("error", (error) => this.lost(new Error(`could not start ${server.command}: ${error.message}`)));
		this.child.on("exit", (code, signal) => {
			const how = code === null ? `signal ${signal ?? "unknown"}` : `code ${code}`;
			this.lost(new Error(`the server exited (${how})`));
		});
	}

	/** The handshake: the server says what it can do, and is told the client is ready. */
	async initialize(): Promise<void> {
		const result = await this.request("initialize", {
			processId: process.pid,
			clientInfo: { name: "anvil", version: "0.1.0" },
			rootUri: uriOf(this.root),
			workspaceFolders: [{ uri: uriOf(this.root), name: "workspace" }],
			capabilities: {
				textDocument: { publishDiagnostics: { relatedInformation: false, versionSupport: false } },
				workspace: { workspaceFolders: true },
			},
		});
		const info = (result as { serverInfo?: Record<string, unknown> } | null)?.serverInfo;
		if (typeof info?.name === "string") this.info.name = info.name;
		if (typeof info?.version === "string") this.info.version = info.version;
		this.notify("initialized", {});
	}

	/** What the server publishes about one document. One document is open at a time. */
	diagnostics(path: string, text: string): Promise<LspDiagnostic[]> {
		const ask = this.queue.then(
			() => this.ask(path, text),
			() => this.ask(path, text),
		);
		this.queue = ask.then(
			() => undefined,
			() => undefined,
		);
		return ask;
	}

	/** Ask the server to shut down, and kill it when it will not. */
	async stop(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		try {
			await this.request("shutdown", null, STOP_GRACE_MS);
		} catch {
			// A server that will not shut down is killed below.
		}
		if (!this.gone) this.notify("exit", null);
		const exited = await Promise.race([
			this.exit.then(() => true),
			new Promise<boolean>((settled) => setTimeout(() => settled(false), STOP_GRACE_MS)),
		]);
		if (!exited) this.child.kill();
		this.lost(new Error("the server was stopped"));
	}

	/** The last lines the server wrote to stderr, for an error that says why it failed. */
	stderr(): string {
		return this.tail.trim();
	}

	private async ask(path: string, text: string): Promise<LspDiagnostic[]> {
		const uri = uriOf(path);
		const published = new Promise<LspDiagnostic[]>((resolve, reject) => {
			const waiting = this.waiters.get(uri) ?? [];
			waiting.push({ resolve, reject });
			this.waiters.set(uri, waiting);
		});
		this.notify("textDocument/didOpen", {
			textDocument: { uri, languageId: languageIdOf(path), version: 1, text },
		});
		try {
			return await within(published, this.timeoutMs, `the server published no diagnostics for ${path}`);
		} finally {
			this.waiters.delete(uri);
			if (!this.gone) this.notify("textDocument/didClose", { textDocument: { uri } });
		}
	}

	private request(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
		if (this.gone) return Promise.reject(new Error("the server is gone"));
		const id = this.nextId++;
		const answered = new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`the server did not answer ${method} within ${timeoutMs}ms`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
		});
		this.send({ jsonrpc: "2.0", id, method, params });
		return answered;
	}

	private notify(method: string, params: unknown): void {
		this.send({ jsonrpc: "2.0", method, params });
	}

	private send(message: unknown): void {
		if (this.gone) return;
		this.child.stdin.write(frame(message));
	}

	private receive(chunk: Buffer): void {
		let messages: unknown[];
		try {
			messages = this.reader.push(chunk);
		} catch (error) {
			this.logger?.(`lsp: ${error instanceof Error ? error.message : String(error)}`);
			return;
		}
		for (const message of messages) this.answer(message);
	}

	private answer(message: unknown): void {
		if (typeof message !== "object" || message === null) return;
		const record = message as Record<string, unknown>;
		if (typeof record.method === "string") {
			if (record.method === "textDocument/publishDiagnostics") {
				const params = record.params as { uri?: unknown; diagnostics?: unknown } | undefined;
				if (typeof params?.uri !== "string") return;
				const waiting = this.waiters.get(params.uri);
				if (waiting === undefined) return;
				this.waiters.delete(params.uri);
				const diagnostics = parseDiagnostics(params.diagnostics);
				for (const waiter of waiting) waiter.resolve(diagnostics);
				return;
			}
			// A server that asks for something this client does not serve is told so, not left waiting.
			if (typeof record.id === "number") {
				this.send({
					jsonrpc: "2.0",
					id: record.id,
					error: { code: -32601, message: `this client does not serve ${record.method}` },
				});
			}
			return;
		}
		if (typeof record.id !== "number") return;
		const pending = this.pending.get(record.id);
		if (pending === undefined) return;
		this.pending.delete(record.id);
		clearTimeout(pending.timer);
		if (record.error !== undefined) pending.reject(new Error(errorText(record.error)));
		else pending.resolve(record.result);
	}

	/** The server can no longer answer: everything waiting on it fails with the reason. */
	private lost(reason: Error): void {
		if (this.gone) return;
		this.gone = true;
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			this.pending.delete(id);
			pending.reject(reason);
		}
		for (const waiting of this.waiters.values()) {
			for (const waiter of waiting) waiter.reject(reason);
		}
		this.waiters.clear();
	}
}

/** Start one language server and shake hands with it. */
export async function startLspServer(options: LspClientOptions): Promise<LspClient> {
	const client = new LspClient(options);
	try {
		await client.initialize();
	} catch (error) {
		await client.stop();
		const tail = client.stderr();
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(tail === "" ? reason : `${reason}\n${tail.split("\n").slice(-5).join("\n")}`);
	}
	return client;
}
