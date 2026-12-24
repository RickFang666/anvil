/**
 * The sub-agents a project defines: one Markdown file per profile under `.anvil/subagents`, whose
 * body is what the sub-agent is told before its task. Front matter may say what the profile is for
 * (`description`), which model its turns run on (`model`) and which tools it may use (`tools`, a
 * comma-separated list). A run's `delegate` tool names a profile, and Anvil's own kernel runs the
 * task with it.
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export interface SubagentProfile {
	/** The name `delegate` asks for it by. */
	name: string;
	/** What the profile is for; empty when the file says nothing. */
	description: string;
	/** The model the sub-agent's turns run on; the delegating run's model when it names none. */
	model?: string;
	/** The only tools the sub-agent may use; every tool of the run when it names none. */
	tools?: string[];
	/** What the sub-agent is told before the task. */
	instructions: string;
	/** The file it was read from. */
	file: string;
}

/** A profile file that cannot be read. */
export class SubagentError extends Error {}

const FRONT_MATTER_KEYS = ["description", "model", "tools"] as const;

function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The tool names of a `tools` line, or what is wrong with it. */
function toolsOf(value: string, file: string): string[] {
	const names = value
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");
	if (names.length === 0) throw new SubagentError(`subagent ${file}: front matter key "tools" names no tool`);
	for (const name of names) {
		if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
			throw new SubagentError(
				`subagent ${file}: tool name "${name}" may only hold letters, digits, "-" and "_"`,
			);
		}
	}
	return names;
}

/** One profile file's text. `file` names the file in every error. */
export function parseSubagent(text: string, file: string): SubagentProfile {
	const name = basename(file).replace(/\.md$/i, "");
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
		throw new SubagentError(`subagent ${file}: a subagent name may only hold letters, digits, "-" and "_"`);
	}
	const lines = withoutBom(text).split(/\r?\n/);
	const fields = new Map<string, string>();
	let body = lines;
	if (lines[0]?.trim() === "---") {
		const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
		if (end === -1) throw new SubagentError(`subagent ${file}: the front matter is never closed with "---"`);
		for (const line of lines.slice(1, end)) {
			if (line.trim().length === 0) continue;
			const separator = line.indexOf(":");
			if (separator === -1) {
				throw new SubagentError(`subagent ${file}: front matter line "${line.trim()}" is not "key: value"`);
			}
			const key = line.slice(0, separator).trim();
			const value = line.slice(separator + 1).trim();
			if (!FRONT_MATTER_KEYS.includes(key as (typeof FRONT_MATTER_KEYS)[number])) {
				throw new SubagentError(
					`subagent ${file}: unknown front matter key "${key}"; known keys: ${FRONT_MATTER_KEYS.join(", ")}`,
				);
			}
			if (value.length === 0) throw new SubagentError(`subagent ${file}: front matter key "${key}" has no value`);
			if (fields.has(key)) throw new SubagentError(`subagent ${file}: front matter key "${key}" is set twice`);
			fields.set(key, value);
		}
		body = lines.slice(end + 1);
	}
	const instructions = body.join("\n").trim();
	if (instructions.length === 0) throw new SubagentError(`subagent ${file}: the instructions are empty`);
	const model = fields.get("model");
	const tools = fields.get("tools");
	return {
		name,
		description: fields.get("description") ?? "",
		...(model === undefined ? {} : { model }),
		...(tools === undefined ? {} : { tools: toolsOf(tools, file) }),
		instructions,
		file,
	};
}

/** Where a project keeps its subagent profiles. */
export function subagentsDir(cwd: string): string {
	return join(cwd, ".anvil", "subagents");
}

/** The profiles a project defines, by name. A project without the directory has none. */
export async function loadSubagents(cwd: string): Promise<SubagentProfile[]> {
	const dir = subagentsDir(cwd);
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new SubagentError(`cannot read ${dir}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const profiles: SubagentProfile[] = [];
	for (const entry of entries.filter((name) => name.toLowerCase().endsWith(".md")).sort()) {
		const file = join(dir, entry);
		let text: string;
		try {
			text = await readFile(file, "utf-8");
		} catch (error) {
			throw new SubagentError(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
		}
		profiles.push(parseSubagent(text, file));
	}
	return profiles;
}
