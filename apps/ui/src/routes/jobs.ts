/**
 * The work a workspace left running: the background jobs and their logs. The schedule the workspace
 * keeps lives in its own route module (`schedule.ts`).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { cancelJob, JobError, listJobs, readJob, readJobLog, viewOf } from "@anvil-agent/jobs";
import { HttpError, json } from "../http.ts";
import type { ApiContext } from "./context.ts";

const MAX_LOG = 512 * 1024;

export async function handleJobs(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/jobs" && req.method === "GET") {
		json(res, 200, await guard(() => listJobs(ctx.cwd)));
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
