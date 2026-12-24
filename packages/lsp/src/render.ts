/**
 * How diagnostics are spelled out for a model: one line per problem, and a count per severity.
 */

import type { LspDiagnostic, LspSeverity } from "./protocol.ts";

/** One diagnostic as `path:line:column: severity: message [code] (source)`, counting from one. */
export function diagnosticLine(path: string, diagnostic: LspDiagnostic): string {
	const { line: row, character } = diagnostic.range.start;
	const code = diagnostic.code === undefined ? "" : ` [${diagnostic.code}]`;
	const source = diagnostic.source === undefined ? "" : ` (${diagnostic.source})`;
	return `${path}:${row + 1}:${character + 1}: ${diagnostic.severity}: ${diagnostic.message}${code}${source}`;
}

/** What a server found, as `1 error, 2 warnings`. */
export function tally(diagnostics: readonly LspDiagnostic[]): string {
	const counts = new Map<LspSeverity, number>();
	for (const diagnostic of diagnostics) {
		counts.set(diagnostic.severity, (counts.get(diagnostic.severity) ?? 0) + 1);
	}
	return [...counts.entries()].map(([severity, many]) => `${many} ${severity}${many === 1 ? "" : "s"}`).join(", ");
}
