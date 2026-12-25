import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState } from "@anvil-agent/gateway";
import {
	collectCanonicalResponse,
	fromMistralResponse,
	mistralToolCallId,
	mistralUrl,
	toMistralRequest,
	upstreamAdapter,
	type CanonicalRequest,
	type CanonicalStreamEvent,
} from "@anvil-agent/llm";

const MODEL = "mistral-large-latest";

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

/** One chunk of Mistral's stream, which is the Chat Completions framing. */
function chunk(frame: Record<string, unknown>): string {
	return `data: ${JSON.stringify(frame)}\n\n`;
}

function body(text: string, chunkSize = Number.POSITIVE_INFINITY): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	return new ReadableStream({
		start(controller) {
			for (let start = 0; start < bytes.byteLength; start += chunkSize) {
				controller.enqueue(bytes.slice(start, Math.min(start + chunkSize, bytes.byteLength)));
			}
			controller.close();
		},
	});
}

async function collect(
	text: string,
	chunkSize?: number,
): Promise<{ events: CanonicalStreamEvent[]; response: ReturnType<typeof collectCanonicalResponse> }> {
	const events: CanonicalStreamEvent[] = [];
	for await (const event of upstreamAdapter("mistral-chat").stream(body(text, chunkSize))) events.push(event);
	return { events, response: collectCanonicalResponse(events) };
}

describe("the Mistral chat protocol", () => {
	it("answers under /v1/chat/completions, whatever the base URL names", () => {
		expect(mistralUrl("https://api.mistral.ai")).toBe("https://api.mistral.ai/v1/chat/completions");
		expect(mistralUrl("https://proxy.test/v1/")).toBe("https://proxy.test/v1/chat/completions");
		expect(upstreamAdapter("mistral-chat").url("https://api.mistral.ai", request)).toBe(
			"https://api.mistral.ai/v1/chat/completions",
		);
		expect(upstreamAdapter("mistral-chat").headers(request)).toEqual({ accept: "application/json" });
		expect(upstreamAdapter("mistral-chat").headers({ ...request, stream: true })).toEqual({
			accept: "text/event-stream",
		});
	});

	it("turns a canonical request into messages, tools and config", () => {
		const id = mistralToolCallId("call_1");
		const wire = toMistralRequest(request);
		expect(wire.messages).toEqual([
			{ role: "system", content: "be brief" },
			{ role: "user", content: "read a.ts" },
			{
				role: "assistant",
				content: "on it",
				tool_calls: [{ id, type: "function", function: { name: "read", arguments: '{"path":"a.ts"}' } }],
			},
			{ role: "tool", tool_call_id: id, name: "read", content: "export const a = 1;" },
		]);
		expect(wire.tools).toEqual([
			{
				type: "function",
				function: {
					name: "read",
					description: "Read a file",
					parameters: { type: "object", properties: { path: { type: "string" } } },
				},
			},
		]);
		expect(wire.tool_choice).toBe("auto");
		expect(wire.max_tokens).toBe(512);
		expect(wire.stream).toBe(false);
	});

	it("sends nothing Mistral would refuse as a parameter it does not know", () => {
		const wire = toMistralRequest({
			...request,
			stream: true,
			cacheKey: "session-1",
			cacheRetention: "short",
			reasoningEffort: "high",
			metadata: { trace: "1" },
			temperature: 0.2,
			stopSequences: ["</done>"],
		});
		expect(wire).not.toHaveProperty("stream_options");
		expect(wire).not.toHaveProperty("prompt_cache_key");
		expect(wire).not.toHaveProperty("reasoning_effort");
		expect(wire).not.toHaveProperty("metadata");
		expect(wire.temperature).toBe(0.2);
		expect(wire.stop).toEqual(["</done>"]);
	});

	it("sends the settings Mistral has of its own, and only those it is given", () => {
		expect(toMistralRequest(request)).not.toHaveProperty("safe_prompt");
		expect(toMistralRequest(request)).not.toHaveProperty("random_seed");
		expect(toMistralRequest(request)).not.toHaveProperty("parallel_tool_calls");
		expect(toMistralRequest({ ...request, providerOptions: { cohere: { thinking: true } } })).not.toHaveProperty(
			"safe_prompt",
		);

		const wire = toMistralRequest({
			...request,
			providerOptions: { mistral: { safePrompt: true, randomSeed: 42, parallelToolCalls: false } },
		});
		expect(wire.safe_prompt).toBe(true);
		expect(wire.random_seed).toBe(42);
		expect(wire.parallel_tool_calls).toBe(false);
	});

	it("maps the tool choices it can, carries an image and drops a thought", () => {
		expect(toMistralRequest({ ...request, toolChoice: "required" }).tool_choice).toBe("any");
		expect(toMistralRequest({ ...request, toolChoice: "none" }).tool_choice).toBe("none");
		expect(toMistralRequest({ ...request, toolChoice: { name: "read" } }).tool_choice).toBe("any");
		expect(toMistralRequest({ ...request, tools: undefined, toolChoice: "required" }).tool_choice).toBeUndefined();

		const wire = toMistralRequest({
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
					{ type: "text", text: "look" },
					{ type: "image_url", image_url: "data:image/png;base64,AAAA" },
				],
			},
			{ role: "assistant", content: "on it" },
		]);
	});

	it("keeps tool call ids inside what Mistral accepts", () => {
		expect(mistralToolCallId("D681PevKs")).toBe("D681PevKs");
		const id = mistralToolCallId("toolu_01ABCDEF");
		expect(id).toMatch(/^[A-Za-z0-9]{9}$/);
		expect(mistralToolCallId("toolu_01ABCDEF")).toBe(id);
		expect(mistralToolCallId("toolu_01ABCDEG")).not.toBe(id);

		const callId = mistralToolCallId("call_9");
		const wire = toMistralRequest({
			model: MODEL,
			stream: false,
			messages: [
				{ role: "assistant", content: [{ type: "toolCall", id: "call_9", name: "read", arguments: "{}" }] },
				{ role: "tool", content: [{ type: "text", text: "ok" }], toolCallId: "call_9" },
			],
		});
		expect(wire.messages).toEqual([
			{
				role: "assistant",
				content: "",
				tool_calls: [{ id: callId, type: "function", function: { name: "read", arguments: "{}" } }],
			},
			{ role: "tool", tool_call_id: callId, name: "read", content: "ok" },
		]);
	});

	it("reads a response with text, a tool call and its tokens", () => {
		const response = fromMistralResponse({
			id: "cmpl_1",
			model: MODEL,
			choices: [
				{
					index: 0,
					finish_reason: "tool_calls",
					message: {
						role: "assistant",
						content: "hi",
						tool_calls: [
							{ id: "D681PevKs", type: "function", function: { name: "read", arguments: '{"path":"a.ts"}' } },
						],
					},
				},
			],
			usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
		});

		expect(response.id).toBe("cmpl_1");
		expect(response.model).toBe(MODEL);
		expect(response.content).toEqual([
			{ type: "text", text: "hi" },
			{ type: "toolCall", id: "D681PevKs", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 });
	});

	it("reads a thought, the stop reason only Mistral sends and an error body", () => {
		const thought = fromMistralResponse({
			id: "cmpl_2",
			model: MODEL,
			choices: [
				{
					index: 0,
					finish_reason: "model_length",
					message: {
						role: "assistant",
						content: [
							{ type: "thinking", thinking: [{ type: "text", text: "counting" }] },
							{ type: "text", text: "half" },
						],
					},
				},
			],
			usage: { prompt_tokens: 3, completion_tokens: 4 },
		});
		expect(thought.content).toEqual([
			{ type: "reasoning", text: "counting" },
			{ type: "text", text: "half" },
		]);
		expect(thought.finishReason).toBe("length");
		expect(thought.usage).toEqual({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });

		const failed = fromMistralResponse({ object: "error", message: "invalid api key", type: "authentication_error" });
		expect(failed.finishReason).toBe("error");
		expect(failed.error).toBe("invalid api key");
	});

	it("reassembles text, a tool call and the usage of the last chunk", async () => {
		const { response } = await collect(
			[
				chunk({
					id: "cmpl_1",
					model: MODEL,
					choices: [{ index: 0, delta: { role: "assistant", content: "Hello " }, finish_reason: null }],
				}),
				chunk({ id: "cmpl_1", model: MODEL, choices: [{ index: 0, delta: { content: "world" }, finish_reason: null }] }),
				chunk({
					id: "cmpl_1",
					model: MODEL,
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [
									{ index: 0, id: "D681PevKs", type: "function", function: { name: "read", arguments: '{"path":' } },
								],
							},
							finish_reason: null,
						},
					],
				}),
				chunk({
					id: "cmpl_1",
					model: MODEL,
					choices: [
						{
							index: 0,
							delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] },
							finish_reason: null,
						},
					],
				}),
				chunk({ id: "cmpl_1", model: MODEL, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
				chunk({
					id: "cmpl_1",
					model: MODEL,
					choices: [],
					usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
				}),
				"data: [DONE]\n\n",
			].join(""),
		);

		expect(response.id).toBe("cmpl_1");
		expect(response.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "toolCall", id: "D681PevKs", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 7, totalTokens: 12 });
	});

	it("reads frames that arrive in pieces and says why a long answer stopped", async () => {
		const { events, response } = await collect(
			[
				chunk({
					id: "cmpl_2",
					model: MODEL,
					choices: [{ index: 0, delta: { role: "assistant", content: "cut off" }, finish_reason: null }],
				}),
				chunk({
					id: "cmpl_2",
					model: MODEL,
					choices: [{ index: 0, delta: {}, finish_reason: "model_length" }],
					usage: { prompt_tokens: 1, completion_tokens: 2 },
				}),
			].join(""),
			5,
		);

		expect(response.content).toEqual([{ type: "text", text: "cut off" }]);
		expect(response.finishReason).toBe("length");
		expect(response.usage).toEqual({ inputTokens: 1, outputTokens: 2, totalTokens: 3 });
		expect(events.filter((event) => event.type === "text_end")).toEqual([{ type: "text_end", index: 0 }]);
		expect(events.at(-1)).toEqual({ type: "finish", reason: "length" });
	});
});

interface UpstreamCall {
	url: string;
	accept: string;
	authorization: string;
	body: Record<string, unknown>;
}

const MISTRAL_STREAM = [
	chunk({
		id: "cmpl_1",
		model: MODEL,
		choices: [{ index: 0, delta: { role: "assistant", content: "switched" }, finish_reason: null }],
	}),
	chunk({ id: "cmpl_1", model: MODEL, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
	chunk({
		id: "cmpl_1",
		model: MODEL,
		choices: [],
		usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
	}),
	"data: [DONE]\n\n",
].join("");

const MISTRAL_JSON = {
	id: "cmpl_1",
	object: "chat.completion",
	model: MODEL,
	choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "done" } }],
	usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startMistralGateway(calls: UpstreamCall[]): Promise<string> {
	const handler = createGatewayHandler({
		accounts: [
			{
				id: "acct-mistral",
				provider: "mistral",
				protocol: "mistral-chat",
				baseUrl: "http://upstream.test",
				apiKey: "key-m",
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
			return (init?.body ?? "").toString().includes('"stream":true')
				? new Response(body(MISTRAL_STREAM), { status: 200, headers: { "content-type": "text/event-stream" } })
				: new Response(JSON.stringify(MISTRAL_JSON), {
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

describe("a Mistral upstream behind the gateway", () => {
	it("translates a streaming Anthropic client request", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startMistralGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, true);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("acct-mistral");
		expect(calls[0].url).toBe("http://upstream.test/v1/chat/completions");
		expect(calls[0].accept).toBe("text/event-stream");
		expect(calls[0].authorization).toBe("Bearer key-m");
		expect(calls[0].body).toEqual({
			model: MODEL,
			messages: [{ role: "user", content: "hi" }],
			max_tokens: 64,
			stream: true,
		});

		const text = await response.text();
		expect(text).toContain("event: message_start");
		expect(text).toContain('"text":"switched"');
		expect(text).toContain("event: message_stop");
	});

	it("answers a non-streaming client from a chat response", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startMistralGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, false);

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/chat/completions");
		expect(calls[0].accept).toBe("application/json");
		const body = (await response.json()) as { content: unknown };
		expect(body.content).toEqual([{ type: "text", text: "done" }]);
	});
});
