import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startUi, type UiOptions, type UiServer } from "@anvil-agent/ui";

const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
	fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });

function testRun(cwd: string): UiOptions["run"] {
	return {
		cwd,
		gatewayUrl: "http://127.0.0.1:1",
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
	};
}

async function startTestUi(options: Partial<UiOptions> = {}): Promise<{ ui: UiServer; cwd: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-pair-"));
	const ui = await startUi({ port: 0, run: testRun(cwd), ...options });
	uis.push(ui);
	return { ui, cwd };
}

interface Claim {
	token: string;
	device: { id: string; name: string; createdAt: number };
}

describe("pairing devices with a code", () => {
	it("shows pairing on the open status route and asks for a credential on every API route", async () => {
		const { ui } = await startTestUi({ pair: true });
		expect(ui.pair?.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
		// The alphabet leaves out the letters and digits that look alike.
		expect(ui.pair?.code.replace("-", "")).not.toMatch(/[IO01]/);
		expect(ui.pair?.expiresAt).toBeGreaterThan(Date.now());

		const status = await fetch(`${ui.url}/api/pair/status`);
		expect(status.status).toBe(200);
		expect(await status.json()).toEqual({ pairing: true, expiresAt: ui.pair?.expiresAt });

		expect((await fetch(`${ui.url}/api/state`)).status).toBe(401);
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer("not-a-token") })).status).toBe(401);
		expect((await fetch(`${ui.url}/api/sessions`)).status).toBe(401);
		expect((await fetch(`${ui.url}/api/devices`)).status).toBe(401);
		expect((await post(`${ui.url}/api/pair/code`, {})).status).toBe(401);
	});

	it("refuses a wrong code, then claims the right one once for a device token", async () => {
		const { ui, cwd } = await startTestUi({ pair: true });
		const code = ui.pair?.code ?? "";

		const wrong = await post(`${ui.url}/api/pair/claim`, { code: "ZZZZ-ZZZZ" });
		expect(wrong.status).toBe(401);
		expect(((await wrong.json()) as { error: string }).error).toMatch(/wrong pairing code/);

		// Lowercase and no dash are the same code.
		const claimed = await post(`${ui.url}/api/pair/claim`, { code: code.toLowerCase().replace("-", ""), name: "Pixel" });
		expect(claimed.status).toBe(201);
		const body = (await claimed.json()) as Claim;
		expect(body.token.length).toBeGreaterThanOrEqual(40);
		expect(body.device).toMatchObject({ name: "Pixel" });
		expect(body.device.id).toEqual(expect.any(String));
		expect(body.device.createdAt).toEqual(expect.any(Number));
		expect(JSON.stringify(body.device)).not.toContain("tokenHash");

		// The device token opens the API, as a bearer or as ?token=, on every route.
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer(body.token) })).status).toBe(200);
		expect((await fetch(`${ui.url}/api/state?token=${encodeURIComponent(body.token)}`)).status).toBe(200);
		expect((await fetch(`${ui.url}/api/sessions`, { headers: bearer(body.token) })).status).toBe(200);
		expect((await fetch(`${ui.url}/api/models`, { headers: bearer(body.token) })).status).toBe(200);

		// Single use: the same code is spent.
		const again = await post(`${ui.url}/api/pair/claim`, { code });
		expect(again.status).toBe(401);
		expect(((await again.json()) as { error: string }).error).toMatch(/no pairing code is active/);
		expect(await (await fetch(`${ui.url}/api/pair/status`)).json()).toEqual({ pairing: true });

		// The device is remembered in the workspace by the hash of its token, never the token.
		const file = join(cwd, ".anvil", "devices.json");
		const text = await readFile(file, "utf-8");
		const stored = JSON.parse(text) as { devices: { tokenHash: string; name: string }[] };
		expect(stored.devices).toHaveLength(1);
		expect(stored.devices[0]?.name).toBe("Pixel");
		expect(stored.devices[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
		expect(text).not.toContain(body.token);
		if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
	});

	it("refuses an expired code and accepts a fresh one minted by an authenticated client", async () => {
		let clock = 1_000_000;
		const { ui } = await startTestUi({ pair: { ttlMs: 60_000, now: () => clock }, token: "shared-secret" });
		const first = ui.pair?.code ?? "";
		expect(ui.pair?.expiresAt).toBe(1_060_000);
		expect(await (await fetch(`${ui.url}/api/pair/status`)).json()).toEqual({ pairing: true, expiresAt: 1_060_000 });

		clock += 60_000;
		expect(await (await fetch(`${ui.url}/api/pair/status`)).json()).toEqual({ pairing: true });
		const expired = await post(`${ui.url}/api/pair/claim`, { code: first });
		expect(expired.status).toBe(401);
		expect(((await expired.json()) as { error: string }).error).toMatch(/expired/);

		// The static token mints another code for a second device.
		const minted = await post(`${ui.url}/api/pair/code`, {}, bearer("shared-secret"));
		expect(minted.status).toBe(200);
		const fresh = (await minted.json()) as { code: string; expiresAt: number };
		expect(fresh.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
		expect(fresh.expiresAt).toBe(clock + 60_000);
		expect(fresh.code).not.toBe(first);

		const claimed = await post(`${ui.url}/api/pair/claim`, { code: fresh.code });
		expect(claimed.status).toBe(201);
		const body = (await claimed.json()) as Claim;
		expect(body.device.name).toBe("Phone");

		// A paired device mints codes too, and a new code replaces the one before it.
		const second = (await (await post(`${ui.url}/api/pair/code`, {}, bearer(body.token))).json()) as { code: string };
		const third = (await (await post(`${ui.url}/api/pair/code`, {}, bearer(body.token))).json()) as { code: string };
		expect((await post(`${ui.url}/api/pair/claim`, { code: second.code })).status).toBe(401);
		expect((await post(`${ui.url}/api/pair/claim`, { code: third.code })).status).toBe(201);
	});

	it("lists devices, tracks last seen, and revokes one immediately while the static token still works", async () => {
		const { ui } = await startTestUi({ pair: true, token: "s3cret" });
		// The static token keeps working alongside pairing.
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer("s3cret") })).status).toBe(200);
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer("wrong") })).status).toBe(401);
		expect((await fetch(`${ui.url}/api/state?token=s3cret`)).status).toBe(200);
		expect((await fetch(`${ui.url}/api/state`)).status).toBe(401);

		const first = (await (
			await post(`${ui.url}/api/pair/claim`, { code: ui.pair?.code ?? "", name: "Laptop browser" })
		).json()) as Claim;
		const minted = (await (await post(`${ui.url}/api/pair/code`, {}, bearer("s3cret"))).json()) as { code: string };
		const second = (await (await post(`${ui.url}/api/pair/claim`, { code: minted.code, name: "Phone" })).json()) as Claim;

		expect((await fetch(`${ui.url}/api/state`, { headers: bearer(first.token) })).status).toBe(200);

		const listed = (await (await fetch(`${ui.url}/api/devices`, { headers: bearer(first.token) })).json()) as {
			devices: { id: string; name: string; createdAt: number; lastSeenAt?: number }[];
		};
		expect(listed.devices.map((device) => device.name)).toEqual(["Laptop browser", "Phone"]);
		expect(listed.devices[0]).toMatchObject({
			id: first.device.id,
			createdAt: first.device.createdAt,
			lastSeenAt: expect.any(Number),
		});
		expect(JSON.stringify(listed)).not.toContain("tokenHash");
		expect(JSON.stringify(listed)).not.toContain(first.token);

		// Revoking the first device stops its token at once; the other device and the static token still work.
		const revoked = await fetch(`${ui.url}/api/devices/${first.device.id}`, {
			method: "DELETE",
			headers: bearer("s3cret"),
		});
		expect(revoked.status).toBe(200);
		expect(await revoked.json()).toEqual({ ok: true });
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer(first.token) })).status).toBe(401);
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer(second.token) })).status).toBe(200);
		expect((await fetch(`${ui.url}/api/state`, { headers: bearer("s3cret") })).status).toBe(200);

		const after = (await (await fetch(`${ui.url}/api/devices`, { headers: bearer("s3cret") })).json()) as {
			devices: { id: string }[];
		};
		expect(after.devices.map((device) => device.id)).toEqual([second.device.id]);
		expect(
			(await fetch(`${ui.url}/api/devices/${first.device.id}`, { method: "DELETE", headers: bearer("s3cret") })).status,
		).toBe(404);
		expect((await fetch(`${ui.url}/api/devices/${first.device.id}`, { method: "DELETE" })).status).toBe(401);
	});

	it("locks out claims after ten wrong codes in a minute", async () => {
		let clock = 5_000_000;
		const { ui } = await startTestUi({ pair: { now: () => clock } });
		const code = ui.pair?.code ?? "";
		for (let attempt = 0; attempt < 10; attempt += 1) {
			expect((await post(`${ui.url}/api/pair/claim`, { code: "AAAA-AAAA" })).status).toBe(401);
		}
		const locked = await post(`${ui.url}/api/pair/claim`, { code });
		expect(locked.status).toBe(429);
		expect(((await locked.json()) as { error: string }).error).toMatch(/too many wrong pairing codes/);

		// A minute after the first wrong attempt the window has passed and the code still works.
		clock += 60_000;
		expect((await post(`${ui.url}/api/pair/claim`, { code })).status).toBe(201);
	});

	it("refuses a claim without a code or with a name that is not text", async () => {
		const { ui } = await startTestUi({ pair: true });
		expect((await post(`${ui.url}/api/pair/claim`, {})).status).toBe(400);
		expect((await post(`${ui.url}/api/pair/claim`, { code: "  " })).status).toBe(400);
		expect((await post(`${ui.url}/api/pair/claim`, { code: ui.pair?.code ?? "", name: 7 })).status).toBe(400);
		// None of those spent the code.
		expect((await post(`${ui.url}/api/pair/claim`, { code: ui.pair?.code ?? "" })).status).toBe(201);
	});

	it("accepts a non-loopback host with pairing and no static token", async () => {
		await expect(startTestUi({ host: "0.0.0.0" })).rejects.toThrow(/a token is required/);
		const { ui } = await startTestUi({ host: "0.0.0.0", pair: true });
		expect(ui.url).toContain("0.0.0.0");
		const base = `http://127.0.0.1:${ui.port}`;
		expect((await fetch(`${base}/api/state`)).status).toBe(401);
		const claimed = await post(`${base}/api/pair/claim`, { code: ui.pair?.code ?? "" });
		expect(claimed.status).toBe(201);
		const { token } = (await claimed.json()) as Claim;
		expect((await fetch(`${base}/api/state`, { headers: bearer(token) })).status).toBe(200);
	});

	it("remembers paired devices across restarts and forgets revoked ones", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-pair-"));
		const devicesFile = join(cwd, "devices.json");
		const first = await startUi({ port: 0, pair: true, devicesFile, run: testRun(cwd) });
		uis.push(first);
		const claimed = (await (
			await post(`${first.url}/api/pair/claim`, { code: first.pair?.code ?? "", name: "Phone" })
		).json()) as Claim;
		await first.close();
		uis.pop();

		const second = await startUi({ port: 0, pair: true, devicesFile, run: testRun(cwd) });
		uis.push(second);
		expect((await fetch(`${second.url}/api/state`, { headers: bearer(claimed.token) })).status).toBe(200);
		const listed = (await (await fetch(`${second.url}/api/devices`, { headers: bearer(claimed.token) })).json()) as {
			devices: { id: string; name: string }[];
		};
		expect(listed.devices).toEqual([expect.objectContaining({ id: claimed.device.id, name: "Phone" })]);

		// Revoking is written at once: a third start does not bring the device back.
		expect(
			(
				await fetch(`${second.url}/api/devices/${claimed.device.id}`, {
					method: "DELETE",
					headers: bearer(claimed.token),
				})
			).status,
		).toBe(200);
		await second.close();
		uis.pop();
		const third = await startUi({ port: 0, pair: true, devicesFile, run: testRun(cwd) });
		uis.push(third);
		expect((await fetch(`${third.url}/api/state`, { headers: bearer(claimed.token) })).status).toBe(401);
	});

	it("leaves the server as it was when pairing is off", async () => {
		const { ui } = await startTestUi();
		expect(ui.pair).toBeUndefined();
		expect(await (await fetch(`${ui.url}/api/pair/status`)).json()).toEqual({ pairing: false });
		expect((await fetch(`${ui.url}/api/state`)).status).toBe(200);
		const claim = await post(`${ui.url}/api/pair/claim`, { code: "ABCD-EFGH" });
		expect(claim.status).toBe(404);
		expect(((await claim.json()) as { error: string }).error).toMatch(/pairing is not enabled/);
		expect((await fetch(`${ui.url}/api/devices`)).status).toBe(404);
		expect((await post(`${ui.url}/api/pair/code`, {})).status).toBe(404);
	});
});
