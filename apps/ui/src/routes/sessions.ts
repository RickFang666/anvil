/**
 * What the control API reads from the sessions on disk: the list, a search across them, the events a
 * session keeps appending, and the todo list, the delegations and the usage its transcript holds.
 * It also renames a session, by appending a meta entry that carries the new title.
 */

import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionEntry, SessionMetaPayload } from "@anvil-agent/protocol";
import {
	eventFileFor,
	listDelegations,
	listSessions,
	pendingDelegations,
	readEvents,
	resolveSessionFile,
	searchSessions,
	Session,
	transcriptUsage,
} from "@anvil-agent/session";
import { todosFromMessages } from "@anvil-agent/todo";
import { decodeId, HttpError, json, readJson, sendFrame, sseHead } from "../http.ts";
import type { ApiContext } from "./context.ts";

const TAIL_POLL_MS = 750;
const HEARTBEAT_MS = 15_000;
/** Longest title a rename accepts, counted after trimming. */
const TITLE_MAX = 200;

export async function handleSessions(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/sessions") {
		if (req.method !== "GET") return false;
		const query = url.searchParams.get("q");
		if (query !== null && query.trim().length > 0) {
			json(res, 200, await searchSessions(ctx.sessionDir, query));
			return true;
		}
		json(res, 200, await listSessions(ctx.sessionDir));
		return true;
	}

	// `PATCH /api/sessions/:id` renames a session; `POST /api/sessions/:id/rename` is the same call
	// for transports that only send a body with POST.
	const rename = /^\/api\/sessions\/([^/]+)(\/rename)?$/.exec(path);
	if (rename !== null && (rename[2] === undefined ? req.method === "PATCH" : req.method === "POST")) {
		await renameSession(ctx, req, res, decodeId(rename[1] ?? ""));
		return true;
	}

	const match = /^\/api\/sessions\/([^/]+)\/(tail|todos|delegations|usage|transcript)$/.exec(path);
	if (match === null || req.method !== "GET") return false;
	const id = decodeId(match[1] ?? "");
	const what = match[2];
	const file = await resolveSessionFile(ctx.sessionDir, id);

	if (what === "tail") {
		tail(ctx, file, res, url);
		return true;
	}
	const session = await Session.open(file);
	if (what === "transcript") {
		// The branch as the file holds it: every entry with its id, so a client can rebuild the
		// conversation after a reload and point at the entry it wants to continue from.
		const entry = url.searchParams.get("entry");
		const meta = session.meta();
		json(res, 200, {
			id: session.id,
			file,
			...(meta.title === undefined ? {} : { title: meta.title }),
			cwd: meta.cwd,
			model: meta.model,
			leafId: session.leafId,
			entries: session.branch(entry === null || entry.length === 0 ? undefined : entry),
		});
		return true;
	}
	if (what === "todos") {
		json(res, 200, todosFromMessages(session.messages()));
		return true;
	}
	if (what === "usage") {
		json(res, 200, transcriptUsage(session.transcript()) ?? null);
		return true;
	}
	json(res, 200, {
		records: listDelegations(session.transcript()),
		pending: pendingDelegations(session.transcript()),
	});
	return true;
}

/**
 * Gives a session a new title. The file is append-only, so the change is a new meta entry on the
 * active branch: `Session.meta()` answers with the newest meta entry, which is the new title, and
 * the root entry that records the session's origin stays as it was. A session a run still holds is
 * refused, because the run's own session would keep appending off the leaf from before the rename
 * and leave the new meta entry off the active branch.
 */
async function renameSession(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
	const body = await readJson(req);
	const raw = body.title;
	if (typeof raw !== "string") throw new HttpError(400, "title must be a string");
	const title = raw.trim();
	if (title.length === 0) throw new HttpError(400, "title is required");
	if (title.length > TITLE_MAX) throw new HttpError(400, `title must be at most ${TITLE_MAX} characters`);

	const file = await resolveSessionFile(ctx.sessionDir, id);
	if (ctx.registry.busy(id) !== undefined) throw new HttpError(409, `session ${id} is working; rename it when the run ends`);
	const session = await Session.open(file);
	const entry: SessionEntry<SessionMetaPayload> = {
		id: randomUUID().replaceAll("-", "").slice(0, 8),
		parentId: session.leafId,
		kind: "meta",
		payload: { ...session.meta(), title },
		timestamp: Date.now(),
	};
	await appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");

	const summary = (await listSessions(ctx.sessionDir)).find((item) => item.id === session.id);
	if (summary === undefined) throw new HttpError(404, `no session ${id}`);
	json(res, 200, { session: summary });
}

/** The event log of a session as it grows: every event after `since`, until the client goes away. */
function tail(ctx: ApiContext, file: string, res: ServerResponse, url: URL): void {
	const sinceRaw = url.searchParams.get("since");
	const since = sinceRaw === null ? 0 : Number(sinceRaw);
	if (!Number.isInteger(since) || since < 0) throw new HttpError(400, "since must be a sequence number");
	const eventsFile = eventFileFor(file);
	sseHead(res);

	let sent = since;
	let stopped = false;
	let busy = false;
	const pump = async (): Promise<void> => {
		if (stopped || busy) return;
		busy = true;
		try {
			const events = await readEvents(eventsFile);
			for (const [index, event] of events.entries()) {
				if (stopped || index < sent) continue;
				sent = index + 1;
				sendFrame(res, index, "domain", event);
			}
		} catch (error) {
			ctx.logger?.(`tail ${eventsFile}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			busy = false;
		}
	};
	const poll = setInterval(() => void pump(), TAIL_POLL_MS);
	const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
	res.on("close", () => {
		stopped = true;
		clearInterval(poll);
		clearInterval(heartbeat);
	});
	void pump();
}
