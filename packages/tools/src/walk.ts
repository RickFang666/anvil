import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Directories a search never descends into: version control, dependencies, build output, caches. */
export const IGNORED_DIRECTORIES: readonly string[] = [
	".anvil",
	".cache",
	".git",
	".next",
	".turbo",
	".venv",
	"__pycache__",
	"build",
	"coverage",
	"dist",
	"node_modules",
	"out",
	"target",
];

export interface WalkOptions {
	/** Directory names never descended into. Default: {@link IGNORED_DIRECTORIES}. */
	ignore?: readonly string[];
	signal?: AbortSignal;
}

/**
 * Every file under `root`, depth first, each directory's entries in name order so two runs over the
 * same tree see the same order. Symlinks are skipped, so a link cycle cannot trap the walk.
 */
export async function* walkFiles(root: string, options: WalkOptions = {}): AsyncGenerator<string> {
	const ignore = new Set(options.ignore ?? IGNORED_DIRECTORIES);
	const pending: string[] = [root];
	while (pending.length > 0) {
		const directory = pending.pop() as string;
		options.signal?.throwIfAborted();
		let entries;
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch {
			continue;
		}
		const directories: string[] = [];
		for (const entry of [...entries].sort((left, right) => (left.name < right.name ? -1 : 1))) {
			if (entry.isDirectory()) {
				if (!ignore.has(entry.name)) directories.push(join(directory, entry.name));
			} else if (entry.isFile()) {
				yield join(directory, entry.name);
			}
		}
		for (let index = directories.length - 1; index >= 0; index--) pending.push(directories[index]);
	}
}
