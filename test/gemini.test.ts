import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState } from "@anvil/gateway";
import {
	authHeaders,
	collectCanonicalResponse,
	endpointUrl,
	fromGeminiResponse,
	geminiPath,
	GeminiStreamDecoder,
	isUpstreamProtocol,
	isWireProtocol,
	parseSSE,
	toGeminiRequest,
	upstreamAdapter,
	type CanonicalRequest,
	type CanonicalStreamEvent,
	type SSEEvent,
} from "@anvil/llm";

const request: CanonicalRequest = {
	model: "gemini-2.5-pro",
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

function sseStream(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

async function decodeAll(
	decoder: { push: (frame: SSEEvent) => CanonicalStreamEvent[]; flush: () => CanonicalStreamEvent[] },
	text: string,
): Promise<CanonicalStreamEvent[]> {
	const events: CanonicalStreamEvent[] = [];
	for await (const frame of parseSSE(sseStream(text))) events.push(...decoder.push(frame));
	events.push(...decoder.flush());
	return events;
}

describe("the Gemini generateContent protocol", () => {
	it("names the model and the streaming mode in the path", () => {
		expect(geminiPath("gemini-2.5-pro", false)).toBe("models/gemini-2.5-pro:generateContent");
		expect(geminiPath("gemini-2.5-pro", true)).toBe("models/gemini-2.5-pro:streamGenerateContent?alt=sse");
		expect(geminiPath("models/gemini-2.5-flash", true)).toBe(
			"models/gemini-2.5-flash:streamGenerateContent?alt=sse",
		);
		expect(geminiPath("team/a b", false)).toBe("models/team%2Fa%20b:generateContent");
	});

	it("turns a canonical request into contents, tools and config", () => {
		const wire = toGeminiRequest(request);
		expect(wire.systemInstruction).toEqual({ parts: [{ text: "be brief" }] });
		expect(wire.contents).toEqual([
			{ role: "user", parts: [{ text: "read a.ts" }] },
			{
				role: "model",
				parts: [{ text: "on it" }, { functionCall: { name: "read", args: { path: "a.ts" } } }],
			},
			{
				role: "user",
				parts: [{ functionResponse: { name: "read", response: { result: "export const a = 1;" } } }],
			},
		]);
		expect(wire.tools).toEqual([
			{
				functionDeclarations: [
					{
						name: "read",
						description: "Read a file",
						parameters: { type: "object", properties: { path: { type: "string" } } },
					},
				],
			},
		]);
		expect(wire.toolConfig).toEqual({ functionCallingConfig: { mode: "AUTO" } });
		expect(wire.generationConfig).toEqual({ maxOutputTokens: 512 });
	});

	it("names a context cache the request reads its prefix from", () => {
		expect(toGeminiRequest(request).cachedContent).toBeUndefined();
		expect(toGeminiRequest({ ...request, providerOptions: { mistral: { safePrompt: true } } }).cachedContent).toBeUndefined();
		expect(
			toGeminiRequest({ ...request, providerOptions: { gemini: { cachedContent: "cachedContents/abc123" } } })
				.cachedContent,
		).toBe("cachedContents/abc123");
	});

	it("maps every tool choice onto functionCallingConfig", () => {
		expect(toGeminiRequest({ ...request, toolChoice: "none" }).toolConfig).toEqual({
			functionCallingConfig: { mode: "NONE" },
		});
		expect(toGeminiRequest({ ...request, toolChoice: "required" }).toolConfig).toEqual({
			functionCallingConfig: { mode: "ANY" },
		});
		expect(toGeminiRequest({ ...request, toolChoice: { name: "read" } }).toolConfig).toEqual({
			functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["read"] },
		});
	});

	it("folds consecutive turns of one role into a single content", () => {
		const wire = toGeminiRequest({
			model: "gemini-2.5-pro",
			stream: false,
			messages: [
				{ role: "user", content: [{ type: "text", text: "read a.ts" }] },
				{
					role: "tool",
					content: [{ type: "text", text: "export const a = 1;" }],
					toolCallId: "call_1",
					toolName: "read",
				},
				{
					role: "tool",
					content: [{ type: "text", text: "no such file" }],
					toolCallId: "call_2",
					toolName: "read",
					isError: true,
				},
			],
		});
		expect(wire.contents).toEqual([
			{
				role: "user",
				parts: [
					{ text: "read a.ts" },
					{ functionResponse: { name: "read", response: { result: "export const a = 1;" } } },
					{ functionResponse: { name: "read", response: { error: "no such file" } } },
				],
			},
		]);
	});

	it("keeps a system message and leaves out reasoning it did not issue", () => {
		const wire = toGeminiRequest({
			model: "gemini-2.5-pro",
			system: "be brief",
			stream: false,
			messages: [
				{ role: "system", content: [{ type: "text", text: "and kind" }] },
				{
					role: "assistant",
					content: [
						{ type: "reasoning", text: "thinking" },
						{ type: "text", text: "on it" },
					],
				},
			],
		});
		expect(wire.systemInstruction).toEqual({ parts: [{ text: "be brief\n\nand kind" }] });
		expect(wire.contents).toEqual([{ role: "model", parts: [{ text: "on it" }] }]);
	});

	it("reads a response with a tool call and counts thinking tokens as output", () => {
		const response = fromGeminiResponse({
			responseId: "resp_1",
			modelVersion: "gemini-2.5-pro",
			candidates: [
				{
					content: {
						role: "model",
						parts: [{ text: "hi" }, { functionCall: { name: "read", args: { path: "a.ts" } } }],
					},
					finishReason: "STOP",
				},
			],
			usageMetadata: {
				promptTokenCount: 11,
				candidatesTokenCount: 7,
				thoughtsTokenCount: 3,
				totalTokenCount: 21,
				cachedContentTokenCount: 2,
			},
		});

		expect(response.id).toBe("resp_1");
		expect(response.model).toBe("gemini-2.5-pro");
		expect(response.content).toEqual([
			{ type: "text", text: "hi" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 11, outputTokens: 10, cacheReadTokens: 2, totalTokens: 21 });
	});

	it("reports a refusal, a blocked prompt and an upstream error as errors", () => {
		const refused = fromGeminiResponse({ candidates: [{ finishReason: "SAFETY" }] });
		expect(refused.finishReason).toBe("error");
		expect(refused.error).toBe("gemini stopped the response: SAFETY");

		const blocked = fromGeminiResponse({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } });
		expect(blocked.finishReason).toBe("error");
		expect(blocked.error).toBe("gemini blocked the prompt: PROHIBITED_CONTENT");

		const failed = fromGeminiResponse({ error: { message: "API key not valid" } });
		expect(failed.finishReason).toBe("error");
		expect(failed.error).toBe("API key not valid");
	});

	it("stops on the token limit", () => {
		const response = fromGeminiResponse({
			candidates: [{ content: { parts: [{ text: "half" }] }, finishReason: "MAX_TOKENS" }],
		});
		expect(response.finishReason).toBe("length");
	});

	it("reassembles text, thoughts and a whole function call from chunks", async () => {
		const text = [
			'data: {"responseId":"resp_1","modelVersion":"gemini-2.5-pro","candidates":[{"content":{"role":"model","parts":[{"text":"Hello "}]}}]}\n\n',
			'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"world"},{"functionCall":{"name":"read","args":{"path":"a.ts"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":7,"thoughtsTokenCount":1,"totalTokenCount":13}}\n\n',
		].join("");

		const response = collectCanonicalResponse(await decodeAll(new GeminiStreamDecoder(), text));
		expect(response.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 8, totalTokens: 13 });
	});

	it("keeps a thought apart from the answer", async () => {
		const text =
			'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"thinking","thought":true},{"text":"answer"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":4,"totalTokenCount":6}}\n\n';

		const response = collectCanonicalResponse(await decodeAll(new GeminiStreamDecoder(), text));
		expect(response.content).toEqual([
			{ type: "reasoning", text: "thinking" },
			{ type: "text", text: "answer" },
		]);
		expect(response.finishReason).toBe("stop");
	});

	it("ends the stream on an upstream error and on a blocked prompt", async () => {
		const failed = await decodeAll(new GeminiStreamDecoder(), 'data: {"error":{"message":"quota exceeded"}}\n\n');
		expect(failed[0]).toEqual({ type: "start", id: "", model: "" });
		expect(failed.at(-1)).toEqual({ type: "finish", reason: "error", error: "quota exceeded" });

		const blocked = await decodeAll(
			new GeminiStreamDecoder(),
			'data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n',
		);
		expect(blocked.at(-1)).toEqual({ type: "finish", reason: "error", error: "gemini blocked the prompt: SAFETY" });
	});
});

describe("upstream adapters", () => {
	it("serves Gemini upstream without making it a client protocol", () => {
		expect(isWireProtocol("gemini-generate-content")).toBe(false);
		expect(isUpstreamProtocol("gemini-generate-content")).toBe(true);

		const adapter = upstreamAdapter("gemini-generate-content");
		expect(adapter.auth).toBe("x-goog-api-key");
		expect(adapter.url("https://generativelanguage.googleapis.com/v1beta", { ...request, stream: true })).toBe(
			"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
		);
	});

	it("presents a key the way each protocol wants it", () => {
		expect(authHeaders("x-api-key", "k")).toEqual({ "x-api-key": "k" });
		expect(authHeaders("x-goog-api-key", "k")).toEqual({ "x-goog-api-key": "k" });
		expect(authHeaders("bearer", "k")).toEqual({ authorization: "Bearer k" });
	});

	it("keeps a versioned base URL, beta versions included", () => {
		expect(
			endpointUrl("https://generativelanguage.googleapis.com/v1beta", "models/gemini-2.5-pro:generateContent"),
		).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent");
		expect(endpointUrl("http://upstream.test", "messages")).toBe("http://upstream.test/v1/messages");
	});
});

interface UpstreamCall {
	url: string;
	key: string;
	body: Record<string, unknown>;
}

const GEMINI_STREAM =
	'data: {"responseId":"resp_g","modelVersion":"gemini-2.5-pro","candidates":[{"content":{"role":"model","parts":[{"text":"switched"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":4,"totalTokenCount":7}}\n\n';

const GEMINI_JSON = {
	responseId: "resp_g",
	modelVersion: "gemini-2.5-pro",
	candidates: [{ content: { role: "model", parts: [{ text: "done" }] }, finishReason: "STOP" }],
	usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startGeminiGateway(calls: UpstreamCall[]): Promise<string> {
	const handler = createGatewayHandler({
		accounts: [
			{
				id: "acct-gemini",
				provider: "google",
				protocol: "gemini-generate-content",
				baseUrl: "http://upstream.test/v1beta",
				apiKey: "key-g",
				models: ["gemini-2.5-pro"],
			},
		],
		fetch: async (input, init) => {
			const url = String(input);
			calls.push({
				url,
				key: new Headers(init?.headers).get("x-goog-api-key") ?? "",
				body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			});
			return url.includes(":streamGenerateContent")
				? new Response(GEMINI_STREAM, { status: 200, headers: { "content-type": "text/event-stream" } })
				: new Response(JSON.stringify(GEMINI_JSON), { status: 200, headers: { "content-type": "application/json" } });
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
			model: "gemini-2.5-pro",
			max_tokens: 64,
			stream,
			messages: [{ role: "user", content: "hi" }],
		}),
	});
}

describe("a Gemini upstream behind the gateway", () => {
	it("translates a streaming Anthropic client request", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startGeminiGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, true);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("acct-gemini");
		expect(calls[0].url).toBe("http://upstream.test/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse");
		expect(calls[0].key).toBe("key-g");
		expect(calls[0].body).toEqual({
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
			generationConfig: { maxOutputTokens: 64 },
		});

		const text = await response.text();
		expect(text).toContain("event: message_start");
		expect(text).toContain('"text":"switched"');
		expect(text).toContain("event: message_stop");
	});

	it("answers a non-streaming client from a generateContent response", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startGeminiGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, false);

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1beta/models/gemini-2.5-pro:generateContent");
		const body = (await response.json()) as { content: unknown };
		expect(body.content).toEqual([{ type: "text", text: "done" }]);
	});
});
