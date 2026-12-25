/**
 * `lsp_diagnostics`: what the project's language servers say about a file. It only reads, so a
 * read-only run may still ask, and nothing on disk changes: the document is opened in the
 * server's memory and closed again.
 */

import type { AgentTool, AgentToolResult } from "@anvil-agent/agent-core";
import { obj, opt, str } from "@anvil-agent/schema";
import type { LspDiagnosticsResult, LspPool } from "./pool.ts";
import type { LspDiagnostic } from "./protocol.ts";
import { diagnosticLine, tally } from "./render.ts";

/** Diagnostics one answer spells out; the rest are counted. */
const REPORTED = 200;

export interface LspToolDetails {
	path: string;
	servers: { name: string; diagnostics: LspDiagnostic[] }[];
	failures: string[];
}

const parameters = obj({
	path: str({ description: "File to ask about, relative to the workspace root." }),
	server: opt(str({ description: "Name of one configured language server, when several handle the file." })),
});

/** A tool that only reads, so a read-only policy lets every call through. */
type ReadOnlyTool = AgentTool<typeof parameters, LspToolDetails> & { effect: "read" };

export function createLspTool(pool: LspPool): ReadOnlyTool {
	return {
		name: "lsp_diagnostics",
		label: "Ask a language server",
		effect: "read",
		description:
			"Ask the project's language servers what is wrong with a file: type errors, unresolved names and the rest, " +
			"as the compiler sees them. A file this run has just written or edited already comes back with what they say; " +
			"ask here about a file nothing has reported on yet. " +
			"Only the servers the project configures are asked, and a file no server handles gets no answer.",
		parameters,
		async execute(_toolCallId, params) {
			try {
				return render(await pool.diagnostics(params.path, params.server));
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				return failed(reason, { path: params.path, servers: [], failures: [reason] });
			}
		},
	};
}

function render(result: LspDiagnosticsResult): AgentToolResult<LspToolDetails> {
	const details: LspToolDetails = {
		path: result.path,
		servers: result.servers,
		failures: result.failures,
	};
	if (result.servers.length === 0 && result.failures.length === 0) {
		return ok(`no configured language server handles ${result.path}`, details);
	}
	const lines: string[] = [];
	for (const server of result.servers) {
		if (server.diagnostics.length === 0) continue;
		lines.push(`${server.name}: ${tally(server.diagnostics)}`);
		for (const diagnostic of server.diagnostics.slice(0, REPORTED)) lines.push(diagnosticLine(result.path, diagnostic));
		if (server.diagnostics.length > REPORTED) {
			lines.push(`... and ${server.diagnostics.length - REPORTED} more`);
		}
	}
	if (result.servers.length > 0 && lines.length === 0) lines.push(`no diagnostics for ${result.path}`);
	for (const failure of result.failures) lines.push(`could not ask: ${failure}`);
	const body = lines.join("\n");
	return result.servers.length === 0 ? failed(body, details) : ok(body, details);
}

function ok(body: string, details: LspToolDetails): AgentToolResult<LspToolDetails> {
	return { content: [{ type: "text", text: body }], details };
}

function failed(body: string, details: LspToolDetails): AgentToolResult<LspToolDetails> {
	return { content: [{ type: "text", text: body }], details, isError: true };
}
