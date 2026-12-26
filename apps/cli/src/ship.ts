/**
 * `anvil ship`: deliver the work a session produced. Resolves the worktree the session recorded (a
 * delegation's worktree, or the linked worktree an outside or sub-agent session ran in), falls back
 * to the workspace root when the session recorded none, then commits, pushes and opens a pull
 * request — or prints the `gh pr create` command when `gh` is missing or refuses.
 */

import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { listSessions, loadExport, resolveSessionFile, type ExportedSession } from "@anvil-agent/session";
import { repoRoot, shipWorktree, worktreeStatus, type CommandRunner, type ShipReport } from "@anvil-agent/worktrees";

export interface ShipOptions {
	/** Workspace directory; the session directory defaults to `<cwd>/.anvil/sessions`. */
	cwd: string;
	/** Session id or file that recorded the worktree. Default: the newest session in the session directory. */
	session?: string;
	/** Worktree directory, resolved relative to `cwd`. Beats the worktree the session recorded. */
	worktree?: string;
	/** Commit message. Default: the title. */
	message?: string;
	/** Pull request title. Default: the session's title or first prompt, then "Anvil changes". */
	title?: string;
	/** Pull request base branch. Default: the branch of the repository's main checkout. */
	base?: string;
	/** Push and open the pull request. Default: true. */
	push?: boolean;
	/** Print what would happen without committing, pushing or opening anything. */
	dryRun?: boolean;
	/** Pull request body. */
	body?: string;
	/** Session directory. Default: `<cwd>/.anvil/sessions`. */
	sessionDir?: string;
	/** Runs every git and gh command; tests inject a fake gh or wrap `runCommand`. */
	runner?: CommandRunner;
	/** Environment for the `gh` lookup; tests hide gh by emptying PATH. */
	env?: NodeJS.ProcessEnv;
	/** Where the report lines go. Default: `console.log`. */
	log?: (line: string) => void;
}

export type ShipSource = "worktree" | "session" | "workspace";

export interface ShipResult {
	/** Absolute path of the worktree that was shipped. */
	worktree: string;
	/** How the worktree was chosen: the explicit path, the session's worktree, or the workspace root fallback. */
	source: ShipSource;
	/** Why the workspace root was used, when it was. */
	note?: string;
	session?: { id: string; file: string };
	title: string;
	message: string;
	report: ShipReport;
	/** The human report, line by line, as printed. */
	lines: string[];
}

interface ResolvedTarget {
	path: string;
	source: ShipSource;
	note?: string;
	session?: ExportedSession;
}

interface RecordedWorktree {
	path?: string;
	name?: string;
}

const TITLE_LIMIT = 72;

function oneLine(text: string): string {
	return text.replaceAll(/\s+/g, " ").trim();
}

/** The top-level directory of the checkout at `path`, or undefined when it is not a git worktree. */
async function worktreeRoot(path: string): Promise<string | undefined> {
	if (!existsSync(path)) return undefined;
	try {
		if (!(await stat(path)).isDirectory()) return undefined;
		return await repoRoot(path);
	} catch {
		return undefined;
	}
}

/** A linked worktree is a checkout beside the main one: `worktreeStatus` reports a base commit only there. */
async function isLinkedWorktree(path: string): Promise<boolean> {
	if ((await worktreeRoot(path)) === undefined) return false;
	try {
		return (await worktreeStatus(path)).base !== undefined;
	} catch {
		return false;
	}
}

async function newestSession(sessionDir: string): Promise<ExportedSession | undefined> {
	const newest = (await listSessions(sessionDir))[0];
	return newest === undefined ? undefined : await loadExport(newest.file, { events: false });
}

/** Every worktree a session's `delegate` results recorded, oldest first. */
function recordedWorktrees(session: ExportedSession): RecordedWorktree[] {
	const recorded: RecordedWorktree[] = [];
	for (const entry of session.entries) {
		if (entry.kind !== "message") continue;
		const message = entry.payload as { role?: unknown; toolName?: unknown; details?: unknown } | null;
		if (typeof message !== "object" || message === null) continue;
		if (message.role !== "toolResult" || message.toolName !== "delegate") continue;
		const details = (
			typeof message.details === "object" && message.details !== null ? message.details : {}
		) as Record<string, unknown>;
		const path = typeof details.path === "string" && details.path !== "" ? details.path : undefined;
		const name = typeof details.name === "string" && details.name !== "" ? details.name : undefined;
		if (path === undefined && name === undefined) continue;
		recorded.push({ ...(path === undefined ? {} : { path }), ...(name === undefined ? {} : { name }) });
	}
	return recorded;
}

/**
 * The worktree a session recorded: the newest `delegate` result whose worktree is still on disk.
 * Throws when a worktree was recorded but has since been removed, rather than falling back to the
 * workspace root and shipping something the session never touched.
 */
async function recordedWorktreeOf(session: ExportedSession): Promise<string | undefined> {
	const recorded = recordedWorktrees(session);
	const candidates: string[] = [];
	for (const entry of recorded) {
		if (entry.path !== undefined) candidates.push(resolve(session.cwd, entry.path));
		else if (entry.name !== undefined) {
			candidates.push(join((await worktreeRoot(session.cwd)) ?? session.cwd, ".anvil", "worktrees", entry.name));
		}
	}
	for (const candidate of candidates.toReversed()) {
		if ((await worktreeRoot(candidate)) !== undefined) return candidate;
	}
	if (candidates.length > 0) {
		throw new Error(
			`session ${session.id} recorded worktree ${candidates.at(-1)}, but it no longer exists on disk; pass --worktree <dir>`,
		);
	}
	return undefined;
}

async function resolveTarget(options: ShipOptions, cwd: string, sessionDir: string): Promise<ResolvedTarget> {
	const session =
		options.session !== undefined
			? await loadExport(await resolveSessionFile(sessionDir, options.session), { events: false })
			: options.worktree === undefined
				? await newestSession(sessionDir)
				: undefined;

	if (options.worktree !== undefined) {
		const path = resolve(cwd, options.worktree);
		if (!existsSync(path)) throw new Error(`worktree ${path} does not exist`);
		if ((await worktreeRoot(path)) === undefined) throw new Error(`${path} is not a git worktree`);
		return { path, source: "worktree", ...(session === undefined ? {} : { session }) };
	}

	if (session !== undefined) {
		const recorded = await recordedWorktreeOf(session);
		if (recorded !== undefined) return { path: recorded, source: "session", session };
		// An outside agent or sub-agent session records its worktree as its own workspace (meta.cwd).
		if (await isLinkedWorktree(session.cwd)) return { path: resolve(session.cwd), source: "session", session };
	}

	const root = await worktreeRoot(cwd);
	if (root !== undefined) {
		const reason = session === undefined ? `no session found in ${sessionDir}` : `session ${session.id} has no recorded worktree`;
		return {
			path: root,
			source: "workspace",
			note: `${reason}; using the workspace root ${root}`,
			...(session === undefined ? {} : { session }),
		};
	}
	throw new Error(
		session === undefined
			? `no session found in ${sessionDir} and ${cwd} is not a git repository; pass --worktree <dir>`
			: `session ${session.id} has no recorded worktree and ${cwd} is not a git repository; pass --worktree <dir>`,
	);
}

/** The session's title, else its first prompt, in one line and short enough for a pull request title. */
function titleOfSession(session: ExportedSession): string | undefined {
	const short = (text: string): string => (text.length > TITLE_LIMIT ? `${text.slice(0, TITLE_LIMIT - 1)}…` : text);
	const title = session.title === undefined ? "" : oneLine(session.title);
	if (title !== "") return short(title);
	for (const { message } of session.transcript) {
		if (message.role !== "user") continue;
		const text =
			typeof message.content === "string"
				? message.content
				: message.content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
		const line = oneLine(text);
		if (line !== "") return short(line);
	}
	return undefined;
}

function reportLines(target: ResolvedTarget, report: ShipReport, options: ShipOptions): string[] {
	const lines: string[] = [];
	const where = report.branch === "" ? "detached HEAD" : `branch ${report.branch}`;
	lines.push(`worktree ${report.path} (${where})`);
	if (target.note !== undefined) lines.push(target.note);
	const changed = report.status.changed;
	const added = changed.reduce((sum, entry) => sum + entry.added, 0);
	const removed = changed.reduce((sum, entry) => sum + entry.removed, 0);
	const message = oneLine(report.message);
	const noPush = options.push === false;
	if (report.dryRun) {
		if (changed.length === 0) lines.push("dry run: nothing to commit (clean tree)");
		else lines.push(`dry run: would commit ${changed.length} file(s) (+${added} -${removed}) as "${message}"`);
		if (noPush) {
			lines.push("dry run: would not push (--no-push)");
		} else {
			lines.push(
				report.branch === ""
					? "dry run: would push, but HEAD is detached"
					: `dry run: would push ${report.branch} to origin`,
			);
			if (report.pullRequestCommand !== undefined) {
				lines.push(`dry run: would open a pull request: ${report.pullRequestCommand}`);
			}
		}
		return lines;
	}
	lines.push(report.committed ? `committed ${(report.commit ?? "").slice(0, 7)} ${message}` : "nothing to commit (clean tree)");
	if (noPush) {
		lines.push("not pushing (--no-push)");
		return lines;
	}
	if (!report.pushed) {
		lines.push(`push failed: ${oneLine(report.pushError ?? "unknown error")}`);
		return lines;
	}
	lines.push(`pushed ${report.branch}`);
	const pr = report.pullRequest;
	if (pr === undefined) return lines;
	if (pr.via === "gh") {
		lines.push(`PR ${pr.url}`);
	} else {
		lines.push(`PR not opened: ${oneLine(pr.reason)}`);
		lines.push(`open one with: ${pr.command}`);
	}
	return lines;
}

/**
 * Ships the worktree of a session (or an explicit worktree, or the workspace root when the session
 * has none): commits, pushes and opens a pull request, printing a concise report. Returns the same
 * report as data; a failed push sets the process exit code and does not throw.
 */
export async function runShip(options: ShipOptions): Promise<ShipResult> {
	const cwd = resolve(options.cwd);
	const sessionDir = options.sessionDir === undefined ? join(cwd, ".anvil", "sessions") : resolve(options.sessionDir);
	const target = await resolveTarget(options, cwd, sessionDir);
	const explicitTitle = options.title === undefined ? undefined : options.title.trim();
	const title =
		(explicitTitle === undefined || explicitTitle === "" ? undefined : explicitTitle) ??
		(target.session === undefined ? undefined : titleOfSession(target.session)) ??
		"Anvil changes";
	const message = options.message ?? title;
	const report = await shipWorktree(target.path, {
		title,
		message,
		...(options.body === undefined ? {} : { body: options.body }),
		...(options.base === undefined ? {} : { base: options.base }),
		noPush: options.push === false,
		dryRun: options.dryRun === true,
		...(options.runner === undefined ? {} : { runner: options.runner }),
		...(options.env === undefined ? {} : { env: options.env }),
	});
	const lines = reportLines(target, report, options);
	const log = options.log ?? ((line: string) => console.log(line));
	for (const line of lines) log(line);
	if (!report.dryRun && !report.pushed && report.pushError !== undefined) process.exitCode = 1;
	return {
		worktree: report.path,
		source: target.source,
		...(target.note === undefined ? {} : { note: target.note }),
		...(target.session === undefined ? {} : { session: { id: target.session.id, file: target.session.file } }),
		title,
		message,
		report,
		lines,
	};
}
