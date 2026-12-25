import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "@anvil-agent/config";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { parsePriceCatalog, type PriceCatalog } from "@anvil-agent/llm";
import { runPrompt, type RunModelCost } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

/** One turn of ten input tokens and twenty output tokens, then the model stops. */
function textStream(): Response {
	const frames = [
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	];
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function startGateway(): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async () => textStream();
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function run(pricing: { modelCost?: RunModelCost; prices?: PriceCatalog }) {
	const gatewayUrl = await startGateway();
	const cwd = await mkdtemp(join(tmpdir(), "anvil-prices-"));
	return runPrompt({
		cwd,
		prompt: "say hi",
		gatewayUrl,
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
		...pricing,
	});
}

describe("a price catalog", () => {
	it("keeps the rates a model was given", () => {
		expect(parsePriceCatalog({ m: { input: 3, output: 15, cacheRead: 0.3 } })).toEqual({
			m: { input: 3, output: 15, cacheRead: 0.3 },
		});
		expect(parsePriceCatalog({})).toEqual({});
	});

	it("refuses rates it cannot price with", () => {
		const broken: [unknown, RegExp][] = [
			[[], /an object that maps a model id/],
			[{ "": { input: 1, output: 1 } }, /a non-empty model id/],
			[{ m: 3 }, /the price of m must be an object/],
			[{ m: { input: 1 } }, /the price of m needs "output"/],
			[{ m: { input: -1, output: 1 } }, /the price of m needs "input"/],
			[{ m: { input: 1, output: Number.NaN } }, /the price of m needs "output"/],
			[{ m: { input: 1, output: 2, cache: 3 } }, /unknown rate "cache"/],
		];
		for (const [value, expected] of broken) {
			expect(() => parsePriceCatalog(value), JSON.stringify(value)).toThrow(expected);
		}
	});

	it("reaches a run through the config file, and names the file when it is wrong", () => {
		const config = parseConfig('\uFEFF{"model":"m","prices":{"m":{"input":3,"output":15}}}', "cfg.json");

		expect(config.prices?.m).toEqual({ input: 3, output: 15 });
		expect(() => parseConfig('{"prices":{"m":{"input":3}}}', "cfg.json")).toThrow(ConfigError);
		expect(() => parseConfig('{"prices":{"m":{"input":3}}}', "cfg.json")).toThrow(
			/cfg\.json: "prices" must be the price of m needs "output"/,
		);
	});
});

describe("a run that has prices", () => {
	it("prices the model it uses from the catalog", async () => {
		const result = await run({ prices: { "mock-anthropic": { input: 1000, output: 1000 } } });

		expect(result.usage.cost.total).toBeCloseTo(0.03, 10);
	});

	it("lets an explicit price win over the catalog", async () => {
		const result = await run({
			modelCost: { input: 0, output: 0 },
			prices: { "mock-anthropic": { input: 1000, output: 1000 } },
		});

		expect(result.usage.cost.total).toBe(0);
	});

	it("reports no cost for a model the catalog does not carry", async () => {
		const result = await run({ prices: { "another-model": { input: 1000, output: 1000 } } });

		expect(result.usage.cost.total).toBe(0);
	});
});
