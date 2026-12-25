/**
 * What a session changed: for every path it checkpointed, the state the path was in before the
 * session's first checkpoint of it, against the file as it is now.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { formatPatch, structuredPatch } from "diff";
import type { Workspace } from "@anvil-agent/tools";
import type { Checkpoint, CheckpointStore } from "./checkpoints.ts";

export interface CheckpointDiff {
	/** Relative to the workspace root, with `/` separators. */
	path: string;
	/** The tool of the first checkpoint of this path. */
	tool: string;
	/** Unified diff from before the first checkpoint to now. */
	patch: string;
	added: number;
	removed: number;
	/** The path did not exist before the session touched it. */
	created: boolean;
	/** The path is gone now. */
	deleted: boolean;
}

export async function diffCheckpoints(store: CheckpointStore, workspace: Workspace): Promise<CheckpointDiff[]> {
	const first = new Map<string, Checkpoint>();
	for (const checkpoint of await store.list()) {
		if (!first.has(checkpoint.path)) first.set(checkpoint.path, checkpoint);
	}

	const diffs: CheckpointDiff[] = [];
	for (const checkpoint of first.values()) {
		const before = checkpoint.existed ? await readText(join(store.dir, `${checkpoint.id}.bak`)) : "";
		// The copy is gone once the checkpoint was undone; there is nothing left to compare against.
		if (before === undefined) continue;
		const after = await readText(workspace.assertInside(checkpoint.path));
		const deleted = after === undefined;
		const structured = structuredPatch(`a/${checkpoint.path}`, `b/${checkpoint.path}`, before, after ?? "", "", "", {
			context: 3,
		});
		let added = 0;
		let removed = 0;
		for (const hunk of structured.hunks) {
			for (const line of hunk.lines) {
				if (line.startsWith("+")) added++;
				else if (line.startsWith("-")) removed++;
			}
		}
		if (added === 0 && removed === 0) continue;
		diffs.push({
			path: checkpoint.path,
			tool: checkpoint.tool,
			patch: formatPatch(structured),
			added,
			removed,
			created: !checkpoint.existed,
			deleted,
		});
	}
	return diffs;
}

async function readText(file: string): Promise<string | undefined> {
	try {
		return await readFile(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}
