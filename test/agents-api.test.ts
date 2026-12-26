import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OUTSIDE_AGENT_PRESETS, outsideAgentPreset } from "@anvil-agent/acp-client";
import { eventFileFor, listSessions, loadExport } from "@anvil-agent/session";
import { startUi, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

const uis: UiServer[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
});

/**
 * A temporary directory holding stand-in programs with the given names, the way the platform names
 * them (`name.cmd` on Windows, where npm installs shims, and an executable `name` elsewhere), put in
 * front of PATH so the PATH lookup finds them without touching the developer's machine.
 */
async function stubProgramsOnPath(...names: string[]): Promise<void> {
	const bin = await mkdtemp(join(tmpdir(), "anvil-agents-bin-"));
	for (const name of names) {
		const file = join(bin, process.platform === "win32" ? `${name}.cmd` : name);
		await writeFile(file, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
		if (process.platform !== "win32") await chmod(file, 0o755);
	}
	const current = process.env.PATH ?? process.env.Path ?? "";
	vi.stubEnv("PATH", `${bin}${delimiter}${current}`);
}

/** A stand-in outside agent, configured the way a project configures a real one. */
function fakeAgent(env: Record<string, string> = {}, description?: string): Record<string, unknown> {
	return {
		command: process.execPath,
		args: [AGENT],
		env,
		...(description === undefined ? {} : { description }),
	};
}

/** A throwaway workspace with its own home, so a developer's `~/.anvil/config.json` never leaks in. */
async function workspace(config?: unknown): Promise<{ cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-agents-api-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-agents-api-home-"));
	if (config !== undefined) {
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), JSON.stringify(config, null, "\t"), "utf8");
	}
	return { cwd, home };
}

async function startAgentsUi(cwd: string, home: string, run: Partial<UiRunOptions> = {}): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		home,
		run: {
			cwd,
			model: "mock-anthropic",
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

interface Frame {
	id: number;
	event: string;
	data: any;
}

/** The frames of a server-sent event stream, yielded as they arrive. */
async function* framesOf(response: Response): AsyncGenerator<Frame> {
	if (response.body === null) throw new Error("the response has no body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		buffer += decoder.decode(chunk.value, { stream: true });
		let index = buffer.indexOf("\n\n");
		while (index !== -1) {
			const raw = buffer.slice(0, index);
			buffer = buffer.slice(index + 2);
			const id = /^id: (.*)$/m.exec(raw)?.[1];
			const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "message";
			const data = /^data: (.*)$/m.exec(raw)?.[1] ?? "null";
			yield { id: id === undefined ? -1 : Number(id), event, data: JSON.parse(data) };
			index = buffer.indexOf("\n\n");
		}
	}
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** One outside agent as `GET /api/agents` lists it. */
interface AgentChoice {
	name: string;
	description?: string;
	title?: string;
	configured?: boolean;
	installed?: boolean;
	adapterInstalled?: boolean;
	cliInstalled?: boolean;
	install?: string;
	installCommand?: { command: string; args: string[] };
	signIn?: string;
	docs?: string;
}

async function startRun(ui: UiServer, body: Record<string, unknown>): Promise<string> {
	const created = await post(`${ui.url}/api/runs`, body);
	expect(created.status).toBe(201);
	return ((await created.json()) as { runId: string }).runId;
}

/** Every frame of a run, read to the frame that ends it. */
async function runFrames(ui: UiServer, runId: string): Promise<Frame[]> {
	const response = await fetch(`${ui.url}/api/runs/${runId}/stream`);
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	const frames: Frame[] = [];
	for await (const frame of framesOf(response)) frames.push(frame);
	return frames;
}

describe("outside agents over the control API", { timeout: 60_000 }, () => {
	it("lists every known agent with its state and refuses one that is not configured", async () => {
		const { cwd, home } = await workspace({
			agents: {
				fake: fakeAgent({}, "a stand-in agent"),
				plain: fakeAgent(),
			},
		});
		const ui = await startAgentsUi(cwd, home);

		const listed = (await (await fetch(`${ui.url}/api/agents`)).json()) as { agents: AgentChoice[] };
		const names = listed.agents.map((agent) => agent.name);
		// Hand-configured agents that are not presets come first, then every preset Anvil knows.
		expect(names.slice(0, 2)).toEqual(["fake", "plain"]);
		expect(listed.agents[0]).toMatchObject({ name: "fake", description: "a stand-in agent", configured: true });
		expect(listed.agents[1]).toMatchObject({ name: "plain", configured: true });
		expect(names.slice(2)).toEqual(expect.arrayContaining(OUTSIDE_AGENT_PRESETS.map((preset) => preset.name)));
		expect(names).toHaveLength(2 + OUTSIDE_AGENT_PRESETS.length);
		// A hand-configured agent has no preset docs and reports its ACP command state as adapterInstalled too.
		expect(listed.agents[0]?.adapterInstalled).toBe(listed.agents[0]?.installed);
		expect(listed.agents[0]?.docs).toBeUndefined();

		// Every preset carries what the picker shows: title, description, hints, docs and where it stands here.
		for (const preset of OUTSIDE_AGENT_PRESETS) {
			const entry = listed.agents.find((agent) => agent.name === preset.name);
			expect(entry, preset.name).toMatchObject({
				name: preset.name,
				title: preset.title,
				description: preset.agent.description,
				configured: false,
				install: preset.install,
				signIn: preset.signIn,
				docs: preset.docs,
			});
			expect(typeof entry?.installed).toBe("boolean");
			expect(entry?.adapterInstalled).toBe(entry?.installed);
			expect(typeof entry?.cliInstalled).toBe("boolean");
			if (preset.installCommand === undefined) expect(entry?.installCommand).toBeUndefined();
			else expect(entry?.installCommand).toEqual(preset.installCommand);
		}

		const unknown = await post(`${ui.url}/api/runs`, { prompt: "hi", agent: "nope" });
		expect(unknown.status).toBe(400);
		const body = (await unknown.json()) as { error: string };
		expect(body.error).toContain("nope");
		expect(body.error).toContain("fake");
		expect(body.error).toContain("plain");
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", agent: 7 })).status).toBe(400);
		expect((await post(`${ui.url}/api/runs`, { prompt: "hi", agent: "" })).status).toBe(400);

		// A workspace that configures no outside agent still lists every preset, none of them configured,
		// and refuses every name when a run asks for one.
		const bare = await workspace();
		const empty = await startAgentsUi(bare.cwd, bare.home);
		const all = (await (await fetch(`${empty.url}/api/agents`)).json()) as { agents: AgentChoice[] };
		expect(all.agents.map((agent) => agent.name)).toEqual(
			expect.arrayContaining(OUTSIDE_AGENT_PRESETS.map((preset) => preset.name)),
		);
		expect(all.agents).toHaveLength(OUTSIDE_AGENT_PRESETS.length);
		expect(all.agents.every((agent) => agent.configured === false)).toBe(true);
		// Configured first, then installed, then the rest.
		const ranks = all.agents.map((agent) => (agent.configured === true ? 0 : agent.installed === true ? 1 : 2));
		expect(ranks).toEqual([...ranks].sort((left, right) => left - right));
		const refused = await post(`${empty.url}/api/runs`, { prompt: "hi", agent: "fake" });
		expect(refused.status).toBe(400);
		expect(((await refused.json()) as { error: string }).error).toContain("no outside agents are configured");
	});

	it("adds a preset to the project's configuration and lists it as configured first", async () => {
		const { cwd, home } = await workspace();
		const ui = await startAgentsUi(cwd, home);
		// The ACP commands the presets start have to be on PATH before they can be added.
		await stubProgramsOnPath("codex-acp", "kimi");

		const added = await post(`${ui.url}/api/agents/add`, { name: "codex" });
		expect(added.status).toBe(200);
		const body = (await added.json()) as { ok: true; agents: AgentChoice[] };
		expect(body.ok).toBe(true);
		expect(body.agents[0]).toMatchObject({
			name: "codex",
			title: "Codex CLI",
			configured: true,
			installed: true,
			adapterInstalled: true,
			docs: outsideAgentPreset("codex")?.docs,
		});
		expect(body.agents.filter((agent) => agent.configured === true).map((agent) => agent.name)).toEqual(["codex"]);

		// The preset's own command, arguments and description are what lands in `.anvil/config.json`.
		const config = JSON.parse(await readFile(join(cwd, ".anvil", "config.json"), "utf8")) as {
			agents: Record<string, unknown>;
		};
		expect(config.agents).toEqual({ codex: outsideAgentPreset("codex")?.agent });

		// The list read back agrees.
		const listed = (await (await fetch(`${ui.url}/api/agents`)).json()) as { agents: AgentChoice[] };
		expect(listed.agents.filter((agent) => agent.configured === true).map((agent) => agent.name)).toEqual(["codex"]);
		expect(listed.agents[0]).toMatchObject({ name: "codex", configured: true });

		// Adding another preset keeps both, and adding the first again replaces it in place.
		await post(`${ui.url}/api/agents/add`, { name: "kimi" });
		const again = await post(`${ui.url}/api/agents/add`, { name: "codex" });
		expect(again.status).toBe(200);
		const both = (await again.json()) as { agents: AgentChoice[] };
		expect(both.agents.slice(0, 2).map((agent) => agent.name)).toEqual(["codex", "kimi"]);
		const merged = JSON.parse(await readFile(join(cwd, ".anvil", "config.json"), "utf8")) as {
			agents: Record<string, unknown>;
		};
		expect(Object.keys(merged.agents)).toEqual(["codex", "kimi"]);
		expect(merged.agents.kimi).toEqual(outsideAgentPreset("kimi")?.agent);
	});

	it("refuses to add a preset whose ACP command is not on PATH, naming the install command", async () => {
		const { cwd, home } = await workspace();
		const ui = await startAgentsUi(cwd, home);
		// Nothing is on PATH, so no preset's ACP command can be found.
		vi.stubEnv("PATH", await mkdtemp(join(tmpdir(), "anvil-agents-empty-")));

		for (const name of ["dsh", "devin"]) {
			const preset = outsideAgentPreset(name);
			const response = await post(`${ui.url}/api/agents/add`, { name });
			expect(response.status, name).toBe(409);
			const body = (await response.json()) as { error: string };
			expect(body.error).toBe(`${preset?.agent.command} is not installed; install it first: ${preset?.install}`);
		}
		// Nothing was written for a refused add.
		await expect(readFile(join(cwd, ".anvil", "config.json"), "utf8")).rejects.toThrow();
		// An unknown name is still a 400 that names the presets, before the PATH check.
		const unknown = await post(`${ui.url}/api/agents/add`, { name: "nope" });
		expect(unknown.status).toBe(400);
		expect(((await unknown.json()) as { error: string }).error).toContain("presets:");
	});

	it("refuses to add an agent that is not a preset, naming the presets there are", async () => {
		const { cwd, home } = await workspace();
		const ui = await startAgentsUi(cwd, home);

		for (const name of ["nope", "Codex", "", 7, undefined]) {
			const response = await post(`${ui.url}/api/agents/add`, name === undefined ? {} : { name });
			expect(response.status, JSON.stringify(name)).toBe(400);
			const body = (await response.json()) as { error: string };
			if (typeof name === "string" && name !== "" && name !== "Codex") {
				expect(body.error).toContain(`"${name}"`);
				expect(body.error).toContain("presets:");
				expect(body.error).toContain("claude");
				expect(body.error).toContain("qwen");
			}
		}
		// Nothing was written for a refused add.
		await expect(readFile(join(cwd, ".anvil", "config.json"), "utf8")).rejects.toThrow();
	});

	it("refuses to install a preset that has no single install command, with its install hint", async () => {
		const { cwd, home } = await workspace();
		const ui = await startAgentsUi(cwd, home);

		// Goose is installed by hand — its preset has no installCommand — so nothing is run.
		const goose = outsideAgentPreset("goose");
		expect(goose?.installCommand).toBeUndefined();
		const response = await post(`${ui.url}/api/agents/install`, { name: "goose" });
		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string };
		expect(body.error).toContain("Goose");
		expect(body.error).toContain("does not install with a single command");
		expect(body.error).toContain(goose?.install ?? "");

		// A preset whose install is a shell pipeline has no installCommand either.
		const qwen = outsideAgentPreset("qwen");
		expect(qwen?.installCommand).toBeUndefined();
		const pipeline = await post(`${ui.url}/api/agents/install`, { name: "qwen" });
		expect(pipeline.status).toBe(400);
		expect(((await pipeline.json()) as { error: string }).error).toContain(qwen?.install ?? "");

		// An unknown name names the presets; a missing or non-string name is refused the same way.
		const unknown = await post(`${ui.url}/api/agents/install`, { name: "nope" });
		expect(unknown.status).toBe(400);
		const unknownBody = (await unknown.json()) as { error: string };
		expect(unknownBody.error).toContain('"nope"');
		expect(unknownBody.error).toContain("claude");
		expect((await post(`${ui.url}/api/agents/install`, {})).status).toBe(400);
		expect((await post(`${ui.url}/api/agents/install`, { name: 7 })).status).toBe(400);

		// A refused install neither configured the agent nor wrote a session.
		expect(await listSessions(join(cwd, ".anvil", "sessions"))).toEqual([]);
		await expect(readFile(join(cwd, ".anvil", "config.json"), "utf8")).rejects.toThrow();
	});

	it("runs a configured outside agent, answers its approvals and records the session", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent({}, "a stand-in agent") } });
		const ui = await startAgentsUi(cwd, home);

		const runId = await startRun(ui, {
			prompt: "edit outside.txt",
			agent: "fake",
			permissionMode: "approval-required",
		});

		const frames: Frame[] = [];
		const asked: string[] = [];
		for await (const frame of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(frame);
			if (frame.event !== "approval") continue;
			expect(frame.data.effect).toBe("write");
			expect(frame.data.mode).toBe("approval-required");
			asked.push(frame.data.tool);
			const answer = await post(`${ui.url}/api/runs/${runId}/approvals/${frame.data.id}`, { decision: "allow" });
			expect(answer.status).toBe(200);
		}

		// The agent asked to edit, and the write it made through the client asked again.
		expect(asked).toEqual(["edit", "write"]);
		expect(frames.filter((frame) => frame.event === "approval-resolved").map((frame) => frame.data)).toEqual([
			{ id: expect.any(String), decision: "allow", scope: "once" },
			{ id: expect.any(String), decision: "allow", scope: "once" },
		]);
		expect(frames.filter((frame) => frame.event === "text").map((frame) => frame.data.delta)).toEqual([
			"hello ",
			"world",
		]);
		const tools = frames.filter((frame) => frame.event === "tool");
		expect(tools.map((frame) => [frame.data.phase, frame.data.toolCallId, frame.data.toolName])).toEqual([
			["start", "call-1", "Edit outside.txt"],
			["end", "call-1", "Edit outside.txt"],
		]);
		expect(tools[1]?.data).toMatchObject({ result: "completed", isError: false });
		expect(typeof tools[1]?.data.durationMs).toBe("number");
		const started = frames.find((frame) => frame.event === "domain" && frame.data.type === "run.started");
		expect(started?.data.prompt).toBe("edit outside.txt");
		expect(frames.find((frame) => frame.event === "result")?.data).toEqual({
			stopReason: "end_turn",
			text: "hello world",
		});
		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("done");
		const sessionId = frames.at(-1)?.data.sessionId as string;
		expect(typeof sessionId).toBe("string");
		expect(frames.map((frame) => frame.id)).toEqual(frames.map((_, index) => index + 1));

		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");

		// The run is a session like any other, with the outside agent as its model.
		const sessionsDir = join(cwd, ".anvil", "sessions");
		const listed = await listSessions(sessionsDir);
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			id: sessionId,
			model: { provider: "acp", model: "fake" },
			title: "outside: fake - edit outside.txt",
		});
		const file = listed[0]?.file as string;
		expect(file.startsWith(sessionsDir)).toBe(true);
		expect(existsSync(file)).toBe(true);
		expect(existsSync(eventFileFor(file))).toBe(true);
		const exported = await loadExport(file);
		expect(exported.transcript.map((item) => item.message.role)).toEqual(["user", "assistant"]);
		expect(exported.transcript[0]?.message.content).toBe("edit outside.txt");
		expect(exported.transcript[1]?.message.content).toEqual([{ type: "text", text: "hello world" }]);
		expect(exported.events.filter((event) => event.type === "tool.started")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", toolCallId: "call-1" }),
		]);

		// A client that reloads reads the session back through the API.
		const apiSessions = (await (await fetch(`${ui.url}/api/sessions`)).json()) as { id: string }[];
		expect(apiSessions.map((session) => session.id)).toEqual([sessionId]);
		const transcript = (await (await fetch(`${ui.url}/api/sessions/${sessionId}/transcript`)).json()) as {
			model: unknown;
			entries: { kind: string; payload: { role?: string; content?: unknown } }[];
		};
		expect(transcript.model).toEqual({ provider: "acp", model: "fake" });
		expect(transcript.entries.filter((entry) => entry.kind === "message").map((entry) => entry.payload.role)).toEqual([
			"user",
			"assistant",
		]);
		const summary = (await (await fetch(`${ui.url}/api/runs/${runId}`)).json()) as {
			status: string;
			sessionId?: string;
		};
		expect(summary).toMatchObject({ status: "done", sessionId });
	}, 30_000);

	it("applies the run's permission mode and rules to the outside agent", async () => {
		const { cwd, home } = await workspace({
			agents: { fake: fakeAgent({ FAKE_ACP_SKIP_PERMISSION: "1" }) },
		});
		const ui = await startAgentsUi(cwd, home, {
			permissionMode: "full-access",
			rules: [{ path: "**/outside.txt", effect: "deny" }],
		});

		const runId = await startRun(ui, { prompt: "edit outside.txt", agent: "fake" });
		const frames = await runFrames(ui, runId);

		expect(frames.filter((frame) => frame.event === "text").map((frame) => frame.data.delta)).toEqual([
			"hello ",
			"no write",
		]);
		expect(frames.some((frame) => frame.event === "approval")).toBe(false);
		const denied = frames.find((frame) => frame.event === "domain" && frame.data.type === "policy.denied");
		expect(denied?.data).toMatchObject({
			tool: `Write ${join(cwd, "outside.txt")}`,
			effect: "write",
			mode: "full-access",
			rule: 'path "**/outside.txt"',
		});
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		expect(frames.find((frame) => frame.event === "result")?.data).toEqual({
			stopReason: "end_turn",
			text: "hello no write",
		});
		expect(frames.at(-1)?.data.status).toBe("done");
	}, 30_000);

	it("cancels a running outside agent and records what it said", async () => {
		const { cwd, home } = await workspace({ agents: { slow: fakeAgent({ FAKE_ACP_HANG: "1" }) } });
		const ui = await startAgentsUi(cwd, home);

		const runId = await startRun(ui, { prompt: "take your time", agent: "slow", permissionMode: "full-access" });
		const frames: Frame[] = [];
		let cancelled = false;
		for await (const frame of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(frame);
			if (frame.event !== "text" || cancelled) continue;
			cancelled = true;
			expect((await post(`${ui.url}/api/runs/${runId}/cancel`, {})).status).toBe(200);
		}

		expect(cancelled).toBe(true);
		expect(frames.filter((frame) => frame.event === "text").map((frame) => frame.data.delta)).toEqual(["hello "]);
		expect(frames.find((frame) => frame.event === "result")?.data).toMatchObject({ stopReason: "cancelled" });
		expect(frames.at(-1)?.event).toBe("end");
		expect(frames.at(-1)?.data.status).toBe("cancelled");
		const sessionId = frames.at(-1)?.data.sessionId as string;
		const listed = await listSessions(join(cwd, ".anvil", "sessions"));
		expect(listed.map((session) => session.id)).toEqual([sessionId]);
		expect((await post(`${ui.url}/api/runs/${runId}/cancel`, {})).status).toBe(409);
	}, 30_000);

	it("refuses a pending approval when the run is cancelled", async () => {
		const { cwd, home } = await workspace({ agents: { fake: fakeAgent() } });
		const ui = await startAgentsUi(cwd, home);

		const runId = await startRun(ui, {
			prompt: "edit outside.txt",
			agent: "fake",
			permissionMode: "approval-required",
		});
		const frames: Frame[] = [];
		for await (const frame of framesOf(await fetch(`${ui.url}/api/runs/${runId}/stream`))) {
			frames.push(frame);
			if (frame.event !== "approval") continue;
			expect((await post(`${ui.url}/api/runs/${runId}/cancel`, {})).status).toBe(200);
		}

		expect(frames.filter((frame) => frame.event === "approval")).toHaveLength(1);
		expect(frames.find((frame) => frame.event === "approval-resolved")?.data).toMatchObject({
			decision: "deny",
			scope: "once",
		});
		expect(frames.at(-1)?.data.status).toBe("cancelled");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
	}, 30_000);
});
