import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@anvil-agent/llm";
import { recordOutsideRun } from "@anvil-agent/server";
import { eventFileFor, loadExport } from "@anvil-agent/session";

async function workspace(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-outside-record-"));
}

const FINISHED = { text: "no write", stopReason: "end_turn", sessionId: "outside-1", toolCalls: [], permissions: [] };

describe("the session an outside delegation leaves", () => {
	it("records the task, the answer, the tool calls it reported and the refusals", async () => {
		const dir = await workspace();
		const record = await recordOutsideRun({
			dir,
			cwd: dir,
			name: "fake",
			prompt: "write\noutside.txt",
			mode: "approval-required",
			run: async (callbacks) => {
				callbacks.onToolCall({ id: "call-1", title: "Edit outside.txt", kind: "edit", status: "pending" });
				callbacks.onPermission({ title: "Edit outside.txt", effect: "write", decision: "deny" });
				callbacks.onToolCallUpdate({ id: "call-1", title: "Edit outside.txt", kind: "edit", status: "failed" });
				callbacks.onToolCall({ id: "call-2", title: "Run the tests", kind: "execute", status: "in_progress" });
				callbacks.onToolCallUpdate({ id: "call-2", title: "Run the tests", kind: "execute", status: "in_progress" });
				return FINISHED;
			},
		});

		const exported = await loadExport(record.sessionFile);
		expect(exported.id).toBe(record.sessionId);
		expect(exported.model).toEqual({ provider: "acp", model: "fake" });
		expect(exported.title).toBe("outside: fake - write outside.txt");
		expect(exported.transcript.map((item) => item.message.role)).toEqual(["user", "assistant"]);
		expect(exported.transcript[0]?.message.content).toBe("write\noutside.txt");
		const answer = exported.transcript[1]?.message as AssistantMessage;
		expect(answer.content).toEqual([{ type: "text", text: "no write" }]);
		expect(answer.model).toBe("fake");
		expect(answer.stopReason).toBe("stop");

		const events = exported.events;
		expect(events.filter((event) => event.type === "tool.started").map((event) => event.toolCallId)).toEqual(["call-1", "call-2"]);
		// The second call never reported an end, so the log says that it started and nothing more.
		expect(events.filter((event) => event.type === "tool.finished")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", toolCallId: "call-1", isError: true }),
		]);
		expect(events.filter((event) => event.type === "policy.denied")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", effect: "write", mode: "approval-required" }),
		]);
		expect(events.at(-1)).toMatchObject({ type: "run.finished", stopReason: "end_turn" });
	});

	it("keeps the reason an agent failed", async () => {
		const dir = await workspace();
		const reason = "could not start fake: spawn fake ENOENT";
		const record = await recordOutsideRun({
			dir,
			cwd: dir,
			name: "fake",
			prompt: "write outside.txt",
			mode: "full-access",
			run: async () => ({ ...FINISHED, text: "", stopReason: "error", error: reason }),
		});

		const exported = await loadExport(record.sessionFile);
		const answer = exported.transcript[1]?.message as AssistantMessage;
		expect(answer.stopReason).toBe("error");
		expect(answer.errorMessage).toBe(reason);
		expect(exported.events.at(-1)).toMatchObject({ type: "run.finished", stopReason: "error", error: reason });
	});

	it("writes no event log when the run records none", async () => {
		const dir = await workspace();
		const record = await recordOutsideRun({
			dir,
			cwd: dir,
			name: "fake",
			prompt: "write outside.txt",
			mode: "full-access",
			events: false,
			run: async () => FINISHED,
		});

		expect(existsSync(record.sessionFile)).toBe(true);
		expect(existsSync(eventFileFor(record.sessionFile))).toBe(false);
	});
});
