import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
	parseGatewayFile,
	startGateway,
	type GatewayAccount,
	type GatewayGroups,
	type PoolView,
	type UsageSnapshot,
} from "@anvil-agent/gateway";

const ACCOUNTS: GatewayAccount[] = [
	{
		id: "anthropic-a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream-a.test",
		apiKey: "key-a",
		models: ["claude-sonnet"],
	},
	{
		id: "openai-b",
		provider: "mock-openai",
		protocol: "openai-chat-completions",
		baseUrl: "http://upstream-b.test",
		apiKey: "key-b",
		models: ["gpt-4o"],
	},
	{
		id: "responses-c",
		provider: "mock-responses",
		protocol: "openai-responses",
		baseUrl: "http://upstream-c.test",
		apiKey: "key-c",
		models: ["resp-model"],
	},
];

const ANTHROPIC_STREAM = [
	'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"claude-sonnet","content":[],"usage":{"input_tokens":4,"output_tokens":0}}}\n\n',
	'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
	'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"from-anthropic"}}\n\n',
	'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
	'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":9}}\n\n',
	'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join("");

const OPENAI_STREAM = [
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":"from-openai"},"finish_reason":null}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
	'data: {"id":"chatcmpl_up","object":"chat.completion.chunk","created":0,"model":"gpt-4o","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}\n\n',
	"data: [DONE]\n\n",
].join("");

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: "claude-sonnet",
	content: [{ type: "text", text: "from-anthropic" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

const OPENAI_JSON = {
	id: "chatcmpl_up",
	object: "chat.completion",
	created: 0,
	model: "gpt-4o",
	choices: [{ index: 0, message: { role: "assistant", content: "from-openai" }, finish_reason: "stop" }],
	usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
};

const RESPONSES_JSON = {
	id: "resp_up",
	object: "response",
	created_at: 0,
	model: "resp-model",
	status: "completed",
	output: [{ type: "message", id: "msg_up", role: "assistant", content: [{ type: "output_text", text: "from-responses" }] }],
	usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
};

interface UpstreamCall {
	url: string;
	key: string;
	body: Record<string, unknown>;
}

type Failure = number | "throw";

/** A fake upstream whose answer depends on which account's key the gateway sent. */
function fakeUpstream(calls: UpstreamCall[], failures: Record<string, Failure> = {}): typeof globalThis.fetch {
	return async (input, init) => {
		const headers = new Headers(init?.headers);
		const key = headers.get("x-api-key") ?? (headers.get("authorization") ?? "").replace(/^Bearer /, "");
		const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
		calls.push({ url: String(input), key, body });
		const failure = failures[key];
		if (failure === "throw") throw new Error(`upstream ${key} is unreachable`);
		if (failure !== undefined) {
			return new Response(JSON.stringify({ error: { message: `upstream ${key} answered ${failure}` } }), {
				status: failure,
				headers: { "content-type": "application/json" },
			});
		}
		const stream = body.stream !== false;
		const answer = (json: unknown, frames: string): Response =>
			new Response(stream ? frames : JSON.stringify(json), {
				status: 200,
				headers: { "content-type": stream ? "text/event-stream" : "application/json" },
			});
		if (key === "key-b") return answer(OPENAI_JSON, OPENAI_STREAM);
		if (key === "key-c") return answer(RESPONSES_JSON, OPENAI_STREAM);
		return answer(ANTHROPIC_JSON, ANTHROPIC_STREAM);
	};
}

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

const FAILOVER: GatewayGroups = {
	failover: [
		{ account: "anthropic-a", model: "claude-sonnet" },
		{ account: "openai-b", model: "gpt-4o" },
	],
};

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
}

function anthropicRequest(url: string, model: string, stream: boolean, headers: Record<string, string> = {}): Promise<Response> {
	return post(`${url}/v1/messages`, { model, max_tokens: 64, stream, messages: [{ role: "user", content: "hi" }] }, headers);
}

function openaiRequest(url: string, model: string, stream: boolean): Promise<Response> {
	return post(`${url}/v1/chat/completions`, { model, stream, messages: [{ role: "user", content: "hi" }] });
}

async function start(
	groups: GatewayGroups,
	fetchFn: typeof globalThis.fetch,
	accounts: GatewayAccount[] = ACCOUNTS,
): Promise<string> {
	const started = await startGateway({ port: 0, accounts, groups, fetch: fetchFn });
	servers.push(started.server);
	return started.url;
}

async function usageOf(url: string): Promise<UsageSnapshot> {
	return (await (await fetch(`${url}/usage`)).json()) as UsageSnapshot;
}

async function poolOf(url: string): Promise<PoolView> {
	return (await (await fetch(`${url}/pool`)).json()) as PoolView;
}

async function modelIds(url: string): Promise<string[]> {
	const payload = (await (await fetch(`${url}/v1/models`)).json()) as { data: { id: string }[] };
	return payload.data.map((entry) => entry.id);
}

describe("a routing group across providers", () => {
	it("fails over from an Anthropic target to an OpenAI target and records what answered", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls, { "key-a": 429 }));

		const response = await anthropicRequest(base, "group/failover", true);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("openai-b");
		expect(response.headers.get("x-anvil-route-reason")).toBe("failover:429");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b"]);
		expect(calls[0]?.url).toBe("http://upstream-a.test/v1/messages");
		expect(calls[0]?.body.model).toBe("claude-sonnet");
		expect(calls[1]?.url).toBe("http://upstream-b.test/v1/chat/completions");
		expect(calls[1]?.body.model).toBe("gpt-4o");

		const text = await response.text();
		expect(text).toContain('"text":"from-openai"');
		expect(text).toContain("event: message_stop");

		const usage = await usageOf(base);
		expect(usage.totals).toMatchObject({ attempts: 2, requests: 1, failures: 1 });
		const failed = usage.entries.find((entry) => entry.accountId === "anthropic-a");
		expect(failed).toMatchObject({ model: "claude-sonnet", attempts: 1, requests: 0, failures: 1 });
		const served = usage.entries.find((entry) => entry.accountId === "openai-b");
		expect(served).toMatchObject({ model: "gpt-4o", attempts: 1, requests: 1, failures: 0, totalTokens: 7 });

		const pool = await poolOf(base);
		const first = pool.accounts.find((entry) => entry.id === "anthropic-a");
		expect(first?.lastStatus).toBe(429);
		expect(first?.coolingUntil).toBeGreaterThan(Date.now());
		const second = pool.accounts.find((entry) => entry.id === "openai-b");
		expect(second).toMatchObject({ lastStatus: 200, coolingUntil: 0 });
		expect(pool.groups).toEqual([
			{
				name: "failover",
				targets: [
					{ account: "anthropic-a", model: "claude-sonnet" },
					{ account: "openai-b", model: "gpt-4o" },
				],
			},
		]);

		expect(await modelIds(base)).toEqual(["claude-sonnet", "gpt-4o", "resp-model", "group/failover"]);
		const listed = (await (await fetch(`${base}/v1/models`)).json()) as { data: { id: string; owned_by: string }[] };
		expect(listed.data.find((entry) => entry.id === "group/failover")).toMatchObject({ owned_by: "group" });
		const gemini = (await (await fetch(`${base}/v1beta/models`)).json()) as { models: { name: string }[] };
		expect(gemini.models.map((model) => model.name)).toContain("models/group/failover");
	});

	it("serves the first target when it answers, translating for an OpenAI client", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls));

		const response = await openaiRequest(base, "group/failover", false);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("anthropic-a");
		expect(response.headers.get("x-anvil-route-reason")).toBe("primary");
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({ url: "http://upstream-a.test/v1/messages", key: "key-a" });
		expect(calls[0]?.body.model).toBe("claude-sonnet");
		expect(await response.json()).toMatchObject({
			choices: [{ message: { role: "assistant", content: "from-anthropic" }, finish_reason: "stop" }],
		});

		const usage = await usageOf(base);
		expect(usage.entries).toEqual([
			expect.objectContaining({ accountId: "anthropic-a", model: "claude-sonnet", requests: 1, failures: 0 }),
		]);
	});

	it("moves on after a 5xx and a network error, and answers an OpenAI Responses client", async () => {
		const calls: UpstreamCall[] = [];
		const groups: GatewayGroups = {
			resilient: [
				{ account: "anthropic-a", model: "claude-sonnet" },
				{ account: "openai-b", model: "gpt-4o" },
				{ account: "responses-c", model: "resp-model" },
			],
		};
		const base = await start(groups, fakeUpstream(calls, { "key-a": 500, "key-b": "throw" }));

		const response = await post(`${base}/v1/responses`, { model: "group/resilient", stream: false, input: "hi" });

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("responses-c");
		expect(response.headers.get("x-anvil-route-reason")).toBe("failover:502");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b", "key-c"]);
		expect(calls[2]?.url).toBe("http://upstream-c.test/v1/responses");
		expect(calls[2]?.body.model).toBe("resp-model");
		expect(await response.json()).toMatchObject({
			object: "response",
			output: [{ type: "message", content: [{ type: "output_text", text: "from-responses" }] }],
		});

		const usage = await usageOf(base);
		expect(usage.totals).toMatchObject({ attempts: 3, requests: 1, failures: 2 });
		expect(usage.entries.find((entry) => entry.accountId === "responses-c")).toMatchObject({
			model: "resp-model",
			requests: 1,
			totalTokens: 7,
		});
		const pool = await poolOf(base);
		expect(pool.accounts.find((entry) => entry.id === "anthropic-a")?.coolingUntil).toBeGreaterThan(Date.now());
		expect(pool.accounts.find((entry) => entry.id === "openai-b")?.coolingUntil).toBeGreaterThan(Date.now());
		expect(pool.accounts.find((entry) => entry.id === "responses-c")?.coolingUntil).toBe(0);
	});

	it("answers a Gemini client asking for group/<name> in the path", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls, { "key-a": 429 }));

		const response = await post(`${base}/v1beta/models/group/failover:generateContent`, {
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("openai-b");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b"]);
		const payload = (await response.json()) as {
			candidates: { content: { parts: { text?: string }[] }; finishReason: string }[];
			usageMetadata: Record<string, number>;
		};
		expect(payload.candidates[0]?.content.parts[0]?.text).toBe("from-openai");
		expect(payload.candidates[0]?.finishReason).toBe("STOP");
		expect(payload.usageMetadata).toMatchObject({ promptTokenCount: 3, candidatesTokenCount: 4 });
	});

	it("streams Gemini frames for a URL-encoded group/<name>", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls, { "key-a": 429 }));

		const response = await post(`${base}/v1beta/models/group%2Ffailover:streamGenerateContent?alt=sse`, {
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
		});

		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("text/event-stream");
		expect(response.headers.get("x-anvil-account")).toBe("openai-b");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b"]);
		const text = await response.text();
		expect(text).toContain('"text":"from-openai"');
		expect(text).toContain('"finishReason":"STOP"');
	});

	it("answers an unknown group in the client protocol's error shape", async () => {
		const base = await start(FAILOVER, fakeUpstream([]));

		const anthropic = await anthropicRequest(base, "group/missing", false);
		expect(anthropic.status).toBe(404);
		expect(await anthropic.json()).toMatchObject({
			type: "error",
			error: { type: "api_error", message: 'routing group "missing" is not defined in this gateway' },
		});

		const openai = await openaiRequest(base, "group/missing", false);
		expect(openai.status).toBe(404);
		expect(await openai.json()).toMatchObject({
			error: { type: "api_error", message: 'routing group "missing" is not defined in this gateway' },
		});

		const gemini = await post(`${base}/v1beta/models/group/missing:generateContent`, {
			contents: [{ role: "user", parts: [{ text: "hi" }] }],
		});
		expect(gemini.status).toBe(404);
		expect(await gemini.json()).toMatchObject({
			error: { code: 404, status: "NOT_FOUND", message: 'routing group "missing" is not defined in this gateway' },
		});

		const empty = await anthropicRequest(base, "group/", false);
		expect(empty.status).toBe(404);
		await empty.text();
	});

	it("reports the last failure when every target fails", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls, { "key-a": 429, "key-b": 503 }));

		const response = await anthropicRequest(base, "group/failover", false);

		expect(response.status).toBe(503);
		const payload = (await response.json()) as { type: string; error: { type: string; message: string } };
		expect(payload.type).toBe("error");
		expect(payload.error.type).toBe("api_error");
		expect(payload.error.message).toContain("upstream key-b answered 503");
		expect(calls.map((call) => call.key)).toEqual(["key-a", "key-b"]);
		const usage = await usageOf(base);
		expect(usage.totals).toMatchObject({ attempts: 2, requests: 0, failures: 2 });
		const pool = await poolOf(base);
		expect(pool.accounts.every((entry) => entry.inFlight === 0)).toBe(true);
		expect(pool.accounts.find((entry) => entry.id === "anthropic-a")?.coolingUntil).toBeGreaterThan(Date.now());
		expect(pool.accounts.find((entry) => entry.id === "openai-b")?.coolingUntil).toBeGreaterThan(Date.now());
	});

	it("stops at a non-retryable failure instead of moving on", async () => {
		const calls: UpstreamCall[] = [];
		const base = await start(FAILOVER, fakeUpstream(calls, { "key-a": 400 }));

		const response = await anthropicRequest(base, "group/failover", false);

		expect(response.status).toBe(400);
		const payload = (await response.json()) as { error: { type: string; message: string } };
		expect(payload.error.message).toContain("upstream key-a answered 400");
		expect(calls.map((call) => call.key)).toEqual(["key-a"]);
	});

	it("sends the model an alias resolves to and records usage under it", async () => {
		const calls: UpstreamCall[] = [];
		const accounts: GatewayAccount[] = [
			{ ...ACCOUNTS[0]!, aliases: { fast: "claude-sonnet" } },
			ACCOUNTS[1]!,
		];
		const base = await start({ aliased: [{ account: "anthropic-a", model: "fast" }] }, fakeUpstream(calls), accounts);

		const response = await anthropicRequest(base, "group/aliased", false);

		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("anthropic-a");
		expect(calls[0]?.body.model).toBe("claude-sonnet");
		const usage = await usageOf(base);
		expect(usage.entries).toEqual([expect.objectContaining({ accountId: "anthropic-a", model: "claude-sonnet", requests: 1 })]);
	});

	it("lists no groups when none are configured", async () => {
		const base = await start({}, fakeUpstream([]));
		const pool = await poolOf(base);
		expect(pool.groups).toEqual([]);
		expect(await modelIds(base)).toEqual(["claude-sonnet", "gpt-4o", "resp-model"]);
	});
});

describe("a routing group and the model-switch gate", () => {
	it("treats group/<name> as its own model and keeps the chain available after approval", async () => {
		const calls: UpstreamCall[] = [];
		const failures: Record<string, Failure> = {};
		const groups: GatewayGroups = {
			other: [
				{ account: "openai-b", model: "gpt-4o" },
				{ account: "anthropic-a", model: "claude-sonnet" },
			],
		};
		const base = await start(groups, fakeUpstream(calls, failures));
		const session = { "x-anvil-session": "s1" };

		const first = await anthropicRequest(base, "claude-sonnet", false, session);
		expect(first.status).toBe(200);
		await first.text();
		expect(calls.map((call) => call.key)).toEqual(["key-a"]);

		const gated = await anthropicRequest(base, "group/other", false, session);
		expect(gated.status).toBe(409);
		const gateId = gated.headers.get("x-anvil-gate-id");
		expect(gateId).toMatch(/^gate_/);
		const gateBody = (await gated.json()) as {
			error: { type: string; gate: { gateId: string; from: unknown; to: unknown } };
		};
		expect(gateBody.error.type).toBe("model_switch_gate");
		expect(gateBody.error.gate.gateId).toBe(gateId);
		expect(gateBody.error.gate.from).toEqual({ provider: "mock-anthropic", model: "claude-sonnet" });
		expect(gateBody.error.gate.to).toEqual({ provider: "mock-openai", model: "group/other" });
		expect(calls.map((call) => call.key)).toEqual(["key-a"]);

		const approved = await anthropicRequest(base, "group/other", false, {
			...session,
			"x-anvil-gate-approval": gateId ?? "",
		});
		expect(approved.status).toBe(200);
		expect(approved.headers.get("x-anvil-account")).toBe("openai-b");
		expect(approved.headers.get("x-anvil-route-reason")).toBe(`approved-switch:${gateId}`);
		await approved.text();

		// The group stays one model: its next request does not gate, even when it fails over across providers.
		failures["key-b"] = 429;
		const failedOver = await anthropicRequest(base, "group/other", false, session);
		expect(failedOver.status).toBe(200);
		expect(failedOver.headers.get("x-anvil-account")).toBe("anthropic-a");
		expect(failedOver.headers.get("x-anvil-route-reason")).toBe("failover:429");
		await failedOver.text();

		// The session remembers the group under its own name and its first target's provider.
		const away = await anthropicRequest(base, "claude-sonnet", false, session);
		expect(away.status).toBe(409);
		const awayBody = (await away.json()) as { error: { gate: { from: unknown; to: unknown } } };
		expect(awayBody.error.gate.from).toEqual({ provider: "mock-openai", model: "group/other" });
		expect(awayBody.error.gate.to).toEqual({ provider: "mock-anthropic", model: "claude-sonnet" });
	});
});

describe("routing groups on reload", () => {
	it("swaps groups together with the accounts, and an empty map removes them", async () => {
		const calls: UpstreamCall[] = [];
		let groups: GatewayGroups = { primary: [{ account: "anthropic-a", model: "claude-sonnet" }] };
		const started = await startGateway({
			port: 0,
			accounts: ACCOUNTS,
			groups,
			fetch: fakeUpstream(calls),
			reload: async () => ({ accounts: ACCOUNTS, groups }),
		});
		servers.push(started.server);

		const first = await anthropicRequest(started.url, "group/primary", false);
		expect(first.status).toBe(200);
		expect(first.headers.get("x-anvil-account")).toBe("anthropic-a");
		await first.text();
		expect((await anthropicRequest(started.url, "group/backup", false)).status).toBe(404);

		groups = {
			primary: [{ account: "openai-b", model: "gpt-4o" }],
			backup: [
				{ account: "anthropic-a", model: "claude-sonnet" },
				{ account: "openai-b", model: "gpt-4o" },
			],
		};
		const reloaded = await fetch(`${started.url}/admin/reload`, { method: "POST" });
		expect(reloaded.status).toBe(200);
		expect(await reloaded.json()).toEqual({ ok: true, accounts: ACCOUNTS.map((account) => account.id) });

		const second = await anthropicRequest(started.url, "group/primary", false);
		expect(second.status).toBe(200);
		expect(second.headers.get("x-anvil-account")).toBe("openai-b");
		expect(await second.json()).toMatchObject({ content: [{ type: "text", text: "from-openai" }] });
		expect(calls.at(-1)).toMatchObject({ url: "http://upstream-b.test/v1/chat/completions", key: "key-b" });
		expect(calls.at(-1)?.body.model).toBe("gpt-4o");

		const third = await anthropicRequest(started.url, "group/backup", false);
		expect(third.status).toBe(200);
		expect(third.headers.get("x-anvil-account")).toBe("anthropic-a");
		await third.text();

		const pool = await poolOf(started.url);
		expect(pool.groups).toEqual([
			{ name: "primary", targets: [{ account: "openai-b", model: "gpt-4o" }] },
			{
				name: "backup",
				targets: [
					{ account: "anthropic-a", model: "claude-sonnet" },
					{ account: "openai-b", model: "gpt-4o" },
				],
			},
		]);
		expect(await modelIds(started.url)).toEqual(["claude-sonnet", "gpt-4o", "resp-model", "group/primary", "group/backup"]);

		groups = {};
		expect((await fetch(`${started.url}/admin/reload`, { method: "POST" })).status).toBe(200);
		expect((await anthropicRequest(started.url, "group/primary", false)).status).toBe(404);
		expect((await poolOf(started.url)).groups).toEqual([]);
		expect(await modelIds(started.url)).toEqual(["claude-sonnet", "gpt-4o", "resp-model"]);
	});

	it("keeps the previous groups when a reload leaves them out", async () => {
		let reloads = 0;
		const started = await startGateway({
			port: 0,
			accounts: ACCOUNTS,
			groups: FAILOVER,
			fetch: fakeUpstream([]),
			reload: async () => {
				reloads++;
				return { accounts: ACCOUNTS };
			},
		});
		servers.push(started.server);
		expect((await fetch(`${started.url}/admin/reload`, { method: "POST" })).status).toBe(200);
		expect(reloads).toBe(1);
		expect((await poolOf(started.url)).groups.map((group) => group.name)).toEqual(["failover"]);
		const response = await anthropicRequest(started.url, "group/failover", false);
		expect(response.status).toBe(200);
		await response.text();
	});
});

describe("routing group validation", () => {
	const account = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: "key-a",
		models: ["claude-sonnet"],
		aliases: { fast: "claude-sonnet" },
	};
	const file = (groups: unknown): string => JSON.stringify({ accounts: [account], groups });

	it("keeps the targets of a group in order, resolving aliases to the model they name", () => {
		const parsed = parseGatewayFile(file({ fast: [{ account: "a", model: "claude-sonnet" }, { account: "a", model: "fast" }] }), {});
		expect(parsed.groups).toEqual({
			fast: [
				{ account: "a", model: "claude-sonnet" },
				{ account: "a", model: "fast" },
			],
		});
	});

	it("refuses groups it cannot route", () => {
		expect(() => parseGatewayFile(file([]), {})).toThrow("gateway file: groups must be a map of group names");
		expect(() => parseGatewayFile(file({ "bad name": [{ account: "a", model: "claude-sonnet" }] }), {})).toThrow(
			'gateway file: group name "bad name" must start with a letter or digit',
		);
		expect(() => parseGatewayFile(file({ fast: [] }), {})).toThrow('gateway file: group "fast" must be a non-empty array');
		expect(() => parseGatewayFile(file({ fast: "nope" }), {})).toThrow('gateway file: group "fast" must be a non-empty array');
		expect(() => parseGatewayFile(file({ fast: ["nope"] }), {})).toThrow('gateway file: group "fast" target #1 must be { account, model }');
		expect(() => parseGatewayFile(file({ fast: [{ model: "claude-sonnet" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 needs an account id',
		);
		expect(() => parseGatewayFile(file({ fast: [{ account: "a" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 needs a model id',
		);
		expect(() => parseGatewayFile(file({ fast: [{ account: "ghost", model: "claude-sonnet" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 names account "ghost", which is not in this file',
		);
		expect(() => parseGatewayFile(file({ fast: [{ account: "a", model: "gpt-4o" }] }), {})).toThrow(
			'gateway file: group "fast" target #1 names model "gpt-4o", which account "a" does not serve',
		);
	});
});
