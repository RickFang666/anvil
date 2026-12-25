import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { endpointUrl, isWireProtocol, providerPreset, wireAdapter } from "@anvil-agent/llm";
import { runPrompt } from "@anvil-agent/server";

const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
	else process.env.OPENAI_API_KEY = originalKey;
});

const RESPONSES_TEXT_STREAM = [
	'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","object":"response","created_at":0,"model":"gpt-test","status":"in_progress","output":[]}}\n\n',
	'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_0","role":"assistant","content":[]}}\n\n',
	'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"msg_0","output_index":0,"content_index":0,"delta":"hello from responses"}\n\n',
	'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg_0","role":"assistant","content":[{"type":"output_text","text":"hello from responses"}]}}\n\n',
	'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","object":"response","created_at":0,"model":"gpt-test","status":"completed","output":[{"type":"message","id":"msg_0","role":"assistant","content":[{"type":"output_text","text":"hello from responses"}]}],"usage":{"input_tokens":5,"output_tokens":4,"total_tokens":9}}}\n\n',
].join("");

interface Call {
	url: string;
	authorization: string | null;
	body: Record<string, unknown>;
}

async function runAgainstOpenAI(calls: Call[]): Promise<{ text: string; totalTokens: number }> {
	process.env.OPENAI_API_KEY = "sk-test";
	globalThis.fetch = async (input, init) => {
		const headers = new Headers(init?.headers);
		calls.push({
			url: String(input),
			authorization: headers.get("authorization"),
			body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
		});
		return new Response(RESPONSES_TEXT_STREAM, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});
	};
	const cwd = await mkdtemp(join(tmpdir(), "anvil-provider-"));
	const result = await runPrompt({
		cwd,
		prompt: "say hello",
		provider: "openai",
		model: "gpt-test",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
	});
	return { text: result.text, totalTokens: result.usage.totalTokens };
}

describe("provider presets", () => {
	it("resolves a preset to its protocol and endpoint", () => {
		const openai = providerPreset("openai");
		expect(openai).toMatchObject({ protocol: "openai-responses", apiKeyEnv: "OPENAI_API_KEY" });
		expect(endpointUrl(openai?.baseUrl ?? "", wireAdapter("openai-responses").endpoint)).toBe(
			"https://api.openai.com/v1/responses",
		);
		expect(endpointUrl(providerPreset("volcengine-ark")?.baseUrl ?? "", "responses")).toBe(
			"https://ark.cn-beijing.volces.com/api/v3/responses",
		);
		expect(endpointUrl(providerPreset("anthropic")?.baseUrl ?? "", "messages")).toBe(
			"https://api.anthropic.com/v1/messages",
		);
		expect(providerPreset("nope")).toBeUndefined();
		expect(isWireProtocol("openai-responses")).toBe(true);
		expect(isWireProtocol("openai-chat")).toBe(false);
	});

	it("talks to a named provider directly, in that provider's protocol", async () => {
		const calls: Call[] = [];
		const result = await runAgainstOpenAI(calls);
		expect(result.text).toBe("hello from responses");
		expect(result.totalTokens).toBe(9);
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("https://api.openai.com/v1/responses");
		expect(calls[0].authorization).toBe("Bearer sk-test");
		expect(calls[0].body).toMatchObject({ model: "gpt-test", stream: true });
		expect(calls[0].body.input).toEqual([
			{ role: "user", content: [{ type: "input_text", text: "say hello" }] },
		]);
	});

	it("refuses a provider no preset carries", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-provider-"));
		await expect(
			runPrompt({ cwd, prompt: "hi", provider: "nope", model: "m", memory: false, skills: false }),
		).rejects.toThrow(/unknown provider/);
	});
});
