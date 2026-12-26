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
	it("runs a whole turn with no key and no configuration, failing over from a rate limited account, and leaves the workspace it used", async () => {
		const { status, stdout, stderr } = await anvil(["demo"]);

		expect(status).toBe(0);
		expect(stderr).not.toContain("[demo] error");
		expect(stdout).toContain("[demo] account acct-a answered 429; failed over to acct-b");
		expect(stdout).toContain("[demo] tool: write");
		expect(stdout).toContain("[demo] tool: read");
		expect(stdout).toContain("Created hello.ts and read it back.");
		expect(stdout).toMatch(/\[demo\] session \S+ -> \S+\.jsonl/);
		// The ledger counts the failed attempt on the first account and the turn on the second.
		expect(stdout).toContain("[demo] ledger: acct-a: 1 failure; acct-b: 3 requests");

		const workspace = /\[demo\] the workspace stays at (.+); delete it/.exec(stdout)?.[1];
		expect(workspace).toBeDefined();
		const file = join(workspace as string, "hello.ts");
		expect(await readFile(file, "utf8")).toBe('export const hello = "world";\n');
		await rm(workspace as string, { recursive: true, force: true });
	}, 120_000);

	it("serves the same turn in the browser with --ui, until it is stopped", async () => {
		const env = { ...process.env };
		delete env.ANVIL_DEBUG;
		for (const key of Object.keys(env)) {
			if (/API_KEY|ANTHROPIC|OPENAI|GEMINI|COHERE|MISTRAL|AZURE|AWS/.test(key)) delete env[key];
		}
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), "demo", "--ui", "--port", "0"],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-demo-ui-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		const exited = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
		try {
			const deadline = Date.now() + 60_000;
			let match: RegExpExecArray | null = null;
			while (Date.now() < deadline && match === null) {
				match = /\[demo\] ui (http:\/\/127\.0\.0\.1:\d+)\/app\//.exec(stdout);
				if (match === null) await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(match).not.toBeNull();
			const base = (match as RegExpExecArray)[1];
			expect(stdout).toContain("[demo] account acct-a answered 429; failed over to acct-b");
			const page = await fetch(`${base}/app/`);
			expect(page.status).toBe(200);
			expect(page.headers.get("content-type")).toContain("text/html");
			const state = (await (await fetch(`${base}/api/state`)).json()) as { sessions: { id: string }[] };
			expect(state.sessions.length).toBeGreaterThanOrEqual(1);
			expect(state.sessions[0]?.id).toBeDefined();

			// The Gateway console's Pool tab: the first account is cooling after its 429, the second served the turn.
			const pool = (await (await fetch(`${base}/api/gateway/pool`)).json()) as {
				accounts: { id: string; coolingUntil: number; lastStatus?: number }[];
			};
			const first = pool.accounts.find((account) => account.id === "acct-a");
			const second = pool.accounts.find((account) => account.id === "acct-b");
			expect(first?.coolingUntil).toBeGreaterThan(Date.now());
			expect(first?.lastStatus).toBe(429);
			expect(second?.coolingUntil ?? 0).toBeLessThanOrEqual(Date.now());
			expect(second?.lastStatus).toBe(200);

			// The Usage tab: both accounts are in the ledger, the failed attempt and the priced-by-tokens turn.
			const usage = (await (await fetch(`${base}/api/gateway/usage`)).json()) as {
				entries: { accountId: string; requests: number; failures: number; totalTokens: number }[];
			};
			expect(usage.entries.find((entry) => entry.accountId === "acct-a")).toMatchObject({ requests: 0, failures: 1 });
			const served = usage.entries.find((entry) => entry.accountId === "acct-b");
			expect(served?.requests).toBe(3);
			expect(served?.failures).toBe(0);
			expect(served?.totalTokens).toBeGreaterThan(0);
		} finally {
			child.kill();
			await exited;
		}
		expect(stderr).not.toContain("[demo] error");
	}, 120_000);
});
