/**
 * A tool that changes a file, with what the language servers say about the result appended to its
 * answer: the model reads a type error in the turn that caused it instead of the next time it
 * remembers to ask. Nothing is added when the servers are quiet, so a clean edit costs nothing.
 */

import type { AgentTool } from "@anvil-agent/agent-core";
import type { LspDiagnosticsResult, LspPool } from "./pool.ts";
import { diagnosticLine, tally } from "./render.ts";

/** Diagnostics one answer after an edit spells out; the rest are counted. */
const REPORTED = 20;

export function withDiagnostics(tool: AgentTool<any>, pool: LspPool): AgentTool<any> {
	return {
		...tool,
		async execute(toolCallId, params, signal, onUpdate) {
			const result = await tool.execute(toolCallId, params, signal, onUpdate);
			const path = (params as { path?: unknown }).path;
			if (result.isError === true || typeof path !== "string") return result;
			const note = await verdict(pool, path);
			if (note === undefined) return result;
			return { ...result, content: [...result.content, { type: "text", text: note }] };
		},
	};
}

/**
 * What the servers found, or nothing at all: a file no server handles, a clean file and a server
 * that could not be asked are all silence here, and `lsp_diagnostics` is where a failure is read.
 */
async function verdict(pool: LspPool, path: string): Promise<string | undefined> {
	let answer: LspDiagnosticsResult;
	try {
		answer = await pool.diagnostics(path);
	} catch {
		return undefined;
	}
	const lines: string[] = [];
	for (const server of answer.servers) {
		if (server.diagnostics.length === 0) continue;
		lines.push(`${server.name}: ${tally(server.diagnostics)}`);
		for (const diagnostic of server.diagnostics.slice(0, REPORTED)) lines.push(diagnosticLine(answer.path, diagnostic));
		if (server.diagnostics.length > REPORTED) {
			lines.push(`... and ${server.diagnostics.length - REPORTED} more`);
		}
	}
	if (lines.length === 0) return undefined;
	return `The language servers report problems in ${answer.path}:\n${lines.join("\n")}`;
}
