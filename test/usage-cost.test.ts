import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { priceTableFile, writePriceTable } from "@anvil-agent/config";
import type { UsageSnapshot } from "@anvil-agent/gateway";
import { priceTokens } from "@anvil-agent/llm";

const root = process.cwd();
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** One priced entry and one nobody priced, as a gateway that has been serving for a while. */
const SNAPSHOT: UsageSnapshot = {
	since: 1_767_000_000_000,
	totals: {
		attempts: 2,
		requests: 2,
		failures: 0,
		inputTokens: 1_000_000,
		outputTokens: 500_000,
		cacheReadTokens: 2_000_000,
		cacheWriteTokens: 0,
		totalTokens: 3_500_000,
	},
	entries: [
		{
			accountId: "acct-a",
			provider: "mock",
			protocol: "anthropic-messages",
			model: "m-priced",
			attempts: 1,
			requests: 1,
			failures: 0,
			inputTokens: 1_000_000,
			outputTokens: 500_000,
			cacheReadTokens: 2_000_000,
			cacheWriteTokens: 0,
			totalTokens: 3_500_000,
		},
		{
			accountId: "acct-b",
			provider: "mock",
			protocol: "anthropic-messages",
			model: "m-unpriced",
			attempts: 1,
			requests: 1,
			failures: 0,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			totalTokens: 0,
		},
	],
};

async function startUsage(): Promise<string> {
	const server = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(SNAPSHOT));
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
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
	return mkdtemp(join(tmpdir(), "anvil-usage-cost-"));
}

describe("what a number of tokens costs", () => {
	it("prices input, output and cache tokens per million", () => {
		const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

		expect(priceTokens(price, { inputTokens: 1_000_000, outputTokens: 500_000 })).toBeCloseTo(10.5, 10);
		expect(
			priceTokens(price, {
				inputTokens: 1_000_000,
				outputTokens: 500_000,
				cacheReadTokens: 2_000_000,
				cacheWriteTokens: 1_000_000,
			}),
		).toBeCloseTo(14.85, 10);
	});

	it("charges nothing for cache tokens nobody priced, and nothing at all for a model nobody priced", () => {
		expect(priceTokens({ input: 2, output: 4 }, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 9_000_000 })).toBe(0);
		expect(priceTokens(undefined, { inputTokens: 1_000, outputTokens: 1_000 })).toBeUndefined();
	});
});

describe("anvil usage", () => {
	it("prices what the gateway spent from the project's price table", async () => {
		const cwd = await workspace();
		await writePriceTable(priceTableFile(cwd), {
			source: "https://prices.test/api.json",
			fetchedAt: "2026-12-24T10:00:00.000Z",
			prices: { "m-priced": { input: 3, output: 15, cacheRead: 0.3 } },
		});
		const gateway = await startUsage();

		const text = lines((await anvil(["usage", "--gateway", gateway, "--cwd", cwd])).stdout);
		expect(text[0]).toMatch(/\bcost$/);
		expect(text[1]).toMatch(/^acct-a\s+mock\s+m-priced\s+.*\s11\.1000$/);
		expect(text[2]).toMatch(/^acct-b\s+mock\s+m-unpriced\s+.*\s-$/);
		expect(text[3]).toMatch(/cost \$11\.1000 \(1 unpriced\)$/);

		const json = JSON.parse((await anvil(["usage", "--gateway", gateway, "--cwd", cwd, "--json"])).stdout) as {
			totals: { cost: number };
			entries: { model: string; cost: number | null }[];
		};
		expect(json.totals.cost).toBeCloseTo(11.1, 10);
		expect(json.entries.map((entry) => [entry.model, entry.cost])).toEqual([
			["m-priced", 11.1],
			["m-unpriced", null],
		]);
	}, 60_000);

	it("lets the prices a project writes by hand win, and prices an entry from them", async () => {
		const cwd = await workspace();
		await writePriceTable(priceTableFile(cwd), {
			source: "https://prices.test/api.json",
			fetchedAt: "2026-12-24T10:00:00.000Z",
			prices: { "m-priced": { input: 3, output: 15, cacheRead: 0.3 } },
		});
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(
			join(cwd, ".anvil", "config.json"),
			JSON.stringify({ prices: { "m-unpriced": { input: 1, output: 2 } } }),
			"utf-8",
		);
		const gateway = await startUsage();

		const json = JSON.parse((await anvil(["usage", "--gateway", gateway, "--cwd", cwd, "--json"])).stdout) as {
			entries: { model: string; cost: number | null }[];
		};

		expect(json.entries.map((entry) => entry.cost)).toEqual([11.1, 0]);
	}, 60_000);

	it("leaves the ledger as the gateway reported it when nothing is priced", async () => {
		const cwd = await workspace();
		const gateway = await startUsage();

		const text = lines((await anvil(["usage", "--gateway", gateway, "--cwd", cwd])).stdout);
		expect(text[0]).not.toMatch(/cost/);
		expect(text[3]).not.toMatch(/cost/);

		const json = JSON.parse((await anvil(["usage", "--gateway", gateway, "--cwd", cwd, "--json"])).stdout) as Record<
			string,
			unknown
		>;
		expect(json).toEqual(SNAPSHOT);
	}, 60_000);
});
