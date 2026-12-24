/**
 * What a model costs, in USD per million tokens. Anvil ships no prices of its own: a provider's list
 * price is the only number that matters and it changes without notice, so the catalog comes from
 * `.anvil/config.json` and a run prices the model it actually uses from it.
 */

export interface ModelPrice {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
}

/** Model id to price. */
export type PriceCatalog = Record<string, ModelPrice>;

const RATES = ["input", "output", "cacheRead", "cacheWrite"] as const;

function rate(value: unknown, model: string, key: string): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new Error(`the price of ${model} needs "${key}" as a number of at least 0`);
	}
	return value;
}

/** One catalog laid over another, model by model and rate by rate: the later catalog wins. */
export function mergePriceCatalogs(...catalogs: (PriceCatalog | undefined)[]): PriceCatalog {
	const merged: PriceCatalog = {};
	for (const catalog of catalogs) {
		if (catalog === undefined) continue;
		for (const [model, price] of Object.entries(catalog)) {
			merged[model] = { ...merged[model], ...price };
		}
	}
	return merged;
}

/** The tokens a response reported, as a ledger keeps them. */
export interface TokenCounts {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

/** What a number of tokens costs at a model's price, in USD; undefined when nobody priced the model. */
export function priceTokens(price: ModelPrice | undefined, tokens: TokenCounts): number | undefined {
	if (price === undefined) return undefined;
	return (
		(tokens.inputTokens * price.input +
			tokens.outputTokens * price.output +
			(tokens.cacheReadTokens ?? 0) * (price.cacheRead ?? 0) +
			(tokens.cacheWriteTokens ?? 0) * (price.cacheWrite ?? 0)) /
		1_000_000
	);
}

/** A catalog from configuration, checked model by model. */
export function parsePriceCatalog(value: unknown): PriceCatalog {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("an object that maps a model id to its price");
	}
	const catalog: PriceCatalog = {};
	for (const [model, price] of Object.entries(value as Record<string, unknown>)) {
		if (model.length === 0) throw new Error("a non-empty model id");
		if (typeof price !== "object" || price === null || Array.isArray(price)) {
			throw new Error(`the price of ${model} must be an object`);
		}
		const raw = price as Record<string, unknown>;
		for (const key of Object.keys(raw)) {
			if (!RATES.includes(key as (typeof RATES)[number])) {
				throw new Error(`the price of ${model} has an unknown rate "${key}" (known: ${RATES.join(", ")})`);
			}
		}
		catalog[model] = {
			input: rate(raw.input, model, "input"),
			output: rate(raw.output, model, "output"),
			...(raw.cacheRead === undefined ? {} : { cacheRead: rate(raw.cacheRead, model, "cacheRead") }),
			...(raw.cacheWrite === undefined ? {} : { cacheWrite: rate(raw.cacheWrite, model, "cacheWrite") }),
		};
	}
	return catalog;
}
