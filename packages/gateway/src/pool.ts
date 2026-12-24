/**
 * The pool of upstream accounts a gateway spreads its requests over: which account a request tries
 * first, which ones stay out of the way for a while after a rate limit or an outage, and how many
 * requests each one is carrying right now.
 */

import type { GatewayAccount } from "./accounts.ts";
import type { QuotaLedger } from "./quota.ts";
import type { UsageLedger } from "./usage.ts";

export type RouteStrategy = "order" | "round-robin" | "least-used" | "weighted";

export const ROUTE_STRATEGIES: readonly RouteStrategy[] = ["order", "round-robin", "least-used", "weighted"];

export function isRouteStrategy(value: unknown): value is RouteStrategy {
	return typeof value === "string" && ROUTE_STRATEGIES.includes(value as RouteStrategy);
}

/** Upstream statuses that bench an account for a while, not just fail this one request over. */
const COOLING_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export interface PoolOptions {
	/** How the first account is chosen among those ready to take a request. Default: `order`. */
	strategy?: RouteStrategy;
	/** How long a rate limited or failing account is kept out of the way. Default: 30 seconds. */
	cooldownMs?: number;
	/** What `least-used` reads; without it every account looks unused. */
	usage?: UsageLedger;
	/** What each account may spend in a window; an account that has spent it is tried last. */
	quotas?: QuotaLedger;
	/** The model an account sends upstream for the name a client asked for. Default: the name itself. */
	modelOf?: (account: GatewayAccount, model: string) => string;
	/** The clock the pool reads. Default: `Date.now`. */
	now?: () => number;
}

export interface AttemptOutcome {
	ok: boolean;
	/** The status the upstream gave; a transport failure counts as `502`. */
	status?: number;
	/** How long the upstream asked to be left alone, when it said so. */
	retryAfterMs?: number;
}

export interface PoolAccount {
	id: string;
	provider: string;
	weight: number;
	/** Absent when the account may carry any number of requests at once. */
	maxConcurrent?: number;
	inFlight: number;
	/** Epoch milliseconds until which the account is benched; `0` when it is not. */
	coolingUntil: number;
	/** The status of the last response this account gave, when it gave one. */
	lastStatus?: number;
}

export interface PoolSnapshot {
	strategy: RouteStrategy;
	cooldownMs: number;
	accounts: PoolAccount[];
}

interface AccountState {
	inFlight: number;
	coolingUntil: number;
	lastStatus?: number;
	/** The credit smooth weighted round-robin gives this account. */
	credit: number;
}

function weightOf(account: GatewayAccount): number {
	return account.weight ?? 1;
}

export class AccountPool {
	readonly strategy: RouteStrategy;
	readonly cooldownMs: number;
	readonly #accounts: readonly GatewayAccount[];
	readonly #usage: UsageLedger | undefined;
	readonly #quotas: QuotaLedger | undefined;
	readonly #modelOf: (account: GatewayAccount, model: string) => string;
	readonly #now: () => number;
	readonly #states = new Map<string, AccountState>();
	readonly #rotations = new Map<string, number>();

	constructor(accounts: readonly GatewayAccount[], options: PoolOptions = {}) {
		this.#accounts = accounts;
		this.strategy = options.strategy ?? "order";
		this.cooldownMs = options.cooldownMs ?? 30_000;
		this.#usage = options.usage;
		this.#quotas = options.quotas;
		this.#modelOf = options.modelOf ?? ((_account, model) => model);
		this.#now = options.now ?? Date.now;
	}

	/**
	 * The candidates in the order this request should try them: first the accounts that are neither
	 * cooling, nor at their concurrency limit, nor out of quota, ranked by the strategy, then the
	 * others as a fallback. A request is never refused because of bookkeeping, so a pool with nothing
	 * ready still answers with every candidate.
	 */
	order(candidates: readonly GatewayAccount[], model: string): GatewayAccount[] {
		const now = this.#now();
		const ready: GatewayAccount[] = [];
		const rest: GatewayAccount[] = [];
		for (const account of candidates) {
			const state = this.#stateOf(account);
			const free =
				(account.maxConcurrent === undefined || state.inFlight < account.maxConcurrent) &&
				!(this.#quotas?.hasSpent(account.id) ?? false);
			(state.coolingUntil <= now && free ? ready : rest).push(account);
		}
		return [...this.#rank(ready, model), ...rest];
	}

	/** A request is about to reach this account. */
	acquire(account: GatewayAccount): void {
		this.#stateOf(account).inFlight++;
	}

	/** The request has left the account; a rate limit or an outage benches it for a while. */
	release(account: GatewayAccount, outcome: AttemptOutcome): void {
		const state = this.#stateOf(account);
		state.inFlight = Math.max(0, state.inFlight - 1);
		if (outcome.status !== undefined) state.lastStatus = outcome.status;
		if (outcome.ok) {
			state.coolingUntil = 0;
			return;
		}
		if (outcome.status !== undefined && COOLING_STATUSES.has(outcome.status)) {
			state.coolingUntil = this.#now() + (outcome.retryAfterMs ?? this.cooldownMs);
		}
	}

	snapshot(): PoolSnapshot {
		return {
			strategy: this.strategy,
			cooldownMs: this.cooldownMs,
			accounts: this.#accounts.map((account) => {
				const state = this.#stateOf(account);
				return {
					id: account.id,
					provider: account.provider,
					weight: weightOf(account),
					...(account.maxConcurrent === undefined ? {} : { maxConcurrent: account.maxConcurrent }),
					inFlight: state.inFlight,
					coolingUntil: state.coolingUntil,
					...(state.lastStatus === undefined ? {} : { lastStatus: state.lastStatus }),
				};
			}),
		};
	}

	#rank(ready: readonly GatewayAccount[], model: string): GatewayAccount[] {
		switch (this.strategy) {
			case "order":
				return [...ready];
			case "round-robin": {
				if (ready.length < 2) return [...ready];
				const key = ready.map((account) => account.id).join("\u0000");
				const start = this.#rotations.get(key) ?? 0;
				this.#rotations.set(key, start + 1);
				return ready.map((_, index) => ready[(start + index) % ready.length]);
			}
			case "least-used": {
				const spent = (account: GatewayAccount): number =>
					this.#usage?.tokensOf(account.id, this.#modelOf(account, model)) ?? 0;
				return [...ready].sort((left, right) => spent(left) - spent(right));
			}
			case "weighted": {
				if (ready.length < 2) return [...ready];
				const total = ready.reduce((sum, account) => sum + weightOf(account), 0);
				let best = ready[0];
				for (const account of ready) {
					this.#stateOf(account).credit += weightOf(account);
					if (this.#stateOf(account).credit > this.#stateOf(best).credit) best = account;
				}
				this.#stateOf(best).credit -= total;
				return [best, ...ready.filter((account) => account !== best)];
			}
		}
	}

	#stateOf(account: GatewayAccount): AccountState {
		let state = this.#states.get(account.id);
		if (state === undefined) {
			state = { inFlight: 0, coolingUntil: 0, credit: 0 };
			this.#states.set(account.id, state);
		}
		return state;
	}
}
