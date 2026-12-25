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
	loadAccounts,
	openTokenStore,
	parseAccounts,
	parseLoginFile,
	pollDeviceToken,
	readLoginFile,
	refreshLoginToken,
	requestDeviceCode,
	saveLoginRecord,
	signIn,
	startGateway,
	TokenStore,
	type AccountLogin,
	type DeviceCode,
	type GatewayAccount,
	type LoginRecord,
	type PoolView,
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

const DEVICE_BODY = {
	device_code: "dev-1",
	user_code: "WXYZ-1234",
	verification_uri: "https://provider.test/device",
	verification_uri_complete: "https://provider.test/device?code=WXYZ-1234",
	expires_in: 300,
	interval: 1,
};

function account(id: string, extra: Partial<GatewayAccount> = {}): GatewayAccount {
	return {
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: "",
		models: [MODEL],
		...extra,
	};
}

function loginFor(url: string, extra: Partial<AccountLogin> = {}): AccountLogin {
	return { deviceUrl: `${url}/device`, tokenUrl: `${url}/token`, clientId: "anvil", ...extra };
}

function device(extra: Partial<DeviceCode> = {}): DeviceCode {
	return {
		deviceCode: "dev-1",
		userCode: "WXYZ-1234",
		verificationUri: "https://provider.test/device",
		expiresAt: 10_000,
		intervalMs: 1000,
		...extra,
	};
}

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

interface Reply {
	status?: number;
	body: unknown;
}

interface Oauth {
	url: string;
	forms: Array<{ path: string; form: Record<string, string> }>;
}

function answer(res: ServerResponse, reply: Reply): void {
	const payload = JSON.stringify(reply.body);
	res.writeHead(reply.status ?? 200, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
	res.end(payload);
}

/** A sign-in service: `/device` starts a flow, `/token` answers the device grant and the refresh grant. */
async function startOauth(
	script: {
		device?: () => Reply;
		token?: (form: Record<string, string>, call: number) => Reply;
		refresh?: (form: Record<string, string>, call: number) => Reply;
	} = {},
): Promise<Oauth> {
	const forms: Oauth["forms"] = [];
	let tokenCalls = 0;
	let refreshCalls = 0;
	const url = await listen((req, res) => {
		void (async () => {
			const chunks: Buffer[] = [];
			for await (const chunk of req) chunks.push(chunk as Buffer);
			const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
			const path = req.url ?? "/";
			forms.push({ path, form });
			if (path === "/device") {
				answer(res, script.device?.() ?? { body: DEVICE_BODY });
			} else if (form.grant_type === "refresh_token") {
				answer(res, script.refresh?.(form, refreshCalls++) ?? { body: { access_token: "renewed", refresh_token: "r2", expires_in: 60 } });
			} else {
				answer(res, script.token?.(form, tokenCalls++) ?? { body: { access_token: "issued", refresh_token: "r1", expires_in: 60 } });
			}
		})();
	});
	return { url, forms };
}

/** An upstream that answers only the keys in `allowed`, and remembers every key it saw. */
function upstream(allowed: readonly string[], seen: string[]): typeof globalThis.fetch {
	return async (_input, init) => {
		const key = new Headers(init?.headers).get("x-api-key") ?? "";
		seen.push(key);
		if (!allowed.includes(key)) {
			return new Response(JSON.stringify({ error: { message: "expired" } }), {
				status: 401,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response(JSON.stringify(ANTHROPIC_JSON), { status: 200, headers: { "content-type": "application/json" } });
	};
}

function messagesRequest(url: string): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ model: MODEL, max_tokens: 64, stream: false, messages: [{ role: "user", content: "hi" }] }),
	});
}

async function start(
	accounts: readonly GatewayAccount[],
	fetchFn: typeof globalThis.fetch,
	tokens: TokenStore,
): Promise<string> {
	const handler = createGatewayHandler({ accounts: [...accounts], fetch: fetchFn, state: new GatewayState(), tokens });
	return listen((req, res) => {
		void handler(req, res);
	});
}

async function poolOf(base: string): Promise<PoolView> {
	return (await (await fetch(`${base}/pool`)).json()) as PoolView;
}

describe("an account that signs in", () => {
	const file = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		models: [MODEL],
	};
	const login = {
		deviceUrl: "https://provider.test/device",
		tokenUrl: "https://provider.test/token",
		clientId: "anvil",
		scope: "inference",
	};

	it("needs no key in the file when it names a login", () => {
		const accounts = parseAccounts(JSON.stringify({ accounts: [{ ...file, login }] }));
		expect(accounts[0].login).toEqual(login);
		expect(accounts[0].apiKey).toBe("");
	});

	it("refuses a login it cannot use", () => {
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, login: "https://provider.test" }] }))).toThrow(
			/login that is not \{ deviceUrl, tokenUrl, clientId, scope\? \}/,
		);
		expect(() =>
			parseAccounts(JSON.stringify({ accounts: [{ ...file, login: { tokenUrl: login.tokenUrl, clientId: "anvil" } }] })),
		).toThrow(/needs a login with a deviceUrl/);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, login: { ...login, deviceUrl: "not a url" } }] }))).toThrow(
			/login deviceUrl that is not a URL: not a url/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, login: { ...login, tokenUrl: "ftp://provider.test" } }] }))).toThrow(
			/login tokenUrl that is not http\(s\)/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, login: { ...login, clientId: "" } }] }))).toThrow(
			/needs a login with a clientId/,
		);
		expect(() => parseAccounts(JSON.stringify({ accounts: [{ ...file, login: { ...login, scope: 3 } }] }))).toThrow(
			/login scope that is not a non-empty string/,
		);
	});
});

describe("starting a sign-in", () => {
	it("reads the code a person types, and where they type it", async () => {
		const oauth = await startOauth();
		expect(await requestDeviceCode(loginFor(oauth.url, { scope: "inference" }), { now: () => 1000 })).toEqual({
			deviceCode: "dev-1",
			userCode: "WXYZ-1234",
			verificationUri: "https://provider.test/device",
			verificationUriComplete: "https://provider.test/device?code=WXYZ-1234",
			expiresAt: 1000 + 300_000,
			intervalMs: 1000,
		});
		expect(oauth.forms[0]).toEqual({ path: "/device", form: { client_id: "anvil", scope: "inference" } });
	});

	it("takes its own lifetime and interval when the provider names none", async () => {
		const oauth = await startOauth({
			device: () => ({ body: { device_code: "d", user_code: "u", verification_url: "https://provider.test" } }),
		});
		expect(await requestDeviceCode(loginFor(oauth.url), { now: () => 0 })).toEqual({
			deviceCode: "d",
			userCode: "u",
			verificationUri: "https://provider.test",
			expiresAt: 600_000,
			intervalMs: 5000,
		});
	});

	it("refuses a service that will not start one", async () => {
		const refused = await startOauth({
			device: () => ({ status: 400, body: { error: "invalid_client", error_description: "unknown client" } }),
		});
		await expect(requestDeviceCode(loginFor(refused.url))).rejects.toThrow(
			/refused to start a sign-in: invalid_client \(unknown client\)/,
		);
		const broken = await startOauth({ device: () => ({ status: 500, body: {} }) });
		await expect(requestDeviceCode(loginFor(broken.url))).rejects.toThrow(/answered HTTP 500/);
		const silent = await startOauth({ device: () => ({ body: { user_code: "u" } }) });
		await expect(requestDeviceCode(loginFor(silent.url))).rejects.toThrow(
			/without a device_code, a user_code and a verification_uri/,
		);
		const words = await listen((_req, res) => {
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("nope");
		});
		await expect(requestDeviceCode(loginFor(words))).rejects.toThrow(/answered HTTP 200 without JSON/);
		await expect(requestDeviceCode(loginFor("http://127.0.0.1:1"))).rejects.toThrow(/cannot reach the sign-in service/);
	});
});

describe("waiting for a sign-in to be approved", () => {
	it("keeps waiting while a person has not approved yet, and backs off when asked", async () => {
		const oauth = await startOauth({
			token: (_form, call) =>
				call === 0
					? { status: 400, body: { error: "authorization_pending" } }
					: call === 1
						? { status: 400, body: { error: "slow_down" } }
						: { body: { access_token: "issued", refresh_token: "r1", expires_in: 60 } },
		});
		const waits: number[] = [];
		let clock = 0;
		expect(
			await pollDeviceToken(loginFor(oauth.url), device(), {
				now: () => clock,
				sleep: async (ms) => {
					waits.push(ms);
					clock += ms;
				},
			}),
		).toEqual({ accessToken: "issued", refreshToken: "r1", expiresAt: 7000 + 60_000 });
		expect(waits).toEqual([1000, 6000]);
		expect(oauth.forms.at(-1)?.form).toEqual({
			grant_type: "urn:ietf:params:oauth:grant-type:device_code",
			device_code: "dev-1",
			client_id: "anvil",
		});
	});

	it("gives up when the code expires before a person approves", async () => {
		const oauth = await startOauth({ token: () => ({ status: 400, body: { error: "authorization_pending" } }) });
		let clock = 0;
		await expect(
			pollDeviceToken(loginFor(oauth.url), device({ expiresAt: 500 }), {
				now: () => clock,
				sleep: async (ms) => {
					clock += ms;
				},
			}),
		).rejects.toThrow(/the code expired before the sign-in was approved; start again/);
	});

	it("gives up when the sign-in is refused, or when the provider says something it does not know", async () => {
		const denied = await startOauth({
			token: () => ({ status: 400, body: { error: "access_denied", error_description: "the person said no" } }),
		});
		await expect(pollDeviceToken(loginFor(denied.url), device())).rejects.toThrow(
			/the sign-in was refused \(the person said no\)/,
		);
		const expired = await startOauth({ token: () => ({ status: 400, body: { error: "expired_token" } }) });
		await expect(pollDeviceToken(loginFor(expired.url), device())).rejects.toThrow(
			/the code expired before the sign-in was approved/,
		);
		const broken = await startOauth({ token: () => ({ status: 400, body: { error: "server_error" } }) });
		await expect(pollDeviceToken(loginFor(broken.url), device())).rejects.toThrow(/refused the sign-in: server_error/);
		const silent = await startOauth({ token: () => ({ body: { token_type: "Bearer" } }) });
		await expect(pollDeviceToken(loginFor(silent.url), device())).rejects.toThrow(/issued no access_token/);
	});

	it("hands the code to a person before it waits for the token", async () => {
		const oauth = await startOauth();
		const shown: DeviceCode[] = [];
		const tokens = await signIn(loginFor(oauth.url), {
			onCode: (code) => {
				shown.push(code);
			},
		});
		expect(shown.map((code) => code.userCode)).toEqual(["WXYZ-1234"]);
		expect(tokens.accessToken).toBe("issued");
		expect(oauth.forms.map((entry) => entry.path)).toEqual(["/device", "/token"]);
	});
});

describe("renewing a token", () => {
	it("buys a new one with the refresh token, and keeps the old refresh token when none is rotated", async () => {
		const keeping = await startOauth({ refresh: () => ({ body: { access_token: "next", expires_in: 30 } }) });
		expect(await refreshLoginToken(loginFor(keeping.url), "r1", { now: () => 100 })).toEqual({
			accessToken: "next",
			refreshToken: "r1",
			expiresAt: 30_100,
		});
		expect(keeping.forms[0].form).toEqual({ grant_type: "refresh_token", refresh_token: "r1", client_id: "anvil" });

		const rotating = await startOauth({ refresh: () => ({ body: { access_token: "next", refresh_token: "r2" } }) });
		expect(await refreshLoginToken(loginFor(rotating.url), "r1")).toEqual({ accessToken: "next", refreshToken: "r2" });
	});

	it("refuses a refresh the provider will not honour", async () => {
		const refused = await startOauth({ refresh: () => ({ status: 400, body: { error: "invalid_grant" } }) });
		await expect(refreshLoginToken(loginFor(refused.url), "r1")).rejects.toThrow(/refused to refresh a token: invalid_grant/);
		const silent = await startOauth({ refresh: () => ({ body: { token_type: "Bearer" } }) });
		await expect(refreshLoginToken(loginFor(silent.url), "r1")).rejects.toThrow(/refreshed without an access_token/);
	});
});

describe("the token file", () => {
	it("round-trips what every account signed in with", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "anvil-tokens-")), "nested", "tokens.json");
		expect(await readLoginFile(file)).toEqual({});
		await saveLoginRecord(file, "a", { accessToken: "tok", refreshToken: "r1", expiresAt: 5 });
		await saveLoginRecord(file, "b", { accessToken: "other" });
		expect(await readLoginFile(file)).toEqual({
			a: { accessToken: "tok", refreshToken: "r1", expiresAt: 5 },
			b: { accessToken: "other" },
		});
		await saveLoginRecord(file, "a", undefined);
		expect(await readLoginFile(file)).toEqual({ b: { accessToken: "other" } });
	});

	it("refuses a file it cannot read", () => {
		expect(() => parseLoginFile("not json", "t.json")).toThrow(/gateway tokens t\.json: the file is not JSON/);
		expect(() => parseLoginFile('{"accounts":[]}', "t.json")).toThrow(/expected a "tokens" object/);
		expect(() => parseLoginFile('{"tokens":{"a":"t"}}', "t.json")).toThrow(
			/the token of "a" is not \{ accessToken, refreshToken\?, expiresAt\? \}/,
		);
		expect(() => parseLoginFile('{"tokens":{"a":{"refreshToken":"r"}}}', "t.json")).toThrow(
			/the token of "a" has no accessToken/,
		);
		expect(() => parseLoginFile('{"tokens":{"a":{"accessToken":"t","expiresAt":"soon"}}}', "t.json")).toThrow(
			/the token of "a" has an expiresAt that is not a number/,
		);
	});
});

describe("a token store that holds a sign-in", () => {
	it("sends the token it was given, and says the account is signed in", () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const store = new TokenStore([a], { logins: { a: { accessToken: "tok", refreshToken: "r1", expiresAt: 1000 } } });
		expect(store.keyOf(a)).toBe("tok");
		expect(store.snapshot()).toEqual([{ id: "a", refreshes: 0, signedIn: true, expiresAt: 1000 }]);
	});

	it("buys a new token with the refresh token and keeps it", async () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const saved: Array<[string, LoginRecord]> = [];
		const store = new TokenStore([a], {
			logins: { a: { accessToken: "tok", refreshToken: "r1" } },
			refreshLogin: async (_login, refreshToken) => ({
				accessToken: "next",
				refreshToken: `${refreshToken}-rotated`,
				expiresAt: 5000,
			}),
			save: (id, record) => {
				saved.push([id, record]);
			},
			now: () => 42,
		});
		expect(await store.refresh(a)).toEqual({ id: "a", ok: true });
		expect(store.keyOf(a)).toBe("next");
		expect(saved).toEqual([["a", { accessToken: "next", refreshToken: "r1-rotated", expiresAt: 5000 }]]);
		expect(store.snapshot()).toEqual([{ id: "a", refreshes: 1, refreshedAt: 42, signedIn: true, expiresAt: 5000 }]);
	});

	it("says how to sign in when it holds no token", async () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const store = new TokenStore([a]);
		expect(store.canRefresh(a)).toBe(true);
		expect(await store.refresh(a)).toEqual({
			id: "a",
			ok: false,
			error: 'account "a" is not signed in; run `anvil login a`',
		});
		expect(store.snapshot()).toEqual([
			{ id: "a", refreshes: 0, lastError: 'account "a" is not signed in; run `anvil login a`', signedIn: false },
		]);
	});

	it("picks up a sign-in that happened while the gateway runs", async () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const store = new TokenStore([a], {
			load: async () => ({ a: { accessToken: "late", refreshToken: "r9" } }),
			refreshLogin: async () => ({ accessToken: "renewed" }),
		});
		expect(await store.refresh(a)).toEqual({ id: "a", ok: true });
		expect(store.keyOf(a)).toBe("renewed");
	});

	it("keeps a token that carries no refresh token until it expires", async () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const store = new TokenStore([a], { logins: { a: { accessToken: "tok", expiresAt: 100 } }, now: () => 50 });
		expect(await store.refresh(a)).toEqual({ id: "a", ok: true });
		expect(store.keyOf(a)).toBe("tok");

		const expired = new TokenStore([a], { logins: { a: { accessToken: "tok", expiresAt: 100 } }, now: () => 100 });
		expect(await expired.refresh(a)).toMatchObject({
			ok: false,
			error: /expired and carries no refresh token; sign in again with `anvil login a`/,
		});
		expect(expired.keyOf(a)).toBe("tok");
	});

	it("leaves the token in place when the provider refuses the refresh", async () => {
		const a = account("a", { login: loginFor("http://oauth.test") });
		const store = new TokenStore([a], {
			logins: { a: { accessToken: "tok", refreshToken: "r1" } },
			refreshLogin: async () => {
				throw new Error("invalid_grant");
			},
		});
		expect(await store.refresh(a)).toEqual({ id: "a", ok: false, error: "invalid_grant" });
		expect(store.keyOf(a)).toBe("tok");
	});

	it("renews an expired sign-in at start, and leaves a fresh one alone", async () => {
		const stale = account("stale", { login: loginFor("http://oauth.test") });
		const fresh = account("fresh", { login: loginFor("http://oauth.test") });
		const renewed: string[] = [];
		const store = new TokenStore([stale, fresh], {
			logins: {
				stale: { accessToken: "old", refreshToken: "r1", expiresAt: 10 },
				fresh: { accessToken: "good", expiresAt: 10_000 },
			},
			refreshLogin: async (_login, refreshToken) => {
				renewed.push(refreshToken);
				return { accessToken: "new" };
			},
			now: () => 100,
		});
		expect(await store.prime()).toEqual([{ id: "stale", ok: true }]);
		expect(renewed).toEqual(["r1"]);
		expect(store.keyOf(fresh)).toBe("good");
	});
});

describe("a gateway whose account signs in", () => {
	it("renews the token when the upstream refuses it, and retries once", async () => {
		const seen: string[] = [];
		const oauth = await startOauth();
		const a = account("a", { login: loginFor(oauth.url) });
		const tokens = new TokenStore([a], { logins: { a: { accessToken: "stale", refreshToken: "r1" } } });
		const base = await start([a], upstream(["renewed"], seen), tokens);

		expect((await messagesRequest(`${base}/v1/messages`)).status).toBe(200);
		expect(seen).toEqual(["stale", "renewed"]);
		expect((await poolOf(base)).tokens[0]).toMatchObject({ id: "a", refreshes: 1, signedIn: true });
	});

	it("answers with the upstream's own refusal when the account is not signed in", async () => {
		const seen: string[] = [];
		const oauth = await startOauth();
		const a = account("a", { login: loginFor(oauth.url) });
		const base = await start([a], upstream(["issued"], seen), new TokenStore([a]));

		expect((await messagesRequest(`${base}/v1/messages`)).status).toBe(401);
		expect(seen).toEqual([""]);
		expect((await poolOf(base)).tokens[0]).toMatchObject({ signedIn: false, lastError: /run `anvil login a`/ });
	});

	it("picks up a sign-in that happens while it runs", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "anvil-tokens-")), "tokens.json");
		const seen: string[] = [];
		const oauth = await startOauth();
		const a = account("a", { login: loginFor(oauth.url) });
		const base = await start([a], upstream(["renewed"], seen), await openTokenStore([a], { file }));

		await saveLoginRecord(file, "a", { accessToken: "late", refreshToken: "r1" });
		expect((await messagesRequest(`${base}/v1/messages`)).status).toBe(200);
		expect(seen).toEqual(["", "renewed"]);
	});

	it("keeps its sign-ins in a token file, and writes back what it renews", async () => {
		const file = join(mkdtempSync(join(tmpdir(), "anvil-tokens-")), "tokens.json");
		const oauth = await startOauth();
		const a = account("a", { login: loginFor(oauth.url) });
		await saveLoginRecord(file, "a", { accessToken: "from-file", refreshToken: "r1" });

		const tokens = await openTokenStore([a], { file });
		expect(tokens.keyOf(a)).toBe("from-file");
		expect(await tokens.refresh(a)).toEqual({ id: "a", ok: true });
		expect(await readLoginFile(file)).toEqual({
			a: { accessToken: "renewed", refreshToken: "r2", expiresAt: expect.any(Number) },
		});
	});

	it("refuses a token file when it is handed a token store of its own", async () => {
		await expect(
			startGateway({
				port: 0,
				accounts: [account("a")],
				tokens: new TokenStore([]),
				tokensFile: join(tmpdir(), "anvil-never-written.json"),
			}),
		).rejects.toThrow(/tokensFile needs a gateway that builds its own token store/);
	});
});

const root = process.cwd();

/** The command as a user runs it, in its own process, against a sign-in service this test started. */
function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

function lines(text: string): string[] {
	return text.split(/\r?\n/).filter((line) => line.length > 0);
}

describe("anvil login", () => {
	it("walks the provider's own flow, and the gateway then serves with the token it issued", async () => {
		const dir = mkdtempSync(join(tmpdir(), "anvil-login-"));
		const accountsFile = join(dir, "gateway.json");
		const tokensFile = join(dir, "tokens.json");
		const oauth = await startOauth();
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
						login: { deviceUrl: `${oauth.url}/device`, tokenUrl: `${oauth.url}/token`, clientId: "anvil" },
					},
				],
			}),
			"utf8",
		);

		const signed = await anvil(["login", "a", "--accounts", accountsFile, "--tokens-file", tokensFile]);
		expect(signed.status).toBe(0);
		expect(signed.stdout).toContain("and enter the code WXYZ-1234");
		expect(signed.stdout).toContain(`signed in a; the gateway keeps the token in ${tokensFile}`);
		expect(await readLoginFile(tokensFile)).toEqual({
			a: { accessToken: "issued", refreshToken: "r1", expiresAt: expect.any(Number) },
		});

		const asJson = await anvil(["login", "a", "--accounts", accountsFile, "--tokens-file", tokensFile, "--json"]);
		expect(asJson.status).toBe(0);
		expect(JSON.parse(asJson.stdout)).toMatchObject({
			id: "a",
			signedIn: true,
			tokensFile,
			userCode: "WXYZ-1234",
			verificationUri: "https://provider.test/device",
		});

		const seen: string[] = [];
		const accounts = await loadAccounts(accountsFile);
		const base = await start(accounts, upstream(["issued"], seen), await openTokenStore(accounts, { file: tokensFile }));
		expect((await messagesRequest(`${base}/v1/messages`)).status).toBe(200);
		expect(seen).toEqual(["issued"]);

		const table = await anvil(["pool", "--gateway", base]);
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("signed in");
	}, 60_000);

	it("refuses in one line when the account cannot sign in", async () => {
		const dir = mkdtempSync(join(tmpdir(), "anvil-login-"));
		const accountsFile = join(dir, "gateway.json");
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
						apiKey: "k",
					},
				],
			}),
			"utf8",
		);

		const missing = await anvil(["login", "--accounts", accountsFile]);
		expect(missing.status).toBe(1);
		expect(lines(missing.stderr)).toEqual(["[anvil] login needs the id of an account; `anvil login <account>`"]);

		const unknown = await anvil(["login", "b", "--accounts", accountsFile]);
		expect(unknown.status).toBe(1);
		expect(lines(unknown.stderr)).toEqual([`[anvil] no account "b" in ${accountsFile}; it lists a`]);

		const plain = await anvil(["login", "a", "--accounts", accountsFile]);
		expect(plain.status).toBe(1);
		expect(lines(plain.stderr)).toEqual([`[anvil] account "a" names no login; add a "login" block to it in ${accountsFile}`]);
	}, 60_000);
});
