import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { Session } from "@anvil-agent/session";
import { startUi, type UiOptions, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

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

/** A port nothing listens on yet. */
async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

async function project(name: string, options: { session?: string; file?: [string, string]; gateway?: unknown } = {}): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), `anvil-proj-${name}-`));
	if (options.session !== undefined) {
		await Session.create({
			dir: join(dir, ".anvil", "sessions"),
			cwd: dir,
			model: { provider: "mock-anthropic", model: "mock-model" },
			title: options.session,
		});
	}
	if (options.file !== undefined) {
		await writeFile(join(dir, options.file[0]), options.file[1], "utf8");
	}
	if (options.gateway !== undefined) {
		await mkdir(join(dir, ".anvil"), { recursive: true });
		await writeFile(join(dir, ".anvil", "gateway.json"), `${JSON.stringify(options.gateway, null, 2)}\n`, "utf8");
	}
	return dir;
}

async function startUiAt(
	cwd: string,
	home: string | undefined,
	run: Partial<UiRunOptions> = {},
	options: Partial<UiOptions> = {},
): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		...(home === undefined ? {} : { home }),
		...options,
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

function gatewayAccount(id: string, model: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: `sk-${id}`,
		models: [model],
		...extra,
	};
}

describe("GET /api/projects", () => {
	it("registers the directory the server started in as the current project and remembers it under home", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const ui = await startUiAt(alpha, home);

		const { status, body } = await getJson(`${ui.url}/api/projects`);

		expect(status).toBe(200);
		expect(body.current).toMatchObject({ name: basename(alpha), path: alpha, isCurrent: true });
		expect(body.current.id).toMatch(/^[a-f0-9]{12}$/);
		expect(typeof body.current.lastOpenedAt).toBe("number");
		expect(body.projects).toEqual([body.current]);

		const state = await getJson(`${ui.url}/api/state`);
		expect(state.body.project).toEqual({ id: body.current.id, name: basename(alpha), path: alpha });
		expect(state.body.cwd).toBe(alpha);
		expect(state.body.demo).toBeUndefined();

		const registry = JSON.parse(await readFile(join(home, ".anvil", "projects.json"), "utf8")) as {
			projects: { id: string; name: string; path: string; lastOpenedAt: number }[];
			current?: string;
		};
		expect(registry.current).toBe(body.current.id);
		expect(registry.projects).toEqual([
			{ id: body.current.id, name: basename(alpha), path: alpha, lastOpenedAt: body.current.lastOpenedAt },
		]);
	});

	it("keeps the id of a project stable across restarts and marks the directory it started in as current", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const beta = await project("beta");
		const first = await startUiAt(alpha, home);
		const firstView = await getJson(`${first.url}/api/projects`);
		await send("POST", `${first.url}/api/projects`, { path: beta });
		await first.close();
		uis.pop();

		const second = await startUiAt(alpha, home);
		const listed = await getJson(`${second.url}/api/projects`);
		expect(listed.body.current).toMatchObject({ id: firstView.body.current.id, path: alpha, isCurrent: true });
		expect(listed.body.projects).toHaveLength(2);
		expect(listed.body.projects.find((entry: { path: string }) => entry.path === beta)).toMatchObject({
			name: basename(beta),
			isCurrent: false,
		});
	});

	it("reports demo mode on /api/state when the server was started with demo", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const ui = await startUiAt(alpha, home, {}, { demo: true });
		expect((await getJson(`${ui.url}/api/state`)).body.demo).toBe(true);
	});

	it("keeps the registry in memory when no home was named under a test runner", async () => {
		const alpha = await project("alpha");
		const ui = await startUiAt(alpha, undefined);
		const listed = await getJson(`${ui.url}/api/projects`);
		expect(listed.body.current.path).toBe(alpha);
		expect(listed.body.projects).toHaveLength(1);
	});
});

describe("POST /api/projects", () => {
	it("switches the whole server to the new project: state, sessions and files follow", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha", { session: "Alpha session", file: ["alpha.txt", "alpha body"] });
		const beta = await project("beta", { session: "Beta session", file: ["beta.txt", "beta body"] });
		const ui = await startUiAt(alpha, home);

		const before = await getJson(`${ui.url}/api/state`);
		expect(before.body.sessions.map((session: { title: string }) => session.title)).toEqual(["Alpha session"]);
		expect((await getJson(`${ui.url}/api/files?path=.`)).body.entries.map((entry: { name: string }) => entry.name)).toContain(
			"alpha.txt",
		);
		expect((await getJson(`${ui.url}/api/file?path=alpha.txt`)).body.text).toBe("alpha body");

		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });

		expect(opened.status).toBe(200);
		expect(opened.body.project).toMatchObject({ name: basename(beta), path: beta, isCurrent: true });
		expect(opened.body.projects).toHaveLength(2);
		expect(opened.body.projects.find((entry: { path: string }) => entry.path === beta).isCurrent).toBe(true);
		expect(opened.body.projects.find((entry: { path: string }) => entry.path === alpha).isCurrent).toBe(false);

		const after = await getJson(`${ui.url}/api/state`);
		expect(after.body.cwd).toBe(beta);
		expect(after.body.project).toMatchObject({ name: basename(beta), path: beta });
		expect(after.body.sessions.map((session: { title: string }) => session.title)).toEqual(["Beta session"]);
		expect((await getJson(`${ui.url}/api/sessions`)).body.map((session: { title: string }) => session.title)).toEqual([
			"Beta session",
		]);
		expect((await getJson(`${ui.url}/api/files?path=.`)).body.entries.map((entry: { name: string }) => entry.name)).toContain(
			"beta.txt",
		);
		expect((await getJson(`${ui.url}/api/files?path=.`)).body.entries.map((entry: { name: string }) => entry.name)).not.toContain(
			"alpha.txt",
		);
		expect((await getJson(`${ui.url}/api/file?path=beta.txt`)).body.text).toBe("beta body");
		// The old project's file is outside the new workspace now.
		expect((await getJson(`${ui.url}/api/file?path=alpha.txt`)).status).toBe(404);
	});

	it("resolves a relative path against the current project", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const nested = join(alpha, "packages", "web");
		await mkdir(nested, { recursive: true });
		const ui = await startUiAt(alpha, home);

		const opened = await send("POST", `${ui.url}/api/projects`, { path: join("packages", "web") });

		expect(opened.status).toBe(200);
		expect(opened.body.project.path).toBe(nested);
		expect((await getJson(`${ui.url}/api/state`)).body.cwd).toBe(nested);
	});

	it("answers 400 for a missing path, a file, or no path at all", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha", { file: ["note.txt", "hi"] });
		const ui = await startUiAt(alpha, home);

		expect((await send("POST", `${ui.url}/api/projects`, {})).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects`, { path: "" })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects`, { path: join(alpha, "missing") })).status).toBe(400);
		const file = await send("POST", `${ui.url}/api/projects`, { path: join(alpha, "note.txt") });
		expect(file.status).toBe(400);
		expect(file.body.error).toContain("not a directory");

		// Nothing was registered or switched by the refused calls.
		const listed = await getJson(`${ui.url}/api/projects`);
		expect(listed.body.projects).toHaveLength(1);
		expect(listed.body.current.path).toBe(alpha);
	});
});

describe("POST /api/projects/select and DELETE /api/projects/:id", () => {
	it("selects a registered project, refuses unknown ids, and removes only non-current projects", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const beta = await project("beta");
		const gamma = await project("gamma");
		const ui = await startUiAt(alpha, home);
		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });
		const alphaId = opened.body.projects.find((entry: { path: string }) => entry.path === alpha).id as string;
		const betaId = opened.body.project.id as string;
		await send("POST", `${ui.url}/api/projects`, { path: gamma });
		const gammaId = (await getJson(`${ui.url}/api/projects`)).body.current.id as string;

		const selected = await send("POST", `${ui.url}/api/projects/select`, { id: alphaId });
		expect(selected.status).toBe(200);
		expect(selected.body.project).toMatchObject({ id: alphaId, path: alpha, isCurrent: true });
		expect((await getJson(`${ui.url}/api/state`)).body.cwd).toBe(alpha);

		const unknown = await send("POST", `${ui.url}/api/projects/select`, { id: "deadbeef0000" });
		expect(unknown.status).toBe(404);
		expect((await send("POST", `${ui.url}/api/projects/select`, {})).status).toBe(400);

		// The current project cannot be removed.
		const current = await send("DELETE", `${ui.url}/api/projects/${alphaId}`);
		expect(current.status).toBe(400);
		expect(current.body.error).toContain("current project");

		const removed = await send("DELETE", `${ui.url}/api/projects/${betaId}`);
		expect(removed.status).toBe(200);
		expect(removed.body.ok).toBe(true);
		expect(removed.body.projects.map((entry: { id: string }) => entry.id).sort()).toEqual([alphaId, gammaId].sort());
		expect((await getJson(`${ui.url}/api/projects`)).body.projects).toHaveLength(2);

		const missing = await send("DELETE", `${ui.url}/api/projects/${betaId}`);
		expect(missing.status).toBe(404);
	});

	it("keeps an explicit session directory fixed when the project changes", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const beta = await project("beta", { session: "Beta session" });
		const fixed = await mkdtemp(join(tmpdir(), "anvil-proj-sessions-"));
		await Session.create({ dir: fixed, cwd: alpha, model: { provider: "mock-anthropic", model: "mock-model" }, title: "Fixed session" });
		const ui = await startUiAt(alpha, home, { sessionDir: fixed });

		expect((await getJson(`${ui.url}/api/state`)).body.sessions.map((s: { title: string }) => s.title)).toEqual(["Fixed session"]);
		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });
		expect(opened.status).toBe(200);
		const state = await getJson(`${ui.url}/api/state`);
		expect(state.body.cwd).toBe(beta);
		expect(state.body.sessions.map((s: { title: string }) => s.title)).toEqual(["Fixed session"]);
	});
});

describe("switching while a run is active", () => {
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

	it("refuses a switch with 409 until the run stops, then switches and forgets the old runs", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const beta = await project("beta");
		const gatewayUrl = await startHangingGateway();
		const ui = await startUiAt(alpha, home, { gatewayUrl });

		const started = await send("POST", `${ui.url}/api/runs`, { prompt: "hold on" });
		expect(started.status).toBe(201);
		const runId = started.body.runId as string;

		const openRefused = await send("POST", `${ui.url}/api/projects`, { path: beta });
		expect(openRefused.status).toBe(409);
		expect(openRefused.body.error).toBe("a run is still active; stop it before switching projects");
		const alphaId = (await getJson(`${ui.url}/api/projects`)).body.current.id as string;
		const selectRefused = await send("POST", `${ui.url}/api/projects/select`, { id: alphaId });
		expect(selectRefused.status).toBe(409);
		expect((await getJson(`${ui.url}/api/state`)).body.cwd).toBe(alpha);
		expect((await getJson(`${ui.url}/api/projects`)).body.projects).toHaveLength(1);

		expect((await send("POST", `${ui.url}/api/runs/${runId}/cancel`)).status).toBe(200);
		// A run cancelled while its upstream hangs may settle as done or cancelled; either way it is over.
		expect(["done", "cancelled"]).toContain(await waitForRunEnd(ui, runId));

		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });
		expect(opened.status).toBe(200);
		expect((await getJson(`${ui.url}/api/state`)).body.cwd).toBe(beta);
		// The old project's run is no longer listed under the new project.
		expect((await getJson(`${ui.url}/api/runs`)).body).toEqual([]);
	});
});

describe("auto gateway", () => {
	it("starts a gateway from the project's gateway.json when nothing answers, and close() stops it", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const port = await freePort();
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const alpha = await project("alpha", {
			gateway: { route: "order", cooldownSeconds: 5, accounts: [gatewayAccount("pool-a", "pooled-model")] },
		});
		const logs: string[] = [];
		const ui = await startUiAt(alpha, home, { gatewayUrl, model: "pooled-model" }, { logger: (message) => logs.push(message) });

		expect(logs).toContain(`started a gateway from .anvil/gateway.json at ${gatewayUrl}`);
		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });
		const models = await getJson(`${ui.url}/api/models`);
		expect(models.body).toMatchObject({ default: "pooled-model", source: "gateway" });
		expect(models.body.models.map((entry: { id: string }) => entry.id)).toEqual(["pooled-model"]);
		const onboarding = await getJson(`${ui.url}/api/onboarding`);
		expect(onboarding.body.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });
		expect(onboarding.body.needsSetup).toBe(false);

		await ui.close();
		uis.pop();
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
	});

	it("follows the project across switches: stops for a project without gateway.json and starts for one with it", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const port = await freePort();
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const alpha = await project("alpha");
		const beta = await project("beta", {
			gateway: { accounts: [gatewayAccount("pool-b", "model-b")] },
		});
		const ui = await startUiAt(alpha, home, { gatewayUrl, model: "model-b" });

		// Nothing to start in alpha: no gateway.json.
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
		expect((await getJson(`${ui.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });

		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });
		expect(opened.status).toBe(200);
		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });
		expect((await getJson(`${ui.url}/api/models`)).body.models.map((entry: { id: string }) => entry.id)).toEqual(["model-b"]);
		expect((await getJson(`${ui.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: true, auto: true });

		// Back to alpha: the auto gateway stops with the project.
		const back = await send("POST", `${ui.url}/api/projects`, { path: alpha });
		expect(back.status).toBe(200);
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
		expect((await getJson(`${ui.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });

		// Selecting beta by id starts it again.
		const betaId = back.body.projects.find((entry: { path: string }) => entry.path === beta).id as string;
		expect((await send("POST", `${ui.url}/api/projects/select`, { id: betaId })).status).toBe(200);
		expect((await getJson(`${ui.url}/api/gateway/health`)).body).toEqual({ ok: true });
	});

	it("leaves an external gateway alone, even when the new project has a gateway.json", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const handler = createGatewayHandler({
			accounts: defaultAccounts("http://upstream.test"),
			fetch: (async () => {
				throw new Error("no upstream in this test");
			}) as typeof globalThis.fetch,
			state: new GatewayState(),
		});
		const server = createServer((req, res) => void handler(req, res));
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
		const { port } = server.address() as AddressInfo;
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const alpha = await project("alpha");
		const beta = await project("beta", { gateway: { accounts: [gatewayAccount("pool-b", "model-b")] } });
		const ui = await startUiAt(alpha, home, { gatewayUrl, model: "mock-anthropic" });

		const opened = await send("POST", `${ui.url}/api/projects`, { path: beta });
		expect(opened.status).toBe(200);
		// Still the external gateway's pool, not beta's gateway.json.
		expect((await getJson(`${ui.url}/api/models`)).body.models.map((entry: { id: string }) => entry.id)).toContain("mock-anthropic");
		expect((await getJson(`${ui.url}/api/models`)).body.models.map((entry: { id: string }) => entry.id)).not.toContain("model-b");
		expect((await getJson(`${ui.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: true, auto: false });
	});

	it("keeps working without a gateway when gateway.json is invalid or the port is taken", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const port = await freePort();
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const broken = await project("broken", { gateway: { accounts: [] } });
		const logs: string[] = [];
		const ui = await startUiAt(broken, home, { gatewayUrl }, { logger: (message) => logs.push(message) });

		expect(logs.some((line) => line.startsWith("could not start a gateway from .anvil/gateway.json:"))).toBe(true);
		expect((await getJson(`${ui.url}/api/state`)).status).toBe(200);
		expect((await getJson(`${ui.url}/api/gateway/health`)).status).toBe(502);
		expect((await getJson(`${ui.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });

		// A port held by a server that is not a gateway is a warning too.
		const occupied = createServer((_req, res) => {
			res.writeHead(404);
			res.end("not a gateway");
		});
		servers.push(occupied);
		await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", () => resolve()));
		const { port: takenPort } = occupied.address() as AddressInfo;
		const gamma = await project("gamma", { gateway: { accounts: [gatewayAccount("pool-g", "model-g")] } });
		const secondLogs: string[] = [];
		const second = await startUiAt(gamma, home, { gatewayUrl: `http://127.0.0.1:${takenPort}` }, { logger: (m) => secondLogs.push(m) });
		expect(secondLogs.some((line) => line.startsWith("could not start a gateway from .anvil/gateway.json:"))).toBe(true);
		expect((await getJson(`${second.url}/api/state`)).status).toBe(200);
	});

	it("does not start an in-process gateway when autoGateway is off or a provider is configured", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const port = await freePort();
		const gatewayUrl = `http://127.0.0.1:${port}`;
		const alpha = await project("alpha", { gateway: { accounts: [gatewayAccount("pool-a", "model-a")] } });

		const off = await startUiAt(alpha, home, { gatewayUrl }, { autoGateway: false });
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
		expect((await getJson(`${off.url}/api/onboarding`)).body.gateway).toEqual({ url: gatewayUrl, running: false, auto: false });

		const direct = await startUiAt(alpha, home, { gatewayUrl, provider: "anthropic" });
		await expect(fetch(`${gatewayUrl}/health`)).rejects.toThrow();
		expect((await getJson(`${direct.url}/api/onboarding`)).body.gateway.auto).toBe(false);
	});
});

describe("POST /api/projects/create", () => {
	it("creates a new folder under the parent, initializes git, and makes it the active project", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const ui = await startUiAt(alpha, home);

		const created = await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "fresh-app" });
		const target = join(alpha, "fresh-app");

		expect(created.status).toBe(200);
		expect(created.body.project).toMatchObject({ name: "fresh-app", path: target, isCurrent: true });
		expect(created.body.gitInitialized).toBe(true);
		expect(created.body.projects.find((entry: { path: string }) => entry.path === target)).toMatchObject({ isCurrent: true });
		expect((await stat(target)).isDirectory()).toBe(true);
		expect((await stat(join(target, ".git"))).isDirectory()).toBe(true);
		expect((await getJson(`${ui.url}/api/state`)).body.cwd).toBe(target);
	});

	it("skips git when git is false", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		const ui = await startUiAt(alpha, home);

		const created = await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "plain", git: false });
		const target = join(alpha, "plain");

		expect(created.status).toBe(200);
		expect(created.body.gitInitialized).toBe(false);
		expect((await stat(target)).isDirectory()).toBe(true);
		await expect(stat(join(target, ".git"))).rejects.toThrow();
	});

	it("refuses an empty or path-like name, a missing parent, and a target that already exists", async () => {
		const home = await mkdtemp(join(tmpdir(), "anvil-proj-home-"));
		const alpha = await project("alpha");
		await mkdir(join(alpha, "taken"));
		const ui = await startUiAt(alpha, home);

		expect((await send("POST", `${ui.url}/api/projects/create`, { parent: alpha })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "   " })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "../escape" })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "a/b" })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects/create`, { name: "orphan" })).status).toBe(400);
		expect((await send("POST", `${ui.url}/api/projects/create`, { parent: join(alpha, "missing"), name: "child" })).status).toBe(400);

		const taken = await send("POST", `${ui.url}/api/projects/create`, { parent: alpha, name: "taken" });
		expect(taken.status).toBe(409);
		expect(taken.body.error).toContain("already exists");

		// Nothing was registered or switched by the refused calls.
		const listed = await getJson(`${ui.url}/api/projects`);
		expect(listed.body.projects).toHaveLength(1);
		expect(listed.body.current.path).toBe(alpha);
	});
});
