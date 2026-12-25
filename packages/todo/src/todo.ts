import type { AgentTool } from "@anvil-agent/agent-core";
import type { Message } from "@anvil-agent/llm";
import { arr, obj, oneOf, str } from "@anvil-agent/schema";
import { errorResult, textResult } from "@anvil-agent/tools";

export const TODO_TOOL = "todo_write";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
	content: string;
	status: TodoStatus;
}

const STATUSES = ["pending", "in_progress", "completed"] as const;

const parameters = obj({
	todos: arr(
		obj({
			content: str({ minLength: 1, maxLength: 300, description: "What the task is, in one short line." }),
			status: oneOf(STATUSES, { description: "pending, the one task in progress, or completed." }),
		}),
		{ description: "The whole list, in the order the work should happen. An empty list clears it." },
	),
});

export interface TodoDetails {
	items: TodoItem[];
	/** How many items are not completed yet. */
	left: number;
}

function isStatus(value: unknown): value is TodoStatus {
	return value === "pending" || value === "in_progress" || value === "completed";
}

/** The list a transcript holds, or undefined when an item is not one. */
export function normalizeTodos(value: unknown): TodoItem[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const items: TodoItem[] = [];
	for (const raw of value) {
		if (typeof raw !== "object" || raw === null) return undefined;
		const { content, status } = raw as { content?: unknown; status?: unknown };
		if (typeof content !== "string" || content.trim() === "" || !isStatus(status)) return undefined;
		items.push({ content: content.trim(), status });
	}
	return items;
}

/** The list as the model reads it back. */
export function renderTodos(items: readonly TodoItem[]): string {
	if (items.length === 0) return "The todo list is empty.";
	return items
		.map((item, index) => {
			const mark = item.status === "completed" ? "x" : item.status === "in_progress" ? ">" : " ";
			return `${index + 1}. [${mark}] ${item.content}`;
		})
		.join("\n");
}

/** One line for a status line: what is left, and what is being worked on. */
export function todoSummary(items: readonly TodoItem[]): string {
	if (items.length === 0) return "nothing to do";
	const left = items.filter((item) => item.status !== "completed");
	const active = left.find((item) => item.status === "in_progress");
	return `${left.length} of ${items.length} left${active === undefined ? "" : ` · in progress: ${active.content}`}`;
}

/** The list the transcript still holds: the last `todo_write` call of the session. */
export function todosFromMessages(messages: readonly Message[]): TodoItem[] {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message === undefined || message.role !== "assistant") continue;
		for (let part = message.content.length - 1; part >= 0; part--) {
			const call = message.content[part];
			if (call === undefined || call.type !== "toolCall" || call.name !== TODO_TOOL) continue;
			const items = normalizeTodos(call.arguments.todos);
			if (items !== undefined) return items;
		}
	}
	return [];
}

function detailsOf(items: readonly TodoItem[]): TodoDetails {
	return {
		items: items.map((item) => ({ ...item })),
		left: items.filter((item) => item.status !== "completed").length,
	};
}

/** A tool that only reads, so a read-only policy lets every call through. */
type ReadOnlyTool<TParameters extends object, TDetails> = AgentTool<TParameters, TDetails> & { effect: "read" };

/**
 * The task list of one run. The tool replaces the list in `state`, so a resumed run keeps the list
 * its transcript holds, and `onChange` lets the run report every change.
 */
export function createTodoTool(
	state: TodoItem[],
	onChange?: (items: readonly TodoItem[]) => void,
): ReadOnlyTool<typeof parameters, TodoDetails> {
	return {
		name: TODO_TOOL,
		label: "Todo",
		description:
			"Replace the todo list of this run. Send the whole list every time, with at most one task in progress. Use it when the work takes three steps or more, and send it again as each step starts and ends.",
		parameters,
		// The list is the run's own bookkeeping: it changes no file, so a read-only run may keep one.
		effect: "read",
		async execute(_toolCallId, params) {
			const active = params.todos.filter((item) => item.status === "in_progress");
			if (active.length > 1) {
				return errorResult(
					`Only one task may be in progress; ${active.length} are: ${active.map((item) => item.content).join(", ")}.`,
					detailsOf(state),
				);
			}
			state.splice(
				0,
				state.length,
				...params.todos.map((item) => ({ content: item.content.trim(), status: item.status })),
			);
			onChange?.(state);
			return textResult(`${renderTodos(state)}\n\n${todoSummary(state)}.`, detailsOf(state));
		},
	};
}
