import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { eventFileFor, listSessions, loadExport } from "@anvil-agent/session";

const root = process.cwd();
const AGENT = fileURLToPath(new URL("../fixtures/fake-acp-agent.mjs", import.meta.url));

interface CliResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

function lines(text: string): string[] {
	return text.split(/\r?\n/).filter((line) => line.length > 0);
}

/** The session file the run reported on stderr, or undefined when it reported none. */
function sessionFileOf(stderr: string): string | undefined {
	const line = lines(stderr).find((entry) => entry.startsWith("[anvil] session "));
	return /^\[anvil\] session \S+ -> (.+)$/.exec(line ?? "")?.[1];
}

/** A throwaway workspace with its own home, so a developer's `~/.anvil/config.json` never leaks in. */
async function workspace(config?: unknown): Promise<{ cwd: string; home: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-agents-run-"));
	const home = await mkdtemp(join(tmpdir(), "anvil-agents-run-home-"));
	if (config !== undefined) {
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(join(cwd, ".anvil", "config.json"), JSON.stringify(config, null, "\t"), "utf8");
	}
	return { cwd, home };
}

/** A project whose `fake` agent is the stand-in fixture, with whatever behaviour the test needs. */
function fakeConfig(env: Record<string, string> = {}, extra: Record<string, unknown> = {}): unknown {
	return {
		...extra,
		agents: { fake: { command: process.execPath, args: [AGENT], env } },
	};
}

/** The CLI as a user runs it: its own process with a pipe for stdin, so no approval prompt can be answered. */
function anvil(args: readonly string[], home: string): Promise<CliResult> {
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: home, windowsHide: true, env, stdio: ["pipe", "pipe", "pipe"] },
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

describe("anvil agents run", () => {
	it("streams the agent's answer and records the run as a session", async () => {
		const { cwd, home } = await workspace(fakeConfig({ FAKE_ACP_SKIP_PERMISSION: "1" }, { permission: "full-access" }));

		const { status, stdout, stderr } = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd],
			home,
		);

		expect(status).toBe(0);
		expect(stdout).toBe("hello world");
		const printed = lines(stderr);
		expect(printed).toContain("[agent] tool: Edit outside.txt");
		expect(printed).toContain("[anvil] permission mode: full-access");
		expect(printed).toContain("[anvil] stop reason: end_turn");
		const sessionFile = sessionFileOf(stderr);
		expect(sessionFile).toBeDefined();
		expect(sessionFile?.endsWith(".jsonl")).toBe(true);
		expect(existsSync(sessionFile as string)).toBe(true);
		expect(sessionFile?.startsWith(join(cwd, ".anvil", "sessions"))).toBe(true);
		expect(existsSync(eventFileFor(sessionFile as string))).toBe(true);
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");

		const listed = await listSessions(join(cwd, ".anvil", "sessions"));
		expect(listed).toHaveLength(1);
		expect(listed[0]).toMatchObject({
			file: sessionFile,
			model: { provider: "acp", model: "fake" },
			title: "outside: fake - edit outside.txt",
		});
		const exported = await loadExport(sessionFile as string);
		expect(exported.id).toBe(listed[0]?.id);
		expect(exported.transcript.map((item) => item.message.role)).toEqual(["user", "assistant"]);
		expect(exported.events.filter((event) => event.type === "tool.started")).toEqual([
			expect.objectContaining({ tool: "Edit outside.txt", toolCallId: "call-1" }),
		]);

		// The run is a session like any other: `anvil sessions` lists it.
		const listing = await anvil(["sessions", "--cwd", cwd, "--json"], home);
		expect(listing.status).toBe(0);
		expect(JSON.parse(listing.stdout)).toEqual([expect.objectContaining({ id: listed[0]?.id, file: sessionFile })]);
	}, 60_000);

	it("defaults to approval-required without a terminal and lets the policy refuse the write", async () => {
		const { cwd, home } = await workspace(fakeConfig({ FAKE_ACP_SKIP_PERMISSION: "1" }));

		const { status, stdout, stderr } = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd, "--no-events"],
			home,
		);

		expect(status).toBe(0);
		expect(stdout).toBe("hello no write");
		const printed = lines(stderr);
		expect(printed).toContain("[anvil] permission mode: approval-required");
		expect(printed).toContain("[anvil] stop reason: end_turn");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		const sessionFile = sessionFileOf(stderr);
		expect(sessionFile).toBeDefined();
		expect(existsSync(eventFileFor(sessionFile as string))).toBe(false);
		const exported = await loadExport(sessionFile as string);
		expect(exported.events).toEqual([]);
		expect(exported.transcript[1]?.message).toMatchObject({ content: [{ type: "text", text: "hello no write" }] });
	}, 60_000);

	it("applies the project's permission mode and rules to the outside agent", async () => {
		const { cwd, home } = await workspace(
			fakeConfig(
				{ FAKE_ACP_SKIP_PERMISSION: "1" },
				{ permission: "full-access", rules: [{ path: "**/outside.txt", effect: "deny" }] },
			),
		);

		const { status, stdout, stderr } = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd],
			home,
		);

		expect(status).toBe(0);
		expect(stdout).toBe("hello no write");
		expect(lines(stderr)).toContain("[anvil] permission mode: full-access");
		expect(existsSync(join(cwd, "outside.txt"))).toBe(false);
		const sessionFile = sessionFileOf(stderr) as string;
		const exported = await loadExport(sessionFile);
		expect(exported.events.filter((event) => event.type === "policy.denied")).toEqual([
			expect.objectContaining({
				tool: `Write ${join(cwd, "outside.txt")}`,
				effect: "write",
				rule: 'path "**/outside.txt"',
			}),
		]);
	}, 60_000);

	it("lets --permission override the configured mode and --session-dir move the session", async () => {
		const { cwd, home } = await workspace(fakeConfig({ FAKE_ACP_SKIP_PERMISSION: "1" }, { permission: "read-only" }));
		const sessions = await mkdtemp(join(tmpdir(), "anvil-agents-run-sessions-"));

		const { status, stdout, stderr } = await anvil(
			[
				"agents",
				"run",
				"fake",
				"--prompt",
				"edit outside.txt",
				"--cwd",
				cwd,
				"--permission",
				"full-access",
				"--session-dir",
				sessions,
				"--no-events",
			],
			home,
		);

		expect(status).toBe(0);
		expect(stdout).toBe("hello world");
		expect(lines(stderr)).toContain("[anvil] permission mode: full-access");
		expect(await readFile(join(cwd, "outside.txt"), "utf8")).toBe("written by the outside agent");
		const sessionFile = sessionFileOf(stderr) as string;
		expect(sessionFile.startsWith(sessions)).toBe(true);
		expect(existsSync(sessionFile)).toBe(true);
		expect(existsSync(join(cwd, ".anvil", "sessions"))).toBe(false);
	}, 60_000);

	it("reports an agent that dies mid-turn with exit code 1 and still records the session", async () => {
		const { cwd, home } = await workspace(fakeConfig({ FAKE_ACP_CRASH: "1" }, { permission: "full-access" }));

		const { status, stderr } = await anvil(
			["agents", "run", "fake", "--prompt", "edit outside.txt", "--cwd", cwd],
			home,
		);

		expect(status).toBe(1);
		const printed = lines(stderr);
		expect(printed).toContain("[anvil] stop reason: error");
		expect(printed.some((line) => line.startsWith("[anvil] error: "))).toBe(true);
		const sessionFile = sessionFileOf(stderr);
		expect(sessionFile).toBeDefined();
		expect(existsSync(sessionFile as string)).toBe(true);
	}, 60_000);

	it("names the agent that is not configured", async () => {
		const { cwd, home } = await workspace();

		const { status, stdout, stderr } = await anvil(["agents", "run", "nope", "--prompt", "hi", "--cwd", cwd], home);

		expect(status).toBe(1);
		expect(stdout).toBe("");
		expect(lines(stderr)).toEqual([
			'[anvil] agent "nope" is not configured; add one with `anvil agents add <preset>` or list them with `anvil agents`',
		]);
	}, 60_000);

	it("refuses a run with no prompt before starting the agent", async () => {
		const { cwd, home } = await workspace(fakeConfig());

		const bare = await anvil(["agents", "run", "fake", "--cwd", cwd], home);
		expect(bare.status).toBe(1);
		expect(bare.stdout).toBe("");
		expect(lines(bare.stderr)).toEqual(["[anvil] --prompt is required"]);

		const blank = await anvil(["agents", "run", "fake", "--prompt", "   ", "--cwd", cwd], home);
		expect(blank.status).toBe(1);
		expect(blank.stdout).toBe("");
		expect(lines(blank.stderr)).toEqual(["[anvil] --prompt is required"]);
	}, 60_000);

	it("refuses an unknown permission mode", async () => {
		const { cwd, home } = await workspace(fakeConfig());

		const { status, stderr } = await anvil(
			["agents", "run", "fake", "--prompt", "hi", "--cwd", cwd, "--permission", "bogus"],
			home,
		);

		expect(status).toBe(1);
		expect(lines(stderr)).toEqual(["[anvil] unknown --permission bogus"]);
	}, 60_000);
});
