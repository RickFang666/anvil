/**
 * What the gateway has spent since it started: every upstream attempt, per account and model, with
 * the tokens the responses reported. In memory only; a restart starts the ledger again.
 */

import type { CanonicalUsage } from "@anvil/llm";
import type { WireProtocol } from "@anvil/protocol";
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
	protocol: WireProtocol;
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
	readonly since = Date.now();

	/** An attempt that produced no response the gateway could forward. */
	fail(account: GatewayAccount, model: string): void {
		const entry = this.#entry(account, model);
		entry.attempts++;
		entry.failures++;
	}

	/** An attempt whose response was forwarded; `usage` is the last usage that response reported. */
	succeed(account: GatewayAccount, model: string, usage?: CanonicalUsage): void {
		const entry = this.#entry(account, model);
		entry.attempts++;
		entry.requests++;
		entry.lastUsedAt = Date.now();
		if (usage === undefined) return;
		entry.inputTokens += usage.inputTokens;
		entry.outputTokens += usage.outputTokens;
		entry.cacheReadTokens += usage.cacheReadTokens ?? 0;
		entry.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
		entry.totalTokens += usage.totalTokens > 0 ? usage.totalTokens : usage.inputTokens + usage.outputTokens;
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
		return { since: this.since, totals, entries };
	}

	#entry(account: GatewayAccount, model: string): UsageEntry {
		const key = `${account.id}\u0000${model}`;
		let entry = this.#entries.get(key);
		if (entry === undefined) {
			entry = { accountId: account.id, provider: account.provider, protocol: account.protocol, model, ...emptyTotals() };
			this.#entries.set(key, entry);
		}
		return entry;
	}
}
