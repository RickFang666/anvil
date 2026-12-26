import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState, startGateway, type GatewayAccount } from "@anvil-agent/gateway";
import { MAX_GATE_DIFF_BYTES, MAX_GATE_TEST_OUTPUT_BYTES } from "@anvil-agent/protocol";

const ANTHROPIC_STREAM = [
	'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":4,"output_tokens":0}}}\n\n',
	'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
	'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\"}"}}\n\n',
	'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
	'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":9}}\n\n',
	'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join("");

const OPENAI_STREAM = [
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"mock-openai","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"mock-openai","choices":[{"index":0,"delta":{"content":"switched"},"finish_reason":null}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"mock-openai","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"mock-openai","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}\n\n',
	"data: [DONE]\n\n",
].join("");

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: "mock-anthropic",
	content: [{ type: "text", text: "done" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

const OPENAI_JSON = {
	id: "chatcmpl_up",
	object: "chat.completion",
	created: 0,
	model: "mock-openai",
	choices: [{ index: 0, message: { role: "assistant", content: "switched" }, finish_reason: "stop" }],
	usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
};

const RESPONSES_STREAM = [
	'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_up","object":"response","created_at":0,"model":"mock-responses","status":"in_progress","output":[]}}\n\n',
	'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_up","call_id":"call_up","name":"write","arguments":""}}\n\n',
	'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_up","output_index":0,"delta":"{\\"path\\":\\"hello.ts\\"}"}\n\n',
	'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_up","call_id":"call_up","name":"write","arguments":"{\\"path\\":\\"hello.ts\\"}"}}\n\n',
	'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_up","object":"response","created_at":0,"model":"mock-responses","status":"completed","output":[{"type":"function_call","id":"fc_up","call_id":"call_up","name":"write","arguments":"{\\"path\\":\\"hello.ts\\"}"}],"usage":{"input_tokens":4,"output_tokens":9,"total_tokens":13}}}\n\n',
].join("");

const RESPONSES_JSON = {
	id: "resp_up",
	object: "response",
	created_at: 0,
	model: "mock-responses",
	status: "completed",
	output: [
		{ type: "message", id: "msg_up", role: "assistant", content: [{ type: "output_text", text: "switched" }] },
	],
	usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
};

interface UpstreamCall {
	url: string;
	key: string;
	body: Record<string, unknown>;
}

function fakeUpstream(calls: UpstreamCall[], rateLimitedKey?: string): typeof globalThis.fetch {
	return async (input, init) => {
		const headers = new Headers(init?.headers);
		const key = headers.get("x-api-key") ?? (headers.get("authorization") ?? "").replace(/^Bearer /, "");
		const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
		calls.push({ url: String(input), key, body });
		if (key === rateLimitedKey) {
			return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
				status: 429,
				headers: { "content-type": "application/json" },
			});
		}
		const openai = key === "key-c";
		const responses = key === "key-d";
		if (body.stream === false) {
			return new Response(JSON.stringify(openai ? OPENAI_JSON : responses ? RESPONSES_JSON : ANTHROPIC_JSON), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(openai ? OPENAI_STREAM : responses ? RESPONSES_STREAM : ANTHROPIC_STREAM, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});
	};
}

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

function messagesRequest(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
}

describe("gateway routing", () => {
	it("fails over to the next account when the first one is rate limited", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls, "key-a"));
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-anthropic",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("acct-b");
		expect(response.headers.get("x-anvil-route-reason")).toBe("failover:429");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b"]);

		const text = await response.text();
		expect(text).toContain("event: content_block_start");
		expect(text).toContain('"name":"write"');
		expect(text).toContain("event: message_stop");
	});

	it("translates an OpenAI client request onto an Anthropic upstream", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1/chat/completions`, {
			model: "mock-anthropic",
			stream: true,
			messages: [
				{ role: "system", content: "be brief" },
				{ role: "user", content: "hi" },
			],
		});

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/messages");
		expect(calls[0].body.system).toBe("be brief");
		expect(calls[0].body).toHaveProperty("max_tokens");

		const text = await response.text();
		expect(text).toContain('"tool_calls"');
		expect(text).toContain('"name":"write"');
		expect(text).toContain("data: [DONE]");
	});

	it("translates an OpenAI Responses client request onto an Anthropic upstream", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1/responses`, {
			model: "mock-anthropic",
			stream: true,
			instructions: "be brief",
			input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
		});

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/messages");
		expect(calls[0].body.system).toBe("be brief");

		const text = await response.text();
		expect(text).toContain("event: response.output_item.added");
		expect(text).toContain("event: response.function_call_arguments.delta");
		expect(text).toContain('"name":"write"');
		expect(text).toContain("event: response.completed");
	});

	it("serves an OpenAI Responses upstream to an Anthropic client", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1/messages`, {
			model: "mock-responses",
			max_tokens: 64,
			stream: true,
			messages: [{ role: "user", content: "hi" }],
		});

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/responses");
		expect(calls[0].body.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "hi" }] }]);

		const text = await response.text();
		expect(text).toContain("event: content_block_start");
		expect(text).toContain('"name":"write"');
		expect(text).toContain("event: message_stop");
	});

	it("answers a non-streaming Responses request from a Responses upstream", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1/responses`, {
			model: "mock-responses",
			stream: false,
			input: "hi",
		});

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/responses");
		expect(await response.json()).toMatchObject({
			object: "response",
			status: "completed",
			output: [{ type: "message", content: [{ type: "output_text", text: "switched" }] }],
		});
	});

	it("refuses an unapproved cross-provider switch without replaying the transcript", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const session = { "x-anvil-session": "s1" };

		const first = await messagesRequest(
			`${base}/v1/messages`,
			{
				model: "mock-anthropic",
				max_tokens: 64,
				stream: true,
				messages: [{ role: "user", content: "first turn" }],
			},
			session,
		);
		expect(first.status).toBe(200);
		await first.text();

		const blocked = await messagesRequest(
			`${base}/v1/messages`,
			{
				model: "mock-openai",
				max_tokens: 64,
				stream: false,
				messages: [{ role: "user", content: "second turn" }],
			},
			{ ...session, "x-anvil-switch-diff": "diff --git a/hello.ts b/hello.ts", "x-anvil-switch-tests": "1 test failed" },
		);

		expect(blocked.status).toBe(409);
		const gateId = blocked.headers.get("x-anvil-gate-id");
		expect(gateId).toMatch(/^gate_/);
		const payload = (await blocked.json()) as {
			error: { type: string; gate: { gateId: string; from: unknown; to: unknown; diff: string; failingTestOutput: string } };
		};
		expect(payload.error.type).toBe("model_switch_gate");
		expect(payload.error.gate.gateId).toBe(gateId);
		expect(payload.error.gate.from).toEqual({ provider: "mock-anthropic", model: "mock-anthropic" });
		expect(payload.error.gate.to).toEqual({ provider: "mock-openai", model: "mock-openai" });
		expect(payload.error.gate.diff).toBe("diff --git a/hello.ts b/hello.ts");
		expect(payload.error.gate.failingTestOutput).toBe("1 test failed");
		expect(JSON.stringify(payload)).not.toContain("first turn");
		expect(calls.map((call) => call.key)).toEqual(["key-a"]);

		const forged = await messagesRequest(
			`${base}/v1/messages`,
			{ model: "mock-openai", max_tokens: 64, stream: false, messages: [{ role: "user", content: "second turn" }] },
			{ ...session, "x-anvil-gate-approval": "gate_999" },
		);
		expect(forged.status).toBe(409);
		await forged.text();

		const approved = await messagesRequest(
			`${base}/v1/messages`,
			{ model: "mock-openai", max_tokens: 64, stream: false, messages: [{ role: "user", content: "second turn" }] },
			{ ...session, "x-anvil-gate-approval": gateId ?? "" },
		);

		expect(approved.status).toBe(200);
		expect(calls.at(-1)?.key).toBe("key-c");
		expect(await approved.json()).toMatchObject({
			type: "message",
			content: [{ type: "text", text: "switched" }],
			stop_reason: "end_turn",
		});
	});
});

describe("a Gemini client on the gateway", () => {
	const contents = [
		{ role: "user", parts: [{ text: "hi" }] },
		{ role: "model", parts: [{ functionCall: { name: "write", args: { path: "hello.ts" } } }] },
		{ role: "user", parts: [{ functionResponse: { name: "write", response: { result: "written" } } }] },
	];

	it("answers a generateContent call from an Anthropic upstream", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1beta/models/mock-anthropic:generateContent`, {
			systemInstruction: { parts: [{ text: "be brief" }] },
			contents,
			generationConfig: { maxOutputTokens: 64 },
		});

		expect(response.status).toBe(200);
		expect(calls[0].url).toBe("http://upstream.test/v1/messages");
		expect(calls[0].body.system).toBe("be brief");
		expect(calls[0].body.max_tokens).toBe(64);
		expect(JSON.stringify(calls[0].body.messages)).toContain("tool_result");

		const payload = (await response.json()) as {
			candidates: { content: { role: string; parts: { text?: string }[] }; finishReason: string }[];
			usageMetadata: Record<string, number>;
		};
		expect(payload.candidates[0].content.role).toBe("model");
		expect(payload.candidates[0].content.parts[0].text).toBe("done");
		expect(payload.candidates[0].finishReason).toBe("STOP");
		expect(payload.usageMetadata).toMatchObject({ promptTokenCount: 4, candidatesTokenCount: 9 });
	});

	it("streams Gemini frames for a streamGenerateContent call", async () => {
		const calls: UpstreamCall[] = [];
		const base = await startTestGateway(fakeUpstream(calls));
		const response = await messagesRequest(`${base}/v1beta/models/mock-anthropic:streamGenerateContent?alt=sse`, {
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/event-stream");
		expect(calls[0].body.stream).toBe(true);

		const text = await response.text();
		expect(text.startsWith("data: {")).toBe(true);
		expect(text).toContain('"functionCall"');
		expect(text).toContain('"name":"write"');
		expect(text).toContain('"args":{"path":"hello.ts"}');
		expect(text).toContain('"finishReason":"STOP"');
		expect(text).toContain('"usageMetadata"');
	});

	it("lists the pool's models in Gemini's shape", async () => {
		const base = await startTestGateway(fakeUpstream([]));
		const response = await fetch(`${base}/v1beta/models`);

		expect(response.status).toBe(200);
		const payload = (await response.json()) as { models: { name: string; supportedGenerationMethods: string[] }[] };
		expect(payload.models.map((model) => model.name)).toContain("models/mock-anthropic");
		expect(payload.models[0].supportedGenerationMethods).toEqual(["generateContent", "streamGenerateContent"]);
	});

	it("answers an unknown model in Gemini's error shape", async () => {
		const base = await startTestGateway(fakeUpstream([]));
		const response = await messagesRequest(`${base}/v1beta/models/nope:generateContent`, {
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
		});

		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: { code: 404, status: "NOT_FOUND" } });
	});

	it("refuses a malformed Gemini request in Gemini's error shape", async () => {
		const base = await startTestGateway(fakeUpstream([]));
		const response = await messagesRequest(`${base}/v1beta/models/mock-anthropic:generateContent`, { contents: "hi" });

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: { code: 400, status: "INVALID_ARGUMENT" } });
	});
});

describe("gateway reload", () => {
	const account = (id: string, model: string, baseUrl = "http://upstream.test"): GatewayAccount => ({
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl,
		apiKey: `key-${id}`,
		models: [model],
	});
	const modelIds = async (url: string): Promise<string[]> =>
		((await (await fetch(`${url}/v1/models`)).json()) as { data: { id: string }[] }).data.map((entry) => entry.id);

	it("swaps the accounts, strategy and cooldown on /admin/reload, and keeps the usage ledger", async () => {
		const calls: UpstreamCall[] = [];
		let accounts = [account("acct-a", "model-a")];
		const started = await startGateway({
			port: 0,
			accounts,
			fetch: fakeUpstream(calls),
			reload: async () => ({ accounts, strategy: "round-robin", cooldownMs: 5_000 }),
		});
		servers.push(started.server);

		expect(await modelIds(started.url)).toEqual(["model-a"]);
		const first = await messagesRequest(`${started.url}/v1/messages`, {
			model: "model-a",
			max_tokens: 64,
			stream: false,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(first.status).toBe(200);
		await first.text();
		expect(calls.at(-1)?.url).toBe("http://upstream.test/v1/messages");

		accounts = [account("acct-b", "model-b", "http://upstream-b.test")];
		const reloaded = await fetch(`${started.url}/admin/reload`, { method: "POST" });
		expect(reloaded.status).toBe(200);
		expect(await reloaded.json()).toEqual({ ok: true, accounts: ["acct-b"] });

		expect(await modelIds(started.url)).toEqual(["model-b"]);
		const second = await messagesRequest(`${started.url}/v1/messages`, {
			model: "model-b",
			max_tokens: 64,
			stream: false,
			messages: [{ role: "user", content: "hi" }],
		});
		expect(second.status).toBe(200);
		await second.text();
		expect(calls.at(-1)?.url).toBe("http://upstream-b.test/v1/messages");
		expect(calls.at(-1)?.key).toBe("key-acct-b");

		const pool = (await (await fetch(`${started.url}/pool`)).json()) as {
			strategy: string;
			cooldownMs: number;
			accounts: { id: string }[];
		};
		expect(pool.strategy).toBe("round-robin");
		expect(pool.cooldownMs).toBe(5_000);
		expect(pool.accounts.map((entry) => entry.id)).toEqual(["acct-b"]);

		const usage = (await (await fetch(`${started.url}/usage`)).json()) as {
			totals: { requests: number };
			entries: { accountId: string }[];
		};
		expect(usage.totals.requests).toBe(2);
		expect(usage.entries.map((entry) => entry.accountId).sort()).toEqual(["acct-a", "acct-b"]);
	});

	it("answers 404 without a reload, and 400 when a reload fails while the old accounts keep serving", async () => {
		const calls: UpstreamCall[] = [];
		const fixed = await startGateway({ port: 0, accounts: defaultAccounts("http://upstream.test"), fetch: fakeUpstream(calls) });
		servers.push(fixed.server);
		const refused = await fetch(`${fixed.url}/admin/reload`, { method: "POST" });
		expect(refused.status).toBe(404);
		expect(await refused.json()).toEqual({ error: "this gateway cannot reload; restart it to apply the change" });

		let fail = true;
		const flaky = await startGateway({
			port: 0,
			accounts: [account("acct-a", "model-a")],
			fetch: fakeUpstream(calls),
			reload: async () => {
				if (fail) throw new Error("gateway file: route nope");
				return { accounts: [account("acct-b", "model-b")] };
			},
		});
		servers.push(flaky.server);

		const broken = await fetch(`${flaky.url}/admin/reload`, { method: "POST" });
		expect(broken.status).toBe(400);
		expect(await broken.json()).toEqual({ error: "gateway file: route nope" });
		expect(await modelIds(flaky.url)).toEqual(["model-a"]);

		fail = false;
		expect((await fetch(`${flaky.url}/admin/reload`, { method: "POST" })).status).toBe(200);
		expect(await modelIds(flaky.url)).toEqual(["model-b"]);
	});

	it("counts an attempt once against a quota after a reload", async () => {
		const calls: UpstreamCall[] = [];
		const withQuota = (): GatewayAccount => ({
			...account("acct-a", "model-a"),
			// A day-long window keeps the spend in one window for the length of the test.
			quota: { windowMs: 86_400_000, maxRequests: 10, maxTokens: 1_000 },
		});
		let accounts = [withQuota()];
		const started = await startGateway({
			port: 0,
			accounts,
			fetch: fakeUpstream(calls),
			reload: async () => ({ accounts }),
		});
		servers.push(started.server);
		const ask = async (): Promise<void> => {
			const response = await messagesRequest(`${started.url}/v1/messages`, {
				model: "model-a",
				max_tokens: 64,
				stream: false,
				messages: [{ role: "user", content: "hi" }],
			});
			expect(response.status).toBe(200);
			await response.text();
		};

		await ask();
		accounts = [withQuota()];
		expect((await fetch(`${started.url}/admin/reload`, { method: "POST" })).status).toBe(200);
		await ask();

		const pool = (await (await fetch(`${started.url}/pool`)).json()) as {
			quotas: { accountId: string; requests: number }[];
		};
		expect(pool.quotas).toHaveLength(1);
		expect(pool.quotas[0]).toMatchObject({ accountId: "acct-a", requests: 2 });
	});
});

describe("gateway state", () => {
	it("bounds the diff and test output a gate carries", () => {
		const state = new GatewayState();
		const gate = state.createGate(
			"s1",
			{ provider: "a", model: "m" },
			{ provider: "b", model: "m" },
			"d".repeat(MAX_GATE_DIFF_BYTES * 3),
			"t".repeat(MAX_GATE_TEST_OUTPUT_BYTES * 3),
		);
		expect(Buffer.byteLength(gate.diff)).toBeLessThanOrEqual(MAX_GATE_DIFF_BYTES);
		expect(Buffer.byteLength(gate.failingTestOutput ?? "")).toBeLessThanOrEqual(MAX_GATE_TEST_OUTPUT_BYTES);
		expect(state.approve("s1", gate.gateId)).toEqual({ provider: "b", model: "m" });
		expect(state.approve("s1", gate.gateId)).toBeUndefined();
		expect(state.approve("s2", "gate_1")).toBeUndefined();
	});
});
