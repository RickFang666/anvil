/**
 * Signing an account in the way its provider asks for it: the OAuth 2.0 device authorization grant
 * (RFC 8628). Anvil starts the flow, a person approves it in a browser with the code it prints, and
 * the gateway keeps the token the provider issued, buying a new one with the refresh token whenever
 * the old one stops working.
 */

import type { AccountLogin } from "./accounts.ts";

/** What a provider answers when a sign-in starts: the code the device polls with, and the one a person types. */
export interface DeviceCode {
	deviceCode: string;
	userCode: string;
	verificationUri: string;
	/** Where a person approves without typing the code. */
	verificationUriComplete?: string;
	/** Epoch milliseconds after which the provider stops waiting. */
	expiresAt: number;
	/** How long to wait between polls, in milliseconds. */
	intervalMs: number;
}

/** What a provider issues once a sign-in is approved. */
export interface LoginTokens {
	accessToken: string;
	refreshToken?: string;
	/** Epoch milliseconds after which the access token stops working. */
	expiresAt?: number;
}

export interface LoginOptions {
	/** Defaults to `globalThis.fetch`. */
	fetch?: typeof globalThis.fetch;
	/** The clock the flow reads. Default: `Date.now`. */
	now?: () => number;
	/** Waits between polls. Default: `setTimeout`. */
	sleep?: (ms: number) => Promise<void>;
}

/** Buys a new access token with a refresh token. */
export type LoginRefresher = (login: AccountLogin, refreshToken: string, options: LoginOptions) => Promise<LoginTokens>;

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const DEFAULT_EXPIRES_IN_S = 600;
const DEFAULT_INTERVAL_S = 5;
/** How much longer RFC 8628 asks a device to wait when the provider says `slow_down`. */
const SLOW_DOWN_MS = 5_000;

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function seconds(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

interface Answer {
	status: number;
	body: Record<string, unknown>;
}

async function post(url: string, form: Record<string, string>, options: LoginOptions): Promise<Answer> {
	const fetchFn = options.fetch ?? globalThis.fetch;
	let response: Response;
	try {
		response = await fetchFn(url, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
			body: new URLSearchParams(form).toString(),
		});
	} catch (error) {
		throw new Error(`cannot reach the sign-in service at ${url}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const raw = await response.text();
	let parsed: unknown;
	try {
		parsed = raw.trim().length === 0 ? {} : JSON.parse(raw);
	} catch {
		throw new Error(`the sign-in service at ${url} answered HTTP ${response.status} without JSON`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`the sign-in service at ${url} answered with something other than an object`);
	}
	return { status: response.status, body: parsed as Record<string, unknown> };
}

function refusal(answer: Answer, url: string, what: string): Error {
	const code = text(answer.body.error);
	const description = text(answer.body.error_description);
	if (code === undefined) return new Error(`the sign-in service at ${url} answered HTTP ${answer.status}`);
	return new Error(
		`the sign-in service at ${url} refused to ${what}: ${code}${description === undefined ? "" : ` (${description})`}`,
	);
}

function tokensOf(body: Record<string, unknown>, now: number): LoginTokens | undefined {
	const accessToken = text(body.access_token);
	if (accessToken === undefined) return undefined;
	const expiresIn = seconds(body.expires_in);
	return {
		accessToken,
		...(text(body.refresh_token) === undefined ? {} : { refreshToken: text(body.refresh_token) as string }),
		...(expiresIn === undefined ? {} : { expiresAt: now + expiresIn * 1000 }),
	};
}

/** Start a sign-in: the code the device polls with, the code a person types, and where they type it. */
export async function requestDeviceCode(login: AccountLogin, options: LoginOptions = {}): Promise<DeviceCode> {
	const now = options.now ?? Date.now;
	const answer = await post(
		login.deviceUrl,
		{ client_id: login.clientId, ...(login.scope === undefined ? {} : { scope: login.scope }) },
		options,
	);
	if (text(answer.body.error) !== undefined || answer.status < 200 || answer.status >= 300) {
		throw refusal(answer, login.deviceUrl, "start a sign-in");
	}
	const deviceCode = text(answer.body.device_code);
	const userCode = text(answer.body.user_code);
	const verificationUri = text(answer.body.verification_uri) ?? text(answer.body.verification_url);
	if (deviceCode === undefined || userCode === undefined || verificationUri === undefined) {
		throw new Error(
			`the sign-in service at ${login.deviceUrl} answered without a device_code, a user_code and a verification_uri`,
		);
	}
	const complete = text(answer.body.verification_uri_complete);
	return {
		deviceCode,
		userCode,
		verificationUri,
		...(complete === undefined ? {} : { verificationUriComplete: complete }),
		expiresAt: now() + (seconds(answer.body.expires_in) ?? DEFAULT_EXPIRES_IN_S) * 1000,
		intervalMs: (seconds(answer.body.interval) ?? DEFAULT_INTERVAL_S) * 1000,
	};
}

function pending(code: string | undefined, description: string | undefined): "wait" | "slower" | Error {
	const detail = description === undefined ? "" : ` (${description})`;
	if (code === "authorization_pending") return "wait";
	if (code === "slow_down") return "slower";
	if (code === "access_denied") return new Error(`the sign-in was refused${detail}`);
	if (code === "expired_token") return new Error(`the code expired before the sign-in was approved${detail}`);
	return new Error(`the sign-in service refused the sign-in: ${code}${detail}`);
}

/**
 * Wait until a person approves the sign-in, and resolve the token the provider issues. Polls at the
 * interval the provider asked for, backs off when it says `slow_down`, and gives up when the code
 * expires, when the sign-in is refused, or when the provider answers with an error it does not know.
 */
export async function pollDeviceToken(
	login: AccountLogin,
	device: DeviceCode,
	options: LoginOptions = {},
): Promise<LoginTokens> {
	const now = options.now ?? Date.now;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	let intervalMs = device.intervalMs;
	for (;;) {
		const answer = await post(
			login.tokenUrl,
			{ grant_type: DEVICE_GRANT, device_code: device.deviceCode, client_id: login.clientId },
			options,
		);
		const code = text(answer.body.error);
		if (code !== undefined) {
			const outcome = pending(code, text(answer.body.error_description));
			if (outcome instanceof Error) throw outcome;
			if (outcome === "slower") intervalMs += SLOW_DOWN_MS;
		} else if (answer.status >= 200 && answer.status < 300) {
			const tokens = tokensOf(answer.body, now());
			if (tokens === undefined) throw new Error(`the sign-in service at ${login.tokenUrl} issued no access_token`);
			return tokens;
		} else {
			throw refusal(answer, login.tokenUrl, "issue a token");
		}
		if (now() >= device.expiresAt) throw new Error("the code expired before the sign-in was approved; start again");
		await sleep(intervalMs);
	}
}

/** Buy a new access token with a refresh token; a provider that rotates the refresh token gets it kept. */
export async function refreshLoginToken(
	login: AccountLogin,
	refreshToken: string,
	options: LoginOptions = {},
): Promise<LoginTokens> {
	const now = options.now ?? Date.now;
	const answer = await post(
		login.tokenUrl,
		{
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: login.clientId,
			...(login.scope === undefined ? {} : { scope: login.scope }),
		},
		options,
	);
	if (text(answer.body.error) !== undefined || answer.status < 200 || answer.status >= 300) {
		throw refusal(answer, login.tokenUrl, "refresh a token");
	}
	const tokens = tokensOf(answer.body, now());
	if (tokens === undefined) throw new Error(`the sign-in service at ${login.tokenUrl} refreshed without an access_token`);
	return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
}

/** The whole flow: start a sign-in, hand the code to a person, and wait for the token. */
export async function signIn(
	login: AccountLogin,
	options: LoginOptions & { onCode: (device: DeviceCode) => void | Promise<void> },
): Promise<LoginTokens> {
	const device = await requestDeviceCode(login, options);
	await options.onCode(device);
	return pollDeviceToken(login, device, options);
}
