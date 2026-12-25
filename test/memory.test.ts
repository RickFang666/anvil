import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRememberTool, findProjectRoot, loadMemory } from "@anvil-agent/memory";
import { createWorkspace } from "@anvil-agent/tools";

interface Tree {
	home: string;
	project: string;
	nested: string;
}

async function tree(): Promise<Tree> {
	const root = await mkdtemp(join(tmpdir(), "anvil-memory-"));
	const home = join(root, "home");
	const project = join(root, "project");
	const nested = join(project, "sub");
	await mkdir(join(home, ".anvil"), { recursive: true });
	await mkdir(join(project, ".git"), { recursive: true });
	await mkdir(nested, { recursive: true });
	return { home, project, nested };
}

async function write(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
}

describe("memory", () => {
	it("reads the user document, one document per directory and the notes file", async () => {
		const { home, project, nested } = await tree();
		await write(join(home, ".anvil", "AGENTS.md"), "user rules");
		await write(join(project, "AGENTS.md"), "root rules");
		await write(join(nested, "AGENTS.md"), "sub rules");
		await write(join(project, ".anvil", "memory.md"), "- a note");

		const memory = await loadMemory({ cwd: nested, home });

		expect(await findProjectRoot(nested)).toBe(project);
		expect(memory.sections.map((section) => section.label)).toEqual([
			join(home, ".anvil", "AGENTS.md"),
			"AGENTS.md",
			"sub/AGENTS.md",
			".anvil/memory.md",
		]);
		expect(memory.text).toBe(
			[
				`## ${join(home, ".anvil", "AGENTS.md")}\n\nuser rules`,
				"## AGENTS.md\n\nroot rules",
				"## sub/AGENTS.md\n\nsub rules",
				"## .anvil/memory.md\n\n- a note",
			].join("\n\n"),
		);
		expect(memory.truncated).toBe(false);
		expect(memory.dropped).toEqual([]);
	});

	it("prefers AGENTS.override.md over AGENTS.md in the same directory", async () => {
		const { home, project } = await tree();
		await write(join(project, "AGENTS.md"), "base rules");
		await write(join(project, "AGENTS.override.md"), "override rules");

		const memory = await loadMemory({ cwd: project, home });

		expect(memory.sections.map((section) => section.label)).toEqual(["AGENTS.override.md"]);
		expect(memory.text).toContain("override rules");
		expect(memory.text).not.toContain("base rules");
	});

	it("drops the least specific document when the budget runs out", async () => {
		const { home, project, nested } = await tree();
		await write(join(project, "AGENTS.md"), "r".repeat(4000));
		await write(join(nested, "AGENTS.md"), "sub rules");
		await write(join(project, ".anvil", "memory.md"), "- a note");

		const memory = await loadMemory({ cwd: nested, home, maxBytes: 200 });

		expect(memory.truncated).toBe(true);
		expect(memory.dropped).toEqual(["AGENTS.md"]);
		expect(memory.sections.map((section) => section.label)).toEqual(["sub/AGENTS.md", ".anvil/memory.md"]);
		expect(memory.text).not.toContain("rrrr");
		expect(Buffer.byteLength(memory.text)).toBeLessThanOrEqual(200);
	});

	it("truncates a document that only partially fits", async () => {
		const { home, project, nested } = await tree();
		await write(join(project, "AGENTS.md"), "r".repeat(4000));
		await write(join(nested, "AGENTS.md"), "sub rules");

		const memory = await loadMemory({ cwd: nested, home, maxBytes: 600 });

		expect(memory.truncated).toBe(true);
		expect(memory.dropped).toEqual([]);
		expect(memory.sections.map((section) => section.label)).toEqual(["AGENTS.md", "sub/AGENTS.md"]);
		expect(memory.text).toContain("[truncated]");
		expect(Buffer.byteLength(memory.text)).toBeLessThanOrEqual(600);
	});

	it("stops at the working directory when no root marker is found", async () => {
		const { home } = await tree();
		const loose = await mkdtemp(join(tmpdir(), "anvil-loose-"));
		await write(join(loose, "AGENTS.md"), "loose rules");

		const memory = await loadMemory({ cwd: loose, home, rootMarkers: [".anvil-root"] });

		expect(await findProjectRoot(loose, [".anvil-root"])).toBe(loose);
		expect(memory.sections.map((section) => section.label)).toEqual(["AGENTS.md"]);
	});

	it("appends durable notes with the remember tool and picks them up next run", async () => {
		const { home, project } = await tree();
		const tool = createRememberTool(createWorkspace(project));
		const entry = "- the build needs pnpm 12\n";

		const result = await tool.execute("call-1", { note: "the build needs pnpm 12" });
		expect(result.isError).toBeUndefined();
		expect(result.details).toEqual({ file: ".anvil/memory.md", bytes: Buffer.byteLength(entry) });

		const empty = await tool.execute("call-2", { note: "   " });
		expect(empty.isError).toBe(true);

		const notes = join(project, ".anvil", "memory.md");
		expect(await readFile(notes, "utf8")).toBe(entry);

		const memory = await loadMemory({ cwd: project, home });
		expect(memory.sections.map((section) => section.label)).toEqual([".anvil/memory.md"]);
		expect(memory.text).toContain("the build needs pnpm 12");
	});
});
