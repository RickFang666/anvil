import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Session } from "@anvil-agent/session";
import { startUi, type UiServer } from "@anvil-agent/ui";
import { createSessionWorktree } from "@anvil-agent/worktrees";

const IDENTITY = ["-c", "user.name=Anvil Test", "-c", "user.email=test@anvil.invalid", "-c", "commit.gpgsign=false"];

// A throwaway fixture repository must not inherit the developer's injected git configuration.
for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_PARAMETERS"]) {
	delete process.env[key];
}

const uis: UiServer[] = [];
const created: string[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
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
 * A repository with one commit on `main`: `a.txt` and an `.anvil/.gitignore` that hides the session
 * and worktree directories the way an initialized project does. With `bare` a local bare repository
 * becomes `origin`, so pushes stay offline.
 */
async function repository(options: { bare?: boolean } = {}): Promise<{ repo: string; origin?: string }> {
	const repo = await tempDir("anvil-git-api-repo-");
	git(repo, "init", "-q", "-b", "main");
	git(repo, ...IDENTITY, "config", "user.name", "Anvil Test");
	git(repo, ...IDENTITY, "config", "user.email", "test@anvil.invalid");
	git(repo, ...IDENTITY, "config", "commit.gpgsign", "false");
	git(repo, ...IDENTITY, "config", "core.autocrlf", "false");
	await writeFile(join(repo, "a.txt"), "one\ntwo\n", "utf8");
	await mkdir(join(repo, ".anvil"), { recursive: true });
	await writeFile(join(repo, ".anvil", ".gitignore"), "sessions/\nworktrees/\n", "utf8");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "init");
	let origin: string | undefined;
	if (options.bare === true) {
		origin = await tempDir("anvil-git-api-origin-");
		git(origin, "init", "-q", "--bare");
		git(repo, "remote", "add", "origin", origin);
	}
	return { repo, ...(origin === undefined ? {} : { origin }) };
}

async function startGitUi(cwd: string): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		run: {
			cwd,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		},
	});
	uis.push(ui);
	return ui;
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function getJson<T = Record<string, any>>(url: string): Promise<T> {
	const response = await fetch(url);
	expect(response.status).toBe(200);
	return (await response.json()) as T;
}

async function postJson<T = Record<string, any>>(url: string, body: unknown): Promise<{ status: number; body: T }> {
	const response = await post(url, body);
	return { status: response.status, body: (await response.json()) as T };
}

/** The directory holding the `git` executable on PATH: a PATH with only it keeps git working and hides gh. */
function gitBinDir(): string {
	const lookup = process.platform === "win32" ? "where" : "which";
	const result = spawnSync(lookup, ["git"], { encoding: "utf8", windowsHide: true });
	const first = result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	if (first === undefined) throw new Error("git is not on PATH");
	return dirname(first);
}

/** Runs `fn` with PATH replaced, restoring the environment afterwards. */
async function withPath<T>(path: string, fn: () => Promise<T>): Promise<T> {
	vi.stubEnv("PATH", path);
	try {
		return await fn();
	} finally {
		vi.unstubAllEnvs();
	}
}

/**
 * Runs `fn` with a stand-in `gh` first on PATH: it prints `url` and writes the arguments it was
 * called with (one per line) to `argsFile`. On Windows plain spawn only finds `.exe` files, so the
 * stand-in is a copy of node (`gh.exe`) running an extensionless `pr` script from the directory gh
 * is started in; elsewhere it is a shell script.
 */
async function withFakeGh<T>(cwd: string, url: string, argsFile: string, fn: () => Promise<T>): Promise<T> {
	const bin = await tempDir("anvil-git-api-gh-");
	const extra: string[] = [];
	if (process.platform === "win32") {
		await copyFile(process.execPath, join(bin, "gh.exe"));
		const script = join(cwd, "pr");
		await writeFile(
			script,
			`const fs = require("node:fs");\n` +
				`if (process.env.FAKE_GH_ARGS) fs.writeFileSync(process.env.FAKE_GH_ARGS, process.argv.slice(2).join("\\n"), "utf8");\n` +
				`process.stdout.write(${JSON.stringify(`${url}\n`)});\n`,
			"utf8",
		);
		extra.push(script);
	} else {
		const script = join(bin, "gh");
		await writeFile(
			script,
			`#!/bin/sh\n` +
				`if [ -n "$FAKE_GH_ARGS" ]; then printf '%s\\n' "$@" > "$FAKE_GH_ARGS"; fi\n` +
				`printf '%s\\n' '${url}'\n`,
			"utf8",
		);
		await chmod(script, 0o755);
	}
	vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
	vi.stubEnv("FAKE_GH_ARGS", argsFile);
	try {
		return await fn();
	} finally {
		vi.unstubAllEnvs();
		for (const file of extra) await rm(file, { force: true }).catch(() => undefined);
	}
}

describe("the git routes", { timeout: 60_000 }, () => {
	it("reports the branch and changes of the workspace, commits them, and refuses an empty commit", async () => {
		const { repo } = await repository();
		const ui = await startGitUi(repo);

		expect(await getJson(`${ui.url}/api/git/status`)).toEqual({
			repo: true,
			root: repo,
			branch: "main",
			worktree: false,
			clean: true,
			changed: [],
		});

		await writeFile(join(repo, "a.txt"), "one\nTWO\nthree\n", "utf8");
		const dirty = await getJson(`${ui.url}/api/git/status`);
		expect(dirty).toMatchObject({ repo: true, root: repo, branch: "main", worktree: false, clean: false });
		expect(dirty.changed).toEqual([{ path: "a.txt", status: "modified", added: 2, removed: 1 }]);

		const missing = await postJson(`${ui.url}/api/git/commit`, {});
		expect(missing.status).toBe(400);
		const blank = await postJson(`${ui.url}/api/git/commit`, { message: "   " });
		expect(blank.status).toBe(400);
		expect(blank.body).toEqual({ error: "a commit message is required" });

		const committed = await postJson(`${ui.url}/api/git/commit`, { message: "change a" });
		expect(committed.status).toBe(200);
		expect(committed.body).toMatchObject({ ok: true, committed: true, branch: "main" });
		expect(committed.body.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(committed.body.commit).toBe(git(repo, "rev-parse", "HEAD").trim());
		expect(git(repo, "log", "-1", "--pretty=%s").trim()).toBe("change a");

		expect(await getJson(`${ui.url}/api/git/status`)).toEqual({
			repo: true,
			root: repo,
			branch: "main",
			worktree: false,
			clean: true,
			changed: [],
		});

		const again = await postJson(`${ui.url}/api/git/commit`, { message: "nothing new" });
		expect(again.status).toBe(400);
		expect(again.body).toEqual({ error: "nothing to commit" });
	});

	it("answers repo: false for a directory that is not a git repository", async () => {
		const plain = await tempDir("anvil-git-api-plain-");
		const ui = await startGitUi(plain);

		expect(await getJson(`${ui.url}/api/git/status`)).toEqual({ repo: false });
		const commit = await postJson(`${ui.url}/api/git/commit`, { message: "x" });
		expect(commit.status).toBe(400);
		const push = await postJson(`${ui.url}/api/git/push`, {});
		expect(push.status).toBe(200);
		expect(push.body).toMatchObject({ ok: false, pushed: false });
		expect(typeof push.body.error).toBe("string");
	});

	it("pushes the branch to origin and reports a failed push without throwing", async () => {
		const { repo, origin } = await repository({ bare: true });
		const ui = await startGitUi(repo);
		await writeFile(join(repo, "a.txt"), "one\ntwo\nthree\n", "utf8");
		expect((await postJson(`${ui.url}/api/git/commit`, { message: "change a" })).status).toBe(200);

		const pushed = await postJson(`${ui.url}/api/git/push`, {});
		expect(pushed.status).toBe(200);
		expect(pushed.body).toEqual({ ok: true, pushed: true, branch: "main" });
		expect(git(origin as string, "rev-parse", "refs/heads/main").trim()).toBe(git(repo, "rev-parse", "HEAD").trim());

		const lonely = await repository();
		const other = await startGitUi(lonely.repo);
		const failed = await postJson(`${other.url}/api/git/push`, {});
		expect(failed.status).toBe(200);
		expect(failed.body).toMatchObject({ ok: false, pushed: false, branch: "main" });
		expect(failed.body.error).toMatch(/git push -u origin main failed/);
	});

	it("opens a pull request with gh when it is on PATH, and falls back to the gh command otherwise", async () => {
		const { repo } = await repository();
		const ui = await startGitUi(repo);
		await writeFile(join(repo, "a.txt"), "one\ntwo\nthree\n", "utf8");

		// gh hidden: only the directory holding git stays on PATH.
		await withPath(gitBinDir(), async () => {
			const manual = await postJson(`${ui.url}/api/git/pr`, { title: "Add feature", body: "Body text" });
			expect(manual.status).toBe(200);
			expect(manual.body.ok).toBe(true);
			expect(manual.body.via).toBe("manual");
			expect(manual.body.command).toContain("gh pr create");
			expect(manual.body.command).toContain('--title "Add feature"');
			expect(manual.body.command).toContain('--body "Body text"');
			expect(manual.body.command).toContain("--head main");
			expect(typeof manual.body.reason).toBe("string");
			expect(manual.body.url).toBeUndefined();
		});

		// A fake gh on PATH answers with a pull request URL and receives the title, body and head.
		const argsFile = join(await tempDir("anvil-git-api-args-"), "args.txt");
		await withFakeGh(repo, "https://github.com/example/anvil/pull/7", argsFile, async () => {
			const opened = await postJson(`${ui.url}/api/git/pr`, { title: "Add feature", body: "Body text" });
			expect(opened.status).toBe(200);
			expect(opened.body).toEqual({ ok: true, via: "gh", url: "https://github.com/example/anvil/pull/7" });
		});
		const args = (await readFile(argsFile, "utf8")).split(/\r?\n/);
		expect(args).toContain("create");
		expect(args).toContain("--title");
		expect(args).toContain("Add feature");
		expect(args).toContain("--body");
		expect(args).toContain("Body text");
		expect(args).toContain("--head");
		expect(args).toContain("main");
	});

	it("passes the base branch and --draft to gh when asked, and mentions them in the manual command", async () => {
		const { repo } = await repository();
		const ui = await startGitUi(repo);
		await writeFile(join(repo, "a.txt"), "one\ntwo\nthree\n", "utf8");

		await withPath(gitBinDir(), async () => {
			const manual = await postJson(`${ui.url}/api/git/pr`, { title: "Draft feature", body: "WIP", base: "develop", draft: true });
			expect(manual.status).toBe(200);
			expect(manual.body.via).toBe("manual");
			expect(manual.body.command).toContain("--base develop");
			expect(manual.body.command).toContain("--draft");
		});

		const argsFile = join(await tempDir("anvil-git-api-args-"), "args.txt");
		await withFakeGh(repo, "https://github.com/example/anvil/pull/9", argsFile, async () => {
			const opened = await postJson(`${ui.url}/api/git/pr`, { title: "Draft feature", body: "WIP", base: "develop", draft: true });
			expect(opened.status).toBe(200);
			expect(opened.body).toEqual({ ok: true, via: "gh", url: "https://github.com/example/anvil/pull/9" });
		});
		const args = (await readFile(argsFile, "utf8")).split(/\r?\n/);
		expect(args).toContain("--base");
		expect(args).toContain("develop");
		expect(args).toContain("--draft");
	});

	it("reports the branch of the linked worktree a session ran in, commits there, and titles its pull request from the session", async () => {
		const { repo } = await repository();
		const worktree = await createSessionWorktree({ repo, sessionId: "s1", name: "feature" });
		const session = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: worktree.path,
			model: { provider: "mock", model: "mock" },
			title: "Add the feature",
		});
		await session.flush();
		const ui = await startGitUi(repo);

		expect(await getJson(`${ui.url}/api/git/status?session=${session.id}`)).toEqual({
			repo: true,
			root: worktree.path,
			branch: "anvil/feature",
			worktree: true,
			clean: true,
			changed: [],
		});
		// The workspace itself is still the main checkout.
		expect(await getJson(`${ui.url}/api/git/status`)).toMatchObject({ repo: true, root: repo, branch: "main", worktree: false });

		await writeFile(join(worktree.path, "feature.txt"), "hello\n", "utf8");
		const changed = await getJson(`${ui.url}/api/git/status?session=${session.id}`);
		expect(changed.changed).toEqual([{ path: "feature.txt", status: "untracked", added: 1, removed: 0 }]);

		const committed = await postJson(`${ui.url}/api/git/commit`, { message: "add feature", session: session.id });
		expect(committed.status).toBe(200);
		expect(committed.body).toMatchObject({ ok: true, committed: true, branch: "anvil/feature" });
		expect(git(worktree.path, "log", "-1", "--pretty=%s").trim()).toBe("add feature");
		expect(git(repo, "status", "--porcelain").trim()).toBe("");
		expect(git(repo, "log", "-1", "--pretty=%s").trim()).toBe("init");

		// Without an explicit title the pull request takes the session's title and targets main.
		await withPath(gitBinDir(), async () => {
			const manual = await postJson(`${ui.url}/api/git/pr`, { session: session.id });
			expect(manual.status).toBe(200);
			expect(manual.body.via).toBe("manual");
			expect(manual.body.command).toBe(
				'gh pr create --title "Add the feature" --body "" --head anvil/feature --base main',
			);
		});

		// A session without a title falls back to "Anvil changes"; a session that is not there is a 404.
		const untitled = await Session.create({
			dir: join(repo, ".anvil", "sessions"),
			cwd: worktree.path,
			model: { provider: "mock", model: "mock" },
		});
		await untitled.flush();
		await withPath(gitBinDir(), async () => {
			const manual = await postJson(`${ui.url}/api/git/pr`, { session: untitled.id });
			expect(manual.body.command).toContain('--title "Anvil changes"');
		});
		expect((await fetch(`${ui.url}/api/git/status?session=does-not-exist`)).status).toBe(404);
		expect((await post(`${ui.url}/api/git/commit`, { message: "x", session: "does-not-exist" })).status).toBe(404);
		expect((await post(`${ui.url}/api/git/push`, { session: "does-not-exist" })).status).toBe(404);
		expect((await post(`${ui.url}/api/git/pr`, { session: "does-not-exist" })).status).toBe(404);
	});
});

describe("GET /api/git/diff", { timeout: 60_000 }, () => {
	it("returns every uncommitted change with its patch: modified and untracked files", async () => {
		const { repo } = await repository();
		const ui = await startGitUi(repo);
		expect(await getJson(`${ui.url}/api/git/diff`)).toEqual({ repo: true, files: [] });

		await writeFile(join(repo, "a.txt"), "one\nTWO\nthree\n", "utf8");
		await writeFile(join(repo, "new.txt"), "hello\nworld\n", "utf8");

		const diff = await getJson(`${ui.url}/api/git/diff`);
		expect(diff.repo).toBe(true);
		const byPath = Object.fromEntries(diff.files.map((file: { path: string }) => [file.path, file]));
		expect(Object.keys(byPath).sort()).toEqual(["a.txt", "new.txt"]);
		expect(byPath["a.txt"]).toMatchObject({ status: "modified", added: 2, removed: 1, created: false, deleted: false });
		expect(byPath["a.txt"].patch).toContain("-two");
		expect(byPath["a.txt"].patch).toContain("+TWO");
		expect(byPath["a.txt"].patch).toContain("+three");
		expect(byPath["new.txt"]).toMatchObject({ status: "untracked", added: 2, removed: 0, created: true, deleted: false });
		expect(byPath["new.txt"].patch).toBe("--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\n");
	});

	it("reports a deleted file and answers repo: false outside a repository", async () => {
		const { repo } = await repository();
		const ui = await startGitUi(repo);
		await rm(join(repo, "a.txt"));

		const diff = await getJson(`${ui.url}/api/git/diff`);
		expect(diff.files).toHaveLength(1);
		expect(diff.files[0]).toMatchObject({ path: "a.txt", status: "deleted", deleted: true, created: false });
		expect(diff.files[0].patch).toContain("-one");

		const plain = await tempDir("anvil-git-api-plain-");
		const plainUi = await startGitUi(plain);
		expect(await getJson(`${plainUi.url}/api/git/diff`)).toEqual({ repo: false, files: [] });
	});
});
