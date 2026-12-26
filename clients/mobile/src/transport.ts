/**
 * How the phone reaches the control API: JSON through fetch, and a server-sent stream through
 * XMLHttpRequest, whose progress events hand over the response text as it arrives. React Native's
 * fetch has no streaming body, so the stream is read this way and fed to the package's SseParser.
 */

import { ApiError, SseParser, type SseFrame, type Transport } from "@anvil-agent/client-api";

export interface MobileTransportOptions {
	/** Where the server answers, with or without a trailing slash. */
	base: string;
	/** What every request must carry when the server was started with one. */
	token?: string;
}

function abortError(): Error {
	const error = new Error("The request was aborted");
	error.name = "AbortError";
	return error;
}

/** The control API over the phone's network. */
export function mobileTransport(options: MobileTransportOptions): Transport {
	const base = options.base.replace(/\/+$/, "");
	const headers = (accept: string): Record<string, string> => ({
		accept,
		...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
	});
	// What the server refused with, read the way httpTransport reads it: the JSON `error` when there
	// is one, the status text otherwise.
	const refused = (status: number, statusText: string, text: string): ApiError => {
		let message = statusText;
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
		return new ApiError(status, message.length > 0 ? message : `the server answered ${status}`, body);
	};

	return {
		async json(method, path, body, signal) {
			// A GET has no body to send; POST and PUT both hand the server JSON.
			const sendsBody = method === "POST" || method === "PUT";
			const response = await fetch(`${base}${path}`, {
				method,
				headers: {
					...headers("application/json"),
					...(sendsBody ? { "content-type": "application/json" } : {}),
				},
				...(sendsBody ? { body: JSON.stringify(body ?? {}) } : {}),
				...(signal === undefined ? {} : { signal }),
			});
			if (!response.ok) {
				const text = await response.text().catch(() => "");
				throw refused(response.status, response.statusText, text);
			}
			const text = await response.text();
			return text.length === 0 ? null : (JSON.parse(text) as unknown);
		},

		stream(path, since, onFrame, signal) {
			const join = path.includes("?") ? "&" : "?";
			const url = `${base}${path}${join}since=${since}`;
			return new Promise<void>((resolve, reject) => {
				if (signal.aborted) {
					reject(abortError());
					return;
				}
				const xhr = new XMLHttpRequest();
				const parser = new SseParser();
				// How much of responseText the parser already holds: responseText is the whole body so
				// far, not the newest chunk.
				let offset = 0;
				let settled = false;

				const finish = (error?: unknown): void => {
					if (settled) return;
					settled = true;
					signal.removeEventListener("abort", onAbort);
					if (error === undefined) resolve();
					else reject(error);
				};

				const onAbort = (): void => {
					finish(abortError());
					xhr.abort();
				};

				const drain = (): void => {
					if (settled) return;
					// A refused request answers with a JSON error body, not frames; `complete` reads it.
					if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) return;
					const text = xhr.responseText;
					if (text.length <= offset) return;
					const chunk = text.slice(offset);
					offset = text.length;
					try {
						const frames: SseFrame[] = parser.push(chunk);
						for (const frame of frames) {
							if (settled) return;
							onFrame(frame);
						}
					} catch (error) {
						finish(error);
						xhr.abort();
					}
				};

				const complete = (): void => {
					if (settled) return;
					if (xhr.status === 0) {
						finish(new Error("The connection to the server was lost"));
						return;
					}
					if (xhr.status < 200 || xhr.status >= 300) {
						finish(refused(xhr.status, xhr.statusText, xhr.responseText));
						return;
					}
					drain();
					finish();
				};

				xhr.open("GET", url, true);
				xhr.responseType = "text";
				for (const [name, value] of Object.entries(headers("text/event-stream"))) xhr.setRequestHeader(name, value);
				// React Native keeps responseText growing as chunks arrive only when a progress handler
				// is attached before send(); without one the whole body arrives at once, at the end.
				xhr.onprogress = drain;
				xhr.onload = complete;
				// Some React Native versions only report the end of a request through readyState.
				xhr.onreadystatechange = () => {
					if (xhr.readyState === 4) complete();
				};
				xhr.onerror = () => finish(new Error("The connection to the server was lost"));
				xhr.onabort = () => finish(abortError());
				xhr.ontimeout = () => finish(new Error("The server took too long to answer"));
				signal.addEventListener("abort", onAbort);
				xhr.send();
			});
		},
	};
}
