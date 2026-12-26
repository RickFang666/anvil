/**
 * Remote pairing: a short single-use code that a phone types once in exchange for a token of its
 * own. Only the SHA-256 of each device token is kept, beside the device's id, name and timestamps,
 * in `.anvil/devices.json`; a revoked device is forgotten at once and stops working. Wrong codes are
 * counted per minute so a code cannot be guessed by the thousand.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { HttpError } from "./http.ts";

/** Letters and digits that cannot be confused with one another: no I, O, 0 or 1. */
export const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 8;
export const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
/** Wrong codes allowed inside one window before claims are refused with 429. */
export const PAIRING_MAX_FAILURES = 10;
export const PAIRING_FAILURE_WINDOW_MS = 60 * 1000;
/** How long lastSeenAt updates wait before they are written to disk. */
const LAST_SEEN_FLUSH_MS = 1000;
const NAME_LIMIT = 64;
const TOKEN_BYTES = 32;

export interface PairingOptions {
	/** How long a minted code stays valid. Default: 5 minutes. */
	ttlMs?: number;
	/** The clock the code and the failure window read. Default: `Date.now`. */
	now?: () => number;
	/** Where the paired devices are remembered. */
	devicesFile: string;
	logger?: (message: string) => void;
}

/** A code as the CLI prints it (`ABCD-EFGH`) and the moment it stops working. */
export interface PairingCode {
	code: string;
	expiresAt: number;
}

/** What a client may see of a paired device; the token hash never leaves the server. */
export interface PairedDevice {
	id: string;
	name: string;
	createdAt: number;
	lastSeenAt?: number;
}

interface StoredDevice extends PairedDevice {
	tokenHash: string;
}

function hashToken(token: string): string {
	return createHash("sha256").update(token, "utf-8").digest("hex");
}

/** `abcd efgh`, `ABCD-EFGH` and `ABCDEFGH` are the same code. */
export function normalizeCode(input: string): string {
	return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function sameCode(presented: string, expected: string): boolean {
	const left = Buffer.from(presented);
	const right = Buffer.from(expected);
	return left.length === right.length && timingSafeEqual(left, right);
}

function deviceName(raw: string | undefined): string {
	const cleaned = (raw ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_LIMIT);
	return cleaned.length === 0 ? "Phone" : cleaned;
}

function publicDevice(device: StoredDevice): PairedDevice {
	return {
		id: device.id,
		name: device.name,
		createdAt: device.createdAt,
		...(device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt }),
	};
}

/** Write beside the target and rename over it, so a crash never leaves half a devices file. */
async function writeAtomic(file: string, text: string): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	await writeFile(temp, text, { encoding: "utf-8", mode: 0o600 });
	try {
		await chmod(temp, 0o600);
	} catch {
		// Windows has no POSIX mode bits; the file is still only as open as its directory.
	}
	await rename(temp, file);
}

export class Pairing {
	readonly ttlMs: number;
	readonly devicesFile: string;
	private readonly now: () => number;
	private readonly logger: ((message: string) => void) | undefined;
	private readonly devices = new Map<string, StoredDevice>();
	private code: { value: string; expiresAt: number } | undefined;
	private failures: number[] = [];
	private writes: Promise<void> = Promise.resolve();
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private dirty = false;

	constructor(options: PairingOptions) {
		this.ttlMs = options.ttlMs ?? DEFAULT_PAIRING_TTL_MS;
		this.devicesFile = options.devicesFile;
		this.now = options.now ?? Date.now;
		this.logger = options.logger;
	}

	/** Reads the devices file; a missing one is an empty list and a corrupt one is reported and skipped. */
	async load(): Promise<void> {
		let text: string;
		try {
			text = await readFile(this.devicesFile, "utf-8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			throw error;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			this.logger?.(`ignoring the devices file at ${this.devicesFile}: it is not JSON`);
			return;
		}
		const list = typeof parsed === "object" && parsed !== null ? (parsed as { devices?: unknown }).devices : undefined;
		if (!Array.isArray(list)) {
			this.logger?.(`ignoring the devices file at ${this.devicesFile}: it lists no devices`);
			return;
		}
		for (const entry of list) {
			if (typeof entry !== "object" || entry === null) continue;
			const raw = entry as Record<string, unknown>;
			if (typeof raw.id !== "string" || raw.id === "") continue;
			if (typeof raw.tokenHash !== "string" || !/^[0-9a-f]{64}$/.test(raw.tokenHash)) continue;
			if (typeof raw.name !== "string" || typeof raw.createdAt !== "number" || !Number.isFinite(raw.createdAt)) continue;
			const device: StoredDevice = { id: raw.id, name: raw.name, createdAt: raw.createdAt, tokenHash: raw.tokenHash };
			if (typeof raw.lastSeenAt === "number" && Number.isFinite(raw.lastSeenAt)) device.lastSeenAt = raw.lastSeenAt;
			this.devices.set(device.id, device);
		}
	}

	/** The active code, if one is still valid: the moment it expires is all a client may know. */
	status(): { pairing: boolean; expiresAt?: number } {
		if (this.code !== undefined && this.now() < this.code.expiresAt) {
			return { pairing: true, expiresAt: this.code.expiresAt };
		}
		return { pairing: true };
	}

	/** Mints a fresh code, replacing whatever code was active. */
	mintCode(): PairingCode {
		const bytes = randomBytes(PAIRING_CODE_LENGTH);
		let raw = "";
		for (const byte of bytes) raw += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
		const expiresAt = this.now() + this.ttlMs;
		this.code = { value: raw, expiresAt };
		return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
	}

	/** Trades a code for a device token. The code is single-use; wrong codes are rate-limited. */
	async claim(input: string, name?: string): Promise<{ token: string; device: PairedDevice }> {
		const now = this.now();
		this.failures = this.failures.filter((at) => now - at < PAIRING_FAILURE_WINDOW_MS);
		if (this.failures.length >= PAIRING_MAX_FAILURES) {
			const first = this.failures[0] ?? now;
			const wait = Math.max(1, Math.ceil((first + PAIRING_FAILURE_WINDOW_MS - now) / 1000));
			throw new HttpError(429, `too many wrong pairing codes; try again in ${wait} second(s)`);
		}
		const fail = (message: string): never => {
			this.failures.push(now);
			throw new HttpError(401, message);
		};
		const active = this.code;
		if (active === undefined) {
			return fail("no pairing code is active; ask the server for a new one with POST /api/pair/code or restart it with --pair");
		}
		if (now >= active.expiresAt) {
			this.code = undefined;
			return fail("the pairing code has expired; ask the server for a new one");
		}
		if (!sameCode(normalizeCode(input), active.value)) return fail("wrong pairing code");

		const token = randomBytes(TOKEN_BYTES).toString("base64url");
		const device: StoredDevice = {
			id: randomUUID(),
			name: deviceName(name),
			createdAt: now,
			tokenHash: hashToken(token),
		};
		// The code is spent the moment it works: a second claim with it fails.
		this.code = undefined;
		this.failures = [];
		this.devices.set(device.id, device);
		try {
			await this.persist();
		} catch (error) {
			this.devices.delete(device.id);
			throw error;
		}
		this.logger?.(`paired device ${device.name} (${device.id})`);
		return { token, device: publicDevice(device) };
	}

	/** The device a bearer token belongs to, or undefined when no paired device has it. */
	verifyToken(token: string): PairedDevice | undefined {
		if (token.length === 0) return undefined;
		const presented = Buffer.from(hashToken(token), "hex");
		for (const device of this.devices.values()) {
			const expected = Buffer.from(device.tokenHash, "hex");
			if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) continue;
			device.lastSeenAt = this.now();
			this.scheduleFlush();
			return publicDevice(device);
		}
		return undefined;
	}

	list(): PairedDevice[] {
		return [...this.devices.values()].map(publicDevice).sort((left, right) => left.createdAt - right.createdAt);
	}

	/** Forgets a device at once: its token stops working before the next request is read. */
	async revoke(id: string): Promise<boolean> {
		if (!this.devices.delete(id)) return false;
		try {
			await this.persist();
		} catch (error) {
			this.logger?.(`could not save the devices file: ${error instanceof Error ? error.message : String(error)}`);
		}
		this.logger?.(`revoked device ${id}`);
		return true;
	}

	/** Writes what is pending and stops the debounce timer. */
	async close(): Promise<void> {
		if (this.flushTimer !== undefined) {
			clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
		if (this.dirty) {
			try {
				await this.persist();
			} catch (error) {
				this.logger?.(`could not save the devices file: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		await this.writes;
	}

	private scheduleFlush(): void {
		this.dirty = true;
		if (this.flushTimer !== undefined) return;
		this.flushTimer = setTimeout(() => {
			this.flushTimer = undefined;
			if (!this.dirty) return;
			void this.persist().catch((error: unknown) => {
				this.logger?.(`could not save the devices file: ${error instanceof Error ? error.message : String(error)}`);
			});
		}, LAST_SEEN_FLUSH_MS);
		this.flushTimer.unref?.();
	}

	/** Serialized so two writes never race for the same file; the newest state wins. */
	private persist(): Promise<void> {
		this.dirty = false;
		const text = `${JSON.stringify({ version: 1, devices: [...this.devices.values()] }, null, 2)}\n`;
		const write = this.writes.then(() => writeAtomic(this.devicesFile, text));
		this.writes = write.catch(() => undefined);
		return write;
	}
}
