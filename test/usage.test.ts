import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGatewayHandler,
	defaultAccounts,
	GatewayState,
	UsageLedger,
	type UsageSnapshot,
} from "@anvil-agent/gateway";

const ANTHROPIC_STREAM = [
	'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":4,"output_tokens":0}}}\n\n',
	'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
	'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
	'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
	'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":9}}\n\n',
	'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join("");

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: "mock-anthropic",
	content: [{ type: "text", text: "hi" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

/** An upstream that answers on the Anthropic protocol; `rateLimited` is the key it refuses. */
function fakeUpstream(rateLimited?: string): typeof globalThis.fetch {
	return async (_input, init) => {
		const key = new Headers(init?.headers).get("x-api-key") ?? "";
		if (key === rateLimited) {
			return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
				status: 429,
				headers: { "content-type": "application/json" },
			});
		}
		const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
		if (body.stream === false) {
			return new Response(JSON.stringify(ANTHROPIC_JSON), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(ANTHROPIC_STREAM, { status: 200, headers: { "content-type": "text/event-stream" } });
	};
}

const unreachable: typeof globalThis.fetch = async () => {
	throw new Error("connect ECONNREFUSED");
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startTestGateway(fetchFn: typeof globalThis.fetch): Promise<string> {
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

function messagesRequest(url: string, body: unknown): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function usage(base: string): Promise<UsageSnapshot> {
	const response = await fetch(`${base}/usage`);
	expect(response.status).toBe(200);
	return (await response.json()) as UsageSnapshot;
}

describe("gateway usage", () => {
	it("starts empty", async () => {
		const snapshot = await usage(await startTestGateway(fakeUpstream()));

		expect(snapshot.entries).toEqual([]);
		expect(snapshot.totals).toMatchObject({ attempts: 0, requests: 0, failures: 0, totalTokens: 0 });
		expect(snapshot.since).toBeLessThanOrEqual(Date.now());
	});

	it("counts the tokens a streamed response reported", async () => {
		const base = await startTestGateway(fakeUpstream());
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-anthropic",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(response.status).toBe(200);
		await response.text();

		const snapshot = await usage(base);
		expect(snapshot.entries).toHaveLength(1);
		expect(snapshot.entries[0]).toMatchObject({
			accountId: "acct-a",
			provider: "mock-anthropic",
			protocol: "anthropic-messages",
			model: "mock-anthropic",
			attempts: 1,
			requests: 1,
			failures: 0,
			inputTokens: 4,
			outputTokens: 9,
			totalTokens: 13,
		});
		expect(snapshot.entries[0]?.lastUsedAt).toBeLessThanOrEqual(Date.now());
		expect(snapshot.totals).toMatchObject({ attempts: 1, requests: 1, failures: 0, totalTokens: 13 });
	});

	it("counts a response that was not streamed", async () => {
		const base = await startTestGateway(fakeUpstream());
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-anthropic",
			max_tokens: 64,
			stream: false,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(response.status).toBe(200);
		await response.text();

		expect((await usage(base)).totals).toMatchObject({ requests: 1, failures: 0, inputTokens: 4, outputTokens: 9 });
	});

	it("counts the account that failed and the one that answered", async () => {
		const base = await startTestGateway(fakeUpstream("key-a"));
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-anthropic",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(response.headers.get("x-anvil-account")).toBe("acct-b");
		await response.text();

		const snapshot = await usage(base);
		expect(snapshot.entries.map((entry) => entry.accountId)).toEqual(["acct-a", "acct-b"]);
		expect(snapshot.entries[0]).toMatchObject({ attempts: 1, requests: 0, failures: 1, totalTokens: 0 });
		expect(snapshot.entries[1]).toMatchObject({ attempts: 1, requests: 1, failures: 0, totalTokens: 13 });
		expect(snapshot.totals).toMatchObject({ attempts: 2, requests: 1, failures: 1, totalTokens: 13 });
	});

	it("counts every account it tried when no upstream answers", async () => {
		const base = await startTestGateway(unreachable);
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-anthropic",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(response.status).toBe(502);
		await response.text();

		const snapshot = await usage(base);
		expect(snapshot.entries).toHaveLength(2);
		expect(snapshot.totals).toMatchObject({ attempts: 2, requests: 0, failures: 2, totalTokens: 0 });
	});

	it("leaves the ledger alone for a model it does not serve", async () => {
		const base = await startTestGateway(fakeUpstream());
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-nope",
			max_tokens: 64,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(response.status).toBe(404);
		await response.text();

		expect((await usage(base)).entries).toEqual([]);
	});

	it("keeps one entry per account and model and adds them up", () => {
		const ledger = new UsageLedger();
		const accounts = defaultAccounts("http://upstream.test");

		ledger.succeed(accounts[0], "mock-anthropic", {
			inputTokens: 10,
			outputTokens: 5,
			cacheReadTokens: 2,
			cacheWriteTokens: 1,
			totalTokens: 0,
		});
		ledger.fail(accounts[0], "mock-anthropic");
		ledger.succeed(accounts[2], "mock-openai", { inputTokens: 1, outputTokens: 1, totalTokens: 2 });

		const snapshot = ledger.snapshot();
		expect(snapshot.entries.map((entry) => `${entry.accountId}/${entry.model}`)).toEqual([
			"acct-a/mock-anthropic",
			"acct-c/mock-openai",
		]);
		expect(snapshot.entries[0]).toMatchObject({
			attempts: 2,
			requests: 1,
			failures: 1,
			inputTokens: 10,
			outputTokens: 5,
			cacheReadTokens: 2,
			cacheWriteTokens: 1,
			totalTokens: 15,
		});
		expect(snapshot.totals).toMatchObject({ attempts: 3, requests: 2, failures: 1, totalTokens: 17 });
	});
});
