/** An unknown JSON value as a record, so a handler can read the fields it knows. */
export function recordOf(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
