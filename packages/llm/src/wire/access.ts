/**
 * Runtime accessors for wire JSON, which arrives from clients and upstreams and is never trusted to
 * have the shape its protocol promises.
 */

export class WireFormatError extends Error {
	readonly status = 400;

	constructor(message: string) {
		super(message);
		this.name = "WireFormatError";
	}
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

export function asArray(value: unknown): unknown[] | undefined {
	return Array.isArray(value) ? value : undefined;
}

export function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

export function requireRecord(value: unknown, what: string): Record<string, unknown> {
	const record = asRecord(value);
	if (record === undefined) throw new WireFormatError(`${what} must be an object`);
	return record;
}

export function requireString(value: unknown, what: string): string {
	if (typeof value !== "string" || value.length === 0) throw new WireFormatError(`${what} must be a non-empty string`);
	return value;
}

export function requireArray(value: unknown, what: string): unknown[] {
	if (!Array.isArray(value)) throw new WireFormatError(`${what} must be an array`);
	return value;
}

/** A data URL's media type and base64 payload, or undefined for anything else. */
export function parseDataUrl(url: string): { mimeType: string; data: string } | undefined {
	const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
	return match === null ? undefined : { mimeType: match[1], data: match[2] };
}
