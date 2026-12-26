import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

/** The command as a user runs it: its own process, in an empty directory, refusing before any work. */
function anvil(args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	const result = spawnSync(
		process.execPath,
		[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
		{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-")), encoding: "utf-8", windowsHide: true, env },
	);
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function lines(text: string): string[] {
	return text.split(/\r?\n/).filter((line) => line.length > 0);
}

describe("cli refusals", () => {
	it("refuses a bad flag with one line and no stack", () => {
		const { status, stdout, stderr } = anvil(["run", "--prompt", "hi", "--sandbox", "bogus"]);
		expect(status).toBe(1);
		expect(stdout).toBe("");
		expect(lines(stderr)).toEqual(["[anvil] invalid --sandbox bogus"]);
	}, 20_000);

	it("refuses a bad per-protocol setting the same way", () => {
		const { status, stderr } = anvil(["run", "--prompt", "hi", "--safe-prompt", "maybe"]);
		expect(status).toBe(1);
		expect(lines(stderr)).toEqual(["[anvil] invalid --safe-prompt maybe; expected true or false"]);
	}, 20_000);

	it("refuses a command that is missing what it needs", () => {
		const { status, stderr } = anvil(["events"]);
		expect(status).toBe(1);
		expect(lines(stderr)).toEqual(["[anvil] anvil events needs a session id or file"]);
	}, 20_000);

	it("says what is missing when no gateway answers and no provider is configured", () => {
		const { status, stderr } = anvil(["run", "--prompt", "hi", "--gateway", "http://127.0.0.1:9", "--model", "mock-anthropic"]);
		expect(status).toBe(1);
		expect(lines(stderr)).toEqual([
			"[anvil] no model configured: no gateway answers at http://127.0.0.1:9. Start one with `anvil gateway --upstream <url>`, set \"provider\" in .anvil/config.json, pass --provider, or run `anvil demo` for a turn with no key",
		]);
	}, 20_000);

	it("prints the stack as well when --debug asks for it", () => {
		const { status, stderr } = anvil(["run", "--prompt", "hi", "--sandbox", "bogus", "--debug"]);
		expect(status).toBe(1);
		expect(lines(stderr)[0]).toBe("[anvil] invalid --sandbox bogus");
		expect(stderr).toMatch(/\n\s+at /);
	}, 20_000);

	it("names the presets when asked to sign in to nothing", () => {
		const { status, stderr } = anvil(["agents", "login"]);
		expect(status).toBe(1);
		expect(lines(stderr).length).toBe(1);
		expect(stderr).toContain("[anvil] name the agent to sign in to; presets: ");
		expect(stderr).toContain("codex");
	}, 20_000);

	it("still prints the usage for a command it does not know", () => {
		const { status, stderr } = anvil(["nope"]);
		expect(status).toBe(1);
		expect(stderr).toContain("unknown command: nope");
		expect(stderr).toContain("Usage:");
	}, 20_000);
});
