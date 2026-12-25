/**
 * Extensions are modules a project or a user drops into `.anvil/extensions`. Each one may add tools,
 * a section of the system prompt, and a hook that observes agent events. An extension that fails
 * to load is reported and skipped: it never takes the run down with it.
 */

import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AgentEvent, AgentTool } from "@anvil-agent/agent-core";
import { findProjectRoot } from "@anvil-agent/memory";
import { errorMessage, type Workspace } from "@anvil-agent/tools";

const MODULE_EXTENSIONS = [".ts", ".mts", ".js", ".mjs"];

export interface ExtensionContext {
	/** Working directory of the run. */
	cwd: string;
	/** The tree the run's tools are confined to. */
	workspace: Workspace;
}

export type ExtensionTools =
	| readonly AgentTool<any>[]
	| ((context: ExtensionContext) => readonly AgentTool<any>[] | Promise<readonly AgentTool<any>[]>);

export interface Extension {
	name: string;
	description?: string;
	/** Tools added to the run, or a factory that builds them for this run. */
	tools?: ExtensionTools;
	/** Markdown appended to the system prompt under a heading that names the extension. */
	prompt?: string;
	/** Called for every agent event, in load order. */
	onEvent?: (event: AgentEvent, context: ExtensionContext) => void | Promise<void>;
}

/** Identity helper that pins an extension module to the shape the loader accepts. */
export function defineExtension(extension: Extension): Extension {
	return extension;
}

export interface LoadExtensionsOptions {
	cwd: string;
	/** Defaults to the OS home directory. */
	home?: string;
	/**
	 * Directories scanned for extensions, most specific first; an earlier root wins a name clash.
	 * Default: the project's `.anvil/extensions`, then `~/.anvil/extensions`.
	 */
	roots?: readonly string[];
}

export interface LoadedExtension {
	name: string;
	/** Absolute path of the module. */
	file: string;
	extension: Extension;
}

export interface ExtensionFailure {
	file: string;
	error: string;
}

export interface Extensions {
	extensions: LoadedExtension[];
	failures: ExtensionFailure[];
}

interface Candidate {
	name: string;
	file: string;
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

/** A module is either `<name>.<ext>` or a directory holding `index.<ext>`. */
async function candidates(root: string): Promise<Candidate[]> {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch {
		return [];
	}
	const found: Candidate[] = [];
	for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
		if (entry.isDirectory()) {
			for (const extension of MODULE_EXTENSIONS) {
				const file = join(root, entry.name, `index${extension}`);
				if (await exists(file)) {
					found.push({ name: entry.name, file });
					break;
				}
			}
			continue;
		}
		const extension = MODULE_EXTENSIONS.find((candidate) => entry.name.endsWith(candidate));
		if (extension === undefined) continue;
		const name = entry.name.slice(0, -extension.length);
		if (name !== "") found.push({ name, file: join(root, entry.name) });
	}
	return found;
}

function assertTool(tool: unknown, extension: string): asserts tool is AgentTool<any> {
	if (tool === null || typeof tool !== "object") {
		throw new Error(`extension "${extension}" has a tool that is not an object`);
	}
	const candidate = tool as Partial<AgentTool<any>>;
	if (typeof candidate.name !== "string" || candidate.name === "") {
		throw new Error(`extension "${extension}" has a tool without a name`);
	}
	if (typeof candidate.description !== "string") {
		throw new Error(`extension "${extension}" tool "${candidate.name}" has no description`);
	}
	if (typeof candidate.parameters !== "object" || candidate.parameters === null) {
		throw new Error(`extension "${extension}" tool "${candidate.name}" has no parameters schema`);
	}
	if (typeof candidate.execute !== "function") {
		throw new Error(`extension "${extension}" tool "${candidate.name}" has no execute function`);
	}
}

function parseExtension(value: unknown): Extension {
	if (value === null || typeof value !== "object") {
		throw new Error("an extension module must default-export an object");
	}
	const extension = value as Extension;
	if (typeof extension.name !== "string" || extension.name.trim() === "") {
		throw new Error('an extension needs a non-empty "name"');
	}
	if (extension.description !== undefined && typeof extension.description !== "string") {
		throw new Error(`extension "${extension.name}" has a "description" that is not a string`);
	}
	if (extension.prompt !== undefined && typeof extension.prompt !== "string") {
		throw new Error(`extension "${extension.name}" has a "prompt" that is not a string`);
	}
	if (extension.onEvent !== undefined && typeof extension.onEvent !== "function") {
		throw new Error(`extension "${extension.name}" has an "onEvent" that is not a function`);
	}
	if (extension.tools !== undefined) {
		if (typeof extension.tools === "function") return extension;
		if (!Array.isArray(extension.tools)) {
			throw new Error(`extension "${extension.name}" has a "tools" that is neither an array nor a factory`);
		}
		for (const tool of extension.tools) assertTool(tool, extension.name);
	}
	return extension;
}

export async function loadExtensions(options: LoadExtensionsOptions): Promise<Extensions> {
	const cwd = resolve(options.cwd);
	const home = options.home ?? homedir();
	const roots = options.roots ?? [
		join(await findProjectRoot(cwd), ".anvil", "extensions"),
		join(home, ".anvil", "extensions"),
	];

	const byName = new Map<string, LoadedExtension>();
	const failures: ExtensionFailure[] = [];
	for (const root of roots) {
		for (const candidate of await candidates(root)) {
			if (byName.has(candidate.name)) continue;
			try {
				const module = (await import(pathToFileURL(candidate.file).href)) as {
					default?: unknown;
					extension?: unknown;
				};
				const extension = parseExtension(module.default ?? module.extension);
				if (byName.has(extension.name)) continue;
				byName.set(extension.name, { name: extension.name, file: candidate.file, extension });
			} catch (error) {
				failures.push({ file: candidate.file, error: errorMessage(error) });
			}
		}
	}
	return {
		extensions: [...byName.values()].sort((left, right) => left.name.localeCompare(right.name)),
		failures,
	};
}

/** Builds the tools of every loaded extension; one that throws is reported and skipped. */
export async function resolveExtensionTools(
	loaded: readonly LoadedExtension[],
	context: ExtensionContext,
): Promise<{ tools: AgentTool<any>[]; failures: ExtensionFailure[] }> {
	const tools: AgentTool<any>[] = [];
	const failures: ExtensionFailure[] = [];
	for (const entry of loaded) {
		const source = entry.extension.tools;
		if (source === undefined) continue;
		try {
			const resolved = typeof source === "function" ? await source(context) : source;
			for (const tool of resolved) {
				assertTool(tool, entry.name);
				tools.push(tool);
			}
		} catch (error) {
			failures.push({ file: entry.file, error: errorMessage(error) });
		}
	}
	return { tools, failures };
}

/** The prompt sections of every loaded extension, one heading each. Empty when there are none. */
export function renderExtensionPrompts(loaded: readonly LoadedExtension[]): string {
	const sections: string[] = [];
	for (const entry of loaded) {
		const prompt = entry.extension.prompt;
		if (prompt === undefined || prompt.trim() === "") continue;
		sections.push(`# Extension: ${entry.name}\n\n${prompt.trim()}`);
	}
	return sections.join("\n\n");
}
