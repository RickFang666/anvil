/**
 * The "needs you" inbox: everything across the active project's runs that waits on a person, plus
 * the runs that ended recently. A running run contributes one item per pending approval and per
 * pending question, with the id the answer route takes. Ended runs contribute news: a `finished`
 * item for a run that ended done, a `failed` item for one that ended in error. A cancelled run was
 * stopped on purpose and is not news, so it is left out.
 *
 * Pending items come first, oldest first, so the longest wait is on top; then finished and failed
 * runs, newest first. Only the last 10 ended runs that ended within the last 24 hours are listed, so
 * an inbox does not fill up with work from days ago. The registry only holds the active project's
 * runs, so every item names that project.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { json } from "../http.ts";
import type { ApiContext } from "./context.ts";

export type NeedKind = "approval" | "ask" | "finished" | "failed";

/** One row of the inbox. `id` is the approval or question id for to-dos, `run:<runId>` for news. */
export interface NeedItem {
	id: string;
	kind: NeedKind;
	runId: string;
	sessionId?: string;
	project?: string;
	title?: string;
	tool?: string;
	effect?: string;
	question?: string;
	choices?: string[];
	at: number;
}

/** What `GET /api/needs-you` answers. */
export interface NeedsYouView {
	items: NeedItem[];
}

/** How many ended runs the inbox keeps as news. */
const FINISHED_LIMIT = 10;
/** How old ended-run news may be before it drops out of the inbox. */
const FINISHED_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How much of a run's prompt a title carries. */
const TITLE_LIMIT = 120;

/** The first line of a prompt, cut to a readable title. */
function titleOf(prompt: string): string {
	const trimmed = prompt.trim();
	const line = (trimmed.split(/\r?\n/, 1)[0] ?? "").trim();
	const text = line.length > 0 ? line : trimmed;
	return text.length > TITLE_LIMIT ? `${text.slice(0, TITLE_LIMIT - 1)}…` : text;
}

/** Every pending approval and question of the running runs, then the recently ended runs. */
export function needsYou(ctx: ApiContext, now: number = Date.now()): NeedItem[] {
	const project = ctx.projects?.currentView().name ?? (basename(ctx.cwd) || ctx.cwd);
	const pending: NeedItem[] = [];
	const ended: NeedItem[] = [];
	for (const summary of ctx.registry.list()) {
		const record = ctx.registry.get(summary.id);
		if (record === undefined) continue;
		const base = {
			runId: record.id,
			...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
			project,
			title: titleOf(record.prompt),
		};
		if (record.status === "running") {
			for (const [id, approval] of record.approvals) {
				pending.push({
					id,
					kind: "approval",
					...base,
					tool: approval.tool,
					effect: approval.effect,
					at: approval.at,
				});
			}
			for (const [id, ask] of record.asks) {
				pending.push({
					id,
					kind: "ask",
					...base,
					question: ask.request.question,
					...(ask.request.choices === undefined ? {} : { choices: [...ask.request.choices] }),
					at: ask.at,
				});
			}
			continue;
		}
		if (record.status !== "done" && record.status !== "error") continue;
		const at = record.endedAt ?? record.startedAt;
		if (now - at > FINISHED_WINDOW_MS) continue;
		ended.push({
			id: `run:${record.id}`,
			kind: record.status === "error" ? "failed" : "finished",
			...base,
			at,
		});
	}
	pending.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
	ended.sort((left, right) => right.at - left.at || right.id.localeCompare(left.id));
	return [...pending, ...ended.slice(0, FINISHED_LIMIT)];
}

export function handleNeedsYou(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): boolean {
	if (url.pathname !== "/api/needs-you") return false;
	if (req.method !== "GET") return false;
	json(res, 200, { items: needsYou(ctx) } satisfies NeedsYouView);
	return true;
}
