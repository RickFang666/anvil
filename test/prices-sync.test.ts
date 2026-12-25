import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	ConfigError,
	fetchPriceSource,
	parsePriceTable,
	priceTableFile,
	readPriceTable,
	writePriceTable,
	type PriceTable,
} from "@anvil-agent/config";
import { mergePriceCatalogs, pricesFromSource } from "@anvil-agent/llm";

const root = process.cwd();
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** What a price source publishes: two providers, one id both of them price, entries without a price. */
const SOURCE = {
	anthropic: {
		id: "anthropic",
		models: {
			"claude-opus-4-6": {
				id: "claude-opus-4-6",
				cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 },
			},
			"claude-haiku-4-5": { id: "claude-haiku-4-5", cost: { input: 1, output: 5, cache_read: 0.1 } },
			"claude-local": { id: "claude-local", cost: { input: 0, output: 0 } },
			"no-cost": { id: "no-cost" },
			"broken-cost": { id: "broken-cost", cost: { input: "3", output: 15 } },
		},
	},
	openai: {
		id: "openai",
		models: {
			"gpt-5": { id: "gpt-5", cost: { input: 1.25, output: 10, cacheRead: 0.125 } },
			"claude-haiku-4-5": { id: "claude-haiku-4-5", cost: { input: 2, output: 9 } },
		},
	},
	"no-models": { id: "no-models" },
};

/** A source that answers one document, or one status. */
async function startSource(body: string, status = 200): Promise<string> {
	const server = createServer((_req, res) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(body);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}/api.json`;
}

/** A port nothing listens on. */
async function deadUrl(): Promise<string> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return `http://127.0.0.1:${port}/api.json`;
}

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: root, windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf-8");
		child.stderr.setEncoding("utf-8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

function lines(text: string): string[] {
	return text.split(/\r?\n/).filter((line) => line.length > 0);
}

async function workspace(): Promise<string> {
	return mkdtemp(join(tmpdir(), "anvil-price-table-"));
}

describe("prices a published source lists", () => {
	it("reads the rates of every model that carries one", () => {
		const result = pricesFromSource(SOURCE);

		expect(result.prices["claude-opus-4-6"]).toEqual({ input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 });
		expect(result.prices["gpt-5"]).toEqual({ input: 1.25, output: 10, cacheRead: 0.125 });
		expect(result.prices["claude-local"]).toEqual({ input: 0, output: 0 });
		expect(Object.keys(result.prices).sort()).toEqual([
			"claude-haiku-4-5",
			"claude-local",
			"claude-opus-4-6",
			"gpt-5",
		]);
		expect(result).toMatchObject({ providers: 3, models: 4, skipped: 2 });
	});

	it("keeps the first provider that prices an id, and names the ids that are ambiguous", () => {
		const result = pricesFromSource(SOURCE);

		expect(result.prices["claude-haiku-4-5"]).toEqual({ input: 1, output: 5, cacheRead: 0.1 });
		expect(result.ambiguous).toEqual(["claude-haiku-4-5"]);
	});

	it("reads the providers it is asked for", () => {
		const result = pricesFromSource(SOURCE, { provider: "openai" });

		expect(Object.keys(result.prices).sort()).toEqual(["claude-haiku-4-5", "gpt-5"]);
		expect(result.prices["claude-haiku-4-5"]).toEqual({ input: 2, output: 9 });
		expect(result).toMatchObject({ providers: 1, ambiguous: [] });
		expect(Object.keys(pricesFromSource(SOURCE, { provider: ["anthropic", "openai"] }).prices)).toHaveLength(4);
	});

	it("refuses a provider the source does not list, and a document that is not a map of providers", () => {
		expect(() => pricesFromSource(SOURCE, { provider: "nope" })).toThrow(/no provider "nope" in this price source/);
		expect(() => pricesFromSource(SOURCE, { provider: ["openai", "nope"] })).toThrow(/no provider "nope"/);
		for (const document of [[], "prices", null, 3]) {
			expect(() => pricesFromSource(document), JSON.stringify(document)).toThrow(
				/a price source that maps a provider id to its models/,
			);
		}
	});
});

describe("price catalogs laid over each other", () => {
	it("lets the later catalog win, rate by rate", () => {
		const merged = mergePriceCatalogs(
			{ m: { input: 3, output: 15, cacheRead: 0.3 }, other: { input: 1, output: 1 } },
			undefined,
			{ m: { input: 2, output: 20 } },
		);

		expect(merged).toEqual({
			m: { input: 2, output: 20, cacheRead: 0.3 },
			other: { input: 1, output: 1 },
		});
		expect(mergePriceCatalogs(undefined, undefined)).toEqual({});
	});
});

describe("a project's price table", () => {
	const table: PriceTable = {
		source: "https://prices.test/api.json",
		fetchedAt: "2026-12-24T10:00:00.000Z",
		prices: { m: { input: 3, output: 15, cacheRead: 0.3 } },
	};

	it("is written so that a run can read it back", async () => {
		const cwd = await workspace();
		const file = priceTableFile(cwd);

		await writePriceTable(file, table);

		expect(await readPriceTable(file)).toEqual(table);
		expect(await readPriceTable(join(cwd, ".anvil", "missing.json"))).toBeUndefined();
	});

	it("names the file when it cannot be read", async () => {
		const file = join(await workspace(), "prices.json");
		await writeFile(file, "not json", "utf-8");

		await expect(readPriceTable(file)).rejects.toThrow(ConfigError);
		await expect(readPriceTable(file)).rejects.toThrow(/prices\.json is not valid JSON/);
	});

	it("refuses a table it cannot price with", () => {
		const broken: [string, RegExp][] = [
			["[]", /must hold a JSON object/],
			['{"source":"s","fetchedAt":"t","prices":{},"extra":1}', /unknown setting "extra"; known settings: source, fetchedAt, prices/],
			['{"fetchedAt":"t","prices":{}}', /"source" must be a non-empty string/],
			['{"source":"s","prices":{}}', /"fetchedAt" must be a non-empty string/],
			['{"source":"s","fetchedAt":"t"}', /"prices" must be an object that maps a model id/],
			['{"source":"s","fetchedAt":"t","prices":{"m":{"input":3}}}', /"prices" must be the price of m needs "output"/],
		];
		for (const [text, expected] of broken) {
			expect(() => parsePriceTable(text, "prices.json"), text).toThrow(expected);
		}
	});

	it("reads a byte order mark a Windows editor left", () => {
		expect(parsePriceTable(`\uFEFF${JSON.stringify(table)}`, "prices.json")).toEqual(table);
	});
});

describe("reading a price source", () => {
	it("returns the document a source publishes", async () => {
		const url = "https://prices.test/api.json";
		const fetchOk: typeof globalThis.fetch = async () => new Response(JSON.stringify(SOURCE), { status: 200 });

		expect(await fetchPriceSource(url, { fetch: fetchOk })).toEqual(SOURCE);
	});

	it("says what went wrong when a source cannot be read", async () => {
		const url = "https://prices.test/api.json";
		const failing: typeof globalThis.fetch = async () => {
			throw new TypeError("fetch failed");
		};
		const serverError: typeof globalThis.fetch = async () => new Response("no", { status: 503 });
		const notJson: typeof globalThis.fetch = async () => new Response("<html>", { status: 200 });

		await expect(fetchPriceSource(url, { fetch: failing })).rejects.toThrow(
			/cannot read prices from https:\/\/prices\.test\/api\.json: fetch failed/,
		);
		await expect(fetchPriceSource(url, { fetch: serverError })).rejects.toThrow(/answered HTTP 503/);
		await expect(fetchPriceSource(url, { fetch: notJson })).rejects.toThrow(/are not valid JSON/);
		await expect(fetchPriceSource(await deadUrl(), { timeoutMs: 2_000 })).rejects.toThrow(/cannot read prices from/);
	});
});

describe("anvil prices", () => {
	it("reads a source into the project's table, and prints where the prices came from", async () => {
		const cwd = await workspace();
		const url = await startSource(JSON.stringify(SOURCE));

		const synced = await anvil(["prices", "--sync", "--source", url, "--cwd", cwd]);
		expect(synced.status).toBe(0);
		expect(lines(synced.stdout)).toEqual([
			`wrote ${priceTableFile(cwd)}`,
			`4 models from ${url} (3 providers)`,
			"1 ids are priced by more than one provider and kept the first price; --provider <id> reads one provider",
		]);

		const file = priceTableFile(cwd);
		const table = await readPriceTable(file);
		expect(table?.source).toBe(url);
		expect(table?.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		expect(table?.prices["claude-opus-4-6"]).toEqual({ input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 });

		const listed = await anvil(["prices", "--cwd", cwd, "--json"]);
		expect(listed.status).toBe(0);
		expect(JSON.parse(listed.stdout)["gpt-5"]).toEqual({ input: 1.25, output: 10, cacheRead: 0.125 });

		const text = lines((await anvil(["prices", "--cwd", cwd])).stdout);
		expect(text[0]).toBe(`# ${file} (${url}, fetched ${table?.fetchedAt})`);
		expect(text.some((line) => line.startsWith("claude-opus-4-6"))).toBe(true);
	}, 60_000);

	it("lets the prices a project writes by hand win over the table", async () => {
		const cwd = await workspace();
		const url = await startSource(JSON.stringify(SOURCE));
		expect((await anvil(["prices", "--sync", "--source", url, "--provider", "openai", "--cwd", cwd])).status).toBe(0);
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(
			join(cwd, ".anvil", "config.json"),
			JSON.stringify({ prices: { "gpt-5": { input: 9, output: 9 } } }),
			"utf-8",
		);

		const listed = await anvil(["prices", "--cwd", cwd, "--json"]);

		expect(listed.status).toBe(0);
		expect(JSON.parse(listed.stdout)).toEqual({
			"gpt-5": { input: 9, output: 9, cacheRead: 0.125 },
			"claude-haiku-4-5": { input: 2, output: 9 },
		});
	}, 60_000);

	it("refuses a source it cannot use with one line, and writes no table", async () => {
		const cwd = await workspace();
		const url = await startSource(JSON.stringify(SOURCE));
		const empty = await startSource("{}");
		const broken = await startSource("not json");
		const failing = await startSource("{}", 500);

		const unknownProvider = await anvil(["prices", "--sync", "--source", url, "--provider", "nope", "--cwd", cwd]);
		expect(unknownProvider.status).toBe(1);
		expect(lines(unknownProvider.stderr)).toEqual([
			'[anvil] no provider "nope" in this price source (it lists 3 providers)',
		]);

		const badFlag = await anvil(["prices", "--sync", "--source", "soon", "--cwd", cwd]);
		expect(badFlag.status).toBe(1);
		expect(lines(badFlag.stderr)).toEqual(["[anvil] invalid --source soon; expected an http or https URL"]);

		const badProvider = await anvil(["prices", "--sync", "--source", url, "--provider", ",", "--cwd", cwd]);
		expect(badProvider.status).toBe(1);
		expect(lines(badProvider.stderr)).toEqual(["[anvil] invalid --provider ,"]);

		const noPrices = await anvil(["prices", "--sync", "--source", empty, "--cwd", cwd]);
		expect(noPrices.status).toBe(1);
		expect(lines(noPrices.stderr)).toEqual([`[anvil] no model in ${empty} carries a price`]);

		const notJson = await anvil(["prices", "--sync", "--source", broken, "--cwd", cwd]);
		expect(notJson.status).toBe(1);
		expect(lines(notJson.stderr)[0]).toMatch(/^\[anvil\] prices from .* are not valid JSON/);

		const serverError = await anvil(["prices", "--sync", "--source", failing, "--cwd", cwd]);
		expect(serverError.status).toBe(1);
		expect(lines(serverError.stderr)).toEqual([`[anvil] prices from ${failing} answered HTTP 500`]);

		expect(await readPriceTable(priceTableFile(cwd))).toBeUndefined();
	}, 90_000);
});
