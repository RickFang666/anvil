/**
 * Pairing and the devices it trusts. Status and claim are reachable before a client has a
 * credential: status only says whether pairing is on, and claim trades a short single-use code for a
 * device token. Listing devices, revoking one and minting a fresh code all sit behind the auth gate.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { decodeId, HttpError, json, readJson } from "../http.ts";
import type { Pairing } from "../pairing.ts";

const PAIRING_OFF = "pairing is not enabled on this server; start it with `anvil ui --pair`";

/** The routes a client without a credential may call: the pairing status, and claiming a code. */
export async function handlePairPublic(
	pairing: Pairing | undefined,
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
): Promise<boolean> {
	if (url.pathname === "/api/pair/status" && req.method === "GET") {
		json(res, 200, pairing === undefined ? { pairing: false } : pairing.status());
		return true;
	}
	if (url.pathname === "/api/pair/claim" && req.method === "POST") {
		if (pairing === undefined) throw new HttpError(404, PAIRING_OFF);
		const body = await readJson(req);
		const code = body.code;
		if (typeof code !== "string" || code.trim().length === 0) throw new HttpError(400, "code is required");
		const name = body.name;
		if (name !== undefined && typeof name !== "string") throw new HttpError(400, "name must be a string");
		json(res, 201, await pairing.claim(code, name));
		return true;
	}
	return false;
}

/** The routes that need a credential: the paired devices, revoking one, and minting a fresh code. */
export async function handlePair(
	pairing: Pairing | undefined,
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
): Promise<boolean> {
	const path = url.pathname;
	const devicesRoute = path === "/api/devices" || path.startsWith("/api/devices/");
	const codeRoute = path === "/api/pair/code";
	if (!devicesRoute && !codeRoute) return false;
	if (pairing === undefined) throw new HttpError(404, PAIRING_OFF);
	if (path === "/api/devices" && req.method === "GET") {
		json(res, 200, { devices: pairing.list() });
		return true;
	}
	if (codeRoute && req.method === "POST") {
		json(res, 200, pairing.mintCode());
		return true;
	}
	const match = /^\/api\/devices\/([^/]+)$/.exec(path);
	if (match !== null && req.method === "DELETE") {
		const id = decodeId(match[1] ?? "");
		if (!(await pairing.revoke(id))) throw new HttpError(404, `no device ${id}`);
		json(res, 200, { ok: true });
		return true;
	}
	return false;
}
