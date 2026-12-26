/**
 * The git routes of the control API: what changed in the workspace or in a session's own checkout,
 * and the commit, push and pull request steps that deliver those changes. Every route works on the
 * workspace directory, or on the directory the named session ran in when the request names one.
 */

import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { resolveSessionFile, Session, SessionError } from "@anvil-agent/session";
import {
	commitWorktree,
	gitCommonDir,
	openPullRequest,
	pushWorktree,
	repoRoot,
	runCommand,
	worktreeStatus,
	type WorktreeStatus,
} from "@anvil-agent/worktrees";
import { decodeId, HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

/** What `GET /api/git/status` answers: the checkout's branch and uncommitted changes, or that there is none. */
export interface GitStatusView {
	repo: boolean;
	root?: string;
	branch?: string;
	worktree?: boolean;
	clean?: boolean;
	changed?: { path: string; status: string; added: number; removed: number }[];
}

/** One changed file with its unified patch, as `GET /api/git/diff` answers it. */
export interface GitDiffFileView {
	path: string;
	status: string;
	added: number;
	removed: number;
	patch: string;
	created: boolean;
	deleted: boolean;
}

/** What `GET /api/git/diff` answers: every uncommitted change with its patch, or that there is no repo. */
export interface GitDiffView {
	repo: boolean;
	files: GitDiffFileView[];
}

/** A unified patch for a file git does not track yet: every line added. */
function untrackedPatch(path: string, content: string): string {
	const body = content.endsWith("\n") ? content.slice(0, -1) : content;
	const lines = body === "" ? [] : body.split("\n");
	if (lines.length === 0) return `--- /dev/null\n+++ b/${path}\n`;
	return `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}\n`;
}

/** Every uncommitted change in a checkout with its unified patch, so a worktree run's review shows its diff. */
export async function diffOf(dir: string): Promise<GitDiffView> {
	const root = await repoRoot(dir).catch(() => undefined);
	if (root === undefined) return { repo: false, files: [] };
	const status = await worktreeStatus(root).catch(() => undefined);
	if (status === undefined) return { repo: false, files: [] };
	const files: GitDiffFileView[] = [];
	for (const change of status.changed) {
		let patch = "";
		if (change.status === "untracked") {
			try {
				const content = await readFile(join(root, change.path), "utf8");
				// A binary file has no text patch to show; its entry still counts in the change list.
				if (!content.includes("\u0000")) patch = untrackedPatch(change.path, content);
			} catch {
				patch = "";
			}
		} else {
			const result = await runCommand("git", ["diff", "HEAD", "--", change.path], { cwd: root }).catch(() => undefined);
			if (result !== undefined && result.code === 0) patch = result.stdout;
		}
		files.push({
			path: change.path,
			status: change.status,
			added: change.added,
			removed: change.removed,
			patch,
			created: change.status === "untracked",
			deleted: change.status === "deleted",
		});
	}
	return { repo: true, files };
}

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

/** A session id from a query parameter or a body field; an empty or missing value names no session. */
function sessionOf(value: unknown): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string") throw new HttpError(400, "session must be a session id");
	return decodeId(value);
}

/** The session a request names, opened from the project's session directory; missing is a 404. */
export async function openSession(ctx: ApiContext, id: string): Promise<Session> {
	try {
		return await Session.open(await resolveSessionFile(ctx.sessionDir, id));
	} catch (error) {
		if (error instanceof SessionError) throw new HttpError(404, error.message);
		throw error;
	}
}

/**
 * The directory a request works in: the directory the named session ran in (its worktree, for a
 * worktree run), or the workspace itself when the request names no session.
 */
export async function directoryFor(ctx: ApiContext, session: string | undefined): Promise<string> {
	if (session === undefined) return ctx.cwd;
	return (await openSession(ctx, session)).meta().cwd;
}

/** The checkout root of `dir`; a directory that is not inside a git repository is a 400. */
async function requireRepo(dir: string): Promise<string> {
	try {
		return await repoRoot(dir);
	} catch {
		throw new HttpError(400, "this workspace is not a git repository");
	}
}

/**
 * True when the checkout at `root` is a linked worktree rather than the repository's main checkout.
 * A linked worktree's shared git directory is the main checkout's `.git`, so its parent is the main root.
 */
async function isLinkedWorktree(root: string): Promise<boolean> {
	try {
		const common = await gitCommonDir(root);
		return basename(common) === ".git" && !samePath(dirname(common), root);
	} catch {
		return false;
	}
}

async function statusOf(dir: string): Promise<GitStatusView> {
	let root: string;
	try {
		root = await repoRoot(dir);
	} catch {
		return { repo: false };
	}
	let status: WorktreeStatus;
	try {
		status = await worktreeStatus(root);
	} catch {
		return { repo: false };
	}
	return {
		repo: true,
		root,
		branch: status.branch,
		worktree: await isLinkedWorktree(root),
		clean: status.clean,
		changed: status.changed.map((change) => ({
			path: change.path,
			status: change.status,
			added: change.added,
			removed: change.removed,
		})),
	};
}

export async function handleGit(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;

	if (path === "/api/git/status" && req.method === "GET") {
		const dir = await directoryFor(ctx, sessionOf(url.searchParams.get("session")));
		json(res, 200, await statusOf(dir));
		return true;
	}

	if (path === "/api/git/diff" && req.method === "GET") {
		const dir = await directoryFor(ctx, sessionOf(url.searchParams.get("session")));
		json(res, 200, await diffOf(dir));
		return true;
	}

	if (path === "/api/git/commit" && req.method === "POST") {
		const body = await readJson(req);
		const message = body.message;
		if (typeof message !== "string" || message.trim().length === 0) {
			throw new HttpError(400, "a commit message is required");
		}
		const dir = await directoryFor(ctx, sessionOf(body.session));
		const root = await requireRepo(dir);
		let result;
		try {
			result = await commitWorktree(root, message);
		} catch (error) {
			throw new HttpError(400, error instanceof Error ? error.message : String(error));
		}
		if (!result.committed) throw new HttpError(400, "nothing to commit");
		const status = await worktreeStatus(root).catch(() => undefined);
		json(res, 200, { ok: true, committed: true, commit: result.commit, branch: status?.branch ?? "" });
		return true;
	}

	if (path === "/api/git/push" && req.method === "POST") {
		const body = await readJson(req);
		const dir = await directoryFor(ctx, sessionOf(body.session));
		const root = await repoRoot(dir).catch(() => undefined);
		if (root === undefined) {
			json(res, 200, { ok: false, pushed: false, error: `${dir} is not a git repository` });
			return true;
		}
		// A push that fails (no origin, rejected, no credentials) is a result, never an exception.
		const result = await pushWorktree(root);
		const status = await worktreeStatus(root).catch(() => undefined);
		json(res, 200, {
			ok: result.pushed,
			pushed: result.pushed,
			...(status === undefined || status.branch === "" ? {} : { branch: status.branch }),
			...(result.error === undefined ? {} : { error: result.error }),
		});
		return true;
	}

	if (path === "/api/git/pr" && req.method === "POST") {
		const body = await readJson(req);
		const wantedTitle = optionalString(body.title, "title");
		const prBody = optionalString(body.body, "body");
		const base = optionalString(body.base, "base");
		const sessionId = sessionOf(body.session);
		let dir = ctx.cwd;
		let sessionTitle: string | undefined;
		if (sessionId !== undefined) {
			const meta = (await openSession(ctx, sessionId)).meta();
			dir = meta.cwd;
			sessionTitle = meta.title;
		}
		const title =
			wantedTitle !== undefined && wantedTitle.trim() !== ""
				? wantedTitle
				: sessionTitle !== undefined && sessionTitle.trim() !== ""
					? sessionTitle
					: "Anvil changes";
		const result = await openPullRequest(dir, {
			title,
			...(prBody === undefined ? {} : { body: prBody }),
			...(base === undefined || base.trim() === "" ? {} : { base }),
		});
		json(
			res,
			200,
			result.via === "gh"
				? { ok: true, via: "gh", url: result.url }
				: { ok: true, via: "manual", command: result.command, reason: result.reason },
		);
		return true;
	}

	return false;
}

function optionalString(value: unknown, name: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new HttpError(400, `${name} must be a string`);
	return value;
}
