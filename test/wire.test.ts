import { describe, expect, it } from "vitest";
import {
	AnthropicSSEEncoder,
	AnthropicStreamDecoder,
	canonicalText,
	collectCanonicalResponse,
	fromAnthropicRequest,
	fromOpenAIChatRequest,
	OpenAIChatSSEEncoder,
	OpenAIChatStreamDecoder,
	parseSSE,
	toAnthropicRequest,
	toOpenAIChatRequest,
	type CanonicalRequest,
	type CanonicalStreamEvent,
	type SSEEvent,
} from "@anvil/llm";

const request: CanonicalRequest = {
	model: "mock-anthropic",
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

const streamEvents: CanonicalStreamEvent[] = [
	{ type: "start", id: "msg_1", model: "mock-anthropic" },
	{ type: "text_start", index: 0 },
	{ type: "text_delta", index: 0, delta: "Hello " },
	{ type: "text_delta", index: 0, delta: "world" },
	{ type: "text_end", index: 0 },
	{ type: "toolcall_start", index: 1, id: "call_1", name: "read" },
	{ type: "toolcall_delta", index: 1, delta: '{"path":' },
	{ type: "toolcall_delta", index: 1, delta: '"a.ts"}' },
	{ type: "toolcall_end", index: 1 },
	{ type: "usage", usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 } },
	{ type: "finish", reason: "toolUse" },
];

function sseStream(text: string): ReadableStream<Uint8Array> {
	return new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(text));
			controller.close();
		},
	});
}

function encodeAll(encoder: { encode: (event: CanonicalStreamEvent) => string }): string {
	return streamEvents.map((event) => encoder.encode(event)).join("");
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

function summary(value: CanonicalRequest): unknown {
	return {
		system: value.system,
		toolChoice: value.toolChoice,
		tools: value.tools?.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
		messages: value.messages.map((message) => ({
			role: message.role,
			toolCallId: message.toolCallId,
			text: canonicalText(message.content),
			toolCalls: message.content
				.filter((part) => part.type === "toolCall")
				.map((part) => ({ id: part.id, name: part.name, arguments: part.arguments })),
		})),
	};
}

describe("request translation", () => {
	it("survives a round trip through the Anthropic protocol", () => {
		const wire = JSON.parse(JSON.stringify(toAnthropicRequest(request)));
		expect(wire.system).toBe("be brief");
		expect(wire.max_tokens).toBe(512);
		expect(summary(fromAnthropicRequest(wire))).toEqual(summary(request));
	});

	it("survives a round trip through the OpenAI Chat protocol", () => {
		const wire = JSON.parse(JSON.stringify(toOpenAIChatRequest(request)));
		expect(wire.messages[0]).toEqual({ role: "system", content: "be brief" });
		expect(summary(fromOpenAIChatRequest(wire))).toEqual(summary(request));
	});

	it("keeps tool results attached to their call in both protocols", () => {
		const anthropic = toAnthropicRequest(request);
		const lastAnthropic = anthropic.messages.at(-1);
		expect(lastAnthropic?.role).toBe("user");
		expect(lastAnthropic?.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "call_1" });

		const openai = toOpenAIChatRequest(request);
		expect(openai.messages.at(-1)).toEqual({
			role: "tool",
			tool_call_id: "call_1",
			content: "export const a = 1;",
		});
	});
});

describe("stream translation", () => {
	it("reassembles text and tool-call chunks after a cross-protocol round trip", async () => {
		const anthropicText = encodeAll(new AnthropicSSEEncoder());
		expect(anthropicText).toContain("event: message_stop");

		const viaAnthropic = collectCanonicalResponse(await decodeAll(new AnthropicStreamDecoder(), anthropicText));
		expect(viaAnthropic.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
		expect(viaAnthropic.finishReason).toBe("toolUse");
		expect(viaAnthropic.usage).toEqual({ inputTokens: 5, outputTokens: 7, totalTokens: 12 });

		const openaiText = encodeAll(new OpenAIChatSSEEncoder());
		expect(openaiText).toContain("data: [DONE]");

		const viaOpenAI = collectCanonicalResponse(await decodeAll(new OpenAIChatStreamDecoder(), openaiText));
		expect(viaOpenAI.content).toEqual(viaAnthropic.content);
		expect(viaOpenAI.finishReason).toBe("toolUse");
		expect(viaOpenAI.usage).toEqual(viaAnthropic.usage);
	});

	it("translates Anthropic frames into OpenAI chunks without losing the tool call", async () => {
		const anthropicText = encodeAll(new AnthropicSSEEncoder());
		const events = await decodeAll(new AnthropicStreamDecoder(), anthropicText);
		const encoder = new OpenAIChatSSEEncoder();
		const translated = events.map((event) => encoder.encode(event)).join("");
		const response = collectCanonicalResponse(await decodeAll(new OpenAIChatStreamDecoder(), translated));
		expect(response.content).toEqual([
			{ type: "text", text: "Hello world" },
			{ type: "toolCall", id: "call_1", name: "read", arguments: '{"path":"a.ts"}' },
		]);
	});

	it("closes blocks an upstream never closed", async () => {
		const truncated = [
			'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","model":"m"}}\n\n',
			'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}\n\n',
		].join("");
		const events = await decodeAll(new AnthropicStreamDecoder(), truncated);
		expect(events.at(-1)).toEqual({ type: "finish", reason: "stop" });
		expect(collectCanonicalResponse(events).content).toEqual([{ type: "text", text: "partial" }]);
	});
});
