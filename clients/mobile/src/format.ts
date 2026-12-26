/** The message of anything that was thrown, for a banner. */
export function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** JSON as a screen shows it: indented, and cut where a screen stops being useful. */
export function pretty(value: unknown, limit = 4000): string {
	let text: string;
	try {
		text = JSON.stringify(value, null, 2) ?? "null";
	} catch {
		return "unserializable";
	}
	return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}

/** Long text cut to a size a phone renders in one Text node. */
export function clip(text: string, limit = 4000): string {
	return text.length > limit ? `${text.slice(0, limit)}\n…` : text;
}

export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	return `${Math.round(ms / 60_000)} min`;
}

export function relativeTime(at: number): string {
	const seconds = Math.round((Date.now() - at) / 1000);
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
	const days = Math.floor(seconds / 86_400);
	return days === 1 ? "yesterday" : `${days} days ago`;
}

export function formatTokens(count: number): string {
	if (count < 1000) return String(count);
	if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

/** Joins the parts of a subtitle that are present. */
export function joinParts(...parts: (string | undefined)[]): string | undefined {
	const present = parts.filter((part): part is string => part !== undefined && part !== "");
	return present.length === 0 ? undefined : present.join(" · ");
}
