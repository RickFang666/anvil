/**
 * What the control API shows of the gateway: whether it answers, the models it serves, what it spent
 * and the pool it routes over. Only these routes are proxied, and every one of them is a view the
 * gateway builds without an account's key or the command that refreshes it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson } from "../http.ts";
import type { ApiContext } from "./context.ts";

const UPSTREAM: Record<string, string> = {
	"/api/gateway/health": "/health",
	"/api/gateway/models": "/v1/models",
	"/api/gateway/usage": "/usage",
	"/api/gateway/pool": "/pool",
};

const TIMEOUT_MS = 5_000;

export async function handleGateway(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const upstream = UPSTREAM[url.pathname];
	if (upstream !== undefined) {
		if (req.method !== "GET") return false;
		await proxy(ctx, res, "GET", upstream);
		return true;
	}
	if (url.pathname === "/api/gateway/pool/refresh") {
		if (req.method !== "POST") return false;
		const body = await readJson(req);
		const id = body.id;
		if (id !== undefined && typeof id !== "string") throw new HttpError(400, "id must be a string");
		await proxy(ctx, res, "POST", id === undefined ? "/pool/refresh" : `/pool/refresh?id=${encodeURIComponent(id)}`);
		return true;
	}
	return false;
}

async function proxy(ctx: ApiContext, res: ServerResponse, method: "GET" | "POST", path: string): Promise<void> {
	const base = ctx.run.gatewayUrl;
	if (base === undefined) throw new HttpError(503, "this UI was started without a gateway");
	let response: Response;
	try {
		response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
			method,
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		throw new HttpError(502, `the gateway did not answer: ${error instanceof Error ? error.message : String(error)}`);
	}
	const text = await response.text();
	res.writeHead(response.status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(text.length === 0 ? "{}" : text);
}
