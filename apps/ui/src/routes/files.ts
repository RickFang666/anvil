/**
 * The workspace as a client sees it: one directory listing and one text file, both resolved through
 * the workspace so no path leaves its root. The directories a build or a repository keeps are left
 * out, and a file that is not text or is too large is refused rather than sent.
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, json } from "../http.ts";
import type { ApiContext } from "./context.ts";

const SKIPPED = new Set([".git", "node_modules", "dist"]);
const MAX_ENTRIES = 500;
const MAX_FILE_BYTES = 512 * 1024;

export async function handleFiles(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	if (req.method !== "GET") return false;
	if (url.pathname === "/api/files") {
		await list(ctx, res, url.searchParams.get("path") ?? ".");
		return true;
	}
	if (url.pathname === "/api/file") {
		await read(ctx, res, url.searchParams.get("path"));
		return true;
	}
	return false;
}

function inside(ctx: ApiContext, requested: string): string {
	try {
		return ctx.workspace.assertInside(requested);
	} catch {
		throw new HttpError(400, `${requested} is outside the workspace`);
	}
}

async function list(ctx: ApiContext, res: ServerResponse, requested: string): Promise<void> {
	const dir = inside(ctx, requested);
	let found;
	try {
		found = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") throw new HttpError(404, `no directory ${requested}`);
		if (code === "ENOTDIR") throw new HttpError(400, `${requested} is not a directory`);
		throw error;
	}

	const visible = found.filter((entry) => !SKIPPED.has(entry.name)).slice(0, MAX_ENTRIES);
	const entries = await Promise.all(
		visible.map(async (entry) => {
			const kind = entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other";
			if (kind === "other") return { name: entry.name, kind };
			const info = await stat(join(dir, entry.name)).catch(() => undefined);
			return {
				name: entry.name,
				kind,
				...(info === undefined ? {} : { size: info.size, mtime: info.mtimeMs }),
			};
		}),
	);
	entries.sort((left, right) => (left.kind === right.kind ? left.name.localeCompare(right.name) : left.kind === "dir" ? -1 : 1));
	json(res, 200, { path: ctx.workspace.relative(dir), entries, truncated: found.length > MAX_ENTRIES });
}

async function read(ctx: ApiContext, res: ServerResponse, requested: string | null): Promise<void> {
	if (requested === null || requested.length === 0) throw new HttpError(400, "path is required");
	const file = inside(ctx, requested);
	const info = await stat(file).catch(() => undefined);
	if (info === undefined) throw new HttpError(404, `no file ${requested}`);
	if (!info.isFile()) throw new HttpError(400, `${requested} is not a file`);
	if (info.size > MAX_FILE_BYTES) throw new HttpError(413, `${requested} is larger than ${MAX_FILE_BYTES} bytes`);
	const buffer = await readFile(file);
	if (buffer.includes(0)) throw new HttpError(415, `${requested} is not a text file`);
	json(res, 200, { path: ctx.workspace.relative(file), text: buffer.toString("utf-8"), size: info.size, mtime: info.mtimeMs });
}
