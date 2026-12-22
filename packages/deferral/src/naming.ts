/**
 * Tool names as providers accept them: at most 64 characters of `[A-Za-z0-9_-]`. A name that breaks
 * that rule, or that another tool already owns, gets a hash suffix, so two tools never end up with
 * one name and a request is never refused for a name the kernel chose.
 */

import { createHash } from "node:crypto";

export const MAX_TOOL_NAME_LENGTH = 64;

const HASH_LENGTH = 8;

/**
 * `name` with everything a provider rejects replaced by `_`, cut to {@link MAX_TOOL_NAME_LENGTH}
 * with a hash of the original appended when it is too long or already taken.
 */
export function sanitizeToolName(name: string, isTaken: (candidate: string) => boolean = () => false): string {
	const clean = name.replace(/[^A-Za-z0-9_-]/g, "_");
	if (clean.length <= MAX_TOOL_NAME_LENGTH && !isTaken(clean)) return clean;
	const hash = createHash("sha256").update(name).digest("hex").slice(0, HASH_LENGTH);
	return `${clean.slice(0, MAX_TOOL_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}
