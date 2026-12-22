import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createOrchestrationTools } from "@anvil/server";
import { branchExists, listWorktrees } from "@anvil/worktrees";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration:
// a managed hooks path would run on every fixture commit and has nothing to do with Anvil.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

function commit(cwd: string, message: string): void {
	git(cwd, "add", "-A");
	git(cwd, "commit", "-m", message);
}

/** A repository with one commit; the identity is local so the package's own `git merge` works. */
async function repository(): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "anvil-orchestration-"));
	git(repo, "init", "-q");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	await writeFile(join(repo, "a.txt"), "one", "utf8");
	commit(repo, "init");
	return repo;
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("orchestration", () => {
	it("delegates into a worktree, then merges it and discards it", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const created: string[] = [];
		const [delegate, merge, discard] = createOrchestrationTools({
			cwd: repo,
			run: async (input) => {
				await writeFile(join(input.cwd, "delegated.txt"), "done", "utf8");
				commit(input.cwd, "delegated work");
				input.onTextDelta?.("working");
				return {
					text: "finished the task",
					stopReason: "stop",
					sessionId: "s1",
					sessionFile: join(input.cwd, ".anvil", "sessions", "s1.jsonl"),
				};
			},
			onWorktree: (worktree) => created.push(worktree.name),
		});

		const updates: string[] = [];
		const result = await delegate.execute("call-1", { task: "Add a delegated file" }, undefined, (partial) => {
			updates.push(textOf(partial));
		});

		expect(result.isError).toBeUndefined();
		expect(result.details.name).toBe("add-a-delegated-file");
		expect(result.details.branch).toBe("anvil/add-a-delegated-file");
		expect(textOf(result)).toContain("finished the task");
		expect(textOf(result)).toContain("Merge it with worktree_merge");
		expect(created).toEqual(["add-a-delegated-file"]);
		expect(updates).toEqual(["working"]);
		expect(existsSync(join(repo, "delegated.txt"))).toBe(false);

		const merged = await merge.execute("call-2", { name: "add-a-delegated-file" });
		expect(merged.isError).toBeUndefined();
		expect(await readFile(join(repo, "delegated.txt"), "utf8")).toBe("done");
		const discarded = await discard.execute("call-3", { name: "add-a-delegated-file" });
		expect(discarded.isError).toBeUndefined();
		expect(await branchExists(repo, "add-a-delegated-file")).toBe(false);
		expect(await listWorktrees(repo)).toEqual([]);
	});

	it("keeps names unique, refuses a bad name and reports a failed sub-agent", { timeout: 60_000 }, async () => {
		const repo = await repository();
		const [delegate, , discard] = createOrchestrationTools({
			cwd: repo,
			run: async () => ({
				text: "",
				stopReason: "error",
				sessionId: "s2",
				sessionFile: "s2.jsonl",
				error: "model exploded",
			}),
		});

		const bad = await delegate.execute("call-1", { task: "x", name: "Bad Name" });
		expect(bad.isError).toBe(true);
		expect(textOf(bad)).toContain("Invalid worktree name");

		const first = await delegate.execute("call-2", { task: "same task" });
		const second = await delegate.execute("call-3", { task: "same task" });
		expect(first.isError).toBe(true);
		expect(textOf(first)).toContain("The sub-agent failed: model exploded");
		expect(first.details.name).toBe("same-task");
		expect(second.details.name).toBe("same-task-2");
		expect((await listWorktrees(repo)).map((worktree) => worktree.name)).toEqual(["same-task", "same-task-2"]);

		await discard.execute("call-4", { name: "same-task" });
		await discard.execute("call-5", { name: "same-task-2" });
		expect(await listWorktrees(repo)).toEqual([]);

		const missing = await discard.execute("call-6", { name: "same-task" });
		expect(missing.isError).toBe(true);
		expect(textOf(missing)).toContain("No worktree named");
	});
});
