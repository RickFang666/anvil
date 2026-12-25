import { describe, expect, it } from "vitest";
import {
	createStreamFn,
	fromAnthropicRequest,
	fromOpenAIChatRequest,
	normalizeContext,
	toAnthropicRequest,
	toOpenAIChatRequest,
	type AnthropicRequest,
	type CanonicalRequest,
	type Model,
} from "@anvil-agent/llm";

function request(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
	return {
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
			{ role: "tool", content: [{ type: "text", text: "export const a = 1;" }], toolCallId: "call_1" },
		],
		tools: [
			{ name: "read", description: "Read a file", parameters: { type: "object" } },
			{ name: "write", description: "Write a file", parameters: { type: "object" } },
		],
		stream: true,
		...overrides,
	};
}

function blocksOf(body: AnthropicRequest): Record<string, unknown>[] {
	return body.messages.flatMap((message) => message.content as unknown as Record<string, unknown>[]);
}

describe("anthropic cache breakpoints", () => {
	it("marks the last tool, the system prompt and the last user block", () => {
		const body = toAnthropicRequest(request({ cacheRetention: "short" }));

		expect(body.tools?.map((tool) => tool.cache_control)).toEqual([undefined, { type: "ephemeral", ttl: "5m" }]);
		expect(body.system).toEqual([{ type: "text", text: "be brief", cache_control: { type: "ephemeral", ttl: "5m" } }]);
		const marked = blocksOf(body).filter((block) => block.cache_control !== undefined);
		expect(marked).toHaveLength(1);
		expect(marked[0]?.type).toBe("tool_result");
	});

	it("asks for the one hour TTL when retention is long", () => {
		const body = toAnthropicRequest(request({ cacheRetention: "long" }));

		expect(body.tools?.at(-1)?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
		expect(body.system).toEqual([{ type: "text", text: "be brief", cache_control: { type: "ephemeral", ttl: "1h" } }]);
	});

	it("leaves the request untouched when caching is off or unset", () => {
		for (const retention of [undefined, "none" as const]) {
			const body = toAnthropicRequest(request({ cacheRetention: retention }));

			expect(body.system).toBe("be brief");
			expect(body.tools?.every((tool) => tool.cache_control === undefined)).toBe(true);
			expect(blocksOf(body).some((block) => block.cache_control !== undefined)).toBe(false);
		}
	});

	it("keeps the breakpoint on the last user turn when the run ends on an assistant message", () => {
		const body = toAnthropicRequest(
			request({
				cacheRetention: "short",
				messages: [
					{ role: "user", content: [{ type: "text", text: "first" }, { type: "text", text: "second" }] },
					{ role: "assistant", content: [{ type: "toolCall", id: "call_1", name: "read", arguments: "{}" }] },
				],
			}),
		);

		const first = body.messages[0]?.content ?? [];
		expect(first[0]?.type === "text" ? first[0].cache_control : undefined).toBeUndefined();
		expect(first[1]?.type === "text" ? first[1].cache_control : undefined).toEqual({ type: "ephemeral", ttl: "5m" });
		expect(blocksOf(body).filter((block) => block.cache_control !== undefined)).toHaveLength(1);
	});

	it("reads the retention a client asked for back into the canonical request", () => {
		const short = toAnthropicRequest(request({ cacheRetention: "short" }));
		const long = toAnthropicRequest(request({ cacheRetention: "long" }));

		expect(fromAnthropicRequest(short).cacheRetention).toBe("short");
		expect(fromAnthropicRequest(long).cacheRetention).toBe("long");
		expect(fromAnthropicRequest(toAnthropicRequest(request())).cacheRetention).toBeUndefined();
	});
});

describe("openai prompt cache key", () => {
	it("sends the session id as the cache key and clamps it to 64 characters", () => {
		const body = toOpenAIChatRequest(request({ cacheKey: "session-1", cacheRetention: "short" }));
		expect(body.prompt_cache_key).toBe("session-1");

		const long = toOpenAIChatRequest(request({ cacheKey: "k".repeat(120), cacheRetention: "short" }));
		expect(long.prompt_cache_key).toHaveLength(64);
	});

	it("omits the key when caching is off", () => {
		expect(toOpenAIChatRequest(request({ cacheKey: "session-1", cacheRetention: "none" })).prompt_cache_key).toBeUndefined();
		expect(toOpenAIChatRequest(request({ cacheKey: "session-1" })).prompt_cache_key).toBe("session-1");
	});

	it("reads the cache key back into the canonical request", () => {
		const canonical = fromOpenAIChatRequest(toOpenAIChatRequest(request({ cacheKey: "session-1" })));

		expect(canonical.cacheKey).toBe("session-1");
		expect(canonical.cacheRetention).toBe("short");
	});
});

describe("client defaults", () => {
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
		tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
		messages: [{ role: "user", content: "hi", timestamp: 0 }],
	});

	async function captureBody(protocol: "anthropic-messages" | "openai-chat-completions", options = {}) {
		const bodies: Record<string, unknown>[] = [];
		const fetchFn: typeof globalThis.fetch = async (_input, init) => {
			bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
			return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
		};
		const stream = createStreamFn(protocol)(model, context, { fetch: fetchFn, ...options });
		for await (const _event of stream) {
			// drain
		}
		return bodies[0];
	}

	it("marks breakpoints by default and keys the cache on the session", async () => {
		const body = await captureBody("anthropic-messages", { sessionId: "session-1" });

		expect((body.system as { cache_control?: unknown }[])[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "5m" });
		expect((body.tools as { cache_control?: unknown }[])[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "5m" });
	});

	it("honours an explicit retention and an explicit opt out", async () => {
		const long = await captureBody("anthropic-messages", { cacheRetention: "long" });
		expect((long.system as { cache_control?: { ttl?: string } }[])[0]?.cache_control?.ttl).toBe("1h");

		const off = await captureBody("anthropic-messages", { cacheRetention: "none" });
		expect(off.system).toBe("be brief");
		expect(JSON.stringify(off)).not.toContain("cache_control");
	});

	it("passes the session id to OpenAI as the prompt cache key", async () => {
		const body = await captureBody("openai-chat-completions", { sessionId: "session-1" });
		expect(body.prompt_cache_key).toBe("session-1");
	});
});
