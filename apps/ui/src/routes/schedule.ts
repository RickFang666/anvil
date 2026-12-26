/**
 * The schedule routes of the control API: list the prompts a workspace runs on its own, add one,
 * remove one, and switch one on or off. Entries live in `.anvil/schedule.json`; every response
 * lists them the way `GET /api/schedule` does, each with whether it is on and when it runs next.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
	addScheduleEntry,
	isEnabled,
	nextRunAt,
	readSchedule,
	readScheduleState,
	removeScheduleEntry,
	ScheduleError,
	type ScheduleEntry,
	writeSchedule,
} from "@anvil-agent/schedule";
import { HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

/** One entry as the API lists it: the stored entry, whether it is switched on, and its next run. */
export interface ScheduleEntryView extends ScheduleEntry {
	enabled: boolean;
	nextRunAt: string;
}

/** A schedule entry id: the same shape the schedule file accepts, including `_` which session ids never use. */
const ENTRY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function entryId(raw: string): string {
	let id: string;
	try {
		id = decodeURIComponent(raw);
	} catch {
		throw new HttpError(400, "not an id");
	}
	if (!ENTRY_ID.test(id)) throw new HttpError(400, "not a schedule entry id");
	return id;
}

/** Every entry of the schedule with its switch and the moment it starts next. */
async function scheduleView(ctx: ApiContext): Promise<{ entries: ScheduleEntryView[] }> {
	try {
		const entries = await readSchedule(ctx.cwd);
		const state = await readScheduleState(ctx.cwd);
		const now = new Date();
		return {
			entries: entries.map((entry) => ({
				...entry,
				enabled: isEnabled(entry),
				nextRunAt: nextRunAt(entry, state[entry.id], now).toISOString(),
			})),
		};
	} catch (error) {
		if (error instanceof ScheduleError) throw new HttpError(400, error.message);
		throw error;
	}
}

function scheduleError(error: unknown): never {
	if (error instanceof ScheduleError) throw new HttpError(400, error.message);
	throw error;
}

export async function handleSchedule(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;

	if (path === "/api/schedule") {
		if (req.method === "GET") {
			json(res, 200, await scheduleView(ctx));
			return true;
		}
		if (req.method === "POST") {
			const body = await readJson(req);
			// addScheduleEntry checks every field (id shape, prompt, every, model, permission, enabled)
			// and refuses a duplicate id; a ScheduleError is the caller's mistake, so it is a 400.
			const entry = {
				id: body.id,
				prompt: body.prompt,
				every: body.every,
				...(body.model === undefined ? {} : { model: body.model }),
				...(body.permission === undefined ? {} : { permission: body.permission }),
				...(body.enabled === undefined ? {} : { enabled: body.enabled }),
			} as ScheduleEntry;
			try {
				await addScheduleEntry(ctx.cwd, entry);
			} catch (error) {
				scheduleError(error);
			}
			json(res, 200, await scheduleView(ctx));
			return true;
		}
		return false;
	}

	const enabledMatch = /^\/api\/schedule\/([^/]+)\/enabled$/.exec(path);
	if (enabledMatch !== null && req.method === "POST") {
		const id = entryId(enabledMatch[1] ?? "");
		const body = await readJson(req);
		if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false");
		const enabled = body.enabled;
		try {
			const entries = await readSchedule(ctx.cwd);
			if (!entries.some((entry) => entry.id === id)) throw new HttpError(404, `no schedule entry "${id}"`);
			await writeSchedule(
				ctx.cwd,
				entries.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)),
			);
		} catch (error) {
			if (error instanceof HttpError) throw error;
			scheduleError(error);
		}
		json(res, 200, await scheduleView(ctx));
		return true;
	}

	const itemMatch = /^\/api\/schedule\/([^/]+)$/.exec(path);
	if (itemMatch !== null && req.method === "DELETE") {
		const id = entryId(itemMatch[1] ?? "");
		try {
			await removeScheduleEntry(ctx.cwd, id);
		} catch (error) {
			if (error instanceof ScheduleError) {
				throw new HttpError(/no entry/.test(error.message) ? 404 : 400, error.message);
			}
			throw error;
		}
		json(res, 200, await scheduleView(ctx));
		return true;
	}

	return false;
}
