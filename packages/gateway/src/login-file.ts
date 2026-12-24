/**
 * The tokens a gateway keeps for the accounts that signed in: one JSON file, written so that only
 * the person who owns it can read it. `anvil login <account>` writes it, and the gateway reads it at
 * start, reads it again for an account that has none, and rewrites it whenever a token is refreshed.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** What one signed-in account holds. */
export interface LoginRecord {
	accessToken: string;
	refreshToken?: string;
	/** Epoch milliseconds after which the access token stops working. */
	expiresAt?: number;
}

/** The tokens of every signed-in account, by account id. */
export type LoginRecords = Record<string, LoginRecord>;

function fail(file: string, message: string): never {
	throw new Error(`gateway tokens ${file}: ${message}`);
}

/** Windows editors write a byte order mark; JSON.parse does not accept one. */
function withoutBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function recordOf(value: unknown, id: string, file: string): LoginRecord {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		fail(file, `the token of "${id}" is not { accessToken, refreshToken?, expiresAt? }`);
	}
	const raw = value as Record<string, unknown>;
	if (typeof raw.accessToken !== "string" || raw.accessToken.length === 0) {
		fail(file, `the token of "${id}" has no accessToken`);
	}
	if (raw.refreshToken !== undefined && (typeof raw.refreshToken !== "string" || raw.refreshToken.length === 0)) {
		fail(file, `the token of "${id}" has a refreshToken that is not a non-empty string`);
	}
	if (raw.expiresAt !== undefined && (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt))) {
		fail(file, `the token of "${id}" has an expiresAt that is not a number`);
	}
	return {
		accessToken: raw.accessToken,
		...(raw.refreshToken === undefined ? {} : { refreshToken: raw.refreshToken as string }),
		...(raw.expiresAt === undefined ? {} : { expiresAt: raw.expiresAt as number }),
	};
}

/**
 * The tokens a JSON file describes:
 * `{ "tokens": { "<account>": { accessToken, refreshToken?, expiresAt? } } }`.
 */
export function parseLoginFile(text: string, file = "the token file"): LoginRecords {
	let parsed: unknown;
	try {
		parsed = JSON.parse(withoutBom(text));
	} catch {
		fail(file, "the file is not JSON");
	}
	const tokens = typeof parsed === "object" && parsed !== null ? (parsed as { tokens?: unknown }).tokens : undefined;
	if (typeof tokens !== "object" || tokens === null || Array.isArray(tokens)) {
		fail(file, 'expected a "tokens" object');
	}
	const records: LoginRecords = {};
	for (const [id, value] of Object.entries(tokens as Record<string, unknown>)) {
		records[id] = recordOf(value, id, file);
	}
	return records;
}

/** The tokens the file holds; a file that is not there yet holds none. */
export async function readLoginFile(file: string): Promise<LoginRecords> {
	try {
		return parseLoginFile(await readFile(file, "utf8"), file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

export async function writeLoginFile(file: string, tokens: LoginRecords): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify({ tokens }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

/** Keep one account's token in the file, leaving every other account's alone. */
export async function saveLoginRecord(file: string, id: string, record: LoginRecord | undefined): Promise<void> {
	const tokens = await readLoginFile(file);
	if (record === undefined) delete tokens[id];
	else tokens[id] = record;
	await writeLoginFile(file, tokens);
}
