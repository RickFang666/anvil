/**
 * A conversation as a client shows it: the rows of a session's transcript, and the rows a run
 * produces as its frames arrive. Both go through one model, so a conversation a client rebuilt from
 * a session file and one it watched live are the same thing to render.
 */

import type { RunEvent } from "./events.ts";
import type {
	Approval,
	ApprovalResolution,
	Ask,
	FrameGap,
	MessageMode,
	SessionTranscript,
	TodoItem,
} from "./types.ts";

/** How a tool call stands: still at work, finished, failed, or never answered. */
export type ToolStatus = "running" | "done" | "error" | "abandoned";

/** What a person wrote, or what they sent while the run was already at work. */
export interface UserRow {
	kind: "user";
	id: string;
	text: string;
	/** How many images the message carried. */
	images: number;
	/** Set when the message reached a run that was already working. */
	queued?: MessageMode;
	timestamp?: number;
}

/** What the model wrote, with the reasoning it showed. */
export interface AssistantRow {
	kind: "assistant";
	id: string;
	text: string;
	thinking: string;
	/** True while the model is still writing into this row. */
	streaming: boolean;
	/**
	 * Milliseconds the assistant response took, when the transcript recorded it. The response is timed as
	 * a whole, so this is not a separate timer for the reasoning alone; live frames carry no timing.
	 */
	durationMs?: number;
	timestamp?: number;
}

/** One tool call and how it stands. */
export interface ToolRow {
	kind: "tool";
	id: string;
	toolCallId: string;
	toolName: string;
	args: unknown;
	status: ToolStatus;
	result?: unknown;
	durationMs?: number;
	timestamp?: number;
}

/** A tool call the run waits to have approved. */
export interface ApprovalRow {
	kind: "approval";
	id: string;
	approval: Approval;
	resolution?: ApprovalResolution;
	timestamp?: number;
}

/** A question the run asked the person at the client. */
export interface AskRow {
	kind: "ask";
	id: string;
	ask: Ask;
	/** The answer that came back, when one did. */
	answer?: string;
	/** True once the question was answered, or dropped. */
	settled: boolean;
	timestamp?: number;
}

/** Something the run reported that is not a message: a retry, a refusal, a compaction. */
export interface NoticeRow {
	kind: "notice";
	id: string;
	tone: "info" | "warn" | "error";
	title: string;
	text: string;
	timestamp?: number;
}

export type ConversationRow = UserRow | AssistantRow | ToolRow | ApprovalRow | AskRow | NoticeRow;

/** How the conversation stands: nothing running, a run at work, or how the last run ended. */
export type ConversationStatus = "idle" | "running" | "done" | "error" | "cancelled";

export interface Conversation {
	rows: ConversationRow[];
	status: ConversationStatus;
	sessionId?: string;
	error?: string;
	/** The sequence of the last frame folded in: a frame at or below it is a replay. */
	lastSeq: number;
	/** The row the model's text still appends to. */
	openTextId?: string;
	/** The todo list the run last reported. */
	todos: TodoItem[];
	/** What the run ended with, once it ended. */
	result?: unknown;
	/** Set when the server no longer holds frames this client asked for. */
	gap?: FrameGap;
}

/** A conversation with nothing in it yet. */
export function emptyConversation(): Conversation {
	return { rows: [], status: "idle", lastSeq: 0, todos: [] };
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function isTool(row: ConversationRow): row is ToolRow {
	return row.kind === "tool";
}

function isAsk(row: ConversationRow): row is AskRow {
	return row.kind === "ask";
}

function isApproval(row: ConversationRow): row is ApprovalRow {
	return row.kind === "approval";
}

function notice(
	id: string,
	tone: NoticeRow["tone"],
	title: string,
	text = "",
	timestamp?: number,
): NoticeRow {
	return { kind: "notice", id, tone, title, text, ...(timestamp === undefined ? {} : { timestamp }) };
}

/** Ends the row the model's text was still appending to. */
function closeText(state: Conversation): Conversation {
	const id = state.openTextId;
	if (id === undefined) return state;
	return {
		...state,
		openTextId: undefined,
		rows: state.rows.map((row) => (row.id === id && row.kind === "assistant" ? { ...row, streaming: false } : row)),
	};
}

function appendText(state: Conversation, delta: string, seq: number): Conversation {
	const open = state.openTextId === undefined ? undefined : state.rows.find((row) => row.id === state.openTextId);
	if (open !== undefined && open.kind === "assistant") {
		return { ...state, rows: state.rows.map((row) => (row === open ? { ...open, text: open.text + delta } : row)) };
	}
	const row: AssistantRow = { kind: "assistant", id: `f${seq}`, text: delta, thinking: "", streaming: true };
	return { ...state, openTextId: row.id, rows: [...state.rows, row] };
}

function lastIndexWhere(rows: ConversationRow[], match: (row: ConversationRow) => boolean): number {
	for (let index = rows.length - 1; index >= 0; index--) {
		const row = rows[index];
		if (row !== undefined && match(row)) return index;
	}
	return -1;
}

/** Folds one frame of a run into a conversation. A frame the conversation already holds changes nothing. */
export function applyRunEvent(state: Conversation, event: RunEvent, seq: number): Conversation {
	if (seq <= state.lastSeq) return state;
	const next: Conversation = { ...state, lastSeq: seq };
	switch (event.kind) {
		case "text":
			return appendText(next, event.delta, seq);
		case "tool-start": {
			const closed = closeText(next);
			if (closed.rows.some((row) => isTool(row) && row.toolCallId === event.toolCallId)) return closed;
			const row: ToolRow = {
				kind: "tool",
				id: `f${seq}`,
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				status: "running",
			};
			return { ...closed, rows: [...closed.rows, row] };
		}
		case "tool-end": {
			const closed = closeText(next);
			const patch = {
				status: event.isError ? ("error" as const) : ("done" as const),
				result: event.result,
				...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			};
			const index = closed.rows.findIndex((row) => isTool(row) && row.toolCallId === event.toolCallId);
			if (index === -1) {
				const row: ToolRow = {
					kind: "tool",
					id: `f${seq}`,
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: undefined,
					...patch,
				};
				return { ...closed, rows: [...closed.rows, row] };
			}
			return {
				...closed,
				rows: closed.rows.map((row, at) => (at === index && isTool(row) ? { ...row, ...patch } : row)),
			};
		}
		case "domain":
			return applyDomain(next, event.type, event.event, seq);
		case "approval": {
			const row: ApprovalRow = { kind: "approval", id: `f${seq}`, approval: event.approval };
			return { ...next, rows: [...next.rows, row] };
		}
		case "approval-resolved": {
			const id = event.resolution.id;
			if (!next.rows.some((row) => isApproval(row) && row.approval.id === id)) return next;
			return {
				...next,
				rows: next.rows.map((row) =>
					isApproval(row) && row.approval.id === id ? { ...row, resolution: event.resolution } : row,
				),
			};
		}
		case "ask": {
			const row: AskRow = { kind: "ask", id: `f${seq}`, ask: event.ask, settled: false };
			return { ...next, rows: [...next.rows, row] };
		}
		case "queue": {
			const row: UserRow = { kind: "user", id: `f${seq}`, text: event.message.text, images: 0, queued: event.message.mode };
			return { ...next, rows: [...next.rows, row] };
		}
		case "gap": {
			const row = notice(
				`f${seq}`,
				"warn",
				"Frames were dropped",
				`The server no longer holds frames ${event.gap.from} to ${event.gap.to}. Reload the conversation to see everything.`,
			);
			return { ...next, gap: event.gap, rows: [...next.rows, row] };
		}
		case "result":
			return { ...closeText(next), result: event.result };
		case "error": {
			const closed = closeText(next);
			const row = notice(`f${seq}`, "error", "The run failed", event.message);
			return { ...closed, error: event.message, rows: [...closed.rows, row] };
		}
		case "end": {
			const closed = closeText(next);
			return {
				...closed,
				status: event.status,
				...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
				...(event.error === undefined ? {} : { error: event.error }),
			};
		}
		default:
			return next;
	}
}

function applyDomain(state: Conversation, type: string, event: unknown, seq: number): Conversation {
	const data = record(event);
	const timestamp = typeof data.timestamp === "number" ? data.timestamp : undefined;
	const sessionId = typeof data.sessionId === "string" ? data.sessionId : undefined;
	const next: Conversation = sessionId === undefined ? state : { ...state, sessionId };
	const push = (row: ConversationRow): Conversation => ({ ...next, rows: [...next.rows, row] });
	switch (type) {
		case "run.started": {
			const prompt = textOf(data.prompt);
			if (prompt.trim() === "") return { ...next, status: "running" };
			const row: UserRow = {
				kind: "user",
				id: `f${seq}`,
				text: prompt,
				images: 0,
				...(timestamp === undefined ? {} : { timestamp }),
			};
			return { ...push(row), status: "running" };
		}
		case "run.finished": {
			const closed = closeText(next);
			const error = textOf(data.error);
			if (error === "") return closed;
			return { ...closed, rows: [...closed.rows, notice(`f${seq}`, "error", "The run failed", error, timestamp)] };
		}
		case "session.compacted": {
			const dropped = typeof data.droppedEntries === "number" ? data.droppedEntries : 0;
			const before = typeof data.tokensBefore === "number" ? data.tokensBefore : 0;
			const after = typeof data.tokensAfter === "number" ? data.tokensAfter : 0;
			const row = notice(
				`f${seq}`,
				"info",
				"Context compacted",
				`${dropped} entries were replaced by a summary; ${before} tokens became ${after}.`,
				timestamp,
			);
			return push(row);
		}
		case "run.budget_exceeded": {
			const limit = textOf(data.limit);
			const spent = typeof data.spent === "number" ? data.spent : 0;
			const limitValue = typeof data.limitValue === "number" ? data.limitValue : 0;
			const row = notice(
				`f${seq}`,
				"error",
				"Budget reached",
				`The run spent ${spent} ${limit === "" ? "units" : limit} of ${limitValue}.`,
				timestamp,
			);
			return push(row);
		}
		case "provider.retry": {
			const attempt = typeof data.attempt === "number" ? data.attempt : 1;
			const delayMs = typeof data.delayMs === "number" ? data.delayMs : 0;
			const reason = textOf(data.reason);
			const status = typeof data.status === "number" ? ` (${data.status})` : "";
			const row = notice(
				`f${seq}`,
				"warn",
				`Retrying the provider (attempt ${attempt})`,
				`Waiting ${delayMs} ms after ${reason}${status}.`,
				timestamp,
			);
			return push(row);
		}
		case "policy.denied": {
			const tool = textOf(data.tool);
			const effect = textOf(data.effect);
			const reason = textOf(data.reason);
			const rule = textOf(data.rule);
			const row = notice(
				`f${seq}`,
				"warn",
				`Refused ${tool}${effect === "" ? "" : ` (${effect})`}`,
				rule === "" ? reason : `${reason} (rule: ${rule})`,
				timestamp,
			);
			return push(row);
		}
		case "hook.failed": {
			const row = notice(`f${seq}`, "warn", `The ${textOf(data.hook)} hook failed`, textOf(data.failure), timestamp);
			return push(row);
		}
		case "hook.denied": {
			const tool = textOf(data.tool);
			const row = notice(
				`f${seq}`,
				"warn",
				`A hook refused ${tool === "" ? "a tool call" : tool}`,
				textOf(data.reason),
				timestamp,
			);
			return push(row);
		}
		case "todo.updated": {
			const items = Array.isArray(data.items) ? data.items : [];
			const todos: TodoItem[] = [];
			for (const raw of items) {
				const item = record(raw);
				if (typeof item.content !== "string" || typeof item.status !== "string") continue;
				todos.push({ content: item.content, status: item.status });
			}
			return { ...next, todos };
		}
		case "ask.answered": {
			const question = textOf(data.question);
			const answer = textOf(data.answer);
			const index = lastIndexWhere(next.rows, (row) => isAsk(row) && !row.settled && row.ask.question === question);
			if (index === -1) return next;
			return {
				...next,
				rows: next.rows.map((row, at) =>
					at === index && isAsk(row) ? { ...row, settled: true, ...(answer === "" ? {} : { answer }) } : row,
				),
			};
		}
		default:
			return next;
	}
}

export interface TranscriptOptions {
	/** Skips the entries a run that started at this time wrote: the frames of that run rebuild them. */
	before?: number;
}

/** The conversation a session's branch holds, as a client shows it. */
export function conversationFromTranscript(transcript: SessionTranscript, options: TranscriptOptions = {}): Conversation {
	const rows: ConversationRow[] = [];
	const tools = new Map<string, ToolRow>();
	for (const entry of transcript.entries) {
		if (options.before !== undefined && entry.timestamp >= options.before) continue;
		const id = `e${entry.id}`;
		if (entry.kind === "summary") {
			rows.push(notice(id, "info", "Context compacted", textOf(record(entry.payload).summary), entry.timestamp));
			continue;
		}
		if (entry.kind !== "message") continue;
		const message = record(entry.payload);
		const role = message.role;

		if (role === "user") {
			const content = message.content;
			const parts = Array.isArray(content) ? content : [];
			const text = typeof content === "string" ? content : parts.map((part) => textOf(record(part).text)).join("");
			const images = parts.filter((part) => record(part).type === "image").length;
			if (text.trim() === "" && images === 0) continue;
			rows.push({ kind: "user", id, text, images, timestamp: entry.timestamp });
			continue;
		}

		if (role === "assistant") {
			const parts = Array.isArray(message.content) ? message.content : [];
			const durationMs = typeof message.durationMs === "number" ? message.durationMs : undefined;
			const first = rows.length;
			let open: AssistantRow | undefined;
			for (const [index, raw] of parts.entries()) {
				const part = record(raw);
				if (part.type === "toolCall") {
					const row: ToolRow = {
						kind: "tool",
						id: `${id}:${index}`,
						toolCallId: textOf(part.id),
						toolName: textOf(part.name),
						args: part.arguments,
						status: "running",
						timestamp: entry.timestamp,
					};
					rows.push(row);
					tools.set(row.toolCallId, row);
					open = undefined;
					continue;
				}
				if (part.type !== "text" && part.type !== "thinking") continue;
				if (open === undefined) {
					open = {
						kind: "assistant",
						id: `${id}:${index}`,
						text: "",
						thinking: "",
						streaming: false,
						timestamp: entry.timestamp,
					};
					rows.push(open);
				}
				if (part.type === "text") open.text += textOf(part.text);
				else open.thinking += textOf(part.thinking);
			}
			// The message is timed as a whole, so the time goes to the row that carries its reasoning.
			if (durationMs !== undefined) {
				const made = rows.slice(first).filter((row): row is AssistantRow => row.kind === "assistant");
				const timed = made.find((row) => row.thinking !== "") ?? made[0];
				if (timed !== undefined) timed.durationMs = durationMs;
			}
			continue;
		}

		if (role === "toolResult") {
			const callId = textOf(message.toolCallId);
			const isError = message.isError === true;
			const durationMs = typeof message.durationMs === "number" ? message.durationMs : undefined;
			const result = { content: message.content, details: message.details };
			const row = tools.get(callId);
			if (row === undefined) {
				rows.push({
					kind: "tool",
					id,
					toolCallId: callId,
					toolName: textOf(message.toolName),
					args: undefined,
					status: isError ? "error" : "done",
					result,
					...(durationMs === undefined ? {} : { durationMs }),
					timestamp: entry.timestamp,
				});
				continue;
			}
			row.status = isError ? "error" : "done";
			row.result = result;
			if (durationMs !== undefined) row.durationMs = durationMs;
		}
	}
	// A call the branch never answered never finished: the run was stopped, or the turn was cut.
	for (const row of rows) {
		if (isTool(row) && row.status === "running") row.status = "abandoned";
	}
	return { ...emptyConversation(), rows, sessionId: transcript.id };
}

/** The text of a tool result, whatever shape it arrived in. */
export function toolResultText(result: unknown): string {
	if (typeof result === "string") return result;
	const content = record(result).content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			const piece = record(part);
			return piece.type === "image" ? "[image]" : textOf(piece.text);
		})
		.join("");
}

/** What a tool reported beside its text. */
export function toolResultDetails(result: unknown): Record<string, unknown> {
	return record(record(result).details);
}

/** The unified diff a tool result carries, when it carries one. */
export function toolResultPatch(result: unknown): string | undefined {
	const details = toolResultDetails(result);
	const patch = details.patch ?? details.diff;
	return typeof patch === "string" && patch.length > 0 ? patch : undefined;
}

/** The lines a unified patch adds and removes. */
export interface PatchStats {
	added: number;
	removed: number;
}

/**
 * Counts the lines a unified patch adds and removes. Header lines (`---`, `+++`) are left out, as is
 * every line that carries no sign.
 */
export function patchStats(patch: string): PatchStats {
	let added = 0;
	let removed = 0;
	for (const line of patch.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

export interface ToolCallSummary {
	/** What the call is, in a word or two. */
	label: string;
	/** The one line that says what it is about. */
	detail: string;
	/** The lines the call's patch added and removed, when its result carries a unified patch. */
	stats?: PatchStats;
}

const MAX_DETAIL = 160;

function oneLine(value: string, max = MAX_DETAIL): string {
	const line = value.replace(/\s+/g, " ").trim();
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** One line on what a tool call does, from its name, its arguments and, once it is over, its result. */
export function describeToolCall(name: string, args: unknown, result?: unknown): ToolCallSummary {
	const params = record(args);
	const details = result === undefined ? {} : toolResultDetails(result);
	const path = textOf(params.path);
	const patch = result === undefined ? undefined : toolResultPatch(result);
	const stats = patch === undefined ? undefined : patchStats(patch);
	const withStats = stats === undefined ? {} : { stats };
	switch (name) {
		case "read": {
			const offset = typeof params.offset === "number" ? params.offset : undefined;
			const limit = typeof params.limit === "number" ? params.limit : undefined;
			const range =
				offset === undefined ? "" : limit === undefined ? ` from line ${offset}` : ` lines ${offset}-${offset + limit - 1}`;
			const lines =
				typeof details.returnedLines === "number"
					? ` · ${details.returnedLines} ${details.returnedLines === 1 ? "line" : "lines"}`
					: "";
			return { label: "Read", detail: `${path}${range}${lines}` };
		}
		case "write": {
			// Before the result arrives there is no telling a new file from an overwritten one.
			if (result === undefined) return { label: "Write", detail: path === "" ? textOf(details.path) : path };
			const file = path === "" ? textOf(details.path) : path;
			return { label: details.created === true ? "Created" : "Wrote", detail: file, ...withStats };
		}
		case "edit": {
			const file = path === "" ? textOf(details.path) : path;
			// A finished edit that left a patch is over; one still at work, or that failed, stays a plain edit.
			if (patch === undefined) {
				const edits = Array.isArray(params.edits) ? params.edits.length : 0;
				return { label: "Edit", detail: edits === 0 ? file : `${file} · ${edits} change${edits === 1 ? "" : "s"}` };
			}
			return { label: "Edited", detail: file, ...withStats };
		}
		case "bash": {
			const exitCode = typeof details.exitCode === "number" && details.exitCode !== 0 ? ` · exit ${details.exitCode}` : "";
			return { label: "Shell", detail: `${oneLine(textOf(params.command))}${exitCode}` };
		}
		case "grep": {
			const where = path === "" || path === "." ? "" : ` in ${path}`;
			const glob = textOf(params.glob);
			const found = Array.isArray(details.matches) ? ` · ${details.matches.length} matches` : "";
			return { label: "Search", detail: `/${textOf(params.pattern)}/${where}${glob === "" ? "" : ` (${glob})`}${found}` };
		}
		case "glob": {
			const where = path === "" || path === "." ? "" : ` in ${path}`;
			const found = Array.isArray(details.matches) ? ` · ${details.matches.length} files` : "";
			return { label: "Find files", detail: `${textOf(params.pattern)}${where}${found}` };
		}
		case "web_fetch":
			return { label: "Fetch", detail: oneLine(textOf(params.url)) };
		case "web_search":
			return { label: "Search the web", detail: oneLine(textOf(params.query)) };
		case "lsp_diagnostics":
			return { label: "Diagnostics", detail: path };
		case "skill":
			return { label: "Load skill", detail: textOf(params.name) };
		case "remember":
			return { label: "Remember", detail: oneLine(textOf(params.note)) };
		case "delegate": {
			const who = textOf(params.agent) || textOf(params.subagent) || "sub-agent";
			return { label: "Delegate", detail: `${who} · ${oneLine(textOf(params.task), 120)}` };
		}
		case "worktree_merge":
			return { label: "Merge worktree", detail: textOf(params.name) };
		case "worktree_discard":
			return { label: "Discard worktree", detail: textOf(params.name) };
		case "session_list":
			return { label: "List sessions", detail: "" };
		case "session_read":
			return { label: "Read session", detail: textOf(params.session) };
		case "session_search":
			return { label: "Search sessions", detail: oneLine(textOf(params.query)) };
		case "code":
			return { label: "Run code", detail: oneLine(textOf(params.code)) };
		case "todo_write": {
			const items = Array.isArray(params.todos) ? params.todos : [];
			return { label: "Todo", detail: items.length === 0 ? "cleared" : `${items.length} item${items.length === 1 ? "" : "s"}` };
		}
		case "ask_user":
			return { label: "Ask", detail: oneLine(textOf(params.question)) };
		case "tool_search":
			return { label: "Search tools", detail: oneLine(textOf(params.query)) };
		case "tool_call":
			return { label: "Call tool", detail: textOf(params.name) };
		default:
			// An outside agent reports a title and a status, not the arguments of its call.
			return { label: name, detail: args === undefined ? "" : oneLine(JSON.stringify(args ?? null) ?? "", 120) };
	}
}

/** What a group of consecutive tool calls did, in one line. */
export interface ToolGroupSummary {
	/** The headline: what the group did, e.g. "Edited 2 files" or "3 steps". */
	label: string;
	/** The last call's one-line summary for a plain group; empty when the group edited files. */
	detail: string;
	/** Line counts summed over the group's patches, when any call carried one. */
	stats?: PatchStats;
	/** Shell commands the group ran beside its edits. */
	commands?: number;
	/** Total time of the calls that reported one, in milliseconds. */
	durationMs: number;
}

export interface ToolGroupSummaryOptions {
	/** Names the edited files when the group touched one or two of them. Default: true. */
	collapsed?: boolean;
}

const FILE_TOOLS = new Set(["edit", "write"]);

/** The file an edit or write call names, from its arguments or, failing that, its result. */
function toolFile(row: ToolRow, fallback: string): string {
	const path = textOf(record(row.args).path);
	if (path !== "") return path;
	const shown = textOf(toolResultDetails(row.result).path);
	return shown === "" ? fallback : shown;
}

/**
 * Summarizes a group of consecutive tool calls by what happened: the files edited and the lines
 * changed, the commands run beside them, or a step count with the last call's summary. A collapsed
 * group that edited one or two files names them instead of counting them.
 */
export function summarizeToolGroup(rows: readonly ToolRow[], options: ToolGroupSummaryOptions = {}): ToolGroupSummary {
	const collapsed = options.collapsed ?? true;
	let durationMs = 0;
	let commands = 0;
	const files: string[] = [];
	const seen = new Set<string>();
	let added = 0;
	let removed = 0;
	let stats: PatchStats | undefined;
	for (const row of rows) {
		durationMs += row.durationMs ?? 0;
		if (row.toolName === "bash") commands++;
		if (!FILE_TOOLS.has(row.toolName)) continue;
		const summary = describeToolCall(row.toolName, row.args, row.result);
		const file = toolFile(row, summary.detail);
		if (file !== "" && !seen.has(file)) {
			seen.add(file);
			files.push(file);
		}
		if (summary.stats !== undefined) {
			added += summary.stats.added;
			removed += summary.stats.removed;
			stats = { added, removed };
		}
	}
	if (files.length > 0) {
		const label =
			collapsed && files.length <= 2
				? `Edited ${files.join(", ")}`
				: `Edited ${files.length} file${files.length === 1 ? "" : "s"}`;
		return {
			label,
			detail: "",
			...(stats === undefined ? {} : { stats }),
			...(commands === 0 ? {} : { commands }),
			durationMs,
		};
	}
	const last = rows.at(-1);
	const lastSummary = last === undefined ? undefined : describeToolCall(last.toolName, last.args, last.result);
	const detail =
		lastSummary === undefined ? "" : lastSummary.detail === "" ? lastSummary.label : `${lastSummary.label} ${lastSummary.detail}`;
	return { label: `${rows.length} step${rows.length === 1 ? "" : "s"}`, detail, durationMs };
}
