import type { ConversationRow, ToolRow } from "@anvil-agent/client-api";

/** What the timeline renders: one row of the conversation, or the tool calls that came one after another. */
export type DisplayRow = { kind: "one"; id: string; row: ConversationRow } | { kind: "tools"; id: string; rows: ToolRow[] };

/** Folds the tool calls that follow each other into one row, so a long run stays readable. */
export function groupRows(rows: ConversationRow[]): DisplayRow[] {
	const display: DisplayRow[] = [];
	for (const row of rows) {
		const last = display.at(-1);
		if (row.kind === "tool") {
			if (last?.kind === "tools") {
				last.rows.push(row);
				continue;
			}
			if (last?.kind === "one" && last.row.kind === "tool") {
				display[display.length - 1] = { kind: "tools", id: last.row.id, rows: [last.row, row] };
				continue;
			}
		}
		display.push({ kind: "one", id: row.id, row });
	}
	return display;
}
