/**
 * The checkpoints of a session: what its writes and edits recorded, what they changed, and the undo
 * that puts a file back the way it was.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
	checkpointDir,
	createCheckpointStore,
	diffCheckpoints,
	type CheckpointStore,
} from "@anvil-agent/checkpoints";
import { resolveSessionFile, Session } from "@anvil-agent/session";
import { decodeId, HttpError, json, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

export async function handleCheckpoints(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const path = url.pathname;
	if (path === "/api/checkpoints" && req.method === "GET") {
		json(res, 200, await (await storeOf(ctx, url.searchParams.get("session"))).list());
		return true;
	}
	if (path === "/api/checkpoints/diff" && req.method === "GET") {
		const store = await storeOf(ctx, url.searchParams.get("session"));
		json(res, 200, await diffCheckpoints(store, ctx.workspace));
		return true;
	}
	if (path === "/api/checkpoints/undo" && req.method === "POST") {
		const body = await readJson(req);
		const session = body.session;
		if (typeof session !== "string" || session.length === 0) throw new HttpError(400, "session is required");
		const id = body.id;
		if (id !== undefined && typeof id !== "string") throw new HttpError(400, "id must be a string");
		const undone = await (await storeOf(ctx, session)).undo(id);
		if (undone === undefined) throw new HttpError(404, "there is nothing to undo");
		json(res, 200, { undone });
		return true;
	}
	return false;
}

/** The checkpoint store of one session, which is the session's own id and not the name it was asked for by. */
async function storeOf(ctx: ApiContext, session: string | null): Promise<CheckpointStore> {
	if (session === null || session.length === 0) throw new HttpError(400, "session is required");
	const file = await resolveSessionFile(ctx.sessionDir, decodeId(session));
	const opened = await Session.open(file);
	return createCheckpointStore(checkpointDir(ctx.cwd, opened.id), ctx.workspace);
}
