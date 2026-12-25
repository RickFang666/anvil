import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentTool } from "@anvil-agent/agent-core";
import type { AssistantMessage, Message, Usage } from "@anvil-agent/llm";
import { createMcpServer } from "@anvil-agent/mcp";
import { applyPolicy, createPolicy } from "@anvil-agent/policy";
import { createSessionTools, Session } from "@anvil-agent/session";

function usage(): Usage {
	return {
		input: 10,
		output: 20,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 30,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function user(text: string, timestamp: number): Message {
	return { role: "user", content: text, timestamp };
}

function assistant(text: string, timestamp: number): Message {
	const content: AssistantMessage["content"] = [{ type: "text", text }];
	return {
		role: "assistant",
		content,
		api: "anthropic-messages",
		provider: "p",
		model: "m",
		usage: usage(),
		stopReason: "stop",
		timestamp,
	};
}

async function workspace(): Promise<{ dir: string; older: Session; newer: Session }> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-session-tools-"));
	const older = await Session.create({
		dir,
		cwd: dir,
		model: { provider: "p", model: "m" },
		title: "Older work",
		events: true,
	});
	await older.appendMessage(user("the parser needs a tokenizer", 1));
	await older.appendMessage(assistant("writing tokenizer.ts", 2));
	older.emit({ type: "run.started", prompt: "the parser needs a tokenizer" });
	await older.flush();

	const newer = await Session.create({
		dir,
		cwd: dir,
		model: { provider: "p", model: "m" },
		title: "Newer work",
	});
	await newer.appendMessage(user("now add a test", 3));
	await newer.appendMessage(assistant("added tokenizer.test.ts", 4));
	return { dir, older, newer };
}

function toolNamed(tools: readonly AgentTool<any>[], name: string): AgentTool<any> {
	const tool = tools.find((candidate) => candidate.name === name);
	if (tool === undefined) throw new Error(`no tool named ${name}`);
	return tool;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((block) => block.text ?? "").join("");
}

describe("session tools", () => {
	it("offers three read-only tools", async () => {
		const { dir } = await workspace();

		expect(createSessionTools(dir).map((tool) => tool.name)).toEqual([
			"session_list",
			"session_read",
			"session_search",
		]);
	});

	it("lists the sessions newest first", async () => {
		const { dir, older, newer } = await workspace();
		const result = await toolNamed(createSessionTools(dir), "session_list").execute("call-1", {});

		expect(result.details.sessions.map((session: { id: string }) => session.id)).toEqual([newer.id, older.id]);
		expect(textOf(result)).toContain("2 session(s)");
		expect(textOf(result)).toContain("Newer work");
	});

	it("reads one session as a Markdown transcript", async () => {
		const { dir, older } = await workspace();
		const result = await toolNamed(createSessionTools(dir), "session_read").execute("call-1", {
			session: older.id,
		});

		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("# Older work");
		expect(textOf(result)).toContain("the parser needs a tokenizer");
		expect(textOf(result)).toContain("writing tokenizer.ts");
		expect(result.details).toMatchObject({ id: older.id, format: "markdown" });
	});

	it("reads the entries and, on request, the event log as JSON", async () => {
		const { dir, older } = await workspace();
		const read = toolNamed(createSessionTools(dir), "session_read");

		const withoutEvents = JSON.parse(textOf(await read.execute("call-1", { session: older.id, format: "json" })));
		expect(withoutEvents.id).toBe(older.id);
		expect(withoutEvents.entries).toHaveLength(3);
		expect(withoutEvents.events).toEqual([]);

		const withEvents = JSON.parse(
			textOf(await read.execute("call-2", { session: older.id, format: "json", events: true })),
		);
		expect(withEvents.events.map((event: { type: string }) => event.type)).toContain("run.started");
	});

	it("reads the branch that ends at another entry", async () => {
		const { dir, older } = await workspace();
		const first = older.entries[1];
		const result = await toolNamed(createSessionTools(dir), "session_read").execute("call-1", {
			session: older.id,
			entry: first?.id,
		});

		expect(textOf(result)).toContain("the parser needs a tokenizer");
		expect(textOf(result)).not.toContain("writing tokenizer.ts");
		expect(result.details.entries).toBe(2);
	});

	it("reports a session it cannot find, and a format it does not know", async () => {
		const { dir, older } = await workspace();
		const read = toolNamed(createSessionTools(dir), "session_read");

		const missing = await read.execute("call-1", { session: "nope" });
		expect(missing.isError).toBe(true);
		expect(textOf(missing)).toContain("no session");

		const format = await read.execute("call-2", { session: older.id, format: "yaml" });
		expect(format.isError).toBe(true);
		expect(textOf(format)).toContain("Unknown format yaml");
	});

	it("searches every session and honours the limit", async () => {
		const { dir, older, newer } = await workspace();
		const search = toolNamed(createSessionTools(dir), "session_search");

		const all = await search.execute("call-1", { query: "tokenizer" });
		expect(all.details.matches.map((match: { sessionId: string }) => match.sessionId)).toEqual([
			newer.id,
			older.id,
			older.id,
		]);
		expect(textOf(all)).toContain("3 match(es)");

		const limited = await search.execute("call-2", { query: "tokenizer", limit: 1 });
		expect(limited.details.matches).toHaveLength(1);

		const none = await search.execute("call-3", { query: "nothing like this" });
		expect(none.details.matches).toEqual([]);
		expect(textOf(none)).toContain("No session");
	});

	it("still reads under a read-only policy", async () => {
		const { dir, newer } = await workspace();
		const policy = createPolicy({ mode: "read-only" });
		const tools = createSessionTools(dir).map((tool) => applyPolicy(tool, policy));

		const result = await toolNamed(tools, "session_read").execute("call-1", { session: newer.id });
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("now add a test");
	});

	it("serves the tools over MCP", async () => {
		const { dir, newer } = await workspace();
		const server = createMcpServer({ name: "anvil", version: "0.1.0", tools: createSessionTools(dir) });

		const listed = await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		expect(JSON.stringify(listed)).toContain("session_search");

		const called = await server.handle({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "session_read", arguments: { session: newer.id } },
		});
		expect(JSON.stringify(called)).toContain("added tokenizer.test.ts");
	});
});
