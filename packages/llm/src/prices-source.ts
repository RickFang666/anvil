/**
 * Prices as a published source lists them. models.dev keeps one JSON document of every provider it
 * knows, each model carrying what it charges in USD per million tokens, so a price table can be read
 * from it instead of copied by hand. What this reads is still a snapshot: a provider may change a
 * list price at any time, so a table says where it came from and when.
 */

import { parsePriceCatalog, type ModelPrice, type PriceCatalog } from "./prices.ts";

export interface PriceSourceOptions {
	/** Only these providers' models. Default: every provider in the document. */
	provider?: string | readonly string[];
}

export interface PriceSourceResult {
	prices: PriceCatalog;
	/** The providers that were read. */
	providers: number;
	/** The model ids that carry a price. */
	models: number;
	/** Entries the source lists without a price a run can price with. */
	skipped: number;
	/** Ids more than one provider prices; the first provider in the document won. */
	ambiguous: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rate(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** What one model costs, or undefined when the source lists nothing a run can price with. */
function priceOf(model: unknown): ModelPrice | undefined {
	if (!isRecord(model) || !isRecord(model.cost)) return undefined;
	const cost = model.cost;
	const input = rate(cost.input);
	const output = rate(cost.output);
	if (input === undefined || output === undefined) return undefined;
	const cacheRead = rate(cost.cache_read ?? cost.cacheRead);
	const cacheWrite = rate(cost.cache_write ?? cost.cacheWrite);
	return {
		input,
		output,
		...(cacheRead === undefined ? {} : { cacheRead }),
		...(cacheWrite === undefined ? {} : { cacheWrite }),
	};
}

/** The catalog a source document holds, one provider, several, or all of them. */
export function pricesFromSource(document: unknown, options: PriceSourceOptions = {}): PriceSourceResult {
	if (!isRecord(document)) throw new Error("a price source that maps a provider id to its models");
	const names = Object.keys(document);
	const asked =
		options.provider === undefined
			? undefined
			: typeof options.provider === "string"
				? [options.provider]
				: [...options.provider];
	for (const name of asked ?? []) {
		if (!Object.hasOwn(document, name)) {
			throw new Error(`no provider "${name}" in this price source (it lists ${names.length} providers)`);
		}
	}
	const wanted = asked ?? names;
	const raw: Record<string, ModelPrice> = {};
	const owners = new Map<string, string>();
	const ambiguous: string[] = [];
	let skipped = 0;
	for (const name of wanted) {
		const provider = document[name];
		if (!isRecord(provider) || !isRecord(provider.models)) continue;
		for (const [id, model] of Object.entries(provider.models)) {
			const price = id.length === 0 ? undefined : priceOf(model);
			if (price === undefined) {
				skipped++;
				continue;
			}
			if (owners.has(id)) {
				ambiguous.push(id);
				continue;
			}
			owners.set(id, name);
			raw[id] = price;
		}
	}
	return {
		prices: parsePriceCatalog(raw),
		providers: wanted.length,
		models: Object.keys(raw).length,
		skipped,
		ambiguous: [...new Set(ambiguous)],
	};
}
