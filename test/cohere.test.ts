import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState } from "@anvil-agent/gateway";
import {
	cohereUrl,
	collectCanonicalResponse,
	fromCohereResponse,
	parseCohereStream,
	toCohereRequest,
	upstreamAdapter,
	type CanonicalProviderOptions,
	type CanonicalRequest,
	type CanonicalStreamEvent,
} from "@anvil-agent/llm";

const MODEL = "command-a-plus-05-2026";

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

/** One frame of Cohere's event stream. */
function sse(type: string, frame: Record<string, unknown>): string {
	return `event: ${type}\ndata: ${JSON.stringify({ type, ...frame })}\n\n`;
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
	for await (const event of parseCohereStream(body(text, chunkSize))) events.push(event);
	return { events, response: collectCanonicalResponse(events) };
}

describe("the Cohere v2 chat protocol", () => {
	it("answers under /v2/chat, whatever the base URL names", () => {
		expect(cohereUrl("https://api.cohere.com")).toBe("https://api.cohere.com/v2/chat");
		expect(cohereUrl("https://proxy.test/v2/")).toBe("https://proxy.test/v2/chat");
		expect(upstreamAdapter("cohere-chat").url("https://api.cohere.com", request)).toBe("https://api.cohere.com/v2/chat");
		expect(upstreamAdapter("cohere-chat").headers(request)).toEqual({ accept: "application/json" });
		expect(upstreamAdapter("cohere-chat").headers({ ...request, stream: true })).toEqual({
			accept: "text/event-stream",
		});
	});

	it("turns a canonical request into messages, tools and config", () => {
		const wire = toCohereRequest(request);
		expect(wire.messages).toEqual([
			{ role: "system", content: [{ type: "text", text: "be brief" }] },
			{ role: "user", content: [{ type: "text", text: "read a.ts" }] },
			{
				role: "assistant",
				content: [{ type: "text", text: "on it" }],
				tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.ts"}' } }],
			},
			{ role: "tool", tool_call_id: "call_1", content: [{ type: "text", text: "export const a = 1;" }] },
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
		expect(wire.max_tokens).toBe(512);
		expect(wire.stream).toBe(false);
		expect(wire.tool_choice).toBeUndefined();
	});

	it("maps the tool choices it can, carries an image and drops a thought", () => {
		expect(toCohereRequest({ ...request, toolChoice: "required" }).tool_choice).toBe("REQUIRED");
		expect(toCohereRequest({ ...request, toolChoice: "none" }).tool_choice).toBe("NONE");
		expect(toCohereRequest({ ...request, toolChoice: "none" }).tools).toHaveLength(1);
		expect(toCohereRequest({ ...request, toolChoice: { name: "read" } }).tool_choice).toBeUndefined();

		const wire = toCohereRequest({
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
					{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
				],
			},
			{ role: "assistant", content: [{ type: "text", text: "on it" }] },
		]);
	});

	it("reads a response with a plan, a tool call and its tokens", () => {
		const response = fromCohereResponse({
			id: "resp_1",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "hi" }],
				tool_plan: "read the file",
				tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.ts"}' } }],
			},
			finish_reason: "TOOL_CALL",
			usage: { tokens: { input_tokens: 11, output_tokens: 7 } },
		});

		expect(response.id).toBe("resp_1");
		expect(response.content).toEqual([
			{ type: "reasoning", text: "read the file" },
			{ type: "text", text: "hi" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 });
	});

	it("reads the tokens of an older body, a refusal and an error body", () => {
		const older = fromCohereResponse({
			message: { role: "assistant", content: [{ type: "text", text: "half" }] },
			finish_reason: "MAX_TOKENS",
			meta: { tokens: { input_tokens: 3, output_tokens: 4 }, billed_units: { input_tokens: 1, output_tokens: 1 } },
		});
		expect(older.finishReason).toBe("length");
		expect(older.usage).toEqual({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });

		const refused = fromCohereResponse({ message: { role: "assistant", content: [] }, finish_reason: "ERROR_TOXIC" });
		expect(refused.finishReason).toBe("error");
		expect(refused.error).toBe("cohere stopped the response: ERROR_TOXIC");

		const failed = fromCohereResponse({ message: "invalid api token" });
		expect(failed.finishReason).toBe("error");
		expect(failed.error).toBe("invalid api token");
	});

	it("asks a reasoning model to think, and only when it is told to", () => {
		expect(toCohereRequest(request).thinking).toBeUndefined();
		expect(toCohereRequest({ ...request, providerOptions: { mistral: { safePrompt: true } } }).thinking).toBeUndefined();
		expect(toCohereRequest({ ...request, providerOptions: { cohere: { thinking: true } } }).thinking).toEqual({
			type: "enabled",
		});
		expect(
			toCohereRequest({ ...request, providerOptions: { cohere: { thinking: false, thinkingTokenBudget: 256 } } }).thinking,
		).toEqual({ type: "disabled", token_budget: 256 });
		expect(toCohereRequest({ ...request, providerOptions: { cohere: { thinkingTokenBudget: 64 } } }).thinking).toEqual({
			token_budget: 64,
		});
	});

	it("reads the citations a body reports", () => {
		const response = fromCohereResponse({
			id: "resp_1",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "the sky is blue" }],
				citations: [
					{
						start: 4,
						end: 15,
						text: "sky is blue",
						document_ids: ["doc_1"],
						sources: [{ type: "document", id: "doc_1" }],
					},
					{ start: 0, end: 3, text: "the" },
					{ start: 1, end: 2 },
				],
			},
			finish_reason: "COMPLETE",
		});

		expect(response.citations).toEqual([
			{
				start: 4,
				end: 15,
				text: "sky is blue",
				documentIds: ["doc_1"],
				sources: [{ type: "document", id: "doc_1" }],
			},
			{ start: 0, end: 3, text: "the" },
		]);
		expect(fromCohereResponse({ message: { role: "assistant", content: [] } }).citations).toBeUndefined();
	});

	it("reports a citation the stream announces", async () => {
		const { events, response } = await collect(
			[
				sse("message-start", { id: "resp_1" }),
				sse("content-start", { index: 0, delta: { message: { content: { type: "text", text: "" } } } }),
				sse("content-delta", { index: 0, delta: { message: { content: { text: "blue sky" } } } }),
				sse("citation-start", {
					index: 0,
					delta: {
						message: {
							citations: { start: 0, end: 4, text: "blue", sources: [{ type: "document", id: "doc_1" }] },
						},
					},
				}),
				sse("citation-end", { index: 0 }),
				sse("content-end", { index: 0 }),
				sse("message-end", { delta: { finish_reason: "COMPLETE" } }),
			].join(""),
		);

		const citation = { start: 0, end: 4, text: "blue", sources: [{ type: "document", id: "doc_1" }] };
		expect(events.filter((event) => event.type === "citation")).toEqual([{ type: "citation", citation }]);
		expect(response.citations).toEqual([citation]);
		expect(response.content).toEqual([{ type: "text", text: "blue sky" }]);
	});

	it("reassembles text, a plan, a tool call and usage from the event stream", async () => {
		const { response } = await collect(
			[
				sse("message-start", { id: "resp_1", delta: { message: { role: "assistant" } } }),
				sse("content-start", { index: 0, delta: { message: { content: { type: "text", text: "" } } } }),
				sse("content-delta", { index: 0, delta: { message: { content: { text: "Hello " } } } }),
				sse("content-delta", { index: 0, delta: { message: { content: { text: "world" } } } }),
				sse("content-end", { index: 0 }),
				sse("tool-plan-delta", { delta: { message: { tool_plan: "I will " } } }),
				sse("tool-plan-delta", { delta: { message: { tool_plan: "read it" } } }),
				sse("tool-call-start", {
					index: 0,
					delta: { message: { tool_calls: { id: "call_1", type: "function", function: { name: "read" } } } },
				}),
				sse("tool-call-delta", { delta: { message: { tool_calls: { function: { arguments: '{"path":' } } } } }),
				sse("tool-call-delta", { delta: { message: { tool_calls: { function: { arguments: '"a.ts"}' } } } } }),
				sse("tool-call-end", {}),
				sse("message-end", {
					delta: { finish_reason: "TOOL_CALL", usage: { tokens: { input_tokens: 5, output_tokens: 7 } } },
				}),
			].join(""),
		);

		expect(response.id).toBe("resp_1");
		expect(response.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "reasoning", text: "I will read it" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(response.finishReason).toBe("toolUse");
		expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 7, totalTokens: 12 });
	});

	it("reads frames that arrive in pieces and keeps a thought apart from the answer", async () => {
		const { response } = await collect(
			[
				sse("message-start", { id: "resp_1" }),
				sse("content-start", { index: 0, delta: { message: { content: { type: "thinking", thinking: "" } } } }),
				sse("content-delta", { index: 0, delta: { message: { content: { thinking: "thinking" } } } }),
				sse("content-end", { index: 0 }),
				sse("content-start", { index: 1, delta: { message: { content: { type: "text", text: "" } } } }),
				sse("content-delta", { index: 1, delta: { message: { content: { text: "answer" } } } }),
				sse("content-end", { index: 1 }),
				sse("message-end", { delta: { finish_reason: "COMPLETE" } }),
			].join(""),
			7,
		);

		expect(response.content).toEqual([
			{ type: "reasoning", text: "thinking" },
			{ type: "text", text: "answer" },
		]);
		expect(response.finishReason).toBe("stop");
	});

	it("reads frames sent as plain lines of JSON, and opens a block no start announced", async () => {
		const { response } = await collect(
			[
				{ type: "message-start", id: "resp_2" },
				{ type: "content-delta", index: 0, delta: { message: { content: { text: "plain " } } } },
				{ type: "content-delta", index: 0, delta: { message: { content: { text: "lines" } } } },
				{
					type: "message-end",
					delta: { finish_reason: "COMPLETE", usage: { tokens: { input_tokens: 1, output_tokens: 2 } } },
				},
			]
				.map((frame) => `${JSON.stringify(frame)}\n`)
				.join(""),
		);

		expect(response.content).toEqual([{ type: "text", text: "plain lines" }]);
		expect(response.usage).toEqual({ inputTokens: 1, outputTokens: 2, totalTokens: 3 });
	});

	it("closes what the upstream left open and says why it stopped", async () => {
		const { events, response } = await collect(
			[
				sse("message-start", { id: "resp_3" }),
				sse("content-start", { index: 0, delta: { message: { content: { type: "text", text: "" } } } }),
				sse("content-delta", { index: 0, delta: { message: { content: { text: "cut off" } } } }),
				sse("message-end", { delta: { finish_reason: "ERROR_TOXIC" } }),
			].join(""),
		);

		expect(response.content).toEqual([{ type: "text", text: "cut off" }]);
		expect(events.filter((event) => event.type === "text_end")).toEqual([{ type: "text_end", index: 0 }]);
		expect(events.at(-1)).toEqual({
			type: "finish",
			reason: "error",
			error: "cohere stopped the response: ERROR_TOXIC",
		});
	});
});

interface UpstreamCall {
	url: string;
	accept: string;
	authorization: string;
	body: Record<string, unknown>;
}

const COHERE_STREAM = [
	sse("message-start", { id: "resp_1", delta: { message: { role: "assistant" } } }),
	sse("content-start", { index: 0, delta: { message: { content: { type: "text", text: "" } } } }),
	sse("content-delta", { index: 0, delta: { message: { content: { text: "switched" } } } }),
	sse("content-end", { index: 0 }),
	sse("message-end", {
		delta: { finish_reason: "COMPLETE", usage: { tokens: { input_tokens: 3, output_tokens: 4 } } },
	}),
].join("");

const COHERE_JSON = {
	id: "resp_1",
	message: { role: "assistant", content: [{ type: "text", text: "done" }] },
	finish_reason: "COMPLETE",
	usage: { tokens: { input_tokens: 3, output_tokens: 4 } },
};

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startCohereGateway(calls: UpstreamCall[], options?: CanonicalProviderOptions): Promise<string> {
	const handler = createGatewayHandler({
		accounts: [
			{
				id: "acct-cohere",
				provider: "cohere",
				protocol: "cohere-chat",
				baseUrl: "http://upstream.test",
				apiKey: "key-c",
				models: [MODEL],
				...(options === undefined ? {} : { options }),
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
				? new Response(body(COHERE_STREAM), { status: 200, headers: { "content-type": "text/event-stream" } })
				: new Response(JSON.stringify(COHERE_JSON), {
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

describe("a Cohere upstream behind the gateway", () => {
	it("translates a streaming Anthropic client request", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startCohereGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, true);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("acct-cohere");
		expect(calls[0].url).toBe("http://upstream.test/v2/chat");
		expect(calls[0].accept).toBe("text/event-stream");
		expect(calls[0].authorization).toBe("Bearer key-c");
		expect(calls[0].body).toEqual({
			model: MODEL,
			messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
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
		const base = await startCohereGateway(calls);
		const response = await messagesRequest(`${base}/v1/messages`, false);

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v2/chat");
		expect(calls[0].accept).toBe("application/json");
		const body = (await response.json()) as { content: unknown };
		expect(body.content).toEqual([{ type: "text", text: "done" }]);
	});

	it("sends the settings the account carries, which no client protocol can", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startCohereGateway(calls, { cohere: { thinking: true, thinkingTokenBudget: 128 } });
		const response = await messagesRequest(`${base}/v1/messages`, false);

		expect(response.status).toBe(200);
		expect(calls[0].body.thinking).toEqual({ type: "enabled", token_budget: 128 });
	});
});
