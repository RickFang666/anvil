export interface SSEEvent {
	/** The `event:` field, when the frame has one. */
	event?: string;
	/** The `data:` field(s), joined with newlines. */
	data: string;
}

export function formatSSE(event: string | undefined, data: string): string {
	return `${event === undefined ? "" : `event: ${event}\n`}data: ${data}\n\n`;
}

function parseBlock(block: string): SSEEvent | undefined {
	let event: string | undefined;
	const data: string[] = [];
	for (const line of block.split("\n")) {
		if (line.length === 0 || line.startsWith(":")) continue;
		if (line.startsWith("event:")) event = line.slice(6).trim();
		else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
	}
	if (data.length === 0) return undefined;
	return { event, data: data.join("\n") };
}

/** Parse a byte stream of Server-Sent Events into frames, one at a time. */
export async function* parseSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
			let boundary = buffer.indexOf("\n\n");
			while (boundary !== -1) {
				const parsed = parseBlock(buffer.slice(0, boundary));
				buffer = buffer.slice(boundary + 2);
				if (parsed !== undefined) yield parsed;
				boundary = buffer.indexOf("\n\n");
			}
		}
		buffer += decoder.decode();
		const parsed = parseBlock(buffer);
		if (parsed !== undefined) yield parsed;
	} finally {
		reader.releaseLock();
	}
}

/** Parse one frame's data as JSON; undefined for `[DONE]` markers and malformed payloads. */
export function parseSSEData(event: SSEEvent): Record<string, unknown> | undefined {
	const data = event.data.trim();
	if (data.length === 0 || data === "[DONE]") return undefined;
	try {
		const parsed: unknown = JSON.parse(data);
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}
