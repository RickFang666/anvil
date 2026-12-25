import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCodemodeTool } from "@anvil-agent/codemode";
import { createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

async function setup(): Promise<{ root: string; tool: ReturnType<typeof createCodemodeTool> }> {
	const root = await mkdtemp(join(tmpdir(), "anvil-codemode-"));
	const workspace = createWorkspace(root);
	return { root, tool: createCodemodeTool({ tools: createWorkspaceTools(workspace) }) };
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("codemode", () => {
	it("runs a program that calls tools, logs and returns a value", async () => {
		const { root, tool } = await setup();
		await writeFile(join(root, "a.txt"), "hello", "utf8");
		const updates: string[] = [];

		const result = await tool.execute(
			"call-1",
			{
				code: [
					'const text = await anvil.read({ path: "a.txt" });',
					'await anvil.write({ path: "b.txt", content: text });',
					'console.log("copied", text.length);',
					"return { length: text.length };",
				].join("\n"),
			},
			undefined,
			(partial) => updates.push(textOf(partial)),
		);

		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("copied 8");
		expect(textOf(result)).toContain("result: { length: 8 }");
		expect(textOf(result)).toContain("calls: read ok");
		expect(textOf(result)).toContain("write ok");
		expect(result.details.returned).toBe(true);
		expect(result.details.calls.map((call) => call.name)).toEqual(["read", "write"]);
		expect(await readFile(join(root, "b.txt"), "utf8")).toBe("1: hello");
		expect(updates).toHaveLength(2);
	});

	it("turns a failed tool call into a catchable exception", async () => {
		const { tool } = await setup();

		const caught = await tool.execute("call-2", {
			code: 'try { await anvil.read({ path: "missing.txt" }); return "unreachable"; } catch (error) { return `caught: ${error.message}`; }',
		});

		expect(caught.isError).toBeUndefined();
		expect(textOf(caught)).toContain("caught: Could not read missing.txt");
		expect(caught.details.calls[0].isError).toBe(true);
	});

	it("reports an unknown tool and an uncaught error", async () => {
		const { tool } = await setup();

		const unknown = await tool.execute("call-3", { code: 'return await anvil.call("nope", {});' });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain('Unknown tool "nope"');
		expect(textOf(unknown)).toContain("Available: read, write, edit, bash");

		const thrown = await tool.execute("call-4", { code: 'throw new Error("boom");' });
		expect(thrown.isError).toBe(true);
		expect(textOf(thrown)).toContain("error:");
		expect(textOf(thrown)).toContain("boom");
		expect(thrown.details.returned).toBe(false);
	});

	it("terminates a program that never finishes", async () => {
		const { tool } = await setup();

		const result = await tool.execute("call-5", { code: "while (true) {}", timeout: 250 });

		expect(result.isError).toBe(true);
		expect(result.details.timedOut).toBe(true);
		expect(textOf(result)).toContain("timed out after 250ms");
	});
});
