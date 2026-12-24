/**
 * The runs a workspace started and left to work on their own: one record and one log per job under
 * `.anvil/jobs`. A job is a detached process that runs a turn, writes how it ended into its own
 * record, and keeps its output in a log file, so a run can outlive the terminal that started it.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** How a job ended. A record that still says `running` while its process is gone reads as `lost`. */
export type JobStatus = "running" | "done" | "failed" | "cancelled";
export type JobState = JobStatus | "lost";

export interface JobRecord {
	id: string;
	prompt: string;
	/** The workspace whose `.anvil/jobs` holds the record. */
	cwd: string;
	pid: number;
	startedAt: string;
	endedAt?: string;
	status: JobStatus;
	exitCode?: number;
	sessionId?: string;
	sessionFile?: string;
	/** Why the run failed, when it did. */
	error?: string;
}

export interface JobView extends Omit<JobRecord, "status"> {
	status: JobState;
	/** Whether the job's process is still there. */
	alive: boolean;
	/** Where the job's output went. */
	log: string;
}

/** What a job writes when it ends. */
export interface JobEnd {
	status: Exclude<JobStatus, "running">;
	exitCode?: number;
	sessionId?: string;
	sessionFile?: string;
	error?: string;
}

export interface StartJobInput {
	cwd: string;
	prompt: string;
	/** The program that runs the job, and the arguments it is given. */
	command: string;
	args: readonly string[];
	env?: NodeJS.ProcessEnv;
	id?: string;
}

/** A job that cannot be started, read or stopped. */
export class JobError extends Error {}

const JOB_ID = /^job-\d{8}-\d{6}-[0-9a-f]{4}$/;

/** Where a workspace keeps its jobs. */
export function jobsDir(cwd: string): string {
	return join(cwd, ".anvil", "jobs");
}

export function jobFile(cwd: string, id: string): string {
	return join(jobsDir(cwd), `${id}.json`);
}

export function jobLog(cwd: string, id: string): string {
	return join(jobsDir(cwd), `${id}.log`);
}

/** A job id that sorts by the time it was minted: `job-20261224-083512-9f3a`. */
export function newJobId(now: Date = new Date()): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
	return `job-${stamp}-${randomBytes(2).toString("hex")}`;
}

function assertJobId(id: string): void {
	if (!JOB_ID.test(id)) throw new JobError(`job id "${id}" is not a job id (it looks like job-20261224-083512-9f3a)`);
}

/** Whether a process is still there. A process this user may not signal still counts as alive. */
export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function writeRecord(file: string, record: JobRecord): Promise<void> {
	// A reader must never see half a record, so the file is replaced in one step.
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, "utf8");
	await rename(temporary, file);
}

async function readRecord(file: string): Promise<JobRecord> {
	const text = await readFile(file, "utf8");
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new JobError(`job ${file} is not a job record`);
	}
	if (typeof parsed !== "object" || parsed === null || typeof (parsed as JobRecord).id !== "string") {
		throw new JobError(`job ${file} is not a job record`);
	}
	return parsed as JobRecord;
}

/**
 * A job starts before its record exists, so the record has a moment to appear; a job that ends
 * inside that moment waits for it instead of losing how it ended.
 */
async function readRecordWhenItAppears(file: string): Promise<JobRecord> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await readRecord(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (attempt === 50) throw new JobError(`job record ${file} never appeared`);
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
}

/** What a reader sees: a job that says it is running while its process is gone has been lost. */
export function viewOf(record: JobRecord, cwd: string): JobView {
	const alive = record.status === "running" && isAlive(record.pid);
	return {
		...record,
		status: record.status === "running" && !alive ? "lost" : record.status,
		alive,
		log: jobLog(cwd, record.id),
	};
}

/** Starts a detached process, records it, and leaves it to finish on its own. */
export async function startJob(input: StartJobInput): Promise<JobRecord> {
	const id = input.id ?? newJobId();
	assertJobId(id);
	await mkdir(jobsDir(input.cwd), { recursive: true });
	const log = await open(jobLog(input.cwd, id), "a");
	let pid: number | undefined;
	try {
		const child = spawn(input.command, [...input.args], {
			detached: true,
			stdio: ["ignore", log.fd, log.fd],
			env: input.env,
			windowsHide: true,
		});
		child.on("error", () => undefined);
		pid = child.pid;
		child.unref();
	} finally {
		await log.close();
	}
	if (pid === undefined) throw new JobError(`could not start a job with ${input.command}`);
	const record: JobRecord = {
		id,
		prompt: input.prompt,
		cwd: input.cwd,
		pid,
		startedAt: new Date().toISOString(),
		status: "running",
	};
	await writeRecord(jobFile(input.cwd, id), record);
	return record;
}

/** One job's record. */
export async function readJob(cwd: string, id: string): Promise<JobRecord> {
	assertJobId(id);
	const file = jobFile(cwd, id);
	try {
		return await readRecord(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		throw new JobError(`no job ${id} in ${jobsDir(cwd)}`);
	}
}

/** Every job of a workspace, newest first. */
export async function listJobs(cwd: string): Promise<JobView[]> {
	let entries: string[];
	try {
		entries = await readdir(jobsDir(cwd));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const records: JobRecord[] = [];
	for (const entry of entries.filter((name) => name.endsWith(".json")).sort()) {
		records.push(await readRecord(join(jobsDir(cwd), entry)));
	}
	records.sort((left, right) => right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id));
	return records.map((record) => viewOf(record, cwd));
}

/** How a job ended, written by the job itself. A job that was already stopped keeps that end. */
export async function finishJob(file: string, end: JobEnd): Promise<JobRecord> {
	const record = await readRecordWhenItAppears(file);
	if (record.status !== "running") return record;
	const next: JobRecord = { ...record, ...end, endedAt: new Date().toISOString() };
	await writeRecord(file, next);
	return next;
}

/** Ends a running job and everything it started. */
export async function cancelJob(cwd: string, id: string): Promise<JobRecord> {
	const record = await readJob(cwd, id);
	const view = viewOf(record, cwd);
	if (view.status !== "running") {
		throw new JobError(
			view.status === "lost" ? `job ${id} is not running: its process is gone` : `job ${id} already ended as ${view.status}`,
		);
	}
	await killTree(record.pid);
	const next: JobRecord = { ...record, status: "cancelled", endedAt: new Date().toISOString() };
	await writeRecord(jobFile(cwd, id), next);
	return next;
}

/** What a job printed, or nothing when it printed nothing. */
export async function readJobLog(cwd: string, id: string): Promise<string> {
	assertJobId(id);
	try {
		return await readFile(jobLog(cwd, id), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
		throw error;
	}
}

/** Stops a process and its children: a job's own sub-agents and outside agents go with it. */
export async function killTree(pid: number): Promise<void> {
	if (process.platform === "win32") {
		await new Promise<void>((resolve) => {
			const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
			child.once("error", () => resolve());
			child.once("close", () => resolve());
		});
		return;
	}
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			// It is already gone.
		}
	}
}
