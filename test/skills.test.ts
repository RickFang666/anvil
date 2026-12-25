import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSkillTool, discoverSkills, parseFrontmatter, renderSkillCatalog } from "@anvil-agent/skills";

interface Tree {
	home: string;
	project: string;
}

async function tree(): Promise<Tree> {
	const root = await mkdtemp(join(tmpdir(), "anvil-skills-"));
	const home = join(root, "home");
	const project = join(root, "project");
	await mkdir(join(project, ".git"), { recursive: true });
	return { home, project };
}

async function writeSkill(root: string, directory: string, text: string): Promise<string> {
	const dir = join(root, directory);
	await mkdir(dir, { recursive: true });
	const file = join(dir, "SKILL.md");
	await writeFile(file, text, "utf8");
	return file;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("skills", () => {
	it("parses a flat frontmatter block and falls back to the whole file", () => {
		expect(parseFrontmatter('---\nname: pdf\ndescription: "Fill PDFs"\n---\nsteps')).toEqual({
			values: { name: "pdf", description: "Fill PDFs" },
			body: "steps",
		});
		expect(parseFrontmatter("no header here")).toEqual({ values: {}, body: "no header here" });
		expect(parseFrontmatter("---\nbroken\n---\nbody").values).toEqual({});
	});

	it("discovers project and user skills, project winning a name clash", async () => {
		const { home, project } = await tree();
		const projectFile = await writeSkill(
			join(project, ".anvil", "skills"),
			"pdf",
			"---\nname: pdf\ndescription: project pdf\n---\nproject steps",
		);
		await writeSkill(join(home, ".anvil", "skills"), "pdf", "---\nname: pdf\ndescription: user pdf\n---\nuser steps");
		await writeSkill(join(home, ".anvil", "skills"), "notes", "just a body");

		const skills = await discoverSkills({ cwd: project, home });

		expect(skills.map((skill) => skill.name)).toEqual(["notes", "pdf"]);
		expect(skills[1]).toEqual({
			name: "pdf",
			description: "project pdf",
			file: projectFile,
			dir: join(project, ".anvil", "skills", "pdf"),
			body: "project steps",
		});
		expect(skills[0].description).toBe("");
		expect(skills[0].body).toBe("just a body");

		const catalog = renderSkillCatalog(skills);
		expect(catalog).toContain("- pdf: project pdf");
		expect(catalog).toContain("- notes: (no description)");
		expect(renderSkillCatalog([])).toBe("");
	});

	it("caps an oversized skill body", async () => {
		const { home, project } = await tree();
		await writeSkill(join(project, ".anvil", "skills"), "big", `body ${"x".repeat(200)}`);

		const skills = await discoverSkills({ cwd: project, home, maxBodyBytes: 40 });

		expect(skills[0].body.endsWith("[truncated]")).toBe(true);
		expect(skills[0].body.length).toBeLessThan(80);
	});

	it("loads a skill body on demand and reports unknown names", async () => {
		const { home, project } = await tree();
		await writeSkill(
			join(project, ".anvil", "skills"),
			"pdf",
			"---\nname: pdf\ndescription: project pdf\n---\nproject steps",
		);
		const skills = await discoverSkills({ cwd: project, home });
		const tool = createSkillTool(skills);

		const loaded = await tool.execute("call-1", { name: "PDF" });
		expect(loaded.isError).toBeUndefined();
		expect(loaded.details.name).toBe("pdf");
		expect(textOf(loaded)).toContain("project steps");
		expect(textOf(loaded)).toContain(join(project, ".anvil", "skills", "pdf"));

		const unknown = await tool.execute("call-2", { name: "nope" });
		expect(unknown.isError).toBe(true);
		expect(textOf(unknown)).toContain("Available: pdf");
	});
});
