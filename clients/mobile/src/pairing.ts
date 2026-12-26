/**
 * Pairing with a short-lived code: the phone posts the code the computer printed to
 * `POST /api/pair/claim` and gets back a device token of its own, which is then used exactly like a
 * static token. Wrong, expired and already-used codes come back as 401 with the server's message.
 */

import { ApiError } from "@anvil-agent/client-api";
import { messageOf } from "./format.ts";

export interface PairClaim {
	/** The device token: shown once by the server and kept as the connection's token. */
	token: string;
	device: { id: string; name: string; createdAt: number };
}

function serverError(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const error = (body as { error?: unknown }).error;
	return typeof error === "string" && error !== "" ? error : undefined;
}

/** Claims a pairing code for a device token. Throws an ApiError with the server's message when refused. */
export async function claimPairing(base: string, code: string, name: string, signal?: AbortSignal): Promise<PairClaim> {
	let response: Response;
	try {
		response = await fetch(`${base}/api/pair/claim`, {
			method: "POST",
			headers: { accept: "application/json", "content-type": "application/json" },
			body: JSON.stringify({ code, name }),
			...(signal === undefined ? {} : { signal }),
		});
	} catch (error) {
		throw new Error(`Could not reach ${base}: ${messageOf(error)}`);
	}
	const text = await response.text().catch(() => "");
	let body: unknown;
	try {
		body = text.length === 0 ? undefined : JSON.parse(text);
	} catch {
		body = undefined;
	}
	if (!response.ok) {
		const message =
			serverError(body) ??
			(response.status === 404
				? "pairing is not available on this server; start it with `anvil ui --pair`"
				: response.statusText || `the server answered ${response.status}`);
		throw new ApiError(response.status, message, body);
	}
	const claim = body as Partial<PairClaim> | undefined;
	const device = claim?.device;
	if (
		typeof claim?.token !== "string" ||
		claim.token === "" ||
		typeof device !== "object" ||
		device === null ||
		typeof device.name !== "string"
	) {
		throw new Error("the server did not answer the pairing claim with a device token; is it an Anvil server started with --pair?");
	}
	return {
		token: claim.token,
		device: {
			id: typeof device.id === "string" ? device.id : "",
			name: device.name,
			createdAt: typeof device.createdAt === "number" ? device.createdAt : Date.now(),
		},
	};
}
