/**
 * Skills are directories holding a `SKILL.md`: a short frontmatter header the model sees in the
 * system prompt, and a body it loads on demand with the `skill` tool.
 */

import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { findProjectRoot } from "@anvil-agent/memory";

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

export interface Skill {
	name: string;
	description: string;
	/** Absolute path of `SKILL.md`. */
	file: string;
	/** Directory holding `SKILL.md` and any files it bundles. */
	dir: string;
	/** Markdown after the frontmatter, capped at `maxBodyBytes`. */
	body: string;
}

export interface DiscoverSkillsOptions {
	cwd: string;
	/** Defaults to the OS home directory. */
	home?: string;
	/**
	 * Directories scanned for `<name>/SKILL.md`, most specific first; an earlier root wins a name
	 * clash. Default: the project's `.anvil/skills`, then `~/.anvil/skills`.
	 */
	roots?: readonly string[];
	/** Byte cap for one skill body. Default: 65536. */
	maxBodyBytes?: number;
}

export interface Frontmatter {
	values: Record<string, string>;
	body: string;
}

/**
 * Reads the leading `---` block as flat `key: value` lines. That is all a skill header needs;
 * anything richer belongs in the body.
 */
export function parseFrontmatter(text: string): Frontmatter {
	const source = text.replace(/^\uFEFF/, "");
	const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
	if (match === null) return { values: {}, body: source.trim() };
	const values: Record<string, string> = {};
	for (const line of match[1].split(/\r?\n/)) {
		const separator = line.indexOf(":");
		if (separator <= 0) continue;
		const key = line.slice(0, separator).trim();
		const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
		if (key !== "") values[key] = value;
	}
	return { values, body: source.slice(match[0].length).trim() };
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf-8");
	} catch {
		return undefined;
	}
}

async function skillDirectories(root: string): Promise<string[]> {
	try {
		const entries = await readdir(root, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

export async function discoverSkills(options: DiscoverSkillsOptions): Promise<Skill[]> {
	const cwd = resolve(options.cwd);
	const home = options.home ?? homedir();
	const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
	const roots = options.roots ?? [
		join(await findProjectRoot(cwd), ".anvil", "skills"),
		join(home, ".anvil", "skills"),
	];

	const byName = new Map<string, Skill>();
	for (const root of roots) {
		for (const directory of await skillDirectories(root)) {
			const file = join(root, directory, "SKILL.md");
			const text = await readText(file);
			if (text === undefined) continue;
			const { values, body } = parseFrontmatter(text);
			const name = (values.name ?? directory).trim() || directory;
			if (byName.has(name)) continue;
			const capped = Buffer.byteLength(body) > maxBodyBytes;
			byName.set(name, {
				name,
				description: values.description ?? "",
				file,
				dir: join(root, directory),
				body: capped ? `${body.slice(0, maxBodyBytes)}\n[truncated]` : body,
			});
		}
	}
	return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/** The one-line-per-skill listing that goes into the system prompt. Empty when there are none. */
export function renderSkillCatalog(skills: readonly Skill[]): string {
	if (skills.length === 0) return "";
	const lines = skills.map(
		(skill) => `- ${skill.name}: ${skill.description === "" ? "(no description)" : skill.description}`,
	);
	return `Skills available in this workspace. Load one with the skill tool before doing the work it covers:\n${lines.join("\n")}`;
}
