/**
 * Delivering a worktree: what changed in it, a commit of those changes, a push of its branch to
 * origin, and a pull request through `gh` (or the command to run by hand when `gh` is missing or
 * refuses). Everything here is plain git, so a worktree can be shipped to any remote.
 */

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { branchExists, createWorktree, isValidName, listWorktrees, repoRoot, type Worktree } from "./worktrees.ts";

export interface CommandResult {
	/** Exit code, or null when the command could not be started at all. */
	code: number | null;
	stdout: string;
	stderr: string;
	/** Why the command could not be started, for example when the executable is not on PATH. */
	error?: string;
}

export interface CommandOptions {
	cwd: string;
	env?: NodeJS.ProcessEnv;
}

/** Runs one command; the default spawns it from PATH. Tests substitute a fake `gh` by wrapping this. */
export type CommandRunner = (command: string, args: readonly string[], options: CommandOptions) => Promise<CommandResult>;

/** Spawns a command without a shell and collects its output. A missing executable is a result, not a throw. */
export const runCommand: CommandRunner = (command, args, options) =>
	new Promise((resolvePromise) => {
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (result: CommandResult): void => {
			if (settled) return;
			settled = true;
			resolvePromise(result);
		};
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(command, [...args], {
				cwd: options.cwd,
				env: options.env ?? process.env,
				windowsHide: true,
			});
		} catch (error) {
			finish({ code: null, stdout, stderr, error: error instanceof Error ? error.message : String(error) });
			return;
		}
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf-8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf-8");
		});
		child.on("error", (error) => finish({ code: null, stdout, stderr, error: error.message }));
		child.on("close", (code) => finish({ code, stdout, stderr }));
	});

/** The most useful thing a failed command said: its stderr, or why it never started. */
function detail(result: CommandResult): string {
	const stderr = result.stderr.trim();
	if (stderr !== "") return stderr;
	if (result.error !== undefined) return result.error;
	return `exit code ${result.code ?? "unknown"}`;
}

async function git(dir: string, args: readonly string[], runner: CommandRunner = runCommand): Promise<string> {
	const result = await runner("git", args, { cwd: dir });
	if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${detail(result)}`);
	return result.stdout;
}

/** A path as the filesystem spells it: resolves symlinks and, on Windows, 8.3 short names. */
function canonicalPath(path: string): string {
	const resolved = resolve(path);
	try {
		return realpathSync.native(resolved);
	} catch {
		return resolved;
	}
}

function samePath(left: string, right: string): boolean {
	const a = canonicalPath(left);
	const b = canonicalPath(right);
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// ---------------------------------------------------------------------------------------------
// Creating a worktree for a session
// ---------------------------------------------------------------------------------------------

export interface CreateSessionWorktreeOptions {
	/** Any directory inside the repository the worktree is created from. */
	repo: string;
	/** The session the worktree is for; its id names the branch when `name` is absent. */
	sessionId: string;
	/** Explicit worktree name (the suffix of `anvil/<name>`). Default: derived from `sessionId`. */
	name?: string;
	/** Commit-ish the branch starts from. Default: `HEAD`. */
	base?: string;
	/** Directory that holds the checkouts. Default: `<repo root>/.anvil/worktrees`. */
	dir?: string;
}

export interface SessionWorktree extends Worktree {
	/** Commit the branch was created from. */
	base: string;
	/** Branch the base commit was taken from, when the base ref (HEAD counts) was a branch. */
	baseBranch?: string;
}

/** A worktree name derived from a session id: `session-<first letters of the id>`, safe for a branch. */
export function sessionWorktreeName(sessionId: string): string {
	const slug = sessionId
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 12)
		.replace(/-+$/g, "");
	return `session-${slug === "" ? "work" : slug}`;
}

async function taken(root: string, name: string): Promise<boolean> {
	if (await branchExists(root, name)) return true;
	return (await listWorktrees(root)).some((worktree) => worktree.name === name);
}

/**
 * Creates a worktree on an `anvil/<name>` branch for a session, named after the session id unless
 * `name` says otherwise. A derived name that is already taken gets a `-2`, `-3`, ... suffix.
 */
export async function createSessionWorktree(options: CreateSessionWorktreeOptions): Promise<SessionWorktree> {
	const root = await repoRoot(options.repo);
	const baseRef = options.base ?? "HEAD";
	const resolvedBase = await runCommand("git", ["rev-parse", "--verify", `${baseRef}^{commit}`], { cwd: root });
	if (resolvedBase.code !== 0) {
		throw new Error(`base "${baseRef}" is not a commit in ${root}: ${detail(resolvedBase)}`);
	}
	const base = resolvedBase.stdout.trim();
	const symbolic = (await git(root, ["rev-parse", "--symbolic-full-name", baseRef])).trim();
	const baseBranch = symbolic.startsWith("refs/heads/") ? symbolic.slice("refs/heads/".length) : undefined;

	let name: string;
	if (options.name !== undefined) {
		if (!isValidName(options.name)) {
			throw new Error(
				`Invalid worktree name "${options.name}": use letters, digits, dot, dash and underscore, starting with a letter or a digit.`,
			);
		}
		if (await taken(root, options.name)) throw new Error(`A worktree or branch named "${options.name}" already exists.`);
		name = options.name;
	} else {
		const preferred = sessionWorktreeName(options.sessionId);
		name = preferred;
		for (let index = 2; await taken(root, name); index++) name = `${preferred}-${index}`;
	}

	const worktree = await createWorktree({
		repo: root,
		name,
		...(options.base === undefined ? {} : { base: options.base }),
		...(options.dir === undefined ? {} : { dir: options.dir }),
	});
	return { ...worktree, base, ...(baseBranch === undefined ? {} : { baseBranch }) };
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted";

export interface WorktreeChange {
	/** Relative to the worktree root, with `/` separators; the new path for a rename. */
	path: string;
	status: ChangeStatus;
	added: number;
	removed: number;
}

export interface WorktreeStatus {
	/** Branch checked out in the worktree; empty when HEAD is detached. */
	branch: string;
	/** Commit the branch forked from, when the repository's main checkout is on a branch. */
	base?: string;
	/** Uncommitted changes, staged and unstaged alike, sorted by path. */
	changed: WorktreeChange[];
	clean: boolean;
}

export interface WorktreeStatusOptions {
	runner?: CommandRunner;
}

interface StatusEntry {
	path: string;
	status: ChangeStatus;
}

interface LineCounts {
	added: number;
	removed: number;
}

function classify(x: string, y: string): ChangeStatus {
	if (x === "?" && y === "?") return "untracked";
	if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "conflicted";
	if (x === "R" || y === "R") return "renamed";
	if (x === "C" || y === "C") return "copied";
	// A staged addition deleted again in the worktree (`AD`) is gone from the tree, so deletion wins.
	if (x === "D" || y === "D") return "deleted";
	if (x === "A") return "added";
	return "modified";
}

/** Parses `git status --porcelain -z`: `XY path\0`, and a rename or copy is followed by `old\0`. */
function parseStatus(output: string): StatusEntry[] {
	const tokens = output.split("\0");
	const entries: StatusEntry[] = [];
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.length < 4) continue;
		const x = token[0];
		const y = token[1];
		const status = classify(x, y);
		if (x === "R" || y === "R" || x === "C" || y === "C") index++; // The original path is the next token.
		entries.push({ path: token.slice(3), status });
	}
	return entries;
}

/** Parses `git diff --numstat -z`; a rename is `added\tremoved\t\0old\0new\0` and counts on the new path. */
function parseNumstat(output: string): Map<string, LineCounts> {
	const tokens = output.split("\0");
	const counts = new Map<string, LineCounts>();
	for (let index = 0; index < tokens.length; index++) {
		const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[index]);
		if (match === null) continue;
		let path = match[3];
		if (path === "") {
			path = tokens[index + 2] ?? "";
			index += 2;
			if (path === "") continue;
		}
		counts.set(path, {
			added: match[1] === "-" ? 0 : Number(match[1]),
			removed: match[2] === "-" ? 0 : Number(match[2]),
		});
	}
	return counts;
}

/** Lines a new file adds; binary content counts as zero, like git's own numstat. */
async function countLines(file: string): Promise<LineCounts> {
	let data: Buffer;
	try {
		data = await readFile(file);
	} catch {
		return { added: 0, removed: 0 };
	}
	if (data.includes(0)) return { added: 0, removed: 0 };
	const text = data.toString("utf-8");
	if (text === "") return { added: 0, removed: 0 };
	let lines = 0;
	for (const byte of data) if (byte === 10) lines++;
	if (!text.endsWith("\n")) lines++;
	return { added: lines, removed: 0 };
}

interface MainWorktree {
	path: string;
	branch?: string;
}

/** The repository's main checkout: the first worktree `git worktree list` reports. */
async function mainWorktreeOf(dir: string, runner: CommandRunner = runCommand): Promise<MainWorktree | undefined> {
	const listed = await runner("git", ["worktree", "list", "--porcelain"], { cwd: dir });
	if (listed.code !== 0) return undefined;
	const first = listed.stdout.split(/\r?\n\r?\n/).find((block) => block.trim() !== "");
	if (first === undefined) return undefined;
	const lines = first.split(/\r?\n/);
	const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
	if (path === undefined) return undefined;
	const branch = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
	return {
		path: canonicalPath(path),
		...(branch !== undefined && branch.startsWith("refs/heads/") ? { branch: branch.slice("refs/heads/".length) } : {}),
	};
}

/** The commit the worktree branched from: its merge-base with the branch the main checkout has checked out. */
async function baseOf(dir: string, runner: CommandRunner): Promise<string | undefined> {
	const main = await mainWorktreeOf(dir, runner);
	if (main?.branch === undefined || samePath(main.path, dir)) return undefined;
	const merged = await runner("git", ["merge-base", "HEAD", main.branch], { cwd: dir });
	if (merged.code !== 0) return undefined;
	const commit = merged.stdout.trim();
	return commit === "" ? undefined : commit;
}

/**
 * What changed in a worktree: its branch, the commit it forked from, and every uncommitted path
 * (staged, unstaged or untracked) with the lines it added and removed. A clean tree has no entries.
 */
export async function worktreeStatus(path: string, options: WorktreeStatusOptions = {}): Promise<WorktreeStatus> {
	const dir = resolve(path);
	const runner = options.runner ?? runCommand;
	const porcelain = await runner("git", ["status", "--porcelain", "-z", "-uall"], { cwd: dir });
	if (porcelain.code !== 0) throw new Error(`${dir} is not a git worktree: ${detail(porcelain)}`);
	const branch = (await git(dir, ["branch", "--show-current"], runner)).trim();
	const entries = parseStatus(porcelain.stdout);

	// `git diff HEAD` counts staged and unstaged changes to tracked files in one go; a repository
	// without commits yet has no HEAD, so the index and the worktree are counted apart there.
	const againstHead = await runner("git", ["diff", "HEAD", "--numstat", "-z"], { cwd: dir });
	const numstat =
		againstHead.code === 0
			? againstHead.stdout
			: (await git(dir, ["diff", "--cached", "--numstat", "-z"], runner)) +
				(await git(dir, ["diff", "--numstat", "-z"], runner));
	const counts = parseNumstat(numstat);

	const changed: WorktreeChange[] = [];
	for (const entry of entries) {
		let count = counts.get(entry.path);
		if (count === undefined) {
			// Untracked files are not in `git diff`; count their lines here.
			count = entry.status === "untracked" ? await countLines(join(dir, entry.path)) : { added: 0, removed: 0 };
		}
		changed.push({ path: entry.path, status: entry.status, added: count.added, removed: count.removed });
	}
	changed.sort((left, right) => left.path.localeCompare(right.path));

	const base = await baseOf(dir, runner);
	return { branch, ...(base === undefined ? {} : { base }), changed, clean: changed.length === 0 };
}

// ---------------------------------------------------------------------------------------------
// Commit and push
// ---------------------------------------------------------------------------------------------

export interface CommitResult {
	committed: boolean;
	/** Full hash of the commit this call made; absent when the tree was clean. */
	commit?: string;
}

export interface CommitOptions {
	runner?: CommandRunner;
}

/** Stages everything in the worktree and commits it; a clean tree commits nothing and says so. */
export async function commitWorktree(path: string, message: string, options: CommitOptions = {}): Promise<CommitResult> {
	const dir = resolve(path);
	const runner = options.runner ?? runCommand;
	if (message.trim() === "") throw new Error("a commit message is required");
	const status = await git(dir, ["status", "--porcelain"], runner);
	if (status.trim() === "") return { committed: false };
	await git(dir, ["add", "-A"], runner);
	await git(dir, ["commit", "-m", message], runner);
	const commit = (await git(dir, ["rev-parse", "HEAD"], runner)).trim();
	return { committed: true, commit };
}

export interface PushResult {
	pushed: boolean;
	/** Why the push failed; absent when it succeeded. */
	error?: string;
}

export interface PushOptions {
	/** Remote to push to. Default: `origin`. */
	remote?: string;
	runner?: CommandRunner;
}

/**
 * Pushes the branch to origin and makes it the branch's upstream. A failure (no origin, a rejected
 * push, no credentials) is reported in the result rather than thrown, so a caller can still say
 * what was committed.
 */
export async function pushWorktree(path: string, branch?: string, options: PushOptions = {}): Promise<PushResult> {
	const dir = resolve(path);
	const runner = options.runner ?? runCommand;
	const remote = options.remote ?? "origin";
	let target = branch;
	if (target === undefined || target === "") {
		const current = await runner("git", ["branch", "--show-current"], { cwd: dir });
		if (current.code !== 0) return { pushed: false, error: `cannot read the branch of ${dir}: ${detail(current)}` };
		target = current.stdout.trim();
	}
	if (target === "") return { pushed: false, error: "cannot push: HEAD is detached, so there is no branch to push" };
	if (target.startsWith("-")) return { pushed: false, error: `cannot push branch "${target}": a branch name cannot start with "-"` };
	// A missing credential must fail at once instead of waiting on a terminal that is not there.
	const env = { ...process.env, GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT ?? "0" };
	const result = await runner("git", ["push", "-u", remote, target], { cwd: dir, env });
	if (result.code === 0) return { pushed: true };
	return { pushed: false, error: `git push -u ${remote} ${target} failed: ${detail(result)}` };
}

// ---------------------------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------------------------

export interface PullRequestOptions {
	title: string;
	body?: string;
	/** Branch the pull request merges into. Default: the branch the repository's main checkout has checked out. */
	base?: string;
	/** Open the pull request as a draft. */
	draft?: boolean;
	/** Runs `gh`; defaults to spawning it from PATH. Tests inject a fake or wrap `runCommand`. */
	runner?: CommandRunner;
	/** Environment for the `gh` lookup only, so a test can hide gh by emptying PATH. Git keeps the real environment. */
	env?: NodeJS.ProcessEnv;
}

export type PullRequestResult =
	| { via: "gh"; url: string }
	| { via: "manual"; command: string; reason: string };

/** Quotes one argument so the command can be pasted into a shell. */
function quoteArg(value: string): string {
	if (/^[A-Za-z0-9._/-]+$/.test(value)) return value;
	const escaped = value.replace(/["\\$`]/g, (character) => `\\${character}`);
	return `"${escaped}"`;
}

/** The `gh pr create` command a person can run by hand for a branch. */
export function pullRequestCommand(options: {
	title: string;
	body?: string;
	head?: string;
	base?: string;
	draft?: boolean;
}): string {
	const parts = ["gh", "pr", "create", "--title", quoteArg(options.title), "--body", quoteArg(options.body ?? "")];
	if (options.head !== undefined && options.head !== "") parts.push("--head", quoteArg(options.head));
	if (options.base !== undefined && options.base !== "") parts.push("--base", quoteArg(options.base));
	if (options.draft === true) parts.push("--draft");
	return parts.join(" ");
}

async function currentBranch(dir: string, runner: CommandRunner): Promise<string | undefined> {
	const result = await runner("git", ["branch", "--show-current"], { cwd: dir });
	if (result.code !== 0) return undefined;
	const branch = result.stdout.trim();
	return branch === "" ? undefined : branch;
}

interface PullRequestPlan {
	branch?: string;
	base?: string;
	command: string;
}

async function planPullRequest(
	dir: string,
	options: { title: string; body?: string; base?: string; draft?: boolean },
	runner: CommandRunner,
): Promise<PullRequestPlan> {
	const branch = await currentBranch(dir, runner);
	const main = branch === undefined ? undefined : await mainWorktreeOf(dir, runner);
	const base = options.base ?? (main?.branch !== undefined && !samePath(main.path, dir) ? main.branch : undefined);
	const command = pullRequestCommand({
		title: options.title,
		...(options.body === undefined ? {} : { body: options.body }),
		...(branch === undefined ? {} : { head: branch }),
		...(base === undefined ? {} : { base }),
		...(options.draft === true ? { draft: true } : {}),
	});
	return { ...(branch === undefined ? {} : { branch }), ...(base === undefined ? {} : { base }), command };
}

/**
 * Opens a pull request for the branch checked out in the worktree with `gh pr create`. When `gh`
 * is missing, not logged in or refuses, this does not throw: it returns the `gh pr create` command
 * to run by hand and the reason `gh` was not used.
 */
export async function openPullRequest(path: string, options: PullRequestOptions): Promise<PullRequestResult> {
	const dir = resolve(path);
	const runner = options.runner ?? runCommand;
	const plan = await planPullRequest(dir, options, runner);
	if (plan.branch === undefined) {
		return {
			via: "manual",
			command: plan.command,
			reason: `${dir} has no branch checked out (detached HEAD or not a git worktree), so there is no head branch for a pull request`,
		};
	}
	const args = ["pr", "create", "--title", options.title, "--body", options.body ?? "", "--head", plan.branch];
	if (plan.base !== undefined) args.push("--base", plan.base);
	if (options.draft === true) args.push("--draft");
	const result = await runner("gh", args, { cwd: dir, env: options.env ?? process.env });
	if (result.code !== 0) {
		const reason = result.error !== undefined ? `gh could not be started (${result.error})` : detail(result);
		return { via: "manual", command: plan.command, reason };
	}
	const url = result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.findLast((line) => /^https?:\/\//.test(line));
	if (url === undefined) {
		return {
			via: "manual",
			command: plan.command,
			reason: `gh pr create printed no pull request URL: ${result.stdout.trim() || "(nothing)"}`,
		};
	}
	return { via: "gh", url };
}

// ---------------------------------------------------------------------------------------------
// One call: commit, push, open the pull request
// ---------------------------------------------------------------------------------------------

export interface ShipWorktreeOptions {
	/** Pull request title; also the default commit message. */
	title: string;
	/** Pull request body. Default: empty. */
	body?: string;
	/** Commit message. Default: the title. */
	message?: string;
	/** Pull request base branch. Default: the branch the repository's main checkout has checked out. */
	base?: string;
	/** Commit only: do not push and do not open a pull request. */
	noPush?: boolean;
	/** Change nothing; report the state so the caller can say what would happen. */
	dryRun?: boolean;
	/** Runs every git and gh command; defaults to spawning them from PATH. */
	runner?: CommandRunner;
	/** Environment for the `gh` lookup. */
	env?: NodeJS.ProcessEnv;
}

export interface ShipReport {
	/** Absolute path of the worktree. */
	path: string;
	/** Branch checked out in the worktree; empty when HEAD is detached. */
	branch: string;
	dryRun: boolean;
	/** The worktree as it was before anything was committed. */
	status: WorktreeStatus;
	committed: boolean;
	/** Full hash of the commit this call made. */
	commit?: string;
	pushed: boolean;
	pushError?: string;
	/** Absent when nothing was pushed (`noPush` or `dryRun`), the push failed, or no pull request was attempted. */
	pullRequest?: PullRequestResult;
	/** The `gh pr create` command: what a dry run would run, or what to run when `pullRequest.via` is `"manual"`. */
	pullRequestCommand?: string;
	/** Pull request title used. */
	title: string;
	/** Commit message used, or that a dry run would use. */
	message: string;
}

/**
 * Ships a worktree in one call: commits its changes when there are any, pushes the branch (unless
 * `noPush`), and opens a pull request (unless `noPush`). With `dryRun` nothing is changed and the
 * report says what would happen, including the pull request command.
 */
export async function shipWorktree(path: string, options: ShipWorktreeOptions): Promise<ShipReport> {
	const dir = resolve(path);
	const runner = options.runner ?? runCommand;
	const title = options.title.trim() === "" ? "Anvil changes" : options.title;
	const message = options.message ?? title;
	const status = await worktreeStatus(dir, { runner });
	const report: ShipReport = {
		path: dir,
		branch: status.branch,
		dryRun: options.dryRun === true,
		status,
		committed: false,
		pushed: false,
		title,
		message,
	};
	const prOptions = {
		title,
		...(options.body === undefined ? {} : { body: options.body }),
		...(options.base === undefined ? {} : { base: options.base }),
	};
	if (options.dryRun === true) {
		if (options.noPush !== true) {
			report.pullRequestCommand = (await planPullRequest(dir, prOptions, runner)).command;
		}
		return report;
	}

	if (!status.clean) {
		const committed = await commitWorktree(dir, message, { runner });
		report.committed = committed.committed;
		if (committed.commit !== undefined) report.commit = committed.commit;
	}
	if (options.noPush === true) return report;

	const pushed = await pushWorktree(dir, status.branch === "" ? undefined : status.branch, { runner });
	report.pushed = pushed.pushed;
	if (pushed.error !== undefined) report.pushError = pushed.error;
	if (!pushed.pushed) return report;

	const pullRequest = await openPullRequest(dir, {
		...prOptions,
		runner,
		...(options.env === undefined ? {} : { env: options.env }),
	});
	report.pullRequest = pullRequest;
	if (pullRequest.via === "manual") report.pullRequestCommand = pullRequest.command;
	return report;
}
