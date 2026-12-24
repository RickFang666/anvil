/**
 * The commands a person types in a chat: one Markdown file per command in `.anvil/commands`, whose
 * body is the prompt the turn runs. A file may open with front matter that says what the command is
 * for, what its arguments look like and which model the turn should use. `$ARGUMENTS` and `$1` to
 * `$9` in the body are replaced with what the person typed after the name.
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { ConfigError } from "./config.ts";

export interface PromptCommand {
	/** The name typed after the slash. */
	name: string;
	/** What the command does; empty when the file says nothing. */
	description: string;
	/** What its arguments look like, for `/help`. */
	argumentHint?: string;
	/** The model the turn of this command runs with; the chat's own model when it names none. */
	model?: string;
	/** The prompt, before the arguments are put in. */
	body: string;
	/** The file it was read from. */
	file: string;
}

const FRONT_MATTER_KEYS = ["description", "argument-hint", "model"] as const;

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** One command file's text. `file` names the file in every error. */
export function parseCommand(text: string, file: string): PromptCommand {
	const name = basename(file).replace(/\.md$/i, "");
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
		throw new ConfigError(`command ${file}: a command name may only hold letters, digits, "-" and "_"`);
	}
	const lines = withoutBom(text).split(/\r?\n/);
	const fields = new Map<string, string>();
	let body = lines;
	if (lines[0]?.trim() === "---") {
		const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
		if (end === -1) throw new ConfigError(`command ${file}: the front matter is never closed with "---"`);
		for (const line of lines.slice(1, end)) {
			if (line.trim().length === 0) continue;
			const separator = line.indexOf(":");
			if (separator === -1) {
				throw new ConfigError(`command ${file}: front matter line "${line.trim()}" is not "key: value"`);
			}
			const key = line.slice(0, separator).trim();
			const value = line.slice(separator + 1).trim();
			if (!FRONT_MATTER_KEYS.includes(key as (typeof FRONT_MATTER_KEYS)[number])) {
				throw new ConfigError(`command ${file}: unknown front matter key "${key}"; known keys: ${FRONT_MATTER_KEYS.join(", ")}`);
			}
			if (value.length === 0) throw new ConfigError(`command ${file}: front matter key "${key}" has no value`);
			if (fields.has(key)) throw new ConfigError(`command ${file}: front matter key "${key}" is set twice`);
			fields.set(key, value);
		}
		body = lines.slice(end + 1);
	}
	const prompt = body.join("\n").trim();
	if (prompt.length === 0) throw new ConfigError(`command ${file}: the prompt is empty`);
	const argumentHint = fields.get("argument-hint");
	const model = fields.get("model");
	return {
		name,
		description: fields.get("description") ?? "",
		...(argumentHint === undefined ? {} : { argumentHint }),
		...(model === undefined ? {} : { model }),
		body: prompt,
		file,
	};
}

/** The prompt a command runs, with the arguments that followed its name put in. */
export function renderCommand(command: PromptCommand, args: readonly string[]): string {
	const all = args.join(" ");
	let named = false;
	// One pass, so what an argument holds is never read as a placeholder again.
	const prompt = command.body.replace(/\$ARGUMENTS\b|\$([1-9])\b/g, (_match, digit?: string) => {
		named = true;
		return digit === undefined ? all : (args[Number(digit) - 1] ?? "");
	});
	return named || args.length === 0 ? prompt : `${prompt}\n\nArguments: ${all}`;
}

/** Where a workspace keeps its commands. */
export function commandsDir(cwd: string): string {
	return join(cwd, ".anvil", "commands");
}

/** The commands a workspace defines, by name. A workspace without the directory has none. */
export async function loadCommands(cwd: string): Promise<PromptCommand[]> {
	const dir = commandsDir(cwd);
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new ConfigError(`cannot read ${dir}: ${message(error)}`);
	}
	const commands: PromptCommand[] = [];
	for (const entry of entries.filter((name) => name.toLowerCase().endsWith(".md")).sort()) {
		const file = join(dir, entry);
		let text: string;
		try {
			text = await readFile(file, "utf-8");
		} catch (error) {
			throw new ConfigError(`cannot read ${file}: ${message(error)}`);
		}
		commands.push(parseCommand(text, file));
	}
	return commands;
}
