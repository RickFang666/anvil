/**
 * Carrying a conversation from one agent to another: a session's transcript is flattened to role and
 * text, tool calls become short markers, and the result is a bounded context block placed before the
 * person's new request. It is plain text, so any agent that reads a prompt can pick the task up —
 * the Anvil kernel, another outside agent, or the same one after a model change.
 */

export interface HandoffMessage {
	role: string;
	text: string;
}

export interface HandoffPromptOptions {
	/** Upper bound on the characters of previous conversation carried over. Default: 8000. */
	maxChars?: number;
	/** How many of the most recent messages are carried over at most. Default: 12. */
	maxMessages?: number;
}

export const HANDOFF_MAX_CHARS = 8000;
export const HANDOFF_MAX_MESSAGES = 12;

const HEADER =
	"You are continuing a previous conversation in this workspace. Below is the recent history from the previous agent/model; use it as context and continue the task.";

/** Shortens text to at most `limit` characters, marking the cut with an ellipsis. */
function clip(text: string, limit: number): string {
	if (text.length <= limit) return text;
	if (limit <= 0) return "";
	if (limit === 1) return "…";
	return `${text.slice(0, limit - 1).trimEnd()}…`;
}

/**
 * Builds the prompt that hands a previous conversation to another agent. The most recent messages
 * are kept first; when the history is longer than `maxChars` the oldest are dropped and the longest
 * are cut, so the rendered history block — role prefixes, newlines and all — never exceeds
 * `maxChars`. The new prompt is always appended whole. With no history the prompt is returned as is.
 */
export function buildHandoffPrompt(
	previous: readonly HandoffMessage[],
	prompt: string,
	options: HandoffPromptOptions = {},
): string {
	const maxChars = Math.max(0, Math.floor(options.maxChars ?? HANDOFF_MAX_CHARS));
	const maxMessages = Math.max(0, Math.floor(options.maxMessages ?? HANDOFF_MAX_MESSAGES));
	if (maxChars === 0 || maxMessages === 0) return prompt;
	const usable = previous
		.filter((message) => typeof message.text === "string" && message.text.trim() !== "")
		.map((message) => ({
			role: typeof message.role === "string" && message.role.trim() !== "" ? message.role.trim() : "user",
			text: message.text.trim(),
		}));
	const kept = usable.slice(-maxMessages);
	const lines: string[] = [];
	let used = 0;
	// Walk from the newest message back so the latest exchange survives when the budget runs out.
	for (let index = kept.length - 1; index >= 0; index--) {
		const { role, text } = kept[index] as HandoffMessage;
		const prefix = `${role}: `;
		const separator = lines.length === 0 ? 0 : 1;
		const room = maxChars - used - separator - prefix.length;
		if (room <= 0) break;
		const body = clip(text, room);
		if (body === "") continue;
		lines.unshift(`${prefix}${body}`);
		used += separator + prefix.length + body.length;
	}
	if (lines.length === 0) return prompt;
	return `${HEADER}\n\n--- Previous conversation ---\n${lines.join("\n")}\n--- End of previous conversation ---\n\nNew request:\n${prompt}`;
}

interface TranscriptMessage {
	role?: unknown;
	content?: unknown;
}

/** The message inside a session transcript entry (`{ entryId, message }`) or a plain message. */
function messageOf(entry: unknown): TranscriptMessage | undefined {
	if (typeof entry !== "object" || entry === null) return undefined;
	const record = entry as Record<string, unknown>;
	if (typeof record.role === "string") return record as TranscriptMessage;
	if (typeof record.message === "object" && record.message !== null) {
		return record.message as TranscriptMessage;
	}
	return undefined;
}

/** The text of a user message: a string, or text parts with images marked in place. */
function userText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const raw of content) {
		if (typeof raw !== "object" || raw === null) continue;
		const part = raw as { type?: unknown; text?: unknown };
		if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
		else if (part.type === "image") parts.push("[image]");
	}
	return parts.join("");
}

/** The text of an assistant message: its words, plus `[tool: <name>]` for each call it made. */
function assistantText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const raw of content) {
		if (typeof raw !== "object" || raw === null) continue;
		const part = raw as { type?: unknown; text?: unknown; name?: unknown };
		if (part.type === "text" && typeof part.text === "string") {
			if (part.text.trim() !== "") parts.push(part.text);
		} else if (part.type === "toolCall" && typeof part.name === "string" && part.name !== "") {
			parts.push(`[tool: ${part.name}]`);
		}
		// Thinking stays with the model that produced it.
	}
	return parts.join("\n");
}

/**
 * Flattens session messages — `Message` objects, or the `{ entryId, message }` entries a session
 * transcript holds — into the role/text pairs a handoff carries. User and assistant text is kept, a
 * tool call becomes `[tool: <name>]` in its assistant turn, and thinking, tool results and system
 * messages are left out. Blank messages are dropped.
 */
export function transcriptToHandoff(messages: readonly unknown[]): HandoffMessage[] {
	const handoff: HandoffMessage[] = [];
	for (const entry of messages) {
		const message = messageOf(entry);
		if (message === undefined) continue;
		if (message.role === "user") {
			const text = userText(message.content).trim();
			if (text !== "") handoff.push({ role: "user", text });
		} else if (message.role === "assistant") {
			const text = assistantText(message.content).trim();
			if (text !== "") handoff.push({ role: "assistant", text });
		}
	}
	return handoff;
}
