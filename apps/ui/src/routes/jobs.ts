/**
 * The work a workspace left running and the work it scheduled: the jobs and their logs, and the
 * schedule with the moment each entry starts next.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { cancelJob, JobError, listJobs, readJob, readJobLog, viewOf } from "@anvil-agent/jobs";
import { isEnabled, nextRunAt, readSchedule, readScheduleState, ScheduleError } from "@anvil-agent/schedule";
import { HttpError, json } from "../http.ts";
import type { ApiContext } from "./context.ts";

const MAX_LOG = 512 * 1024;

export async function handleJobs(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/jobs" && req.method === "GET") {
		json(res, 200, await guard(() => listJobs(ctx.cwd)));
		return true;
	}
	if (path === "/api/schedule" && req.method === "GET") {
		await schedule(ctx, res);
		return true;
	}

	const match = /^\/api\/jobs\/([^/]+)(?:\/(log|cancel))?$/.exec(path);
	if (match === null) return false;
	const id = match[1] ?? "";
	const what = match[2];
	if (what === undefined) {
		if (req.method !== "GET") return false;
		json(res, 200, await guard(async () => viewOf(await readJob(ctx.cwd, id), ctx.cwd)));
		return true;
	}
	if (what === "log") {
		if (req.method !== "GET") return false;
		const log = await guard(() => readJobLog(ctx.cwd, id));
		json(res, 200, { log: log.length > MAX_LOG ? log.slice(-MAX_LOG) : log, truncated: log.length > MAX_LOG });
		return true;
	}
	if (req.method !== "POST") return false;
	json(res, 200, await guard(() => cancelJob(ctx.cwd, id)));
	return true;
}

async function schedule(ctx: ApiContext, res: ServerResponse): Promise<void> {
	try {
		const entries = await readSchedule(ctx.cwd);
		const state = await readScheduleState(ctx.cwd);
		const now = new Date();
		json(res, 200, {
			entries: entries.map((entry) => ({
				...entry,
				enabled: isEnabled(entry),
				nextRunAt: nextRunAt(entry, state[entry.id], now).toISOString(),
			})),
		});
	} catch (error) {
		if (error instanceof ScheduleError) throw new HttpError(400, error.message);
		throw error;
	}
}

/** A job that is not there is a 404, one that cannot be stopped a 409, and a name that is no id a 400. */
async function guard<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (!(error instanceof JobError)) throw error;
		const status = /is not a job id/.test(error.message) ? 400 : /already ended|is not running/.test(error.message) ? 409 : 404;
		throw new HttpError(status, error.message);
	}
}
