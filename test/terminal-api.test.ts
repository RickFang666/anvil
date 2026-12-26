import { realpathSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Session } from "@anvil-agent/session";
import { startUi, type UiServer } from "@anvil-agent/ui";

const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
});

async function workspace(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-terminal-api-"));
	// On Windows `mkdtemp` can hand back an 8.3 short path while a child process reports the long one.
	return realpathSync.native(dir);
}

async function startTerminalUi(cwd: string): Promise<UiServer> {
	const ui = await startUi({
		port: 0,
		run: {
			cwd,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		},
	});
	uis.push(ui);
	return ui;
}

interface TerminalBody {
	ok: boolean;
	exitCode: number | null;
	output: string;
	durationMs: number;
	cwd: string;
	timedOut?: boolean;
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function run(ui: UiServer, body: Record<string, unknown>): Promise<{ status: number; body: TerminalBody }> {
	const response = await post(`${ui.url}/api/terminal/run`, body);
	return { status: response.status, body: (await response.json()) as TerminalBody };
}

describe("the terminal route", { timeout: 60_000 }, () => {
	it("runs a command in the workspace and answers with its output, exit code and timing", async () => {
		const cwd = await workspace();
		const ui = await startTerminalUi(cwd);

		const result = await run(ui, { command: "echo hello" });
		expect(result.status).toBe(200);
		expect(result.body.ok).toBe(true);
		expect(result.body.exitCode).toBe(0);
		expect(result.body.output).toContain("hello");
		expect(result.body.cwd).toBe(cwd);
		expect(result.body.timedOut).toBe(false);
		expect(typeof result.body.durationMs).toBe("number");
		expect(result.body.durationMs).toBeGreaterThanOrEqual(0);
	});

	it("reports a failing command's exit code with ok false", async () => {
		const cwd = await workspace();
		const ui = await startTerminalUi(cwd);

		const result = await run(ui, { command: 'node -e "process.exit(3)"' });
		expect(result.status).toBe(200);
		expect(result.body.ok).toBe(false);
		expect(result.body.exitCode).toBe(3);
		expect(result.body.timedOut).toBe(false);
	});

	it("runs in the workspace, or in the directory a named session ran in", async () => {
		const cwd = await workspace();
		const sub = join(cwd, "sub");
		await mkdir(sub);
		const ui = await startTerminalUi(cwd);

		const here = await run(ui, { command: 'node -e "console.log(process.cwd())"' });
		expect(here.body.exitCode).toBe(0);
		expect(realpathSync.native(here.body.output.trim())).toBe(cwd);
		expect(here.body.cwd).toBe(cwd);

		const session = await Session.create({
			dir: join(cwd, ".anvil", "sessions"),
			cwd: sub,
			model: { provider: "mock", model: "mock" },
		});
		await session.flush();
		const there = await run(ui, { command: 'node -e "console.log(process.cwd())"', session: session.id });
		expect(there.body.exitCode).toBe(0);
		expect(realpathSync.native(there.body.output.trim())).toBe(realpathSync.native(sub));
		expect(there.body.cwd).toBe(sub);
	});

	it("kills a command that runs past its timeout and says it timed out", async () => {
		const cwd = await workspace();
		const ui = await startTerminalUi(cwd);

		const started = Date.now();
		const result = await run(ui, { command: 'node -e "setTimeout(() => {}, 30000)"', timeoutMs: 1_000 });
		expect(result.status).toBe(200);
		expect(result.body.timedOut).toBe(true);
		expect(result.body.ok).toBe(false);
		expect(Date.now() - started).toBeLessThan(20_000);
	});

	it("keeps the tail of an output longer than the cap", async () => {
		const cwd = await workspace();
		const ui = await startTerminalUi(cwd);

		const result = await run(ui, { command: 'node -e "process.stdout.write(\'x\'.repeat(250000) + \'END\')"' });
		expect(result.body.ok).toBe(true);
		expect(result.body.output.length).toBe(200_000);
		expect(result.body.output.endsWith("END")).toBe(true);
	});

	it("refuses an empty command, a bad timeout and an unknown session", async () => {
		const cwd = await workspace();
		const ui = await startTerminalUi(cwd);

		expect((await post(`${ui.url}/api/terminal/run`, {})).status).toBe(400);
		expect((await post(`${ui.url}/api/terminal/run`, { command: "   " })).status).toBe(400);
		expect((await post(`${ui.url}/api/terminal/run`, { command: "echo hi", timeoutMs: "soon" })).status).toBe(400);
		expect((await post(`${ui.url}/api/terminal/run`, { command: "echo hi", session: "does-not-exist" })).status).toBe(404);
		expect((await post(`${ui.url}/api/terminal/run`, { command: "echo hi", session: "../escape" })).status).toBe(400);
	});
});
