/**
 * The price table a project keeps beside its configuration: prices read from a published source,
 * with the source and the moment they were read, so `anvil prices` can say where a number came from
 * and a run prices its model without anyone copying list prices by hand. A table sits under the
 * `prices` of `.anvil/config.json`: what a project writes by hand still wins.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parsePriceCatalog, type PriceCatalog } from "@anvil-agent/llm";
import { ConfigError } from "./config.ts";

/** Where `anvil prices --sync` reads prices from when no `--source` names another document. */
export const PRICE_SOURCE_URL = "https://models.dev/api.json";

export interface PriceTable {
	/** The document the prices were read from. */
	source: string;
	/** When they were read, as an ISO timestamp. */
	fetchedAt: string;
	prices: PriceCatalog;
}

const KEYS = ["source", "fetchedAt", "prices"] as const;

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function parseJson(text: string): unknown {
	// Windows editors write a byte order mark that `JSON.parse` refuses.
	return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/** One table file's text into a validated table. `file` names the file in every error. */
export function parsePriceTable(text: string, file: string): PriceTable {
	let parsed: unknown;
	try {
		parsed = parseJson(text);
	} catch (error) {
		throw new ConfigError(`${file} is not valid JSON: ${message(error)}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new ConfigError(`${file} must hold a JSON object`);
	}
	const raw = parsed as Record<string, unknown>;
	for (const key of Object.keys(raw)) {
		if (!KEYS.includes(key as (typeof KEYS)[number])) {
			throw new ConfigError(`${file}: unknown setting "${key}"; known settings: ${KEYS.join(", ")}`);
		}
	}
	for (const key of ["source", "fetchedAt"] as const) {
		if (typeof raw[key] !== "string" || raw[key].length === 0) {
			throw new ConfigError(`${file}: "${key}" must be a non-empty string`);
		}
	}
	let prices: PriceCatalog;
	try {
		prices = parsePriceCatalog(raw.prices);
	} catch (error) {
		throw new ConfigError(`${file}: "prices" must be ${message(error)}`);
	}
	return { source: raw.source as string, fetchedAt: raw.fetchedAt as string, prices };
}

/** Where a project keeps its price table. */
export function priceTableFile(cwd: string): string {
	return join(cwd, ".anvil", "prices.json");
}

/** The table a project keeps, or undefined when it has none. */
export async function readPriceTable(file: string): Promise<PriceTable | undefined> {
	let text: string;
	try {
		text = await readFile(file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new ConfigError(`cannot read ${file}: ${message(error)}`);
	}
	return parsePriceTable(text, file);
}

/** Write a table, checked so that a run can read it back. */
export async function writePriceTable(file: string, table: PriceTable): Promise<void> {
	const text = `${JSON.stringify(table, null, "\t")}\n`;
	parsePriceTable(text, file);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, text, "utf-8");
}

export interface FetchPriceSourceOptions {
	fetch?: typeof globalThis.fetch;
	/** Give up after this many milliseconds. Default: 30000. */
	timeoutMs?: number;
}

/** The JSON a price source publishes. */
export async function fetchPriceSource(url: string, options: FetchPriceSourceOptions = {}): Promise<unknown> {
	const read = options.fetch ?? globalThis.fetch;
	let response: Response;
	try {
		response = await read(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
	} catch (error) {
		throw new Error(`cannot read prices from ${url}: ${message(error)}`);
	}
	if (!response.ok) throw new Error(`prices from ${url} answered HTTP ${response.status}`);
	let text: string;
	try {
		text = await response.text();
	} catch (error) {
		throw new Error(`cannot read prices from ${url}: ${message(error)}`);
	}
	try {
		return parseJson(text);
	} catch (error) {
		throw new Error(`prices from ${url} are not valid JSON: ${message(error)}`);
	}
}
