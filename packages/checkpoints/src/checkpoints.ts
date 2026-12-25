/**
 * Workspace checkpoints: before a write or an edit changes a file, the file as it was is copied
 * next to the session's checkpoint index, so a run can be undone without git.
 */

import { access, appendFile, copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentTool } from "@anvil-agent/agent-core";
import type { Workspace } from "@anvil-agent/tools";

/** One reversible change: what a tool was about to do to a path, and what the path looked like before. */
export interface Checkpoint {
	id: string;
	tool: string;
	/** Relative to the workspace root, with `/` separators. */
	path: string;
	createdAt: number;
	/** False when the path did not exist: undoing the checkpoint removes it again. */
	existed: boolean;
}

export interface CheckpointStore {
	readonly dir: string;
	/** Copies the file as it is now, or notes that it is missing, and appends the checkpoint. */
	record(tool: string, absolutePath: string): Promise<Checkpoint>;
	/** Oldest first. */
	list(): Promise<Checkpoint[]>;
	/** Restores the newest checkpoint, or the one named. Undefined when there is nothing to undo. */
	undo(id?: string): Promise<Checkpoint | undefined>;
}

/** The tools whose calls change a file in place. */
export const CHECKPOINTED_TOOLS: ReadonlySet<string> = new Set(["write", "edit"]);

/** `<cwd>/.anvil/checkpoints/<sessionId>`: the index and the copies of one session. */
export function checkpointDir(cwd: string, sessionId: string): string {
	return join(cwd, ".anvil", "checkpoints", sessionId);
}

const INDEX = "index.jsonl";

async function exists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

export function createCheckpointStore(dir: string, workspace: Workspace): CheckpointStore {
	const indexFile = join(dir, INDEX);
	// One operation at a time: parallel tool calls must not take the same id.
	let queue: Promise<unknown> = Promise.resolve();
	const serial = <T>(operation: () => Promise<T>): Promise<T> => {
		const result = queue.then(operation);
		queue = result.catch(() => undefined);
		return result;
	};

	const read = async (): Promise<Checkpoint[]> => {
		let text: string;
		try {
			text = await readFile(indexFile, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
		const lines = text.split("\n");
		const lastLine = lines.findLastIndex((line) => line.trim().length > 0);
		const entries: Checkpoint[] = [];
		for (const [index, line] of lines.entries()) {
			const trimmed = line.trim();
			if (trimmed.length === 0) continue;
			try {
				entries.push(JSON.parse(trimmed) as Checkpoint);
			} catch {
				// A crash can tear the line being written; anything earlier is real corruption.
				if (index === lastLine) break;
				throw new Error(`${indexFile}:${index + 1} is not JSON`);
			}
		}
		return entries;
	};

	/** The next id: one past the highest the index or a leftover copy already uses. */
	const nextId = async (entries: readonly Checkpoint[]): Promise<string> => {
		let highest = 0;
		for (const entry of entries) highest = Math.max(highest, Number(entry.id) || 0);
		const names = await readdir(dir).catch(() => [] as string[]);
		for (const name of names) {
			const copy = /^(\d+)\.bak$/.exec(name);
			if (copy !== null) highest = Math.max(highest, Number(copy[1]));
		}
		return String(highest + 1);
	};

	return {
		dir,
		record: (tool, absolutePath) =>
			serial(async () => {
				await mkdir(dir, { recursive: true });
				const id = await nextId(await read());
				const existed = await exists(absolutePath);
				if (existed) await copyFile(absolutePath, join(dir, `${id}.bak`));
				const checkpoint: Checkpoint = {
					id,
					tool,
					path: workspace.relative(absolutePath),
					createdAt: Date.now(),
					existed,
				};
				await appendFile(indexFile, `${JSON.stringify(checkpoint)}\n`, "utf-8");
				return checkpoint;
			}),
		list: () => serial(read),
		undo: (id) =>
			serial(async () => {
				const entries = await read();
				const target = id === undefined ? entries.at(-1) : entries.find((entry) => entry.id === id);
				if (target === undefined) return undefined;
				const absolutePath = workspace.assertInside(target.path);
				const backup = join(dir, `${target.id}.bak`);
				if (target.existed) {
					await mkdir(dirname(absolutePath), { recursive: true });
					await copyFile(backup, absolutePath);
				} else {
					await rm(absolutePath, { force: true });
				}
				await rm(backup, { force: true });
				const kept = entries.filter((entry) => entry.id !== target.id);
				await writeFile(indexFile, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""), "utf-8");
				return target;
			}),
	};
}

/**
 * Wraps a tool so every call that names a path is checkpointed first. Wrap it before the policy
 * gate: a call the policy refuses must not leave a checkpoint behind.
 */
export function withCheckpoints(
	tool: AgentTool<any>,
	store: CheckpointStore,
	workspace: Workspace,
	onRecord?: (checkpoint: Checkpoint) => void,
): AgentTool<any> {
	if (!CHECKPOINTED_TOOLS.has(tool.name)) return tool;
	return {
		...tool,
		async execute(toolCallId, params, signal, onUpdate) {
			const path = (params as { path?: unknown }).path;
			if (typeof path === "string") {
				let absolutePath: string;
				try {
					absolutePath = workspace.assertInside(path);
				} catch {
					// The tool reports the path it cannot reach; nothing was changed, so nothing to undo.
					return tool.execute(toolCallId, params, signal, onUpdate);
				}
				const checkpoint = await store.record(tool.name, absolutePath);
				onRecord?.(checkpoint);
			}
			return tool.execute(toolCallId, params, signal, onUpdate);
		},
	};
}
