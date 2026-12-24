/**
 * Bounded retries for provider requests: which failures are worth another attempt, how long to wait
 * before one, and how to wait without outliving an abort.
 */

/** Why a request is being sent again. */
export type RetryReason = "status" | "network";

export interface RetryInfo {
	/** 1 for the first retry. */
	attempt: number;
	/** How many retries the request was allowed. */
	maxRetries: number;
	/** How long the client waits before the next attempt. */
	delayMs: number;
	reason: RetryReason;
	/** HTTP status of the failed attempt, when the failure was a response. */
	status?: number;
	/** Message of the failed attempt, when the failure was a transport error. */
	error?: string;
}

export interface RetryOptions {
	/** How many times a failed request may be sent again. Default: 2. */
	maxRetries?: number;
	/** Longest wait the client accepts, including one a server asks for. Default: 60000. */
	maxRetryDelayMs?: number;
	/** First backoff step; every further attempt doubles it. Default: 500. */
	baseDelayMs?: number;
}

export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
export const DEFAULT_BASE_DELAY_MS = 500;

/** Statuses that mean the provider could not serve the request right now: worth another attempt. */
export function isRetryableStatus(status: number): boolean {
	return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** A transport failure is worth another attempt, unless the caller aborted the request. */
export function isRetryableError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted === true) return false;
	return !(error instanceof Error && error.name === "AbortError");
}

/** The wait a response asks for, in milliseconds: `retry-after-ms` first, then `retry-after`. */
export function retryAfterMs(headers: { get(name: string): string | null }): number | undefined {
	const ms = headers.get("retry-after-ms")?.trim();
	if (ms !== undefined && /^\d+(\.\d+)?$/.test(ms)) return Number(ms);
	const value = headers.get("retry-after")?.trim();
	if (value === undefined || value === "") return undefined;
	if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1000;
	const at = Date.parse(value);
	return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/**
 * How long to wait before retry `attempt` (1 for the first one), or undefined when the client gives
 * up instead: a server that asks for more than the client is willing to wait is not retried.
 */
export function retryDelayMs(
	attempt: number,
	options: RetryOptions & { headers?: { get(name: string): string | null } } = {},
): number | undefined {
	const max = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
	const asked = options.headers === undefined ? undefined : retryAfterMs(options.headers);
	if (asked !== undefined) return asked <= max ? asked : undefined;
	return Math.min((options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS) * 2 ** (attempt - 1), max);
}

/** Wait out a retry delay, returning early when the request is aborted. */
export function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0 || signal?.aborted === true) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const onAbort = (): void => {
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
