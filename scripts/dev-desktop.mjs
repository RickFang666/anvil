#!/usr/bin/env node
/**
 * Development loop for the desktop client:
 *   1. the server (`anvil ui`) under `tsx watch`, so edits under apps/ and packages/ restart it;
 *   2. the Vite dev server for `clients/web` (HMR, `/api` proxied to the server);
 *   3. the Tauri window pointed at Vite, so edits to the client hot-reload in the open window.
 * Rust changes in clients/desktop/src-tauri need a rebuild: stop this script and run it again.
 *
 *   node scripts/dev-desktop.mjs [workspace]     # default: ../tmp/real-workspace beside the repo
 */

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(process.argv[2] ?? join(root, "..", "tmp", "real-workspace"));
const BACKEND_PORT = 8788;
const VITE_PORT = 5173;
const IDENTIFIER = "io.github.rickfang666.anvil";
const children = [];

function run(command, args, options = {}) {
	const child = spawn(command, args, { cwd: root, stdio: "inherit", ...options });
	children.push(child);
	return child;
}

function stopAll() {
	for (const child of children.splice(0)) {
		try {
			child.kill();
		} catch {
			// already gone
		}
	}
}

process.on("SIGINT", () => {
	stopAll();
	process.exit(0);
});
process.on("SIGTERM", () => {
	stopAll();
	process.exit(0);
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(url, ms) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		try {
			const response = await fetch(url);
			if (response.ok) return true;
		} catch {
			// not up yet
		}
		await sleep(300);
	}
	return false;
}

function configDir() {
	if (process.platform === "win32") {
		return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), IDENTIFIER);
	}
	if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", IDENTIFIER);
	return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), IDENTIFIER);
}

// 1. Server in watch mode.
run(process.execPath, [
	join(root, "node_modules", "tsx", "dist", "cli.mjs"),
	"watch",
	"apps/cli/bin/anvil.ts",
	"ui",
	"--cwd",
	workspace,
	"--port",
	String(BACKEND_PORT),
]);

// 2. Vite dev server for the web client (HMR; /api proxied to the server on BACKEND_PORT).
run(process.execPath, [join(root, "clients", "web", "node_modules", "vite", "bin", "vite.js"), "--port", String(VITE_PORT), "--strictPort"], {
	cwd: join(root, "clients", "web"),
});

// 3. Point the desktop window at Vite once it answers, then start it.
const viteUrl = `http://localhost:${VITE_PORT}`;
if (!(await waitFor(`${viteUrl}/api/state`, 30_000))) {
	console.error(`[dev] the dev server did not answer at ${viteUrl}; is the workspace there? ${workspace}`);
	stopAll();
	process.exit(1);
}
const dir = configDir();
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "connection.json"), `${JSON.stringify({ server: viteUrl }, null, 2)}\n`);
console.log(`[dev] desktop window -> ${viteUrl}/app/  (HMR; server on :${BACKEND_PORT}, workspace ${workspace})`);
const desktop = run("cargo", ["run", "--manifest-path", "clients/desktop/src-tauri/Cargo.toml"]);
desktop.on("exit", () => {
	stopAll();
	process.exit(0);
});
