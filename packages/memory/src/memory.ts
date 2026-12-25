/**
 * Instructions the kernel replays into the system prompt: the user document, one project document
 * per directory from the project root down to the working directory, and the notes file the agent
 * writes with the `remember` tool.
 */

import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@anvil-agent/agent-core";
import { obj, str } from "@anvil-agent/schema";
import { errorResult, textResult, type Workspace } from "@anvil-agent/tools";

const DEFAULT_FILENAMES = ["AGENTS.override.md", "AGENTS.md"];
const DEFAULT_ROOT_MARKERS = [".git"];
const DEFAULT_MAX_BYTES = 32 * 1024;
/** Below this a partial document costs more in noise than it carries in information. */
const MIN_PARTIAL_BYTES = 256;
const NOTES_FILE = join(".anvil", "memory.md");

export interface MemorySection {
	/** Absolute path of the document. */
	file: string;
	/** Path shown in the prompt: relative to the project root when inside it. */
	label: string;
	text: string;
}

export interface Memory {
	/** The documents that made it into the prompt, in prompt order. */
	sections: MemorySection[];
	/** Sections rendered for the system prompt, already inside the byte budget. */
	text: string;
	truncated: boolean;
	/** Labels of the documents the budget pushed out. */
	dropped: string[];
}

export interface LoadMemoryOptions {
	cwd: string;
	/** Defaults to the OS home directory. */
	home?: string;
	/** Checked in every directory; the first existing one wins. Default: override, then `AGENTS.md`. */
	filenames?: readonly string[];
	/** Entries that mark the project root. Default: `[".git"]`. */
	rootMarkers?: readonly string[];
	/** Byte budget for the whole rendered memory. Default: 32768. */
	maxBytes?: number;
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf-8");
	} catch {
		return undefined;
	}
}

/** Closest ancestor of `cwd` holding a root marker; `cwd` itself when there is none. */
export async function findProjectRoot(
	cwd: string,
	markers: readonly string[] = DEFAULT_ROOT_MARKERS,
): Promise<string> {
	const start = resolve(cwd);
	let current = start;
	for (;;) {
		for (const marker of markers) {
			if (await exists(join(current, marker))) return current;
		}
		const parent = dirname(current);
		if (parent === current) return start;
		current = parent;
	}
}

function labelOf(file: string, root: string): string {
	const inside = relative(root, file);
	return inside === "" || inside.startsWith("..") ? file : inside.split(sep).join("/");
}

export async function loadMemory(options: LoadMemoryOptions): Promise<Memory> {
	const cwd = resolve(options.cwd);
	const home = options.home ?? homedir();
	const filenames = options.filenames ?? DEFAULT_FILENAMES;
	const markers = options.rootMarkers ?? DEFAULT_ROOT_MARKERS;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const root = await findProjectRoot(cwd, markers);

	const candidates: string[] = [join(home, ".anvil", "AGENTS.md")];
	const directories: string[] = [];
	for (let current = cwd; ; current = dirname(current)) {
		directories.unshift(current);
		if (current === root) break;
		const parent = dirname(current);
		if (parent === current) break;
	}
	for (const directory of directories) {
		for (const name of filenames) {
			const candidate = join(directory, name);
			if (await exists(candidate)) {
				candidates.push(candidate);
				break;
			}
		}
	}
	candidates.push(join(root, NOTES_FILE));

	const loaded: MemorySection[] = [];
	for (const file of candidates) {
		const text = await readText(file);
		if (text === undefined || text.trim() === "") continue;
		loaded.push({ file, label: labelOf(file, root), text: text.trim() });
	}

	// The most specific documents win the budget, so one huge root file cannot hide the notes.
	const rendered = new Map<number, string>();
	const dropped: string[] = [];
	let used = 0;
	let truncated = false;
	for (let index = loaded.length - 1; index >= 0; index--) {
		const section = loaded[index];
		const header = `## ${section.label}\n\n`;
		const size = Buffer.byteLength(header) + Buffer.byteLength(section.text);
		if (used + size <= maxBytes) {
			rendered.set(index, `${header}${section.text}`);
			used += size;
			continue;
		}
		const remaining = maxBytes - used - Buffer.byteLength(header) - 16;
		if (remaining >= MIN_PARTIAL_BYTES) {
			rendered.set(index, `${header}${section.text.slice(0, remaining)}\n[truncated]`);
		} else {
			dropped.push(section.label);
		}
		truncated = true;
		for (let rest = index - 1; rest >= 0; rest--) dropped.push(loaded[rest].label);
		break;
	}

	const sections: MemorySection[] = [];
	const parts: string[] = [];
	for (const index of [...rendered.keys()].sort((left, right) => left - right)) {
		sections.push(loaded[index]);
		parts.push(rendered.get(index) as string);
	}
	return { sections, text: parts.join("\n\n"), truncated, dropped: dropped.reverse() };
}

const rememberParameters = obj({
	note: str({ description: "A durable fact about this project that stays true across runs." }),
});

export interface RememberDetails {
	file: string;
	bytes: number;
}

export function createRememberTool(workspace: Workspace): AgentTool<typeof rememberParameters, RememberDetails> {
	return {
		name: "remember",
		label: "Remember",
		description:
			"Append a durable note about this project to .anvil/memory.md. Use it for facts that stay true across runs, never for anything the code or the diff already says.",
		parameters: rememberParameters,
		async execute(_toolCallId, params) {
			const note = params.note.trim();
			if (note === "") {
				return errorResult("Nothing to remember: the note is empty.", { file: "", bytes: 0 });
			}
			const file = workspace.assertInside(NOTES_FILE);
			const shown = workspace.relative(file);
			const entry = `${note
				.split(/\r?\n/)
				.map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`))
				.join("\n")}\n`;
			try {
				await mkdir(dirname(file), { recursive: true });
				await appendFile(file, entry, "utf-8");
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return errorResult(`Could not write ${shown}: ${message}`, { file: shown, bytes: 0 });
			}
			return textResult(`Noted in ${shown}.`, { file: shown, bytes: Buffer.byteLength(entry) });
		},
	};
}
