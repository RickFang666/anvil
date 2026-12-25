import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	branchExists,
	createWorktree,
	isValidName,
	listWorktrees,
	mergeWorktree,
	removeWorktree,
} from "@anvil-agent/worktrees";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration:
// a managed hooks path would run on every fixture commit and has nothing to do with Anvil.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout;
}

function commit(cwd: string, message: string): void {
	git(cwd, "add", "-A");
	git(cwd, "commit", "-m", message);
}

/** A repository with one commit; the identity is local so the package's own `git merge` works. */
async function repository(): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "anvil-worktrees-"));
	git(repo, "init", "-q");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	await writeFile(join(repo, "a.txt"), "one", "utf8");
	commit(repo, "init");
	return repo;
}

describe("worktrees", () => {
	it("creates an isolated checkout, merges it and removes it", { timeout: 60_000 }, async () => {
		const repo = await repository();

		const worktree = await createWorktree({ repo, name: "feature" });
		expect(worktree.branch).toBe("anvil/feature");
		expect(await readFile(join(worktree.path, "a.txt"), "utf8")).toBe("one");

		await writeFile(join(worktree.path, "b.txt"), "two", "utf8");
		commit(worktree.path, "add b");
		expect(existsSync(join(repo, "b.txt"))).toBe(false);

		const listed = await listWorktrees(repo);
		expect(listed.map((entry) => entry.name)).toEqual(["feature"]);
		expect(basename(listed[0].path)).toBe("feature");
		expect(await branchExists(repo, "feature")).toBe(true);

		await mergeWorktree(repo, "feature");
		expect(await readFile(join(repo, "b.txt"), "utf8")).toBe("two");

		await removeWorktree(repo, "feature");
		expect(await listWorktrees(repo)).toEqual([]);
		expect(await branchExists(repo, "feature")).toBe(true);
	});

	it("discards a worktree with its branch, refuses a bad name and reports a conflict", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const worktree = await createWorktree({ repo, name: "one" });
		await writeFile(join(worktree.path, "a.txt"), "from the worktree", "utf8");
		commit(worktree.path, "worktree change");
		await writeFile(join(repo, "a.txt"), "from the main checkout", "utf8");
		commit(repo, "main change");

		await expect(mergeWorktree(repo, "one")).rejects.toThrow(/failed/);
		git(repo, "merge", "--abort");

		await removeWorktree(repo, "one", { discard: true });
		expect(await branchExists(repo, "one")).toBe(false);
		expect(await listWorktrees(repo)).toEqual([]);

		expect(isValidName("Bad Name")).toBe(false);
		expect(isValidName("ok-name_1.2")).toBe(true);
		await expect(createWorktree({ repo, name: "../escape" })).rejects.toThrow(/Invalid worktree name/);
		await expect(removeWorktree(repo, "missing")).rejects.toThrow(/No worktree named/);
	});
});
