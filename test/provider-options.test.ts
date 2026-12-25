import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "@anvil-agent/config";
import {
	collectCanonicalResponse,
	createStreamFn,
	mergeProviderOptions,
	normalizeContext,
	parseProviderOptions,
	transcriptToCanonical,
	withProviderOptions,
	type CanonicalRequest,
	type CanonicalStreamEvent,
	type Model,
} from "@anvil-agent/llm";

const request: CanonicalRequest = { model: "m", messages: [], stream: false };

const context = normalizeContext({
	systemPrompt: "be brief",
	messages: [{ role: "user", content: "hi", timestamp: 0 }],
});

const model: Model<"anthropic-messages"> = {
	id: "command-a-plus-05-2026",
	name: "command-a-plus-05-2026",
	api: "anthropic-messages",
	provider: "cohere",
	baseUrl: "http://upstream.test",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: false,
	contextWindow: 200_000,
	maxTokens: 4096,
};

describe("per-protocol request settings", () => {
	it("keeps the settings it is given", () => {
		expect(parseProviderOptions({})).toEqual({});
		expect(
			parseProviderOptions({
				cohere: { thinking: true, thinkingTokenBudget: 512 },
				mistral: { safePrompt: false, randomSeed: 7, parallelToolCalls: true },
				gemini: { cachedContent: "cachedContents/abc" },
			}),
		).toEqual({
			cohere: { thinking: true, thinkingTokenBudget: 512 },
			mistral: { safePrompt: false, randomSeed: 7, parallelToolCalls: true },
			gemini: { cachedContent: "cachedContents/abc" },
		});
	});

	it("refuses settings no protocol has, and values of the wrong kind", () => {
		const broken: [unknown, RegExp][] = [
			[[], /"providerOptions" must be an object/],
			[{ openai: { store: true } }, /unknown protocol "openai"/],
			[{ cohere: { think: true } }, /unknown setting "think"/],
			[{ cohere: { thinking: "yes" } }, /"providerOptions\.cohere\.thinking" must be true or false/],
			[{ cohere: { thinkingTokenBudget: 0 } }, /whole number of at least 1/],
			[{ mistral: { randomSeed: 1.5 } }, /"providerOptions\.mistral\.randomSeed" must be a whole number/],
			[{ gemini: { cachedContent: "" } }, /non-empty string/],
		];
		for (const [value, expected] of broken) {
			expect(() => parseProviderOptions(value), JSON.stringify(value)).toThrow(expected);
		}
	});

	it("lays one set of settings over another, setting by setting", () => {
		expect(mergeProviderOptions(undefined, { cohere: { thinking: true } })).toEqual({ cohere: { thinking: true } });
		expect(mergeProviderOptions({ cohere: { thinking: true } }, undefined)).toEqual({ cohere: { thinking: true } });
		expect(
			mergeProviderOptions(
				{ cohere: { thinking: true, thinkingTokenBudget: 256 }, mistral: { safePrompt: true } },
				{ cohere: { thinking: false }, gemini: { cachedContent: "cachedContents/abc" } },
			),
		).toEqual({
			cohere: { thinking: false, thinkingTokenBudget: 256 },
			mistral: { safePrompt: true },
			gemini: { cachedContent: "cachedContents/abc" },
		});
	});

	it("gives an upstream its account's settings, under the ones the request carries", () => {
		expect(withProviderOptions(request, undefined)).toBe(request);
		expect(withProviderOptions(request, { mistral: { safePrompt: true } }).providerOptions).toEqual({
			mistral: { safePrompt: true },
		});
		expect(
			withProviderOptions(
				{ ...request, providerOptions: { mistral: { randomSeed: 3 } } },
				{ mistral: { safePrompt: true, randomSeed: 1 } },
			).providerOptions,
		).toEqual({ mistral: { safePrompt: true, randomSeed: 3 } });
	});

	it("rides along a request built from a transcript", () => {
		expect(
			transcriptToCanonical(context, {
				model: "m",
				providerOptions: { gemini: { cachedContent: "cachedContents/abc" } },
			}).providerOptions,
		).toEqual({ gemini: { cachedContent: "cachedContents/abc" } });
		expect(transcriptToCanonical(context, { model: "m" }).providerOptions).toBeUndefined();
	});

	it("reaches the body a client sends upstream", async () => {
		const bodies: Record<string, unknown>[] = [];
		const fetchFn: typeof globalThis.fetch = async (_input, init) => {
			bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
			return new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
		};
		const stream = createStreamFn("cohere-chat", {
			providerOptions: { cohere: { thinking: true, thinkingTokenBudget: 64 } },
		})(model, context, { fetch: fetchFn });
		for await (const _event of stream) {
			// drain
		}

		expect(bodies[0].thinking).toEqual({ type: "enabled", token_budget: 64 });
	});

	it("collects the citations a stream reported", () => {
		const citation = { start: 0, end: 2, text: "hi" };
		const events: CanonicalStreamEvent[] = [
			{ type: "start", id: "resp_1", model: "m" },
			{ type: "citation", citation },
			{ type: "finish", reason: "stop" },
		];

		expect(collectCanonicalResponse(events).citations).toEqual([citation]);
		expect(collectCanonicalResponse([{ type: "finish", reason: "stop" }]).citations).toBeUndefined();
	});

	it("reaches a run through the config file, and names the file when it is wrong", () => {
		const config = parseConfig('{"providerOptions":{"mistral":{"safePrompt":true}}}', "cfg.json");

		expect(config.providerOptions).toEqual({ mistral: { safePrompt: true } });
		expect(() => parseConfig('{"providerOptions":{"mistral":{"safePrompt":"yes"}}}', "cfg.json")).toThrow(ConfigError);
		expect(() => parseConfig('{"providerOptions":{"mistral":{"safePrompt":"yes"}}}', "cfg.json")).toThrow(
			/cfg\.json: "providerOptions" must be "providerOptions\.mistral\.safePrompt" must be true or false/,
		);
	});
});
