/**
 * Server-sent events as they arrive: the parser turns the text of a stream into whole frames and
 * keeps what a chunk cut in half until the rest of it comes.
 */

/** One event of a stream: the id the server gave it, its name and its data. */
export interface SseFrame {
	/** The sequence the server numbered the frame with, or -1 when it gave none. */
	id: number;
	event: string;
	data: string;
}

/** Reads a stream chunk by chunk. */
export class SseParser {
	#rest = "";
	#id: number | undefined;
	#event: string | undefined;
	#data: string[] = [];

	/** Feeds the next piece of the stream and answers the frames it completed. */
	push(chunk: string): SseFrame[] {
		this.#rest += chunk;
		const frames: SseFrame[] = [];
		for (;;) {
			const end = this.#rest.indexOf("\n");
			if (end < 0) break;
			let line = this.#rest.slice(0, end);
			this.#rest = this.#rest.slice(end + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (line.length === 0) {
				const frame = this.#take();
				if (frame !== undefined) frames.push(frame);
				continue;
			}
			// A line that starts with a colon is a comment: the heartbeat of a stream that is idle.
			if (line.startsWith(":")) continue;
			const colon = line.indexOf(":");
			const field = colon < 0 ? line : line.slice(0, colon);
			const raw = colon < 0 ? "" : line.slice(colon + 1);
			const value = raw.startsWith(" ") ? raw.slice(1) : raw;
			if (field === "data") {
				this.#data.push(value);
			} else if (field === "event") {
				this.#event = value;
			} else if (field === "id") {
				const id = value.length === 0 ? Number.NaN : Number(value);
				this.#id = Number.isInteger(id) ? id : undefined;
			}
		}
		return frames;
	}

	/** Whether a frame is still half read. */
	get partial(): boolean {
		return this.#rest.length > 0 || this.#data.length > 0;
	}

	/** Ends the frame the last blank line opened, when it carries data. */
	#take(): SseFrame | undefined {
		const frame: SseFrame | undefined =
			this.#data.length === 0
				? undefined
				: { id: this.#id ?? -1, event: this.#event ?? "message", data: this.#data.join("\n") };
		this.#id = undefined;
		this.#event = undefined;
		this.#data = [];
		return frame;
	}
}
