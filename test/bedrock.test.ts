import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState } from "@anvil-agent/gateway";
import {
	bedrockPath,
	collectCanonicalResponse,
	fromBedrockResponse,
	parseBedrockStream,
	toBedrockRequest,
	upstreamAdapter,
	type CanonicalRequest,
	type CanonicalStreamEvent,
} from "@anvil-agent/llm";

const MODEL = "anthropic.claude-3-5-sonnet-20241022-v2:0";

const request: CanonicalRequest = {
	model: MODEL,
	system: "be brief",
	messages: [
		{ role: "user", content: [{ type: "text", text: "read a.ts" }] },
		{
			role: "assistant",
			content: [
				{ type: "text", text: "on it" },
				{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
			],
		},
		{
			role: "tool",
			content: [{ type: "text", text: "export const a = 1;" }],
			toolCallId: "call_1",
			toolName: "read",
			isError: false,
		},
	],
	tools: [
		{
			name: "read",
			description: "Read a file",
			parameters: { type: "object", properties: { path: { type: "string" } } },
		},
	],
	toolChoice: "auto",
	maxTokens: 512,
	stream: false,
};

/** One AWS event stream frame: prelude, string headers, JSON payload, checksums. */
function frame(headers: Record<string, string>, payload: unknown): Uint8Array {
	const encoder = new TextEncoder();
	const header: number[] = [];
	for (const [name, value] of Object.entries(headers)) {
		const nameBytes = encoder.encode(name);
		const valueBytes = encoder.encode(value);
		header.push(
			nameBytes.length,
			...nameBytes,
			7,
			valueBytes.length >> 8,
			valueBytes.length & 0xff,
			...valueBytes,
		);
	}
	const body = encoder.encode(JSON.stringify(payload));
	const total = 12 + header.length + body.length + 4;
	const bytes = new Uint8Array(total);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, total);
	view.setUint32(4, header.length);
	bytes.set(header, 12);
	bytes.set(body, 12 + header.length);
	return bytes;
}

function eventFrame(eventType: string, payload: unknown): Uint8Array {
	return frame(
		{ ":message-type": "event", ":event-type": eventType, ":content-type": "application/json" },
		payload,
	);
}

function byteStream(frames: Uint8Array[], chunkSize = Number.POSITIVE_INFINITY): ReadableStream<Uint8Array> {
	const all = new Uint8Array(frames.reduce((total, part) => total + part.byteLength, 0));
	let offset = 0;
	for (const part of frames) {
		all.set(part, offset);
		offset += part.byteLength;
	}
	return new ReadableStream({
		start(controller) {
			for (let start = 0; start < all.byteLength; start += chunkSize) {
				controller.enqueue(all.slice(start, Math.min(start + chunkSize, all.byteLength)));
			}
			controller.close();
		},
	});
}

async function collect(
	frames: Uint8Array[],
	chunkSize?: number,
): Promise<{ events: CanonicalStreamEvent[]; response: ReturnType<typeof collectCanonicalResponse> }> {
	const events: CanonicalStreamEvent[] = [];
	for await (const streamEvent of parseBedrockStream(byteStream(frames, chunkSize))) {
		events.push(streamEvent);
	}
	return { events, response: collectCanonicalResponse(events) };
}

describe("the Bedrock Converse protocol", () => {
	it("names the model and the streaming mode in the path, without a version segment", () => {
		expect(bedrockPath(MODEL, false)).toBe(`model/${encodeURIComponent(MODEL)}/converse`);
		expect(bedrockPath("us.amazon.nova-pro-v1:0", true)).toBe(
			"model/us.amazon.nova-pro-v1%3A0/converse-stream",
		);
		expect(upstreamAdapter("bedrock-converse").url("https://bedrock-runtime.eu-west-1.amazonaws.com", request)).toBe(
			`https://bedrock-runtime.eu-west-1.amazonaws.com/model/${encodeURIComponent(MODEL)}/converse`,
		);
	});

	it("turns a canonical request into messages, system, tools and config", () => {
		const wire = toBedrockRequest(request);
		expect(wire.system).toEqual([{ text: "be brief" }]);
		expect(wire.messages).toEqual([
			{ role: "user", content: [{ text: "read a.ts" }] },
			{
				role: "assistant",
				content: [
					{ text: "on it" },
					{ toolUse: { toolUseId: "call_1", name: "read", input: { path: "a.ts" } } },
				],
			},
			{
				role: "user",
				content: [
					{
						toolResult: {
							toolUseId: "call_1",
							content: [{ text: "export const a = 1;" }],
							status: "success",
						},
					},
				],
			},
		]);
		expect(wire.inferenceConfig).toEqual({ maxTokens: 512 });
		expect(wire.toolConfig).toEqual({
			tools: [
				{
					toolSpec: {
						name: "read",
						description: "Read a file",
						inputSchema: { json: { type: "object", properties: { path: { type: "string" } } } },
					},
				},
			],
			toolChoice: { auto: {} },
		});
	});

	it("writes cache points only when a long retention is asked for", () => {
		const breakpoint = { cachePoint: { type: "default" } };
		const long = toBedrockRequest({ ...request, cacheRetention: "long" });
		expect(long.system?.at(-1)).toEqual(breakpoint);
		expect(long.system?.slice(0, -1)).toEqual([{ text: "be brief" }]);
		expect(long.toolConfig?.tools.at(-1)).toEqual(breakpoint);
		expect(long.toolConfig?.tools.slice(0, -1)).toHaveLength(1);
		expect(long.messages.at(-1)?.content.at(-1)).toEqual(breakpoint);
		expect(long.messages.slice(0, -1).flatMap((message) => message.content)).not.toContainEqual(breakpoint);

		for (const cacheRetention of [undefined, "short", "none"] as const) {
			expect(JSON.stringify(toBedrockRequest({ ...request, cacheRetention }))).not.toContain("cachePoint");
		}
	});

	it("skips a breakpoint in a part of the request that is not there", () => {
		const wire = toBedrockRequest({
			model: MODEL,
			stream: false,
			cacheRetention: "long",
			messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
		});
		expect(wire.system).toBeUndefined();
		expect(wire.toolConfig).toBeUndefined();
		expect(wire.messages).toEqual([
			{ role: "user", content: [{ text: "hi" }, { cachePoint: { type: "default" } }] },
		]);
	});

	it("maps every tool choice, and drops the tools when none may be called", () => {
		expect(toBedrockRequest({ ...request, toolChoice: "required" }).toolConfig?.toolChoice).toEqual({ any: {} });
		expect(toBedrockRequest({ ...request, toolChoice: { name: "read" } }).toolConfig?.toolChoice).toEqual({
			tool: { name: "read" },
		});
		expect(toBedrockRequest({ ...request, toolChoice: "none" }).toolConfig).toBeUndefined();
	});

	it("folds consecutive turns of one role, marks a failed tool result and carries an image", () => {
		const wire = toBedrockRequest({
			model: MODEL,
			stream: false,
			messages: [
				{
					role: "user",
					content: [
						{ type: "text", text: "look" },
						{ type: "image", data: "AAAA", mimeType: "image/png" },
					],
				},
				{
					role: "tool",
					content: [{ type: "text", text: "no such file" }],
					toolCallId: "call_1",
					toolName: "read",
					isError: true,
				},
				{
					role: "assistant",
					content: [
						{ type: "reasoning", text: "thinking" },
						{ type: "text", text: "on it" },
					],
				},
			],
		});

		expect(wire.messages).toEqual([
			{
				role: "user",
				content: [
					{ text: "look" },
					{ image: { format: "png", source: { bytes: "AAAA" } } },
					{
						toolResult: {
							toolUseId: "call_1",
							content: [{ text: "no such file" }],
							status: "error",
						},
					},
				],
			},
			{ role: "assistant", content: [{ text: "on it" }] },
		]);
	});

	it("reads a response with a tool call and its cache tokens", () => {
		const response = fromBedrockResponse({
			output: {
				message: {
					role: "assistant",
					content: [
						{ text: "hi" },
						{ toolUse: { toolUseId: "tooluse_1", name: "read", input: { path: "a.ts" } } },
					],
				},
			},
			stopReason: "tool_use",
			usage: {
				inputTokens: 11,
				outputTokens: 7,
				totalTokens: 18,
				cacheReadInputTokens: 4,
				cacheWriteInputTokens: 2,
			},
			metrics: { latencyMs: 12 },
		});

		expect(response.content).toEqual([
			{ type: "text", text: "hi" },
			{ type: "toolCall", id: "tooluse_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({
			inputTokens: 11,
			outputTokens: 7,
			cacheReadTokens: 4,
			cacheWriteTokens: 2,
			totalTokens: 18,
		});
	});

	it("reports a refusal, a token limit and an error body", () => {
		const refused = fromBedrockResponse({
			output: { message: { role: "assistant", content: [] } },
			stopReason: "content_filtered",
		});
		expect(refused.finishReason).toBe("error");
		expect(refused.error).toBe("bedrock stopped the response: content_filtered");

		const limited = fromBedrockResponse({
			output: { message: { role: "assistant", content: [{ text: "half" }] } },
			stopReason: "max_tokens",
		});
		expect(limited.finishReason).toBe("length");

		const failed = fromBedrockResponse({ message: "The security token included in the request is invalid" });
		expect(failed.finishReason).toBe("error");
		expect(failed.error).toBe("The security token included in the request is invalid");
	});

	it("reassembles text, a tool call and usage from the event stream", async () => {
		const { response } = await collect([
			eventFrame("messageStart", { role: "assistant" }),
			eventFrame("contentBlockStart", { start: {}, contentBlockIndex: 0 }),
			eventFrame("contentBlockDelta", { delta: { text: "Hello " }, contentBlockIndex: 0 }),
			eventFrame("contentBlockDelta", { delta: { text: "world" }, contentBlockIndex: 0 }),
			eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
			eventFrame("contentBlockStart", {
				start: { toolUse: { toolUseId: "tooluse_1", name: "read" } },
				contentBlockIndex: 1,
			}),
			eventFrame("contentBlockDelta", { delta: { toolUse: { input: '{"path":' } }, contentBlockIndex: 1 }),
			eventFrame("contentBlockDelta", { delta: { toolUse: { input: '"a.ts"}' } }, contentBlockIndex: 1 }),
			eventFrame("contentBlockStop", { contentBlockIndex: 1 }),
			eventFrame("messageStop", { stopReason: "tool_use" }),
			eventFrame("metadata", {
				usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
				metrics: { latencyMs: 3 },
			}),
		]);

		expect(response.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "toolCall", id: "tooluse_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 7, totalTokens: 12 });
	});

	it("reads frames that arrive in pieces and keeps a thought apart from the answer", async () => {
		const { response } = await collect(
			[
				eventFrame("messageStart", { role: "assistant" }),
				eventFrame("contentBlockStart", { start: {}, contentBlockIndex: 0 }),
				eventFrame("contentBlockDelta", {
					delta: { reasoningContent: { text: "thinking" } },
					contentBlockIndex: 0,
				}),
				eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
				eventFrame("contentBlockStart", { start: {}, contentBlockIndex: 1 }),
				eventFrame("contentBlockDelta", { delta: { text: "answer" }, contentBlockIndex: 1 }),
				eventFrame("contentBlockStop", { contentBlockIndex: 1 }),
				eventFrame("messageStop", { stopReason: "end_turn" }),
			],
			7,
		);

		expect(response.content).toEqual([
			{ type: "reasoning", text: "thinking" },
			{ type: "text", text: "answer" },
		]);
		expect(response.finishReason).toBe("stop");
	});

	it("ends the stream on an exception and on an unmodeled error", async () => {
		const throttled = await collect([
			eventFrame("messageStart", { role: "assistant" }),
			frame(
				{
					":message-type": "exception",
					":exception-type": "throttlingException",
					":content-type": "application/json",
				},
				{ message: "Too many requests" },
			),
		]);
		expect(throttled.events[0]).toEqual({ type: "start", id: "", model: "" });
		expect(throttled.events.at(-1)).toEqual({ type: "finish", reason: "error", error: "Too many requests" });

		const unmodeled = await collect([
			frame({ ":message-type": "error", ":error-code": "InternalFailure", ":error-message": "boom" }, {}),
		]);
		expect(unmodeled.events.at(-1)).toEqual({ type: "finish", reason: "error", error: "boom" });
	});
});

interface UpstreamCall {
	url: string;
	accept: string;
	authorization: string;
	body: Record<string, unknown>;
}

const BEDROCK_STREAM_FRAMES = [
	eventFrame("messageStart", { role: "assistant" }),
	eventFrame("contentBlockStart", { start: {}, contentBlockIndex: 0 }),
	eventFrame("contentBlockDelta", { delta: { text: "switched" }, contentBlockIndex: 0 }),
	eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
	eventFrame("messageStop", { stopReason: "end_turn" }),
	eventFrame("metadata", {
		usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
		metrics: { latencyMs: 5 },
	}),
];

const BEDROCK_JSON = {
	output: { message: { role: "assistant", content: [{ text: "done" }] } },
	stopReason: "end_turn",
	usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
	metrics: { latencyMs: 5 },
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startBedrockGateway(calls: UpstreamCall[]): Promise<string> {
	const handler = createGatewayHandler({
		accounts: [
			{
				id: "acct-bedrock",
				provider: "aws",
				protocol: "bedrock-converse",
				baseUrl: "http://upstream.test",
				apiKey: "key-b",
				models: [MODEL],
			},
		],
		fetch: async (input, init) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			calls.push({
				url,
				accept: headers.get("accept") ?? "",
				authorization: headers.get("authorization") ?? "",
				body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			});
			return url.includes("/converse-stream")
				? new Response(byteStream(BEDROCK_STREAM_FRAMES), {
						status: 200,
						headers: { "content-type": "application/vnd.amazon.eventstream" },
					})
				: new Response(JSON.stringify(BEDROCK_JSON), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
		},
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

function messagesRequest(url: string, stream: boolean): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model: MODEL,
			max_tokens: 64,
			stream,
			messages: [{ role: "user", content: "hi" }],
		}),
	});
}

describe("a Bedrock upstream behind the gateway", () => {
	it("translates a streaming Anthropic client request", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startBedrockGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, true);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("acct-bedrock");
		expect(calls[0].url).toBe(`http://upstream.test/model/${encodeURIComponent(MODEL)}/converse-stream`);
		expect(calls[0].accept).toBe("application/vnd.amazon.eventstream");
		expect(calls[0].authorization).toBe("Bearer key-b");
		expect(calls[0].body).toEqual({
			messages: [{ role: "user", content: [{ text: "hi" }] }],
			inferenceConfig: { maxTokens: 64 },
		});

		const text = await response.text();
		expect(text).toContain("event: message_start");
		expect(text).toContain('"text":"switched"');
		expect(text).toContain("event: message_stop");
	});

	it("answers a non-streaming client from a Converse response", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startBedrockGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, false);

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe(`http://upstream.test/model/${encodeURIComponent(MODEL)}/converse`);
		expect(calls[0].accept).toBe("application/json");
		const body = (await response.json()) as { content: unknown };
		expect(body.content).toEqual([{ type: "text", text: "done" }]);
	});
});
