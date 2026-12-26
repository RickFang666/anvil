/**
 * The HTTP plumbing every route shares: one error that carries a status, a JSON body reader with a
 * limit, the writers for JSON, assets and server-sent events, and what a path segment may name.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

/** What a path segment may name: a session, a run, an approval or a question. */
export const ID = /^[A-Za-z0-9-]+$/;
export const BODY_LIMIT = 1_000_000;
export const CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

export class HttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/** The id a path segment names, or a 400 when the segment is not one. */
export function decodeId(raw: string): string {
	let id: string;
	try {
		id = decodeURIComponent(raw);
	} catch {
		throw new HttpError(400, "not an id");
	}
	if (!ID.test(id)) throw new HttpError(400, "not an id");
	return id;
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = chunk as Buffer;
		size += buffer.length;
		if (size > BODY_LIMIT) throw new HttpError(413, "the request body is too large");
		chunks.push(buffer);
	}
	const text = Buffer.concat(chunks).toString("utf-8");
	if (text.trim().length === 0) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new HttpError(400, "the request body is not JSON");
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new HttpError(400, "the request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

export function json(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.end(JSON.stringify(body));
}

export function asset(res: ServerResponse, contentType: string, body: string | Buffer): void {
	res.writeHead(200, {
		"content-type": contentType,
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
		"content-security-policy": CSP,
		"referrer-policy": "no-referrer",
	});
	res.end(body);
}

/** Opens a server-sent event stream. */
export function sseHead(res: ServerResponse): void {
	res.writeHead(200, {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-store, no-transform",
		connection: "keep-alive",
		"x-accel-buffering": "no",
	});
}

function payloadOf(data: unknown): string {
	try {
		return JSON.stringify(data ?? null);
	} catch {
		return JSON.stringify({ unserializable: true });
	}
}

export function send(res: ServerResponse, event: string, data: unknown): void {
	res.write(`event: ${event}\ndata: ${payloadOf(data)}\n\n`);
}

/** One frame of a stream a client may rejoin: the id is the sequence number it resumes from. */
export function sendFrame(res: ServerResponse, id: number, event: string, data: unknown): void {
	res.write(`id: ${id}\nevent: ${event}\ndata: ${payloadOf(data)}\n\n`);
}
