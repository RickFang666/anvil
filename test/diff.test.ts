import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkpointDir, createCheckpointStore, diffCheckpoints, withCheckpoints } from "@anvil-agent/checkpoints";
import { createWorkspace, createWriteTool } from "@anvil-agent/tools";

async function scratch(): Promise<{
	cwd: string;
	workspace: ReturnType<typeof createWorkspace>;
	store: ReturnType<typeof createCheckpointStore>;
}> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-diff-"));
	const workspace = createWorkspace(cwd);
	return { cwd, workspace, store: createCheckpointStore(checkpointDir(cwd, "session-1"), workspace) };
}

describe("checkpoint diff", () => {
	it("diffs a file against the state before the session touched it", async () => {
		const { cwd, workspace, store } = await scratch();
		await writeFile(join(cwd, "a.txt"), "one\ntwo\nthree\n", "utf-8");

		const tool = withWrites(workspace, store);
		await tool.execute("call-1", { path: "a.txt", content: "one\ntwo\nthree\nfour\n" });

		const [entry, ...rest] = await diffCheckpoints(store, workspace);
		expect(rest).toEqual([]);
		expect(entry).toMatchObject({ path: "a.txt", tool: "write", added: 1, removed: 0, created: false, deleted: false });
		expect(entry?.patch).toContain("--- a/a.txt");
		expect(entry?.patch).toContain("+++ b/a.txt");
		expect(entry?.patch).toContain("+four");
	});

	it("compares against the first checkpoint of a path, not the last", async () => {
		const { cwd, workspace, store } = await scratch();
		await writeFile(join(cwd, "a.txt"), "start\n", "utf-8");

		const tool = withWrites(workspace, store);
		await tool.execute("call-1", { path: "a.txt", content: "middle\n" });
		await tool.execute("call-2", { path: "a.txt", content: "end\n" });

		const diffs = await diffCheckpoints(store, workspace);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({ path: "a.txt", added: 1, removed: 1 });
		expect(diffs[0]?.patch).toContain("-start");
		expect(diffs[0]?.patch).toContain("+end");
		expect(diffs[0]?.patch).not.toContain("middle");
	});

	it("marks a file the session created", async () => {
		const { workspace, store } = await scratch();

		await withWrites(workspace, store).execute("call-1", { path: "nested/b.txt", content: "hi\nthere\n" });

		const diffs = await diffCheckpoints(store, workspace);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({ path: "nested/b.txt", added: 2, removed: 0, created: true, deleted: false });
		expect(diffs[0]?.patch).toContain("+hi");
	});

	it("marks a file that is gone now", async () => {
		const { cwd, workspace, store } = await scratch();
		await writeFile(join(cwd, "a.txt"), "one\ntwo\n", "utf-8");
		await store.record("edit", join(cwd, "a.txt"));
		await rm(join(cwd, "a.txt"));

		const diffs = await diffCheckpoints(store, workspace);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({ path: "a.txt", tool: "edit", added: 0, removed: 2, created: false, deleted: true });
	});

	it("leaves out a path that ended up the way it started", async () => {
		const { cwd, workspace, store } = await scratch();
		await writeFile(join(cwd, "a.txt"), "same\n", "utf-8");

		await withWrites(workspace, store).execute("call-1", { path: "a.txt", content: "same\n" });

		expect(await diffCheckpoints(store, workspace)).toEqual([]);
	});

	it("has nothing to diff without checkpoints, or once they are undone", async () => {
		const { cwd, workspace, store } = await scratch();
		expect(await diffCheckpoints(store, workspace)).toEqual([]);

		await writeFile(join(cwd, "a.txt"), "old\n", "utf-8");
		await withWrites(workspace, store).execute("call-1", { path: "a.txt", content: "new\n" });
		await store.undo();

		expect(await readFile(join(cwd, "a.txt"), "utf-8")).toBe("old\n");
		expect(await diffCheckpoints(store, workspace)).toEqual([]);
	});

	it("skips a path whose backup copy is missing", async () => {
		const { cwd, workspace, store } = await scratch();
		await writeFile(join(cwd, "a.txt"), "old\n", "utf-8");
		await store.record("write", join(cwd, "a.txt"));
		await writeFile(join(cwd, "a.txt"), "new\n", "utf-8");
		await rm(join(store.dir, "1.bak"));

		expect(await diffCheckpoints(store, workspace)).toEqual([]);
	});
});

function withWrites(workspace: ReturnType<typeof createWorkspace>, store: ReturnType<typeof createCheckpointStore>) {
	return withCheckpoints(createWriteTool(workspace), store, workspace);
}
