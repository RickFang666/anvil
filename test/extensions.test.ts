import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	defineExtension,
	loadExtensions,
	renderExtensionPrompts,
	resolveExtensionTools,
} from "@anvil-agent/extensions";
import { createWorkspace } from "@anvil-agent/tools";

interface Tree {
	home: string;
	project: string;
}

async function tree(): Promise<Tree> {
	const root = await mkdtemp(join(tmpdir(), "anvil-extensions-"));
	const home = join(root, "home");
	const project = join(root, "project");
	await mkdir(join(project, ".git"), { recursive: true });
	return { home, project };
}

async function writeModule(root: string, relative: string, source: string): Promise<string> {
	const file = join(root, relative);
	await mkdir(join(file, ".."), { recursive: true });
	await writeFile(file, source, "utf8");
	return file;
}

const COUNTER = `export default {
	name: "counter",
	description: "counts text",
	prompt: "Use the count tool for lengths.",
	tools: [
		{
			name: "count",
			label: "Count",
			description: "Count the characters of a string.",
			parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
			async execute(_id, params) {
				return { content: [{ type: "text", text: String(params.text.length) }], details: { length: params.text.length } };
			},
		},
	],
};`;

describe("extensions", () => {
	it("loads project and user extensions, project winning a name clash", async () => {
		const { home, project } = await tree();
		const projectFile = await writeModule(join(project, ".anvil", "extensions"), "counter.mjs", COUNTER);
		await writeModule(join(home, ".anvil", "extensions"), "counter.mjs", COUNTER.replace("counts text", "user copy"));
		await writeModule(
			join(home, ".anvil", "extensions"),
			join("notes", "index.mjs"),
			'export default { name: "notes", prompt: "Take notes." };',
		);

		const loaded = await loadExtensions({ cwd: project, home });

		expect(loaded.failures).toEqual([]);
		expect(loaded.extensions.map((entry) => entry.name)).toEqual(["counter", "notes"]);
		expect(loaded.extensions[0].file).toBe(projectFile);
		expect(loaded.extensions[0].extension.description).toBe("counts text");
		expect(renderExtensionPrompts(loaded.extensions)).toBe(
			"# Extension: counter\n\nUse the count tool for lengths.\n\n# Extension: notes\n\nTake notes.",
		);
	});

	it("reports a broken extension and keeps the rest", async () => {
		const { home, project } = await tree();
		const root = join(project, ".anvil", "extensions");
		await writeModule(root, "boom.mjs", 'throw new Error("kaboom");');
		await writeModule(root, "nameless.mjs", "export default { prompt: 'no name' };");
		await writeModule(root, "badtool.mjs", 'export default { name: "badtool", tools: [{ name: "x" }] };');
		const goodFile = await writeModule(root, "counter.mjs", COUNTER);

		const loaded = await loadExtensions({ cwd: project, home });

		expect(loaded.extensions.map((entry) => entry.name)).toEqual(["counter"]);
		expect(loaded.extensions[0].file).toBe(goodFile);
		expect(loaded.failures).toHaveLength(3);
		expect(loaded.failures.map((failure) => failure.error).join("\n")).toContain("kaboom");
		expect(loaded.failures.map((failure) => failure.error).join("\n")).toContain('needs a non-empty "name"');
		expect(loaded.failures.map((failure) => failure.error).join("\n")).toContain('tool "x" has no description');
	});

	it("builds tools from arrays and factories, isolating a factory that throws", async () => {
		const { home, project } = await tree();
		const root = join(project, ".anvil", "extensions");
		await writeModule(root, "counter.mjs", COUNTER);
		await writeModule(
			root,
			"scoped.mjs",
			`export default {
	name: "scoped",
	tools: (context) => [
		{
			name: "where",
			label: "Where",
			description: "Report the working directory.",
			parameters: { type: "object", properties: {} },
			async execute() {
				return { content: [{ type: "text", text: context.cwd }], details: { cwd: context.cwd } };
			},
		},
	],
};`,
		);
		await writeModule(
			root,
			"broken.mjs",
			'export default { name: "broken", tools: () => { throw new Error("no tools today"); } };',
		);

		const loaded = await loadExtensions({ cwd: project, home });
		const resolved = await resolveExtensionTools(loaded.extensions, {
			cwd: project,
			workspace: createWorkspace(project),
		});

		expect(resolved.tools.map((tool) => tool.name)).toEqual(["count", "where"]);
		expect(resolved.failures).toHaveLength(1);
		expect(resolved.failures[0].error).toContain("no tools today");

		const count = await resolved.tools[0].execute("call-1", { text: "abcd" });
		expect(count.content[0]).toEqual({ type: "text", text: "4" });
		const where = await resolved.tools[1].execute("call-2", {});
		expect(where.content[0]).toEqual({ type: "text", text: project });
	});

	it("keeps the object it is given", () => {
		const extension = { name: "noop" };
		expect(defineExtension(extension)).toBe(extension);
		expect(renderExtensionPrompts([])).toBe("");
	});
});
