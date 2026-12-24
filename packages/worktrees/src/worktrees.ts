/**
 * Git worktrees as the unit of isolation for parallel work: a delegated task gets its own checkout
 * and its own branch, so two agents never write the same files and a result can be reviewed as a
 * diff before it is merged.
 */

import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BRANCH_PREFIX = "anvil/";

export interface Worktree {
	/** Name the caller chose; also the suffix of the branch. */
	name: string;
	/** Absolute path of the checkout. */
	path: string;
	/** Branch checked out in the worktree. */
	branch: string;
}

export interface CreateWorktreeOptions {
	/** Any directory inside the repository. */
	repo: string;
	name: string;
	/** Commit-ish the new branch starts from. Default: `HEAD`. */
	base?: string;
	/** Directory that holds the checkouts. Default: `<repo root>/.anvil/worktrees`. */
	dir?: string;
}

export interface RemoveWorktreeOptions {
	/** Delete the branch as well, throwing its commits away. */
	discard?: boolean;
}

export function isValidName(name: string): boolean {
	return NAME_PATTERN.test(name);
}

export function branchOf(name: string): string {
	return `${BRANCH_PREFIX}${name}`;
}

function assertName(name: string): void {
	if (!isValidName(name)) {
		throw new Error(
			`Invalid worktree name "${name}": use letters, digits, dot, dash and underscore, starting with a letter or a digit.`,
		);
	}
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
	return await new Promise((resolvePromise, reject) => {
		const child = spawn("git", [...args], { cwd, windowsHide: true });
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf-8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf-8");
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) resolvePromise(stdout);
			else reject(new Error(`git ${args.join(" ")} failed (${code}): ${stderr.trim()}`));
		});
	});
}

/** Root of the checkout that contains `repo`; throws when `repo` is not inside a repository. */
export async function repoRoot(repo: string): Promise<string> {
	return resolve((await git(repo, ["rev-parse", "--show-toplevel"])).trim());
}

/** The repository's shared git directory, which a worktree's checkout keeps its objects and refs in. */
export async function gitCommonDir(repo: string): Promise<string> {
	return resolve(repo, (await git(repo, ["rev-parse", "--git-common-dir"])).trim());
}

export async function branchExists(repo: string, name: string): Promise<boolean> {
	assertName(name);
	return (await git(repo, ["branch", "--list", branchOf(name)])).trim() !== "";
}

export async function createWorktree(options: CreateWorktreeOptions): Promise<Worktree> {
	assertName(options.name);
	const root = await repoRoot(options.repo);
	const dir = resolve(options.dir ?? join(root, ".anvil", "worktrees"));
	const path = join(dir, options.name);
	const branch = branchOf(options.name);
	await mkdir(dir, { recursive: true });
	await git(root, ["worktree", "add", "-b", branch, path, options.base ?? "HEAD"]);
	return { name: options.name, path, branch };
}

/** The worktrees Anvil manages, that is the ones on `anvil/*` branches. */
export async function listWorktrees(repo: string): Promise<Worktree[]> {
	const output = await git(repo, ["worktree", "list", "--porcelain"]);
	const worktrees: Worktree[] = [];
	for (const block of output.split(/\r?\n\r?\n/)) {
		const lines = block.split(/\r?\n/);
		const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
		const branch = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
		if (path === undefined || branch === undefined) continue;
		const short = branch.replace(/^refs\/heads\//, "");
		if (!short.startsWith(BRANCH_PREFIX)) continue;
		worktrees.push({ name: short.slice(BRANCH_PREFIX.length), path: resolve(path), branch: short });
	}
	return worktrees.sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Removes the checkout. Without `discard` a worktree with uncommitted changes is refused, and the
 * branch stays; with `discard` everything the worktree produced is thrown away.
 */
export async function removeWorktree(repo: string, name: string, options: RemoveWorktreeOptions = {}): Promise<void> {
	assertName(name);
	const root = await repoRoot(repo);
	const worktree = (await listWorktrees(root)).find((entry) => entry.name === name);
	if (worktree === undefined) throw new Error(`No worktree named "${name}".`);
	await git(root, ["worktree", "remove", ...(options.discard === true ? ["--force"] : []), worktree.path]);
	if (options.discard === true) await git(root, ["branch", "-D", worktree.branch]);
}

/** Merges the worktree's branch into the branch checked out in `repo`; a conflict is an error. */
export async function mergeWorktree(repo: string, name: string, message?: string): Promise<string> {
	assertName(name);
	const root = await repoRoot(repo);
	const branch = branchOf(name);
	return await git(root, ["merge", "--no-ff", "-m", message ?? `Merge ${branch}`, branch]);
}
