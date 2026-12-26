import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { Session } from "@anvil-agent/session";
import { startUi, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const uis: UiServer[] = [];
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(
		servers.splice(0).map(
			(server) =>
				new Promise<void>((closed) => {
					server.closeAllConnections();
					server.close(() => closed());
				}),
		),
	);
});

interface Reply {
	status: number;
	body: any;
}

async function getJson(url: string): Promise<Reply> {
	const response = await fetch(url);
	return { status: response.status, body: await response.json() };
}

async function send(method: string, url: string, body?: unknown): Promise<Reply> {
	const response = await fetch(url, {
		method,
		headers: { "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	return { status: response.status, body: await response.json() };
}

/** A throwaway workspace with one session on disk, and its own home so a developer's registry never leaks in. */
async function workspace(title = "Original title"): Promise<{ cwd: string; home: string; session: Session }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-rename-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-rename-home-"));
	const session = await Session.create({
		dir: join(cwd, ".anvil", "sessions"),
		cwd,
		model: { provider: "mock-anthropic", model: "mock-model" },
		title,
	});
	return { cwd, home, session };
}

async function startUiAt(cwd: string, home: string, run: Partial<UiRunOptions> = {}): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
		run: {
			cwd,
			model: "mock-model",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			...run,
		},
	});
	uis.push(ui);
	return ui;
}

async function startHangingGateway(): Promise<string> {
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: () => new Promise<Response>(() => {}),
		state: new GatewayState(),
	});
	const server = createServer((req, res) => void handler(req, res));
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function waitForRunEnd(ui: UiServer, id: string): Promise<string> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		const { body } = await getJson(`${ui.url}/api/runs/${id}`);
		if (body.status !== "running") return body.status as string;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`run ${id} did not end`);
}

describe("PATCH /api/sessions/:id", () => {
	it("renames a session, persists the title to its file, and answers with the listed session", async () => {
		const { cwd, home, session } = await workspace();
		const ui = await startUiAt(cwd, home);

		const renamed = await send("PATCH", `${ui.url}/api/sessions/${session.id}`, { title: "  Renamed thread  " });

		expect(renamed.status).toBe(200);
		expect(renamed.body.session).toMatchObject({ id: session.id, title: "Renamed thread", cwd, messages: 0 });
		expect(renamed.body.session.entries).toBe(session.entries.length + 1);

		const listed = await getJson(`${ui.url}/api/sessions`);
		expect(listed.status).toBe(200);
		expect(listed.body).toHaveLength(1);
		expect(listed.body[0]).toEqual(renamed.body.session);

		// The title lives in the session file, not just in the answer.
		const reopened = await Session.open(session.file);
		expect(reopened.meta().title).toBe("Renamed thread");
		expect(reopened.meta().cwd).toBe(cwd);
		expect(reopened.messages()).toEqual([]);

		// The transcript route reads the same meta.
		const transcript = await getJson(`${ui.url}/api/sessions/${session.id}/transcript`);
		expect(transcript.body.title).toBe("Renamed thread");
	});

	it("keeps the new title across a server restart", async () => {
		const { cwd, home, session } = await workspace();
		const first = await startUiAt(cwd, home);
		expect((await send("PATCH", `${first.url}/api/sessions/${session.id}`, { title: "Kept" })).status).toBe(200);
		await first.close();
		uis.pop();

		const second = await startUiAt(cwd, home);
		expect((await getJson(`${second.url}/api/sessions`)).body.map((item: { title: string }) => item.title)).toEqual(["Kept"]);
	});

	it("accepts the POST /rename alias", async () => {
		const { cwd, home, session } = await workspace();
		const ui = await startUiAt(cwd, home);

		const renamed = await send("POST", `${ui.url}/api/sessions/${session.id}/rename`, { title: "Alias title" });

		expect(renamed.status).toBe(200);
		expect(renamed.body.session.title).toBe("Alias title");
		expect((await getJson(`${ui.url}/api/sessions`)).body[0].title).toBe("Alias title");
	});

	it("accepts a title of exactly 200 characters and refuses one longer", async () => {
		const { cwd, home, session } = await workspace();
		const ui = await startUiAt(cwd, home);

		const longest = "x".repeat(200);
		expect((await send("PATCH", `${ui.url}/api/sessions/${session.id}`, { title: longest })).status).toBe(200);
		const tooLong = await send("PATCH", `${ui.url}/api/sessions/${session.id}`, { title: "x".repeat(201) });
		expect(tooLong.status).toBe(400);
		expect(tooLong.body.error).toContain("200");
		expect((await getJson(`${ui.url}/api/sessions`)).body[0].title).toBe(longest);
	});

	it("answers 400 for a missing, empty, blank or non-string title and keeps the old one", async () => {
		const { cwd, home, session } = await workspace();
		const ui = await startUiAt(cwd, home);

		for (const body of [{}, { title: "" }, { title: "   " }, { title: 7 }, { title: ["a"] }]) {
			const refused = await send("PATCH", `${ui.url}/api/sessions/${session.id}`, body);
			expect(refused.status).toBe(400);
			expect(typeof refused.body.error).toBe("string");
		}
		expect((await getJson(`${ui.url}/api/sessions`)).body[0].title).toBe("Original title");
	});

	it("answers 404 for a session that does not exist", async () => {
		const { cwd, home } = await workspace();
		const ui = await startUiAt(cwd, home);

		const missing = await send("PATCH", `${ui.url}/api/sessions/deadbeef0000`, { title: "Nowhere" });
		expect(missing.status).toBe(404);
		expect((await send("POST", `${ui.url}/api/sessions/deadbeef0000/rename`, { title: "Nowhere" })).status).toBe(404);
	});

	it("refuses to rename a session a run is still working on, and accepts it once the run ends", async () => {
		const { cwd, home, session } = await workspace();
		const gatewayUrl = await startHangingGateway();
		const ui = await startUiAt(cwd, home, { gatewayUrl });

		const started = await send("POST", `${ui.url}/api/runs`, { prompt: "hold on", resume: session.id });
		expect(started.status).toBe(201);
		const runId = started.body.runId as string;

		const busy = await send("PATCH", `${ui.url}/api/sessions/${session.id}`, { title: "While working" });
		expect(busy.status).toBe(409);

		expect((await send("POST", `${ui.url}/api/runs/${runId}/cancel`)).status).toBe(200);
		expect(["done", "cancelled"]).toContain(await waitForRunEnd(ui, runId));

		const renamed = await send("PATCH", `${ui.url}/api/sessions/${session.id}`, { title: "After the run" });
		expect(renamed.status).toBe(200);
		expect(renamed.body.session.title).toBe("After the run");
	});
});
