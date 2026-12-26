#!/usr/bin/env node
/**
 * Smoke test of the artifact npm publishes, not of the workspace sources.
 *
 * `pnpm build` leaves each package's dist beside its TypeScript sources, and inside the workspace the
 * packages still resolve to `src`; only a packed tarball points `exports` and `bin` at `dist`. So
 * this packs every publishable package the way `pnpm publish` would, installs the tarballs into a
 * clean directory with npm, starts the installed CLI with `demo --ui --port 0`, and checks that the
 * client is served under `/app/` (page, script asset) and the control API answers `/api/state`.
 *
 * Run after `pnpm build`: `node scripts/smoke-installed.mjs` (or `pnpm smoke`). Exits non-zero on
 * the first failure and prints the CLI's output. Needs network only for the two runtime dependencies
 * of the packages (diff, partial-json).
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const TIMEOUT_MS = 30_000;

/** Run a command to completion; on Windows the .cmd shims need a shell. */
function run(command, args, cwd) {
	const quoted = windows ? args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)) : args;
	const result = spawnSync(command, quoted, {
		cwd,
		encoding: "utf8",
		shell: windows,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (result.error !== undefined) throw new Error(`${command} could not start: ${result.error.message}`);
	if (result.status !== 0) {
		throw new Error(
			`${command} ${args.join(" ")} exited with ${result.status}\n${result.stdout ?? ""}${result.stderr ?? ""}`,
		);
	}
	return result.stdout ?? "";
}

async function waitForUi(child, output) {
	return await new Promise((resolveUrl, rejectUrl) => {
		const timer = setTimeout(() => {
			rejectUrl(new Error(`the installed CLI did not print its UI URL within ${TIMEOUT_MS / 1000}s\n${output()}`));
		}, TIMEOUT_MS);
		const onData = () => {
			const match = /\[demo\] ui (http:\/\/\S+)/.exec(output());
			if (match !== null) {
				clearTimeout(timer);
				resolveUrl(match[1]);
			}
		};
		child.stdout?.on("data", onData);
		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			rejectUrl(new Error(`the installed CLI exited (${code ?? signal}) before its UI was up\n${output()}`));
		});
	});
}

async function main() {
	const scratch = await mkdtemp(join(tmpdir(), "anvil-smoke-"));
	const packs = join(scratch, "packs");
	const installDir = join(scratch, "install");
	let child;
	let cliOutput = "";
	try {
		console.log("packing packages/* and apps/* ...");
		run(
			"pnpm",
			["-r", "--filter", "./packages/*", "--filter", "./apps/*", "pack", "--pack-destination", packs],
			root,
		);
		const tarballs = (await readdir(packs)).filter((name) => name.endsWith(".tgz")).sort();
		if (tarballs.length === 0) throw new Error("pnpm pack produced no tarballs");
		console.log(`installing ${tarballs.length} tarballs with npm ...`);
		await mkdir(installDir, { recursive: true });
		await writeFile(join(installDir, "package.json"), '{"name":"anvil-smoke","private":true}\n');
		run(
			"npm",
			["install", "--omit=dev", "--no-audit", "--no-fund", ...tarballs.map((name) => join(packs, name))],
			installDir,
		);

		const cli = join(installDir, "node_modules", "@anvil-agent", "cli", "dist", "bin", "anvil.js");
		child = spawn(process.execPath, [cli, "demo", "--ui", "--port", "0", "--host", "127.0.0.1"], {
			cwd: installDir,
			stdio: ["ignore", "pipe", "pipe"],
		});
		child.stdout.on("data", (chunk) => {
			cliOutput += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk) => {
			cliOutput += chunk.toString("utf8");
		});
		const sessionUrl = await waitForUi(child, () => cliOutput);
		const base = sessionUrl.replace(/\/app\/.*$/, "");

		const page = await fetch(`${base}/app/`);
		const html = await page.text();
		if (page.status !== 200) throw new Error(`GET /app/ answered ${page.status}`);
		if (!/text\/html/.test(page.headers.get("content-type") ?? "")) {
			throw new Error(`GET /app/ is not HTML: ${page.headers.get("content-type")}`);
		}
		if (!html.includes('id="root"')) throw new Error("GET /app/ did not serve the built client page");
		const script = /<script[^>]+src="([^"]+)"/.exec(html)?.[1];
		if (script === undefined) throw new Error("the client page names no script asset");
		const asset = await fetch(new URL(script, base));
		const assetBody = await asset.text();
		if (asset.status !== 200 || assetBody.length === 0) {
			throw new Error(`GET ${script} answered ${asset.status} with ${assetBody.length} bytes`);
		}

		const state = await fetch(`${base}/api/state`);
		const stateBody = await state.text();
		if (state.status !== 200) throw new Error(`GET /api/state answered ${state.status}: ${stateBody.slice(0, 200)}`);
		const parsed = JSON.parse(stateBody);
		if (typeof parsed.cwd !== "string" || !Array.isArray(parsed.sessions)) {
			throw new Error(`GET /api/state did not answer the control API's state: ${stateBody.slice(0, 200)}`);
		}

		console.log(
			`smoke ok: /app/ 200 (${html.length} bytes, asset ${script} 200), /api/state 200 (model ${parsed.model}, ${parsed.sessions.length} sessions)`,
		);
	} catch (error) {
		if (cliOutput.length > 0) console.error(`--- CLI output ---\n${cliOutput.trim()}\n------------------`);
		throw error;
	} finally {
		if (child !== undefined && child.exitCode === null) {
			child.kill();
			await new Promise((resolveExit) => {
				const timer = setTimeout(() => {
					child.kill("SIGKILL");
					resolveExit();
				}, 3_000);
				child.once("exit", () => {
					clearTimeout(timer);
					resolveExit();
				});
			});
		}
		await rm(scratch, { recursive: true, force: true });
	}
}

await main().catch((error) => {
	console.error(`smoke failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
