import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { promptOutsideAgent, type OutsideAgentConfig } from "@anvil-agent/acp-client";
import { checkpointDir, createCheckpointStore, diffCheckpoints } from "@anvil-agent/checkpoints";
import type { PolicyRule } from "@anvil-agent/policy";
import { recordOutsideRun } from "@anvil-agent/server";
import { createWorkspace } from "@anvil-agent/tools";

const root = process.cwd();
const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

function fakeAgent(env: Record<string, string> = {}): OutsideAgentConfig {
	return { command: process.execPath, args: [AGENT], env };
}

async function scratch(): Promise<string> {
	return await mkdtemp(join(tmpdir(), "anvil-outside-undo-"));
}

/** An outside run over the fixture agent, recorded the way `anvil agents run` and the UI record one. */
function runOutside(
	cwd: string,
	options: {
		env?: Record<string, string>;
		rules?: readonly PolicyRule[];
	} = {},
) {
	return recordOutsideRun({
		dir: join(cwd, ".anvil", "sessions"),
		cwd,
		name: "fake",
		prompt: "edit outside.txt",
		mode: "full-access",
		run: (callbacks) =>
			promptOutsideAgent({
				agent: fakeAgent(options.env),
				cwd,
				prompt: "edit outside.txt",
				mode: "full-access",
				...(options.rules === undefined ? {} : { rules: options.rules }),
				...callbacks,
			}),
	});
}

interface CliResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

function lines(text: string): string[] {
	return text.split(/\r?\n/).filter((line) => line.length > 0);
}

function sessionIdOf(stderr: string): string | undefined {
	const line = lines(stderr).find((entry) => entry.startsWith("[anvil] session "));
	return /^\[anvil\] session (\S+) -> /.exec(line ?? "")?.[1];
}

/** The CLI as a user runs it: its own process with a pipe for stdin, so no approval prompt can be answered. */
function anvil(args: readonly string[], home: string): Promise<CliResult> {
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: home, windowsHide: true, env, stdio: ["pipe", "pipe", "pipe"] },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

/** A throwaway workspace whose `fake` agent is the stand-in fixture, and its own home. */
async function cliWorkspace(): Promise<{ cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-outside-undo-cli-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-outside-undo-cli-home-"));
	await mkdir(join(cwd, ".anvil"), { recursive: true });
	const config = { agents: { fake: fakeAgent() } };
	await writeFile(join(cwd, ".anvil", "config.json"), JSON.stringify(config, null, "\t"), "utf8");
	return { cwd, home };
}

describe("undo for an outside agent's writes", () => {
	it("checkpoints a write over an existing file, diffs it and puts the old content back", async () => {
		const cwd = await scratch();
		await writeFile(join(cwd, "outside.txt"), "old content\n", "utf8");

		const record = await runOutside(cwd);

		expect(record.result.error).toBeUndefined();
		expect(record.result.text).toBe("hello world");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");

		const dir = checkpointDir(cwd, record.sessionId);
		const index = join(dir, "index.jsonl");
		expect(existsSync(index)).toBe(true);
		const entries = (await readFile(index, "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(entries).toEqual([expect.objectContaining({ id: "1", tool: "write", path: "outside.txt", existed: true })]);

		const workspace = createWorkspace(cwd);
		const store = createCheckpointStore(dir, workspace);
		expect(await store.list()).toEqual([expect.objectContaining({ tool: "write", path: "outside.txt" })]);

		const diffs = await diffCheckpoints(store, workspace);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({
			path: "outside.txt",
			tool: "write",
			created: false,
			deleted: false,
			added: 1,
			removed: 1,
		});
		expect(diffs[0]?.patch).toContain("-old content");
		expect(diffs[0]?.patch).toContain("+written by the outside agent");

		const undone = await store.undo();
		expect(undone).toMatchObject({ id: "1", tool: "write", path: "outside.txt", existed: true });
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("old content\n");
		expect(await store.list()).toEqual([]);
		expect(await diffCheckpoints(store, workspace)).toEqual([]);
	}, 30_000);

	it("removes a file the outside agent created when its write is undone", async () => {
		const cwd = await scratch();

		const record = await runOutside(cwd);

		expect(record.result.error).toBeUndefined();
		expect(record.result.text).toBe("hello world");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");

		const workspace = createWorkspace(cwd);
		const store = createCheckpointStore(checkpointDir(cwd, record.sessionId), workspace);
		expect(await store.list()).toEqual([expect.objectContaining({ tool: "write", path: "outside.txt", existed: false })]);

		const diffs = await diffCheckpoints(store, workspace);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({ path: "outside.txt", tool: "write", created: true, deleted: false, removed: 0 });
		expect(diffs[0]?.patch).toContain("+written by the outside agent");

		const undone = await store.undo();
		expect(undone?.existed).toBe(false);
		await expect(access(join(cwd, "outside.txt"))).rejects.toThrow();
		expect(await store.list()).toEqual([]);
	}, 30_000);

	it("leaves no checkpoint when the policy refuses the write", async () => {
		const cwd = await scratch();

		const record = await runOutside(cwd, {
			env: { FAKE_ACP_SKIP_PERMISSION: "1" },
			rules: [{ tool: "write", path: "**/outside.txt", effect: "deny" }],
		});

		expect(record.result.text).toBe("hello no write");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		const dir = checkpointDir(cwd, record.sessionId);
		expect(existsSync(join(dir, "index.jsonl"))).toBe(false);
		expect(await createCheckpointStore(dir, createWorkspace(cwd)).list()).toEqual([]);
	}, 30_000);

	it("still lets the agent write when the checkpoint cannot be recorded", async () => {
		const cwd = await scratch();
		// A file where the checkpoint directory belongs makes every record fail.
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "checkpoints"), "not a directory", "utf8");
		const errors: string[] = [];

		const record = await recordOutsideRun({
			dir: join(cwd, ".anvil", "sessions"),
			cwd,
			name: "fake",
			prompt: "edit outside.txt",
			mode: "full-access",
			onError: (message) => errors.push(message),
			run: async (callbacks) => {
				await callbacks.beforeWrite(join(cwd, "outside.txt"));
				await writeFile(join(cwd, "outside.txt"), "written anyway", "utf8");
				return { text: "done", stopReason: "end_turn", sessionId: "outside-1", toolCalls: [], permissions: [] };
			},
		});

		expect(record.result.text).toBe("done");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written anyway");
		expect(errors).toHaveLength(1);
		expect(errors[0]).toContain("could not checkpoint");
		expect(errors[0]).toContain("outside.txt");
	});
});

describe("undo for an outside agent's writes through the CLI", () => {
	it("lists, diffs and undoes an outside agent's overwrite with anvil checkpoints, diff and undo", async () => {
		const { cwd, home } = await cliWorkspace();
		await writeFile(join(cwd, "outside.txt"), "old content\n", "utf8");

		const run = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd, "--permission", "full-access"],
			home,
		);
		expect(run.status).toBe(0);
		expect(run.stdout).toBe("hello world");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");
		const sessionId = sessionIdOf(run.stderr);
		expect(sessionId).toBeDefined();
		expect(existsSync(join(checkpointDir(cwd, sessionId as string), "index.jsonl"))).toBe(true);

		const checkpoints = await anvil(["checkpoints", "--cwd", cwd, "--json"], home);
		expect(checkpoints.status).toBe(0);
		expect(JSON.parse(checkpoints.stdout)).toEqual([
			expect.objectContaining({ id: "1", tool: "write", path: "outside.txt", existed: true }),
		]);

		const diff = await anvil(["diff", "--cwd", cwd, "--json"], home);
		expect(diff.status).toBe(0);
		const diffs = JSON.parse(diff.stdout) as { path: string; created: boolean; patch: string }[];
		expect(diffs).toHaveLength(1);
		expect(diffs[0]).toMatchObject({ path: "outside.txt", created: false });
		expect(diffs[0]?.patch).toContain("-old content");
		expect(diffs[0]?.patch).toContain("+written by the outside agent");

		const undo = await anvil(["undo", "--cwd", cwd], home);
		expect(undo.status).toBe(0);
		expect(lines(undo.stdout)).toEqual(["Restored outside.txt (write, checkpoint 1)"]);
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("old content\n");

		const after = await anvil(["diff", "--cwd", cwd, "--json"], home);
		expect(after.status).toBe(0);
		expect(JSON.parse(after.stdout)).toEqual([]);
	}, 120_000);

	it("removes a file the outside agent created with anvil undo", async () => {
		const { cwd, home } = await cliWorkspace();

		const run = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd, "--permission", "full-access"],
			home,
		);
		expect(run.status).toBe(0);
		expect(run.stdout).toBe("hello world");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");

		const undo = await anvil(["undo", "--cwd", cwd], home);
		expect(undo.status).toBe(0);
		expect(lines(undo.stdout)).toEqual(["Removed outside.txt (write, checkpoint 1)"]);
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);

		const again = await anvil(["undo", "--cwd", cwd], home);
		expect(again.status).toBe(0);
		expect(lines(again.stdout)).toEqual(["nothing to undo"]);
	}, 120_000);
});
