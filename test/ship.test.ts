import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Session } from "@anvil-agent/session";
import {
	commitWorktree,
	createSessionWorktree,
	openPullRequest,
	pushWorktree,
	runCommand,
	shipWorktree,
	worktreeStatus,
	type CommandRunner,
} from "@anvil-agent/worktrees";
import { runShip } from "../apps/cli/src/ship.ts";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

const created: string[] = [];

afterEach(async () => {
	process.exitCode = 0;
	for (const dir of created.splice(0).reverse()) {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
});

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf-8", windowsHide: true });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	return result.stdout;
}

async function tempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	created.push(dir);
	// On Windows `mkdtemp` can hand back an 8.3 short path while git reports the long one; use the long one throughout.
	return realpathSync.native(dir);
}

/**
 * A repository with one commit on `main`: `a.txt`, `del.txt`, `old.txt` and an `.anvil/.gitignore`
 * that hides the session and worktree directories the way an initialized project does. With `bare`
 * a local bare repository becomes `origin`, so pushes stay offline.
 */
async function repository(options: { bare?: boolean } = {}): Promise<{ repo: string; origin?: string; head: string }> {
	const repo = await tempDir("anvil-ship-repo-");
	git(repo, "init", "-q", "-b", "main");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	git(repo, ...IDENTITY, "config", "core.autocrlf", "false");
	await writeFile(join(repo, "a.txt"), "one\ntwo\n", "utf8");
	await writeFile(join(repo, "del.txt"), "bye\n", "utf8");
	await writeFile(join(repo, "old.txt"), "keep\n", "utf8");
	await mkdir(join(repo, ".anvil"), { recursive: true });
	await writeFile(join(repo, ".anvil", ".gitignore"), "sessions/\nworktrees/\n", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
	let origin: string | undefined;
	if (options.bare === true) {
		origin = await tempDir("anvil-ship-origin-");
		git(origin, "init", "-q", "--bare");
		git(repo, "remote", "add", "origin", origin);
	}
	return { repo, ...(origin === undefined ? {} : { origin }), head: git(repo, "rev-parse", "HEAD").trim() };
}

/** A copy of the environment whose PATH holds no `gh`, so the manual pull request path is deterministic. */
async function withoutGh(): Promise<NodeJS.ProcessEnv> {
	const empty = await tempDir("anvil-ship-empty-path-");
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (/^path$/i.test(key)) continue;
		env[key] = value;
	}
	env.PATH = empty;
	return env;
}

const FAKE_GH = `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (process.env.FAKE_GH_ARGS !== undefined) writeFileSync(process.env.FAKE_GH_ARGS, JSON.stringify(args), "utf8");
if (process.env.FAKE_GH_FAIL === "1") {
	process.stderr.write("not logged into any GitHub hosts\\n");
	process.exit(1);
}
process.stdout.write("https://github.com/example/anvil/pull/7\\n");
`;

/** A stand-in `gh` script: a runner that hands `gh` calls to node running the script and git calls to the real git. */
async function fakeGh(): Promise<{ runner: CommandRunner; argsFile: string }> {
	const dir = await tempDir("anvil-ship-gh-");
	const script = join(dir, "fake-gh.mjs");
	await writeFile(script, FAKE_GH, "utf8");
	const argsFile = join(dir, "args.json");
	const runner: CommandRunner = (command, args, options) =>
		command === "gh" ? runCommand(process.execPath, [script, ...args], options) : runCommand(command, args, options);
	return { runner, argsFile };
}

function delegationMessage(worktree: { name: string; path: string; branch: string }) {
	return {
		role: "toolResult" as const,
		toolCallId: "call-1",
		toolName: "delegate",
		content: [{ type: "text" as const, text: "finished" }],
		details: { name: worktree.name, path: worktree.path, branch: worktree.branch, stopReason: "stop" },
		isError: false,
		timestamp: Date.now(),
	};
}

describe("session worktrees", () => {
	it("creates a worktree from HEAD with a safe name derived from the session id, and keeps names unique", { timeout: 60_000 }, async () => {
		const { repo, head } = await repository();

		const worktree = await createSessionWorktree({ repo, sessionId: "3F2B1C4D-5E6F-7A8B-9C0D-1E2F3A4B5C6D" });
		expect(worktree.name).toBe("session-3f2b1c4d-5e6");
		expect(worktree.branch).toBe("anvil/session-3f2b1c4d-5e6");
		expect(worktree.path).toBe(join(repo, ".anvil", "worktrees", worktree.name));
		expect(worktree.base).toBe(head);
		expect(worktree.baseBranch).toBe("main");
		expect(await readFile(join(worktree.path, "a.txt"), "utf8")).toBe("one\ntwo\n");

		const second = await createSessionWorktree({ repo, sessionId: "3F2B1C4D-5E6F-7A8B-9C0D-1E2F3A4B5C6D" });
		expect(second.name).toBe("session-3f2b1c4d-5e6-2");
		expect(second.path).not.toBe(worktree.path);

		const named = await createSessionWorktree({ repo, sessionId: "ignored", name: "feature-x" });
		expect(named.branch).toBe("anvil/feature-x");
		await expect(createSessionWorktree({ repo, sessionId: "ignored", name: "feature-x" })).rejects.toThrow(/already exists/);
		await expect(createSessionWorktree({ repo, sessionId: "ignored", name: "Bad Name" })).rejects.toThrow(
			/Invalid worktree name/,
		);
	});

	it("reports staged, unstaged, untracked, renamed, deleted and binary changes with line counts", { timeout: 60_000 }, async () => {
		const { repo, head } = await repository();
		const worktree = await createSessionWorktree({ repo, sessionId: "s1", name: "changes" });
		expect(await worktreeStatus(worktree.path)).toEqual({ branch: "anvil/changes", base: head, changed: [], clean: true });

		await writeFile(join(worktree.path, "a.txt"), "one\nTWO\nthree\n", "utf8");
		await writeFile(join(worktree.path, "new.txt"), "first\nsecond", "utf8");
		await writeFile(join(worktree.path, "staged.txt"), "staged\n", "utf8");
		git(worktree.path, "add", "staged.txt");
		await writeFile(join(worktree.path, "blob.bin"), Buffer.from([0, 1, 2, 3]));
		await mkdir(join(worktree.path, "sub"), { recursive: true });
		await writeFile(join(worktree.path, "sub", "deep.txt"), "deep\n", "utf8");
		git(worktree.path, "mv", "old.txt", "kept.txt");
		await rm(join(worktree.path, "del.txt"));

		const status = await worktreeStatus(worktree.path);
		expect(status.branch).toBe("anvil/changes");
		expect(status.base).toBe(head);
		expect(status.clean).toBe(false);
		expect(status.changed).toEqual([
			{ path: "a.txt", status: "modified", added: 2, removed: 1 },
			{ path: "blob.bin", status: "untracked", added: 0, removed: 0 },
			{ path: "del.txt", status: "deleted", added: 0, removed: 1 },
			{ path: "kept.txt", status: "renamed", added: 0, removed: 0 },
			{ path: "new.txt", status: "untracked", added: 2, removed: 0 },
			{ path: "staged.txt", status: "added", added: 1, removed: 0 },
			{ path: "sub/deep.txt", status: "untracked", added: 1, removed: 0 },
		]);

		const commit = await commitWorktree(worktree.path, "change things");
		expect(commit.committed).toBe(true);
		expect(commit.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(commit.commit).toBe(git(worktree.path, "rev-parse", "HEAD").trim());
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("change things");

		const tracked = git(worktree.path, "ls-files").split(/\r?\n/);
		expect(tracked).toContain("new.txt");
		expect(tracked).toContain("sub/deep.txt");
		expect(tracked).toContain("kept.txt");
		expect(tracked).not.toContain("del.txt");

		expect(await commitWorktree(worktree.path, "nothing new")).toEqual({ committed: false });
		expect(await worktreeStatus(worktree.path)).toMatchObject({ branch: "anvil/changes", base: head, clean: true, changed: [] });
		await expect(commitWorktree(worktree.path, "   ")).rejects.toThrow(/commit message/);
	});

	it("pushes the branch to a local bare origin and reports a missing origin instead of throwing", { timeout: 60_000 }, async () => {
		const { repo, origin } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "s2", name: "push-me" });
		await writeFile(join(worktree.path, "b.txt"), "two\n", "utf8");
		const commit = await commitWorktree(worktree.path, "add b");

		expect(await pushWorktree(worktree.path, worktree.branch)).toEqual({ pushed: true });
		expect(git(origin as string, "rev-parse", `refs/heads/${worktree.branch}`).trim()).toBe(commit.commit);
		expect(git(worktree.path, "rev-parse", "--abbrev-ref", "@{u}").trim()).toBe(`origin/${worktree.branch}`);
		// A second push has nothing new to send and still succeeds.
		expect(await pushWorktree(worktree.path, worktree.branch)).toEqual({ pushed: true });

		const bareless = await repository();
		const lonely = await createSessionWorktree({ repo: bareless.repo, sessionId: "s3", name: "no-origin" });
		const failed = await pushWorktree(lonely.path, lonely.branch);
		expect(failed.pushed).toBe(false);
		expect(failed.error).toMatch(/git push -u origin anvil\/no-origin failed/);
	});
});

describe("pull requests", () => {
	it("returns the manual gh command when gh is not on PATH or cannot be started", { timeout: 60_000 }, async () => {
		const { repo } = await repository();
		const worktree = await createSessionWorktree({ repo, sessionId: "pr1", name: "manual" });

		const hidden = await openPullRequest(worktree.path, { title: "Add feature", env: await withoutGh() });
		expect(hidden.via).toBe("manual");
		if (hidden.via !== "manual") throw new Error("expected a manual pull request");
		expect(hidden.command).toBe('gh pr create --title "Add feature" --body "" --head anvil/manual --base main');
		expect(hidden.reason).toMatch(/gh could not be started/);

		const missing: CommandRunner = (command, args, options) =>
			command === "gh"
				? Promise.resolve({ code: null, stdout: "", stderr: "", error: "spawn gh ENOENT" })
				: runCommand(command, args, options);
		const injected = await openPullRequest(worktree.path, {
			title: 'Fix "quoted" $title',
			body: "line one\nline two",
			base: "develop",
			runner: missing,
		});
		expect(injected).toEqual({
			via: "manual",
			command: 'gh pr create --title "Fix \\"quoted\\" \\$title" --body "line one\nline two" --head anvil/manual --base develop',
			reason: "gh could not be started (spawn gh ENOENT)",
		});
	});

	it("opens the pull request with gh when available and falls back when gh refuses", { timeout: 60_000 }, async () => {
		const { repo } = await repository();
		const worktree = await createSessionWorktree({ repo, sessionId: "pr2", name: "with-gh" });
		const gh = await fakeGh();

		const opened = await openPullRequest(worktree.path, {
			title: "Add feature",
			body: "Body text",
			runner: gh.runner,
			env: { ...process.env, FAKE_GH_ARGS: gh.argsFile },
		});
		expect(opened).toEqual({ via: "gh", url: "https://github.com/example/anvil/pull/7" });
		expect(JSON.parse(await readFile(gh.argsFile, "utf8"))).toEqual([
			"pr",
			"create",
			"--title",
			"Add feature",
			"--body",
			"Body text",
			"--head",
			"anvil/with-gh",
			"--base",
			"main",
		]);

		const refused = await openPullRequest(worktree.path, {
			title: "Add feature",
			runner: gh.runner,
			env: { ...process.env, FAKE_GH_FAIL: "1" },
		});
		expect(refused).toEqual({
			via: "manual",
			command: 'gh pr create --title "Add feature" --body "" --head anvil/with-gh --base main',
			reason: "not logged into any GitHub hosts",
		});
	});
});

describe("shipWorktree", () => {
	it("changes nothing in a dry run and reports the commit, push and pull request it would make", { timeout: 60_000 }, async () => {
		const { repo, origin } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "ship1", name: "dry" });
		await writeFile(join(worktree.path, "b.txt"), "two\n", "utf8");
		const before = git(worktree.path, "rev-parse", "HEAD").trim();

		const report = await shipWorktree(worktree.path, { title: "Add b", dryRun: true, env: await withoutGh() });
		expect(report.dryRun).toBe(true);
		expect(report.committed).toBe(false);
		expect(report.pushed).toBe(false);
		expect(report.commit).toBeUndefined();
		expect(report.pullRequest).toBeUndefined();
		expect(report.status).toEqual({
			branch: "anvil/dry",
			base: before,
			changed: [{ path: "b.txt", status: "untracked", added: 1, removed: 0 }],
			clean: false,
		});
		expect(report.pullRequestCommand).toBe('gh pr create --title "Add b" --body "" --head anvil/dry --base main');
		expect(git(worktree.path, "rev-parse", "HEAD").trim()).toBe(before);
		expect((await worktreeStatus(worktree.path)).clean).toBe(false);
		expect(git(origin as string, "branch", "--list", "anvil/dry").trim()).toBe("");
	});

	it("commits, pushes and opens the pull request in one call, and stops after the commit with noPush", { timeout: 60_000 }, async () => {
		const { repo, origin } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "ship2", name: "one-call" });
		await writeFile(join(worktree.path, "b.txt"), "two\n", "utf8");
		const gh = await fakeGh();

		const report = await shipWorktree(worktree.path, {
			title: "Add b",
			message: "Add b file",
			runner: gh.runner,
			env: { ...process.env, FAKE_GH_ARGS: gh.argsFile },
		});
		expect(report.dryRun).toBe(false);
		expect(report.committed).toBe(true);
		expect(report.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(report.pushed).toBe(true);
		expect(report.pushError).toBeUndefined();
		expect(report.pullRequest).toEqual({ via: "gh", url: "https://github.com/example/anvil/pull/7" });
		expect(report.status.clean).toBe(false);
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("Add b file");
		expect(git(origin as string, "rev-parse", "refs/heads/anvil/one-call").trim()).toBe(report.commit);

		const pushedHead = git(origin as string, "rev-parse", "refs/heads/anvil/one-call").trim();
		await writeFile(join(worktree.path, "c.txt"), "three\n", "utf8");
		const local = await shipWorktree(worktree.path, { title: "Add c", noPush: true, env: await withoutGh() });
		expect(local.committed).toBe(true);
		expect(local.pushed).toBe(false);
		expect(local.pullRequest).toBeUndefined();
		expect(local.pullRequestCommand).toBeUndefined();
		expect(git(origin as string, "rev-parse", "refs/heads/anvil/one-call").trim()).toBe(pushedHead);
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("Add c");

		// A clean tree commits nothing; the push is a no-op and the fake-free gh lookup falls back to manual.
		const clean = await shipWorktree(worktree.path, { title: "Nothing left", env: await withoutGh() });
		expect(clean.committed).toBe(false);
		expect(clean.commit).toBeUndefined();
		expect(clean.pushed).toBe(true);
		expect(clean.pullRequest?.via).toBe("manual");
		expect(clean.pullRequestCommand).toBe('gh pr create --title "Nothing left" --body "" --head anvil/one-call --base main');
	});
});

describe("runShip", () => {
	it("ships the worktree a parent session recorded through its delegate result", { timeout: 60_000 }, async () => {
		const { repo, origin } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "parent", name: "session-flow" });
		await writeFile(join(worktree.path, "feature.txt"), "hello\n", "utf8");
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: repo,
			model: { provider: "mock", model: "mock" },
		});
		await session.appendMessage({ role: "user", content: "Add a feature file to the repo", timestamp: Date.now() });
		await session.appendMessage(delegationMessage(worktree));
		await session.flush();

		const lines: string[] = [];
		const result = await runShip({ cwd: repo, session: session.id, env: await withoutGh(), log: (line) => lines.push(line) });
		expect(result.source).toBe("session");
		expect(result.worktree).toBe(worktree.path);
		expect(result.session).toEqual({ id: session.id, file: session.file });
		expect(result.title).toBe("Add a feature file to the repo");
		expect(result.message).toBe("Add a feature file to the repo");
		expect(result.report.committed).toBe(true);
		expect(result.report.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(result.report.pushed).toBe(true);
		expect(result.report.pullRequest?.via).toBe("manual");
		expect(result.lines).toEqual(lines);
		expect(lines[0]).toBe(`worktree ${worktree.path} (branch anvil/session-flow)`);
		expect(lines).toContain(`committed ${(result.report.commit as string).slice(0, 7)} Add a feature file to the repo`);
		expect(lines).toContain("pushed anvil/session-flow");
		expect(lines.some((line) => line.startsWith("PR not opened: "))).toBe(true);
		expect(lines).toContain(
			'open one with: gh pr create --title "Add a feature file to the repo" --body "" --head anvil/session-flow --base main',
		);
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("Add a feature file to the repo");
		expect(git(origin as string, "rev-parse", "refs/heads/anvil/session-flow").trim()).toBe(result.report.commit);
		expect((await worktreeStatus(worktree.path)).clean).toBe(true);
	});

	it("ships the linked worktree a sub-session ran in, titled by the session title", { timeout: 60_000 }, async () => {
		const { repo } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "sub", name: "sub-flow" });
		await writeFile(join(worktree.path, "outside.txt"), "written\n", "utf8");
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: worktree.path,
			model: { provider: "acp", model: "fake" },
			title: "outside: fake - edit outside.txt",
		});
		await session.appendMessage({ role: "user", content: "edit outside.txt", timestamp: Date.now() });
		await session.flush();

		const result = await runShip({ cwd: repo, session: session.id, push: false, log: () => undefined });
		expect(result.source).toBe("session");
		expect(result.worktree).toBe(worktree.path);
		expect(result.title).toBe("outside: fake - edit outside.txt");
		expect(result.report.committed).toBe(true);
		expect(result.report.pushed).toBe(false);
		expect(result.lines).toContain("not pushing (--no-push)");
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("outside: fake - edit outside.txt");
	});

	it("falls back to the workspace root, saying so, when no worktree is recorded", { timeout: 60_000 }, async () => {
		const { repo } = await repository();
		await writeFile(join(repo, "README.md"), "hello\n", "utf8");
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: repo,
			model: { provider: "mock", model: "mock" },
			title: "Workspace edits",
		});
		await session.appendMessage({ role: "user", content: "edit the readme", timestamp: Date.now() });
		await session.flush();

		const lines: string[] = [];
		const result = await runShip({ cwd: repo, session: session.id, push: false, log: (line) => lines.push(line) });
		expect(result.source).toBe("workspace");
		expect(result.worktree).toBe(repo);
		expect(result.title).toBe("Workspace edits");
		expect(result.note).toBe(`session ${session.id} has no recorded worktree; using the workspace root ${repo}`);
		expect(lines).toContain(result.note);
		expect(result.report.committed).toBe(true);
		expect(git(repo, "log", "-1", "--pretty=%s").trim()).toBe("Workspace edits");
		expect(git(repo, "ls-files").split(/\r?\n/)).toContain("README.md");
		expect(git(repo, "status", "--porcelain").trim()).toBe("");

		// With no session at all the newest-session lookup finds nothing and the workspace root is still used.
		await writeFile(join(repo, "notes.txt"), "note\n", "utf8");
		const emptyDir = await tempDir("anvil-ship-no-sessions-");
		const noSession = await runShip({ cwd: repo, sessionDir: emptyDir, push: false, log: () => undefined });
		expect(noSession.source).toBe("workspace");
		expect(noSession.session).toBeUndefined();
		expect(noSession.note).toBe(`no session found in ${emptyDir}; using the workspace root ${repo}`);
		expect(noSession.title).toBe("Anvil changes");
		expect(noSession.report.committed).toBe(true);
		expect(git(repo, "log", "-1", "--pretty=%s").trim()).toBe("Anvil changes");
	});

	it("resolves an explicit worktree relative to cwd and takes the title from a named session", { timeout: 60_000 }, async () => {
		const { repo } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "explicit", name: "explicit-wt" });
		await writeFile(join(worktree.path, "e.txt"), "e\n", "utf8");
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: repo,
			model: { provider: "mock", model: "mock" },
			title: "Named session title",
		});
		await session.flush();

		const named = await runShip({
			cwd: repo,
			worktree: relative(repo, worktree.path),
			session: session.id,
			push: false,
			log: () => undefined,
		});
		expect(named.source).toBe("worktree");
		expect(named.worktree).toBe(worktree.path);
		expect(named.title).toBe("Named session title");
		expect(named.report.committed).toBe(true);

		// Without a session or title the fallback title is used, and a clean tree commits nothing.
		const fallback = await runShip({ cwd: repo, worktree: ".anvil/worktrees/explicit-wt", push: false, log: () => undefined });
		expect(fallback.source).toBe("worktree");
		expect(fallback.title).toBe("Anvil changes");
		expect(fallback.report.committed).toBe(false);
		expect(fallback.lines).toContain("nothing to commit (clean tree)");
	});

	it("prints the plan on a dry run without committing or pushing", { timeout: 60_000 }, async () => {
		const { repo, origin } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "dry-session", name: "dry-run" });
		await writeFile(join(worktree.path, "plan.txt"), "planned\n", "utf8");
		const before = git(worktree.path, "rev-parse", "HEAD").trim();

		const lines: string[] = [];
		const result = await runShip({
			cwd: repo,
			worktree: worktree.path,
			title: "Plan the work",
			dryRun: true,
			env: await withoutGh(),
			log: (line) => lines.push(line),
		});
		expect(result.report.dryRun).toBe(true);
		expect(result.report.committed).toBe(false);
		expect(result.report.pushed).toBe(false);
		expect(lines).toEqual([
			`worktree ${worktree.path} (branch anvil/dry-run)`,
			'dry run: would commit 1 file(s) (+1 -0) as "Plan the work"',
			"dry run: would push anvil/dry-run to origin",
			'dry run: would open a pull request: gh pr create --title "Plan the work" --body "" --head anvil/dry-run --base main',
		]);
		expect(git(worktree.path, "rev-parse", "HEAD").trim()).toBe(before);
		expect((await worktreeStatus(worktree.path)).clean).toBe(false);
		expect(git(origin as string, "branch", "--list", "anvil/dry-run").trim()).toBe("");
	});

	it("prints the pull request URL when gh works", { timeout: 60_000 }, async () => {
		const { repo } = await repository({ bare: true });
		const worktree = await createSessionWorktree({ repo, sessionId: "gh-session", name: "gh-run" });
		await writeFile(join(worktree.path, "g.txt"), "g\n", "utf8");
		const gh = await fakeGh();

		const result = await runShip({
			cwd: repo,
			worktree: worktree.path,
			title: "Open with gh",
			runner: gh.runner,
			env: { ...process.env, FAKE_GH_ARGS: gh.argsFile },
			log: () => undefined,
		});
		expect(result.report.pushed).toBe(true);
		expect(result.lines).toContain("PR https://github.com/example/anvil/pull/7");
		expect(JSON.parse(await readFile(gh.argsFile, "utf8"))).toEqual([
			"pr",
			"create",
			"--title",
			"Open with gh",
			"--body",
			"",
			"--head",
			"anvil/gh-run",
			"--base",
			"main",
		]);
	});

	it("reports a failed push without throwing and sets the exit code", { timeout: 60_000 }, async () => {
		const { repo } = await repository();
		const worktree = await createSessionWorktree({ repo, sessionId: "no-origin", name: "no-origin" });
		await writeFile(join(worktree.path, "x.txt"), "x\n", "utf8");
		const before = process.exitCode;
		try {
			const result = await runShip({
				cwd: repo,
				worktree: worktree.path,
				title: "No origin",
				env: await withoutGh(),
				log: () => undefined,
			});
			expect(result.report.committed).toBe(true);
			expect(result.report.pushed).toBe(false);
			expect(result.report.pullRequest).toBeUndefined();
			expect(result.lines.some((line) => line.startsWith("push failed: "))).toBe(true);
			expect(process.exitCode).toBe(1);
		} finally {
			process.exitCode = before;
		}
	});

	it("refuses a recorded worktree that is gone, a missing explicit worktree and a non-git workspace", { timeout: 60_000 }, async () => {
		const { repo } = await repository();
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: repo,
			model: { provider: "mock", model: "mock" },
		});
		await session.appendMessage({
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "delegate",
			content: [{ type: "text", text: "finished" }],
			details: { name: "gone", path: join(repo, ".anvil", "worktrees", "gone"), branch: "anvil/gone" },
			isError: false,
			timestamp: Date.now(),
		});
		await session.flush();
		await expect(runShip({ cwd: repo, session: session.id, log: () => undefined })).rejects.toThrow(
			/recorded worktree .*no longer exists on disk/,
		);
		await expect(runShip({ cwd: repo, worktree: ".anvil/worktrees/missing", log: () => undefined })).rejects.toThrow(
			/does not exist/,
		);

		const plain = await tempDir("anvil-ship-plain-");
		await expect(runShip({ cwd: plain, log: () => undefined })).rejects.toThrow(/is not a git repository/);
		expect(existsSync(join(repo, "a.txt"))).toBe(true);
	});
});
