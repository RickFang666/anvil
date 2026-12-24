/**
 * The language servers of one run: started the first time a file needs them, asked in
 * configuration order, and stopped when the run is over.
 */

import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { LspClient, startLspServer } from "./client.ts";
import type { LspDiagnostic } from "./protocol.ts";
import { handles, type LspServerConfig } from "./servers.ts";

export interface LspPoolOptions {
	/** Directory every path is resolved against, and the root the servers are told about. */
	cwd: string;
	servers: Record<string, LspServerConfig>;
	/** How long a server may take to answer. Default: 15000. */
	timeoutMs?: number;
	logger?: (message: string) => void;
}

export interface LspServerAnswer {
	name: string;
	diagnostics: LspDiagnostic[];
}

export interface LspDiagnosticsResult {
	/** The path as it was asked about. */
	path: string;
	/** What each server that answered published, in configuration order. */
	servers: LspServerAnswer[];
	/** What each server that could not answer got wrong, one line each. */
	failures: string[];
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function inside(root: string, file: string): boolean {
	const from = relative(root, file);
	return from === "" || (!from.startsWith("..") && !isAbsolute(from));
}

export class LspPool {
	private readonly options: LspPoolOptions;
	private readonly clients = new Map<string, Promise<LspClient>>();

	constructor(options: LspPoolOptions) {
		this.options = options;
	}

	/** Names of the servers that answer for a file, in configuration order. */
	serversFor(path: string): string[] {
		return Object.entries(this.options.servers)
			.filter(([, server]) => handles(server, path))
			.map(([name]) => name);
	}

	/** What the servers that handle a file say about it, and what went wrong with the others. */
	async diagnostics(path: string, only?: string): Promise<LspDiagnosticsResult> {
		const servers = this.options.servers;
		if (only !== undefined && servers[only] === undefined) {
			const known = Object.keys(servers);
			throw new Error(
				`no language server named "${only}" is configured; ${known.length === 0 ? "none is" : `configured: ${known.join(", ")}`}`,
			);
		}
		const file = isAbsolute(path) ? path : resolve(this.options.cwd, path);
		if (!inside(this.options.cwd, file)) throw new Error(`${path} is outside the workspace`);
		let text: string;
		try {
			text = await readFile(file, "utf-8");
		} catch (error) {
			throw new Error(`cannot read ${path}: ${message(error)}`);
		}

		const names = only === undefined ? this.serversFor(path) : [only];
		const answers = await Promise.all(names.map(async (name) => ({ name, ...(await this.ask(name, file, text)) })));
		const answered: LspServerAnswer[] = [];
		const failures: string[] = [];
		for (const answer of answers) {
			if (answer.diagnostics !== undefined) answered.push({ name: answer.name, diagnostics: answer.diagnostics });
			if (answer.failure !== undefined) failures.push(answer.failure);
		}
		return { path, servers: answered, failures };
	}

	/** Stop every server that was started. */
	async close(): Promise<void> {
		const started = [...this.clients.values()];
		this.clients.clear();
		await Promise.all(
			started.map(async (client) => {
				try {
					await (await client).stop();
				} catch {
					// A server that already died has nothing left to stop.
				}
			}),
		);
	}

	private async ask(
		name: string,
		file: string,
		text: string,
	): Promise<{ diagnostics?: LspDiagnostic[]; failure?: string }> {
		const server = this.options.servers[name] as LspServerConfig;
		let client: LspClient;
		try {
			client = await this.client(name, server);
		} catch (error) {
			// A server that could not be started is tried again by the next call.
			this.clients.delete(name);
			return { failure: `server "${name}": ${message(error)}` };
		}
		try {
			return { diagnostics: await client.diagnostics(file, text) };
		} catch (error) {
			return { failure: `server "${name}": ${message(error)}` };
		}
	}

	private client(name: string, server: LspServerConfig): Promise<LspClient> {
		const started = this.clients.get(name);
		if (started !== undefined) return started;
		const fresh = startLspServer({
			server,
			root: this.options.cwd,
			...(this.options.timeoutMs === undefined ? {} : { timeoutMs: this.options.timeoutMs }),
			...(this.options.logger === undefined ? {} : { logger: this.options.logger }),
		});
		this.clients.set(name, fresh);
		return fresh;
	}
}
