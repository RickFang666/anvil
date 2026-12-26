/**
 * The runs a project wants to happen on their own: one entry per scheduled prompt in
 * `.anvil/schedule.json`, and when each of them last started in `.anvil/schedule-state.json`.
 * An entry says how often it runs (`every`), what its turn is asked to do, and optionally which
 * model and permission mode that turn uses; `anvil schedule run` starts the entries that are due.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isPermissionMode } from "@anvil-agent/policy";

export interface ScheduleEntry {
	/** The name the entry is listed and removed by. */
	id: string;
	/** What the scheduled turn is asked to do. */
	prompt: string;
	/** How often it runs: `30s`, `15m`, `2h` or `1d`. */
	every: string;
	/** The model the scheduled turn runs on; the project's own when it names none. */
	model?: string;
	/** The permission mode of the scheduled turn; the project's own when it names none. */
	permission?: string;
	/** A disabled entry stays in the file and never starts. */
	enabled?: boolean;
}

/** When an entry last started, and the job that ran it. */
export interface ScheduleRun {
	at: string;
	jobId?: string;
}

/** What a workspace remembers about the runs its schedule already started, by entry id. */
export type ScheduleState = Record<string, ScheduleRun>;

/** A schedule that cannot be read or written. */
export class ScheduleError extends Error {}

const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const EVERY = /^(\d+)(s|m|h|d)$/;
const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const ENTRY_KEYS = ["id", "prompt", "every", "model", "permission", "enabled"] as const;

/** Where a workspace keeps its schedule. */
export function scheduleFile(cwd: string): string {
	return join(cwd, ".anvil", "schedule.json");
}

/** Where a workspace keeps what its schedule already started. */
export function scheduleStateFile(cwd: string): string {
	return join(cwd, ".anvil", "schedule-state.json");
}

/** How long an `every` asks for, in milliseconds. */
export function parseEvery(text: string): number {
	const match = EVERY.exec(text.trim());
	const amount = match?.[1] === undefined ? 0 : Number(match[1]);
	const unit = match?.[2] === undefined ? undefined : UNITS[match[2]];
	if (unit === undefined || amount === 0) {
		throw new ScheduleError(`"${text}" is not a duration; try 30s, 15m, 2h or 1d`);
	}
	return amount * unit;
}

/** One entry of a schedule file. `file` names the file in every error. */
function entryOf(value: unknown, file: string, index: number): ScheduleEntry {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new ScheduleError(`${file}: entry ${index + 1} is not an object`);
	}
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!ENTRY_KEYS.includes(key as (typeof ENTRY_KEYS)[number])) {
			throw new ScheduleError(`${file}: entry ${index + 1} has an unknown key "${key}"; known keys: ${ENTRY_KEYS.join(", ")}`);
		}
	}
	const id = record.id;
	if (typeof id !== "string" || !ENTRY_ID.test(id)) {
		throw new ScheduleError(`${file}: entry ${index + 1} needs an id of letters, digits, "-" and "_"`);
	}
	const prompt = record.prompt;
	if (typeof prompt !== "string" || prompt.trim() === "") {
		throw new ScheduleError(`${file}: entry "${id}" needs a prompt`);
	}
	const every = record.every;
	if (typeof every !== "string") throw new ScheduleError(`${file}: entry "${id}" needs an every`);
	try {
		parseEvery(every);
	} catch (error) {
		throw new ScheduleError(`${file}: entry "${id}": every ${error instanceof Error ? error.message : String(error)}`);
	}
	const model = record.model;
	if (model !== undefined && (typeof model !== "string" || model === "")) {
		throw new ScheduleError(`${file}: entry "${id}" has a model that is not a name`);
	}
	const permission = record.permission;
	if (permission !== undefined && (typeof permission !== "string" || !isPermissionMode(permission))) {
		throw new ScheduleError(
			`${file}: entry "${id}" has an unknown permission "${String(permission)}"; known modes: read-only, plan, approval-required, auto-edit, full-access`,
		);
	}
	const enabled = record.enabled;
	if (enabled !== undefined && typeof enabled !== "boolean") {
		throw new ScheduleError(`${file}: entry "${id}" has an enabled that is not true or false`);
	}
	return {
		id,
		prompt,
		every,
		...(model === undefined ? {} : { model }),
		...(permission === undefined ? {} : { permission }),
		...(enabled === undefined ? {} : { enabled }),
	};
}

/** Replaces a file in one step, so a reader never sees half of it. */
async function writeJson(file: string, value: unknown): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
	await rename(temporary, file);
}

/** The entries a workspace schedules. A workspace without the file has none. */
export async function readSchedule(cwd: string): Promise<ScheduleEntry[]> {
	const file = scheduleFile(cwd);
	let text: string;
	try {
		text = await readFile(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new ScheduleError(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new ScheduleError(`${file} is not JSON`);
	}
	const jobs = typeof parsed === "object" && parsed !== null ? (parsed as { jobs?: unknown }).jobs : undefined;
	if (!Array.isArray(jobs)) throw new ScheduleError(`${file} needs a "jobs" array`);
	const entries = jobs.map((value, index) => entryOf(value, file, index));
	const seen = new Set<string>();
	for (const entry of entries) {
		if (seen.has(entry.id)) throw new ScheduleError(`${file}: entry "${entry.id}" is listed twice`);
		seen.add(entry.id);
	}
	return entries;
}

/** Writes the whole schedule back. */
export async function writeSchedule(cwd: string, entries: readonly ScheduleEntry[]): Promise<void> {
	await writeJson(scheduleFile(cwd), { jobs: entries });
}

/** Adds an entry, refusing one that is already scheduled. */
export async function addScheduleEntry(cwd: string, entry: ScheduleEntry): Promise<ScheduleEntry[]> {
	const file = scheduleFile(cwd);
	const entries = await readSchedule(cwd);
	const next = entryOf(entry, file, entries.length);
	if (entries.some((existing) => existing.id === next.id)) {
		throw new ScheduleError(`${file}: entry "${next.id}" is already scheduled`);
	}
	const all = [...entries, next];
	await writeSchedule(cwd, all);
	return all;
}

/** Removes an entry, refusing one that is not there. */
export async function removeScheduleEntry(cwd: string, id: string): Promise<ScheduleEntry[]> {
	const file = scheduleFile(cwd);
	const entries = await readSchedule(cwd);
	const all = entries.filter((entry) => entry.id !== id);
	if (all.length === entries.length) throw new ScheduleError(`${file}: no entry "${id}"`);
	await writeSchedule(cwd, all);
	return all;
}

/** What a workspace remembers about the runs its schedule started. A workspace without the file has none. */
export async function readScheduleState(cwd: string): Promise<ScheduleState> {
	const file = scheduleStateFile(cwd);
	let text: string;
	try {
		text = await readFile(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw new ScheduleError(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new ScheduleError(`${file} is not JSON`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ScheduleError(`${file} is not a schedule state`);
	}
	const state: ScheduleState = {};
	for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
		const run = typeof value === "object" && value !== null ? (value as { at?: unknown; jobId?: unknown }) : {};
		if (typeof run.at !== "string" || Number.isNaN(Date.parse(run.at))) {
			throw new ScheduleError(`${file}: entry "${id}" has no time it ran at`);
		}
		state[id] = { at: run.at, ...(typeof run.jobId === "string" ? { jobId: run.jobId } : {}) };
	}
	return state;
}

/** Remembers that an entry started at `at`, as the job `jobId`. */
export async function recordScheduleRun(cwd: string, id: string, at: Date, jobId?: string): Promise<void> {
	const state = await readScheduleState(cwd);
	state[id] = { at: at.toISOString(), ...(jobId === undefined ? {} : { jobId }) };
	await writeJson(scheduleStateFile(cwd), state);
}

/** Whether an entry is switched on. An entry that says nothing is on. */
export function isEnabled(entry: ScheduleEntry): boolean {
	return entry.enabled !== false;
}

/** Whether an entry starts now: it never ran, or its last run is older than its `every`. */
export function isDue(entry: ScheduleEntry, last: ScheduleRun | undefined, now: Date): boolean {
	return last === undefined || now.getTime() - Date.parse(last.at) >= parseEvery(entry.every);
}

/** When an entry starts next: now when it never ran, and its last run plus `every` otherwise. */
export function nextRunAt(entry: ScheduleEntry, last: ScheduleRun | undefined, now: Date): Date {
	if (last === undefined) return now;
	return new Date(Date.parse(last.at) + parseEvery(entry.every));
}
