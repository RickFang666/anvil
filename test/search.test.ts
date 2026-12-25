import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPolicy } from "@anvil-agent/policy";
import { createGlobTool, createGrepTool, createWorkspace, createWorkspaceTools } from "@anvil-agent/tools";

async function fixture(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "anvil-search-"));
	await mkdir(join(root, "src", "nested"), { recursive: true });
	await mkdir(join(root, "node_modules", "dep"), { recursive: true });
	await mkdir(join(root, ".git"), { recursive: true });
	await writeFile(join(root, "src", "index.ts"), "export const answer = 42;\nconst TODO = 'first';\n");
	await writeFile(join(root, "src", "nested", "deep.ts"), "// TODO: second\nexport const deep = true;\n");
	await writeFile(join(root, "README.md"), "# Title\nTODO in prose\n");
	await writeFile(join(root, "package.json"), "{}\n");
	await writeFile(join(root, "node_modules", "dep", "index.ts"), "// TODO: ignored\n");
	await writeFile(join(root, ".git", "config"), "TODO ignored\n");
	await writeFile(join(root, "src", "blob.bin"), Buffer.from([0x54, 0x4f, 0x44, 0x4f, 0x00, 0x41]));
	return root;
}

describe("glob", () => {
	it("finds files by pattern and skips dependency and git directories", async () => {
		const workspace = createWorkspace(await fixture());
		const glob = createGlobTool(workspace);

		const all = await glob.execute("call-1", { pattern: "**/*.ts" });
		expect(all.isError).toBeUndefined();
		expect(all.details).toMatchObject({
			matches: ["src/index.ts", "src/nested/deep.ts"],
			truncated: false,
		});

		const scoped = await glob.execute("call-2", { pattern: "src/**/*.ts" });
		expect(scoped.details.matches).toEqual(["src/index.ts", "src/nested/deep.ts"]);

		const byName = await glob.execute("call-3", { pattern: "*.json" });
		expect(byName.details.matches).toEqual(["package.json"]);

		const alternation = await glob.execute("call-4", { pattern: "**/*.{md,bin}" });
		expect(alternation.details.matches).toEqual(["README.md", "src/blob.bin"]);

		const none = await glob.execute("call-5", { pattern: "**/*.py" });
		expect(none.details.matches).toEqual([]);
		expect(none.content[0]).toMatchObject({ text: expect.stringContaining("No file matches") });
	});

	it("searches a subdirectory, truncates at the limit and refuses to leave the workspace", async () => {
		const root = await fixture();
		const glob = createGlobTool(createWorkspace(root));

		const nested = await glob.execute("call-1", { pattern: "**/*.ts", path: "src/nested" });
		expect(nested.details).toMatchObject({ path: "src/nested", matches: ["src/nested/deep.ts"] });

		const limited = await glob.execute("call-2", { pattern: "**/*", limit: 2 });
		expect(limited.details.matches).toHaveLength(2);
		expect(limited.details.truncated).toBe(true);

		const file = await glob.execute("call-3", { pattern: "*", path: "README.md" });
		expect(file.isError).toBe(true);

		const escaped = await glob.execute("call-4", { pattern: "*", path: "../" });
		expect(escaped.isError).toBe(true);
		expect(escaped.content[0]).toMatchObject({ text: expect.stringContaining("escapes the workspace root") });
	});
});

describe("grep", () => {
	it("reports path, line and text for every matching line", async () => {
		const grep = createGrepTool(createWorkspace(await fixture()));

		const found = await grep.execute("call-1", { pattern: "TODO" });
		expect(found.isError).toBeUndefined();
		expect(found.details.files).toBe(3);
		expect(found.details.matches).toEqual([
			{ path: "README.md", line: 2, text: "TODO in prose" },
			{ path: "src/index.ts", line: 2, text: "const TODO = 'first';" },
			{ path: "src/nested/deep.ts", line: 1, text: "// TODO: second" },
		]);
		expect(found.content[0]).toMatchObject({ text: expect.stringContaining("src/index.ts:2: const TODO") });

		const cased = await grep.execute("call-2", { pattern: "todo" });
		expect(cased.details.matches).toEqual([]);
		const insensitive = await grep.execute("call-3", { pattern: "todo", ignoreCase: true });
		expect(insensitive.details.matches).toHaveLength(3);
	});

	it("filters by glob, searches one file, truncates and rejects a bad pattern", async () => {
		const grep = createGrepTool(createWorkspace(await fixture()));

		const typed = await grep.execute("call-1", { pattern: "TODO", glob: "**/*.ts" });
		expect(typed.details.files).toBe(2);

		const one = await grep.execute("call-2", { pattern: "TODO", path: "README.md" });
		expect(one.details.matches).toEqual([{ path: "README.md", line: 2, text: "TODO in prose" }]);

		const limited = await grep.execute("call-3", { pattern: "TODO", limit: 1 });
		expect(limited.details.matches).toHaveLength(1);
		expect(limited.details.truncated).toBe(true);

		const bad = await grep.execute("call-4", { pattern: "(" });
		expect(bad.isError).toBe(true);
		expect(bad.content[0]).toMatchObject({ text: expect.stringContaining("Invalid regular expression") });

		const missing = await grep.execute("call-5", { pattern: "TODO", path: "nope" });
		expect(missing.isError).toBe(true);
	});

	it("joins the workspace tools as a read-only pair", async () => {
		const workspace = createWorkspace(await fixture());
		expect(createWorkspaceTools(workspace).map((tool) => tool.name)).toEqual([
			"read",
			"write",
			"edit",
			"bash",
			"glob",
			"grep",
		]);
		const policy = createPolicy({ mode: "read-only" });
		expect(policy.effectOf({ name: "glob" })).toBe("read");
		expect(policy.effectOf({ name: "grep" })).toBe("read");
	});
});
