import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState } from "@anvil-agent/gateway";
import {
	createStreamFn,
	isRetryableError,
	isRetryableStatus,
	normalizeContext,
	retryAfterMs,
	retryDelayMs,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Model,
	type RetryInfo,
	type SimpleStreamOptions,
} from "@anvil-agent/llm";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

const model: Model<"anthropic-messages"> = {
	id: "mock-anthropic",
	name: "mock-anthropic",
	api: "anthropic-messages",
	provider: "anvil-gateway",
	baseUrl: "http://upstream.test",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: false,
	contextWindow: 200_000,
	maxTokens: 4096,
};

const context = normalizeContext({
	systemPrompt: "be brief",
	messages: [{ role: "user", content: "hi", timestamp: 0 }],
});

function textStream(text = "done"): Response {
	const frames = [
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	];
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A fetch that answers with the scripted step for the call it is on; the last step repeats. */
function scripted(steps: readonly (() => Response)[]): { fetch: typeof globalThis.fetch; calls: () => number } {
	let calls = 0;
	const fetchFn: typeof globalThis.fetch = async () => {
		const step = steps[Math.min(calls, steps.length - 1)];
		calls++;
		return step?.() ?? new Response("no scripted step", { status: 500 });
	};
	return { fetch: fetchFn, calls: () => calls };
}

async function finalMessage(stream: AssistantMessageEventStream): Promise<AssistantMessage> {
	let last: AssistantMessageEvent | undefined;
	for await (const event of stream) last = event;
	if (last?.type === "done") return last.message;
	if (last?.type === "error") return last.error;
	throw new Error("the stream ended without a final event");
}

function textOf(message: AssistantMessage): string {
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

async function client(
	steps: readonly (() => Response)[],
	options: SimpleStreamOptions = {},
): Promise<{ calls: number; message: AssistantMessage; retries: RetryInfo[] }> {
	const { fetch, calls } = scripted(steps);
	const retries: RetryInfo[] = [];
	const stream = createStreamFn("anthropic-messages")(model, context, {
		fetch,
		maxRetryDelayMs: 0,
		...options,
		onRetry: (info) => {
			retries.push(info);
		},
	});
	const message = await finalMessage(stream);
	return { calls: calls(), message, retries };
}

function status(code: number, body: string, headers: Record<string, string> = {}): () => Response {
	return () => new Response(body, { status: code, headers });
}

describe("which failures are retried", () => {
	it("retries a rate limit and a server error, not a request the provider refused", () => {
		for (const retryable of [408, 429, 500, 502, 503, 504]) expect(isRetryableStatus(retryable)).toBe(true);
		for (const final of [200, 400, 401, 403, 404, 409, 422]) expect(isRetryableStatus(final)).toBe(false);
	});

	it("treats a transport failure as retryable unless the request was aborted", () => {
		const controller = new AbortController();
		expect(isRetryableError(new TypeError("fetch failed"))).toBe(true);
		expect(isRetryableError(Object.assign(new Error("stopped"), { name: "AbortError" }))).toBe(false);

		controller.abort();
		expect(isRetryableError(new TypeError("fetch failed"), controller.signal)).toBe(false);
	});
});

describe("the wait before a retry", () => {
	it("reads the delay a response asks for", () => {
		expect(retryAfterMs(new Headers({ "retry-after": "2" }))).toBe(2000);
		expect(retryAfterMs(new Headers({ "retry-after-ms": "250" }))).toBe(250);
		expect(retryAfterMs(new Headers({ "retry-after-ms": "250", "retry-after": "2" }))).toBe(250);
		expect(retryAfterMs(new Headers({ "retry-after": "not a delay" }))).toBeUndefined();
		expect(retryAfterMs(new Headers())).toBeUndefined();

		const at = new Date(Date.now() + 5000).toUTCString();
		const asked = retryAfterMs(new Headers({ "retry-after": at }));
		expect(asked).toBeGreaterThan(3000);
		expect(asked).toBeLessThanOrEqual(5000);
	});

	it("doubles the backoff and stops at the ceiling", () => {
		expect(retryDelayMs(1)).toBe(500);
		expect(retryDelayMs(2)).toBe(1000);
		expect(retryDelayMs(3)).toBe(2000);
		expect(retryDelayMs(3, { maxRetryDelayMs: 1200 })).toBe(1200);
		expect(retryDelayMs(1, { baseDelayMs: 10 })).toBe(10);
	});

	it("gives up when the server asks for more than the client will wait", () => {
		const headers = new Headers({ "retry-after": "30" });
		expect(retryDelayMs(1, { headers })).toBe(30_000);
		expect(retryDelayMs(1, { headers, maxRetryDelayMs: 1000 })).toBeUndefined();
	});
});

describe("the client", () => {
	it("sends a rate limited request again and reports the retry", async () => {
		const { calls, message, retries } = await client([status(429, "slow down"), () => textStream()]);

		expect(calls).toBe(2);
		expect(textOf(message)).toBe("done");
		expect(message.stopReason).toBe("stop");
		expect(retries).toEqual([{ attempt: 1, maxRetries: 2, delayMs: 0, reason: "status", status: 429 }]);
	});

	it("sends a request again after a transport failure", async () => {
		const { calls, message, retries } = await client([
			() => {
				throw new TypeError("fetch failed");
			},
			() => textStream(),
		]);

		expect(calls).toBe(2);
		expect(textOf(message)).toBe("done");
		expect(retries).toEqual([
			{ attempt: 1, maxRetries: 2, delayMs: 0, reason: "network", error: "fetch failed" },
		]);
	});

	it("gives up after the retries it was allowed and reports the provider's error", async () => {
		const { calls, message, retries } = await client([status(503, "overloaded")], { maxRetries: 1 });

		expect(calls).toBe(2);
		expect(message.stopReason).toBe("error");
		expect(message.errorMessage).toBe("HTTP 503: overloaded");
		expect(retries).toHaveLength(1);
	});

	it("does not retry a request the provider refused", async () => {
		const { calls, message, retries } = await client([status(400, "bad request")]);

		expect(calls).toBe(1);
		expect(message.errorMessage).toBe("HTTP 400: bad request");
		expect(retries).toEqual([]);
	});

	it("does not retry when retries are off", async () => {
		const { calls, message } = await client([status(429, "slow down")], { maxRetries: 0 });

		expect(calls).toBe(1);
		expect(message.errorMessage).toBe("HTTP 429: slow down");
	});

	it("will not wait longer than it is allowed to", async () => {
		const { calls, message, retries } = await client([status(429, "slow down", { "retry-after": "30" })], {
			maxRetryDelayMs: 1000,
		});

		expect(calls).toBe(1);
		expect(message.errorMessage).toBe("HTTP 429: slow down");
		expect(retries).toEqual([]);
	});

	it("waits as long as the response asked for", async () => {
		const { calls, retries } = await client([status(429, "slow down", { "retry-after-ms": "20" }), () => textStream()], {
			maxRetryDelayMs: 1000,
		});

		expect(calls).toBe(2);
		expect(retries[0]?.delayMs).toBe(20);
	});

	it("does not retry once the request was aborted", async () => {
		const controller = new AbortController();
		const { calls, message } = await client(
			[
				() => {
					controller.abort();
					throw Object.assign(new Error("the request was aborted"), { name: "AbortError" });
				},
				() => textStream(),
			],
			{ signal: controller.signal },
		);

		expect(calls).toBe(1);
		expect(message.stopReason).toBe("aborted");
	});
});

async function startGateway(upstream: typeof globalThis.fetch): Promise<string> {
	const handler = createGatewayHandler({
		accounts: [
			{
				id: "acct-a",
				provider: "mock-anthropic",
				protocol: "anthropic-messages",
				baseUrl: "http://upstream.test",
				apiKey: "key-a",
				models: ["mock-anthropic"],
			},
		],
		fetch: upstream,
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

async function runWith(
	steps: readonly (() => Response)[],
	retry: boolean | { maxRetries?: number; maxRetryDelayMs?: number },
): Promise<{ result: Awaited<ReturnType<typeof runPrompt>>; calls: number; events: DomainEvent[] }> {
	const { fetch, calls } = scripted(steps);
	const events: DomainEvent[] = [];
	const gatewayUrl = await startGateway(fetch);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-retry-"));
	const result = await runPrompt({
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
		retry,
		onDomainEvent: (event) => events.push(event),
	});
	return { result, calls: calls(), events };
}

describe("a run", () => {
	it("retries a rate limited gateway response and records the event", async () => {
		const { result, calls, events } = await runWith(
			[status(429, "slow down", { "retry-after": "0" }), () => textStream()],
			{ maxRetryDelayMs: 0 },
		);

		expect(calls).toBe(2);
		expect(result.text).toBe("done");
		expect(result.retries).toBe(1);
		expect(events.filter((event) => event.type === "provider.retry")).toMatchObject([
			{ attempt: 1, delayMs: 0, reason: "status", status: 429 },
		]);
	});

	it("reports the provider's error once the retries run out", async () => {
		const { result, calls } = await runWith([status(503, "overloaded")], { maxRetries: 1, maxRetryDelayMs: 0 });

		expect(calls).toBe(2);
		expect(result.retries).toBe(1);
		expect(result.stopReason).toBe("error");
		expect(result.error).toContain("HTTP 503");
	});

	it("sends the request once when the run turns retries off", async () => {
		const { result, calls, events } = await runWith([status(429, "slow down")], false);

		expect(calls).toBe(1);
		expect(result.retries).toBe(0);
		expect(result.error).toContain("HTTP 429");
		expect(events.some((event) => event.type === "provider.retry")).toBe(false);
	});

	it("does not retry a provider that answers", async () => {
		const { result, calls } = await runWith([() => textStream()], true);

		expect(calls).toBe(1);
		expect(result.retries).toBe(0);
		expect(result.stopReason).toBe("stop");
	});
});
