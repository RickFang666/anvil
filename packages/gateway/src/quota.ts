/**
 * What an account may spend in one window of time, and what it has spent: a plan that allows so many
 * tokens or so many requests a minute, an hour, a day or a week. Windows are fixed and aligned to the
 * epoch, so a day starts over at midnight UTC, and what an account spent in the window it is in is
 * rebuilt from the usage records a restart replays.
 */

import type { AccountQuota, GatewayAccount } from "./accounts.ts";
import { recordTokens, type UsageRecord } from "./usage.ts";

export const QUOTA_WINDOWS = {
	minute: 60_000,
	hour: 3_600_000,
	day: 86_400_000,
	week: 604_800_000,
} as const;

export type QuotaWindow = keyof typeof QUOTA_WINDOWS;

export function isQuotaWindow(value: unknown): value is QuotaWindow {
	return typeof value === "string" && Object.keys(QUOTA_WINDOWS).includes(value);
}

/** How long a window lasts, by its name when it has one. */
export function quotaWindowName(windowMs: number): string {
	const named = Object.entries(QUOTA_WINDOWS).find(([, ms]) => ms === windowMs);
	return named === undefined ? `${windowMs / 1000}s` : named[0];
}

/** What one account has spent in the window it is in right now. */
export interface QuotaState {
	accountId: string;
	/** How long one window lasts, in milliseconds. */
	windowMs: number;
	/** When the current window ends and the spend starts over, in epoch milliseconds. */
	resetsAt: number;
	tokens: number;
	requests: number;
	maxTokens?: number;
	maxRequests?: number;
	/** Whether the account has spent what it may in this window. */
	spent: boolean;
}

interface Spend {
	window: number;
	tokens: number;
	requests: number;
}

export interface QuotaLedgerOptions {
	/** The clock the ledger reads. Default: `Date.now`. */
	now?: () => number;
}

export class QuotaLedger {
	readonly #quotas = new Map<string, AccountQuota>();
	readonly #spend = new Map<string, Spend>();
	readonly #now: () => number;

	constructor(accounts: readonly GatewayAccount[], options: QuotaLedgerOptions = {}) {
		this.#now = options.now ?? Date.now;
		for (const account of accounts) {
			if (account.quota !== undefined) this.#quotas.set(account.id, account.quota);
		}
	}

	/**
	 * Point the ledger at a new set of accounts, as a reload does: every account's quota is taken
	 * from the list, and what each account id has spent stays as it was.
	 */
	setAccounts(accounts: readonly GatewayAccount[]): void {
		this.#quotas.clear();
		for (const account of accounts) {
			if (account.quota !== undefined) this.#quotas.set(account.id, account.quota);
		}
	}

	/** Count one attempt: a response the gateway forwarded, and the tokens it reported. */
	apply(record: UsageRecord): void {
		const quota = this.#quotas.get(record.accountId);
		if (quota === undefined || record.outcome !== "request") return;
		const window = Math.floor(record.at / quota.windowMs);
		let spend = this.#spend.get(record.accountId);
		if (spend === undefined || spend.window !== window) {
			spend = { window, tokens: 0, requests: 0 };
			this.#spend.set(record.accountId, spend);
		}
		spend.requests++;
		spend.tokens += recordTokens(record.usage);
	}

	/** What this account has spent in the window it is in now; undefined when it names no quota. */
	stateOf(accountId: string): QuotaState | undefined {
		const quota = this.#quotas.get(accountId);
		if (quota === undefined) return undefined;
		const window = Math.floor(this.#now() / quota.windowMs);
		const spend = this.#spend.get(accountId);
		const current = spend !== undefined && spend.window === window ? spend : { tokens: 0, requests: 0 };
		const tokensSpent = quota.maxTokens !== undefined && current.tokens >= quota.maxTokens;
		const requestsSpent = quota.maxRequests !== undefined && current.requests >= quota.maxRequests;
		return {
			accountId,
			windowMs: quota.windowMs,
			resetsAt: (window + 1) * quota.windowMs,
			tokens: current.tokens,
			requests: current.requests,
			...(quota.maxTokens === undefined ? {} : { maxTokens: quota.maxTokens }),
			...(quota.maxRequests === undefined ? {} : { maxRequests: quota.maxRequests }),
			spent: tokensSpent || requestsSpent,
		};
	}

	/** Whether this account has spent what it may in the window it is in now. */
	hasSpent(accountId: string): boolean {
		return this.stateOf(accountId)?.spent ?? false;
	}

	snapshot(): QuotaState[] {
		return [...this.#quotas.keys()]
			.sort((left, right) => left.localeCompare(right))
			.map((id) => this.stateOf(id) as QuotaState);
	}
}
