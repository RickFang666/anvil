import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	createGatewayHandler,
	GatewayState,
	parseAccounts,
	upstreamModel,
	type GatewayAccount,
	type UsageSnapshot,
} from "@anvil-agent/gateway";

const MODEL = "mock-anthropic";

const ANTHROPIC_JSON = {
	id: "msg_up",
	type: "message",
	role: "assistant",
	model: MODEL,
	content: [{ type: "text", text: "done" }],
	stop_reason: "end_turn",
	stop_sequence: null,
	usage: { input_tokens: 4, output_tokens: 9 },
};

function account(id: string, extra: Partial<GatewayAccount> = {}): GatewayAccount {
	return {
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: id,
		models: [MODEL],
		...extra,
	};
}

describe("aliases in the accounts file", () => {
	const one = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		models: [MODEL],
		apiKey: "key-a",
	};
	const withAliases = (aliases: unknown): string => JSON.stringify({ accounts: [{ ...one, aliases }] });

	it("keeps the names a client may ask for", () => {
		const accounts = parseAccounts(withAliases({ fast: MODEL }));
		expect(accounts[0].aliases).toEqual({ fast: MODEL });
		expect(parseAccounts(JSON.stringify({ accounts: [one] }))[0].aliases).toBeUndefined();
	});

	it("refuses aliases it cannot use", () => {
		expect(() => parseAccounts(withAliases("fast"))).toThrow(/has aliases that are not a map of names to models/);
		expect(() => parseAccounts(withAliases({ fast: 3 }))).toThrow(/has an alias "fast" that is not a non-empty model id/);
		expect(() => parseAccounts(withAliases({ [MODEL]: MODEL }))).toThrow(
			new RegExp(`has an alias "${MODEL}" that is also one of its models`),
		);
		expect(() => parseAccounts(withAliases({ fast: "mock-openai" }))).toThrow(
			/has an alias "fast" for "mock-openai", which it does not serve/,
		);
	});

	it("resolves the name a client asked for to the model an account serves", () => {
		const aliased = account("a", { aliases: { fast: MODEL } });
		expect(upstreamModel(aliased, MODEL)).toBe(MODEL);
		expect(upstreamModel(aliased, "fast")).toBe(MODEL);
		expect(upstreamModel(aliased, "slow")).toBeUndefined();
		expect(upstreamModel(account("b"), "fast")).toBeUndefined();
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

interface Attempt {
	key: string;
	model: string;
}

/** An upstream that remembers the key and the model of every attempt, and refuses the key it is told to. */
function upstream(attempts: Attempt[], refused?: string): typeof globalThis.fetch {
	return async (_input, init) => {
		const key = new Headers(init?.headers).get("x-api-key") ?? "";
		const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
		attempts.push({ key, model: body.model ?? "" });
		if (key === refused) {
			return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
				status: 429,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	};
}

function request(url: string, model: string, headers: Record<string, string> = {}): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ model, max_tokens: 64, stream: false, messages: [{ role: "user", content: "hi" }] }),
	});
}

async function start(accounts: readonly GatewayAccount[], fetchFn: typeof globalThis.fetch): Promise<string> {
	const handler = createGatewayHandler({ accounts: [...accounts], fetch: fetchFn, state: new GatewayState() });
	return listen((req, res) => {
		void handler(req, res);
	});
}

describe("a gateway that maps the name a client asks for", () => {
	it("sends the model the account serves, and counts the usage under it", async () => {
		const attempts: Attempt[] = [];
		const base = await start([account("a", { aliases: { fast: MODEL } })], upstream(attempts));

		const response = await request(`${base}/v1/messages`, "fast");
		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("a");
		expect(attempts).toEqual([{ key: "a", model: MODEL }]);

		const usage = (await (await fetch(`${base}/usage`)).json()) as UsageSnapshot;
		expect(usage.entries.map((entry) => entry.model)).toEqual([MODEL]);

		const models = (await (await fetch(`${base}/v1/models`)).json()) as { data: Array<{ id: string; owned_by: string }> };
		expect(models.data).toEqual([
			{ id: MODEL, object: "model", created: 0, owned_by: "mock-anthropic" },
			{ id: "fast", object: "model", created: 0, owned_by: "mock-anthropic" },
		]);
	});

	it("refuses a name no account serves", async () => {
		const base = await start([account("a", { aliases: { fast: MODEL } })], upstream([]));
		const response = await request(`${base}/v1/messages`, "slow");
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: { message: "model slow is not served by this gateway" } });
	});

	it("fails over to another account that maps the same name to its own model", async () => {
		const attempts: Attempt[] = [];
		const base = await start(
			[
				account("a", { aliases: { fast: MODEL } }),
				account("b", { provider: "other", models: ["mock-other"], aliases: { fast: "mock-other" } }),
			],
			upstream(attempts, "a"),
		);

		const response = await request(`${base}/v1/messages`, "fast");
		expect(response.status).toBe(200);
		expect(response.headers.get("x-anvil-account")).toBe("b");
		expect(response.headers.get("x-anvil-route-reason")).toBe("failover:429");
		expect(attempts).toEqual([
			{ key: "a", model: MODEL },
			{ key: "b", model: "mock-other" },
		]);
	});

	it("gates a switch to another provider under the model that provider serves", async () => {
		const base = await start(
			[
				account("a", { aliases: { fast: MODEL } }),
				account("b", { provider: "other", models: ["mock-other"], aliases: { smart: "mock-other" } }),
			],
			upstream([]),
		);

		const first = await request(`${base}/v1/messages`, "fast", { "x-anvil-session": "s1" });
		expect(first.status).toBe(200);

		const gated = await request(`${base}/v1/messages`, "smart", { "x-anvil-session": "s1" });
		expect(gated.status).toBe(409);
		const body = (await gated.json()) as { error: { gate: { gateId: string; to: { provider: string; model: string } } } };
		expect(body.error.gate.to).toEqual({ provider: "other", model: "mock-other" });

		const approved = await request(`${base}/v1/messages`, "smart", {
			"x-anvil-session": "s1",
			"x-anvil-gate-approval": body.error.gate.gateId,
		});
		expect(approved.status).toBe(200);
		expect(approved.headers.get("x-anvil-account")).toBe("b");
		expect(approved.headers.get("x-anvil-route-reason")).toBe(`approved-switch:${body.error.gate.gateId}`);
	});
});

const root = process.cwd();

/** `anvil gateway` as a user starts it, read until it says what it serves, then stopped. */
function gatewayProcess(args: readonly string[]): Promise<{ stdout: string; status: number | null }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-")), windowsHide: true, env },
		);
		let stdout = "";
		let settled = false;
		const finish = (status: number | null): void => {
			if (settled) return;
			settled = true;
			child.kill();
			resolve({ stdout, status });
		};
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			if (stdout.includes("[gateway] aliases:")) finish(null);
		});
		child.on("close", (status) => finish(status));
	});
}

describe("anvil gateway", () => {
	it("says which names it maps to which model", async () => {
		const accountsFile = join(mkdtempSync(join(tmpdir(), "anvil-alias-")), "gateway.json");
		await writeFile(
			accountsFile,
			JSON.stringify({
				accounts: [
					{
						id: "a",
						provider: "mock-anthropic",
						protocol: "anthropic-messages",
						baseUrl: "http://upstream.test",
						models: [MODEL],
						apiKey: "key-a",
						aliases: { fast: MODEL },
					},
				],
			}),
			"utf8",
		);

		const started = await gatewayProcess([
			"gateway",
			"--port",
			"0",
			"--accounts",
			accountsFile,
			"--no-usage-file",
			"--no-tokens-file",
			"--upstream",
			"http://127.0.0.1:1",
		]);
		expect(started.stdout).toContain("[gateway] aliases: fast -> mock-anthropic (a)");
	}, 60_000);
});
