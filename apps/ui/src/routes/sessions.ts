/**
 * What the control API reads from the sessions on disk: the list, a search across them, the events a
 * session keeps appending, and the todo list, the delegations and the usage its transcript holds.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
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
import { decodeId, HttpError, json, sendFrame, sseHead } from "../http.ts";
import type { ApiContext } from "./context.ts";

const TAIL_POLL_MS = 750;
const HEARTBEAT_MS = 15_000;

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
