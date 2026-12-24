/**
 * Checking that a language server can be started and speaks LSP: one handshake and no document,
 * so nothing in the workspace is opened.
 */

import { startLspServer } from "./client.ts";
import type { LspServerConfig } from "./servers.ts";

export interface LspProbe {
	/** Whether the server answered the handshake. */
	ok: boolean;
	/** The server's own name and version, when it reports them. */
	name?: string;
	version?: string;
	/** Why the server cannot be used, when it cannot. */
	error?: string;
}

export interface ProbeLspServerInput {
	server: LspServerConfig;
	/** Directory the server is started in. */
	cwd: string;
	/** How long the handshake may take. Default: 15000. */
	timeoutMs?: number;
}

export async function probeLspServer(input: ProbeLspServerInput): Promise<LspProbe> {
	let client;
	try {
		client = await startLspServer({
			server: input.server,
			root: input.cwd,
			...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
		});
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	try {
		return { ok: true, ...client.info };
	} finally {
		await client.stop();
	}
}
