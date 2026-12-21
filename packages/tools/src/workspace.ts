import { relative, sep } from "node:path";
import { canonicalizePath, isPathWithin, resolvePath } from "./paths.ts";

/**
 * The directory tree tools may touch. Every tool resolves paths through it, so a path that escapes
 * the root (including through a symlink) is rejected before any filesystem access.
 */
export interface Workspace {
	/** Canonical absolute root. */
	readonly root: string;
	/** Resolve `path` against the root, without checking containment. */
	resolve(path: string): string;
	/** Resolve `path` and throw when the result is not inside the root. */
	assertInside(path: string): string;
	/** Path relative to the root, with `/` separators, for messages and details. */
	relative(path: string): string;
}

export function createWorkspace(cwd: string): Workspace {
	const root = canonicalizePath(resolvePath(cwd));
	return {
		root,
		resolve(path: string): string {
			return resolvePath(path, root);
		},
		assertInside(path: string): string {
			const absolutePath = this.resolve(path);
			if (!isPathWithin(root, canonicalizePath(absolutePath))) {
				throw new Error(`Path escapes the workspace root (${root}): ${path}`);
			}
			return absolutePath;
		},
		relative(path: string): string {
			const absolutePath = path.startsWith(sep) || /^[a-zA-Z]:[\\/]/.test(path) ? path : this.resolve(path);
			return relative(root, absolutePath).split(sep).join("/");
		},
	};
}
