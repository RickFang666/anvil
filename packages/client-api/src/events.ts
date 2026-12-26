/**
 * The frames of a run, as a client shows them: what the model wrote, the tools it ran, what it did
 * to the session, the approvals and the questions that hold it up, and how it ended. A frame the
 * client does not know is kept, so a newer server is not a broken one.
 */

import type { Approval, Ask, RunStatus } from "./types.ts";

export type RunEvent =
	| { kind: "text"; delta: string }
	| { kind: "tool-start"; toolCallId: string; toolName: string; args: unknown }
	| { kind: "tool-end"; toolCallId: string; toolName: string; result: unknown; isError: boolean; durationMs?: number }
	| { kind: "domain"; type: string; event: unknown }
	| { kind: "approval"; approval: Approval }
	| { kind: "ask"; ask: Ask }
	| { kind: "result"; result: unknown }
	| { kind: "error"; message: string }
	| { kind: "end"; status: RunStatus; sessionId?: string; error?: string }
	| { kind: "other"; event: string; data: unknown };

/** A frame that is not what it should be. */
export class FrameError extends Error {}

function object(value: unknown, event: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new FrameError(`a ${event} frame is not an object`);
	}
	return value as Record<string, unknown>;
}

function text(frame: Record<string, unknown>, key: string, event: string): string {
	const value = frame[key];
	if (typeof value !== "string") throw new FrameError(`a ${event} frame has no ${key}`);
	return value;
}

function optionalText(frame: Record<string, unknown>, key: string): { [key: string]: string } {
	return typeof frame[key] === "string" ? { [key]: frame[key] as string } : {};
}

/** Reads one frame of a run's stream. */
export function parseRunEvent(event: string, data: string): RunEvent {
	let parsed: unknown;
	try {
		parsed = JSON.parse(data);
	} catch {
		throw new FrameError(`a ${event} frame is not JSON`);
	}
	const frame = object(parsed, event);
	switch (event) {
		case "text":
			return { kind: "text", delta: text(frame, "delta", event) };
		case "tool": {
			const toolCallId = text(frame, "toolCallId", event);
			const toolName = text(frame, "toolName", event);
			if (frame.phase !== "end") return { kind: "tool-start", toolCallId, toolName, args: frame.args };
			return {
				kind: "tool-end",
				toolCallId,
				toolName,
				result: frame.result,
				isError: frame.isError === true,
				...(typeof frame.durationMs === "number" ? { durationMs: frame.durationMs } : {}),
			};
		}
		case "domain":
			return { kind: "domain", type: typeof frame.type === "string" ? frame.type : "event", event: frame };
		case "approval":
			return {
				kind: "approval",
				approval: {
					id: text(frame, "id", event),
					tool: text(frame, "tool", event),
					...optionalText(frame, "effect"),
					...optionalText(frame, "mode"),
					params: frame.params,
				},
			};
		case "ask":
			return {
				kind: "ask",
				ask: {
					id: text(frame, "id", event),
					question: text(frame, "question", event),
					...(Array.isArray(frame.choices) ? { choices: frame.choices as string[] } : {}),
				},
			};
		case "result":
			return { kind: "result", result: frame };
		case "error":
			return { kind: "error", message: text(frame, "message", event) };
		case "end": {
			const status = frame.status;
			if (status !== "running" && status !== "done" && status !== "error" && status !== "cancelled") {
				throw new FrameError("an end frame has no status");
			}
			return { kind: "end", status, ...optionalText(frame, "sessionId"), ...optionalText(frame, "error") };
		}
		default:
			return { kind: "other", event, data: frame };
	}
}
