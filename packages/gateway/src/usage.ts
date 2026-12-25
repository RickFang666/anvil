/**
 * What the gateway has spent: every upstream attempt, per account and model, with the tokens the
 * responses reported. In memory; `usage-file.ts` keeps the same records on disk so a restart can
 * replay them.
 */

import type { CanonicalUsage } from "@anvil-agent/llm";
import type { UpstreamProtocol } from "@anvil-agent/protocol";
import type { GatewayAccount } from "./accounts.ts";

export interface UsageTotals {
	/** Upstream attempts, whether or not they produced a response. */
	attempts: number;
	/** Attempts whose response was forwarded to the client. */
	requests: number;
	/** Attempts that failed: an unreachable upstream, or a response the gateway could not forward. */
	failures: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	totalTokens: number;
}

export interface UsageEntry extends UsageTotals {
	accountId: string;
	provider: string;
	protocol: UpstreamProtocol;
	model: string;
	/** When this account and model last answered, in epoch milliseconds. */
	lastUsedAt?: number;
}

export interface UsageSnapshot {
	/** When the ledger started counting, in epoch milliseconds. */
	since: number;
	totals: UsageTotals;
	/** One entry per account and model, sorted by account and then model. */
	entries: UsageEntry[];
}

/** One upstream attempt, as it is counted and as it is written to disk. */
export interface UsageRecord {
	/** When the attempt ended, in epoch milliseconds. */
	at: number;
	accountId: string;
	provider: string;
	protocol: UpstreamProtocol;
	model: string;
	outcome: "request" | "failure";
	/** What the response reported; absent for a failure and for a response that reported nothing. */
	usage?: {
		inputTokens: number;
		outputTokens: number;
		cacheReadTokens?: number;
		cacheWriteTokens?: number;
		totalTokens: number;
	};
}

export interface UsageLedgerOptions {
	/** When the ledger starts counting. Default: now. An older record moves it back. */
	since?: number;
	/** Called with every attempt the ledger counts itself. Replayed records do not come back. */
	onRecord?: (record: UsageRecord) => void;
}

/** The tokens a record spent: the total it reported, or its input and output split when it reported none. */
export function recordTokens(usage: UsageRecord["usage"]): number {
	if (usage === undefined) return 0;
	return usage.totalTokens > 0 ? usage.totalTokens : usage.inputTokens + usage.outputTokens;
}

function emptyTotals(): UsageTotals {
	return {
		attempts: 0,
		requests: 0,
		failures: 0,
		inputTokens: 0,
		outputTokens: 0,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		totalTokens: 0,
	};
}

export class UsageLedger {
	#entries = new Map<string, UsageEntry>();
	#since: number;
	readonly #onRecord: ((record: UsageRecord) => void) | undefined;
	readonly #listeners: Array<(record: UsageRecord) => void> = [];

	constructor(options: UsageLedgerOptions = {}) {
		this.#since = options.since ?? Date.now();
		this.#onRecord = options.onRecord;
	}

	get since(): number {
		return this.#since;
	}

	/**
	 * Hear every attempt the ledger counts from here on. A record replayed from a file is not
	 * repeated: whoever replays it hands it to the listeners itself.
	 */
	observe(listener: (record: UsageRecord) => void): void {
		this.#listeners.push(listener);
	}

	/** Count a record that already happened, as when a ledger is rebuilt from its file. */
	apply(record: UsageRecord): void {
		this.#since = Math.min(this.#since, record.at);
		const entry = this.#entryOf(record.accountId, record.provider, record.protocol, record.model);
		entry.attempts++;
		if (record.outcome === "failure") {
			entry.failures++;
			return;
		}
		entry.requests++;
		entry.lastUsedAt = record.at;
		const usage = record.usage;
		if (usage === undefined) return;
		entry.inputTokens += usage.inputTokens;
		entry.outputTokens += usage.outputTokens;
		entry.cacheReadTokens += usage.cacheReadTokens ?? 0;
		entry.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
		entry.totalTokens += recordTokens(usage);
	}

	/** An attempt that produced no response the gateway could forward. */
	fail(account: GatewayAccount, model: string): void {
		this.#count({
			at: Date.now(),
			accountId: account.id,
			provider: account.provider,
			protocol: account.protocol,
			model,
			outcome: "failure",
		});
	}

	/** An attempt whose response was forwarded; `usage` is the last usage that response reported. */
	succeed(account: GatewayAccount, model: string, usage?: CanonicalUsage): void {
		this.#count({
			at: Date.now(),
			accountId: account.id,
			provider: account.provider,
			protocol: account.protocol,
			model,
			outcome: "request",
			...(usage === undefined
				? {}
				: {
						usage: {
							inputTokens: usage.inputTokens,
							outputTokens: usage.outputTokens,
							...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
							...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
							totalTokens: usage.totalTokens,
						},
					}),
		});
	}

	/** The tokens this account and model have spent, for a pool that spreads load by usage. */
	tokensOf(accountId: string, model: string): number {
		return this.#entries.get(`${accountId}\u0000${model}`)?.totalTokens ?? 0;
	}

	snapshot(): UsageSnapshot {
		const entries = [...this.#entries.values()].map((entry) => ({ ...entry }));
		entries.sort((left, right) => left.accountId.localeCompare(right.accountId) || left.model.localeCompare(right.model));
		const totals = emptyTotals();
		for (const entry of entries) {
			totals.attempts += entry.attempts;
			totals.requests += entry.requests;
			totals.failures += entry.failures;
			totals.inputTokens += entry.inputTokens;
			totals.outputTokens += entry.outputTokens;
			totals.cacheReadTokens += entry.cacheReadTokens;
			totals.cacheWriteTokens += entry.cacheWriteTokens;
			totals.totalTokens += entry.totalTokens;
		}
		return { since: this.#since, totals, entries };
	}

	#count(record: UsageRecord): void {
		this.apply(record);
		this.#onRecord?.(record);
		for (const listener of this.#listeners) listener(record);
	}

	#entryOf(accountId: string, provider: string, protocol: UpstreamProtocol, model: string): UsageEntry {
		const key = `${accountId}\u0000${model}`;
		let entry = this.#entries.get(key);
		if (entry === undefined) {
			entry = { accountId, provider, protocol, model, ...emptyTotals() };
			this.#entries.set(key, entry);
		}
		return entry;
	}
}
