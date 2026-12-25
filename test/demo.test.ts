import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

/** The CLI with every provider key taken away, so a demo that needs one cannot pass. */
function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	for (const key of Object.keys(env)) {
		if (/API_KEY|ANTHROPIC|OPENAI|GEMINI|COHERE|MISTRAL|AZURE|AWS/.test(key)) delete env[key];
	}
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-demo-")), windowsHide: true, env },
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

describe("anvil demo", () => {
	it("runs a whole turn with no key and no configuration, and leaves the workspace it used", async () => {
		const { status, stdout, stderr } = await anvil(["demo"]);

		expect(status).toBe(0);
		expect(stderr).not.toContain("[demo] error");
		expect(stdout).toContain("[demo] tool: write");
		expect(stdout).toContain("[demo] tool: read");
		expect(stdout).toContain("Created hello.ts and read it back.");
		expect(stdout).toMatch(/\[demo\] session \S+ -> \S+\.jsonl/);

		const workspace = /\[demo\] the workspace stays at (.+); delete it/.exec(stdout)?.[1];
		expect(workspace).toBeDefined();
		const file = join(workspace as string, "hello.ts");
		expect(await readFile(file, "utf8")).toBe('export const hello = "world";\n');
		await rm(workspace as string, { recursive: true, force: true });
	}, 120_000);
});
