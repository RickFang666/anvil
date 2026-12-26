/**
 * How a client reaches the control API: one request that answers with JSON, and one stream of
 * server-sent events a client may rejoin. A desktop shell or a phone can hand in a transport of
 * its own, so the client never depends on the fetch of the page it runs in.
 */

import { SseParser, type SseFrame } from "./sse.ts";

/** What the server refused, with the status it refused with and the body it sent. */
export class ApiError extends Error {
	readonly status: number;
	/** What the server answered with, when it answered with JSON. */
	readonly body: unknown;

	constructor(status: number, message: string, body?: unknown) {
		super(message);
		this.status = status;
		this.body = body;
	}
}

export interface Transport {
	/** One request that answers with JSON. A `POST` or `PUT` carries `body` as JSON. */
	json(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, signal?: AbortSignal): Promise<unknown>;
	/** One stream of frames from the sequence `since` on, until the server ends it or `signal` aborts it. */
	stream(path: string, since: number, onFrame: (frame: SseFrame) => void, signal: AbortSignal): Promise<void>;
}

export interface HttpOptions {
	/** Where the server answers, with or without a trailing slash. */
	base: string;
	/** What every request must carry when the server was started with one. */
	token?: string;
	/** The fetch to use. Default: the global one. */
	fetch?: typeof globalThis.fetch;
}

/** The part of a response body a stream reads: its reader. */
interface ByteReader {
	read(): Promise<{ done: boolean; value?: Uint8Array }>;
	cancel(): Promise<unknown>;
}

/** The control API over HTTP, in a browser or in Node. */
export function httpTransport(options: HttpOptions): Transport {
	const base = options.base.replace(/\/+$/, "");
	const fetchOf = options.fetch ?? globalThis.fetch;
	const headers = (accept: string): Record<string, string> => ({
		accept,
		...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
	});
	const refused = async (response: Response): Promise<never> => {
		const text = await response.text().catch(() => "");
		let message = response.statusText;
		let body: unknown;
		try {
			body = JSON.parse(text);
			if (typeof body === "object" && body !== null) {
				const error = (body as { error?: unknown }).error;
				if (typeof error === "string") message = error;
			}
		} catch {
			// A body that is not JSON says nothing more than the status does.
		}
		throw new ApiError(response.status, message.length > 0 ? message : `the server answered ${response.status}`, body);
	};

	return {
		async json(method, path, body, signal) {
			// A GET has no body to send; POST and PUT both hand the server JSON.
			const sendsBody = method === "POST" || method === "PUT";
			const response = await fetchOf(`${base}${path}`, {
				method,
				headers: {
					...headers("application/json"),
					...(sendsBody ? { "content-type": "application/json" } : {}),
				},
				...(sendsBody ? { body: JSON.stringify(body ?? {}) } : {}),
				...(signal === undefined ? {} : { signal }),
			});
			if (!response.ok) return await refused(response);
			const text = await response.text();
			return text.length === 0 ? null : JSON.parse(text);
		},

		async stream(path, since, onFrame, signal) {
			const join = path.includes("?") ? "&" : "?";
			const response = await fetchOf(`${base}${path}${join}since=${since}`, {
				headers: headers("text/event-stream"),
				signal,
			});
			if (!response.ok) return await refused(response);
			const body = response.body as unknown as { getReader(): ByteReader } | null;
			if (body === null) return;
			const reader = body.getReader();
			const decoder = new TextDecoder();
			const parser = new SseParser();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value === undefined) continue;
					for (const frame of parser.push(decoder.decode(value, { stream: true }))) onFrame(frame);
				}
			} finally {
				await reader.cancel().catch(() => undefined);
			}
		},
	};
}
