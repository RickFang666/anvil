#!/usr/bin/env node
/**
 * Prepares the desktop client's bundled runtime under `clients/desktop/src-tauri/resources/`, so
 * `tauri build` can ship an installer that starts its own server with nothing installed:
 *
 *   resources/cli    the packed npm CLI: the `packages/*` and `apps/*` tarballs installed with
 *                    `npm install --omit=dev` (the same tree the Docker image and the installed-CLI
 *                    smoke test use), plus `anvil.cmd` (Windows) and `anvil` (macOS/Linux) wrappers
 *                    that run it with the bundled Node runtime
 *   resources/node   the official Node runtime (v22.17.0): `node.exe` on Windows, `bin/node` on
 *                    macOS and Linux
 *
 * Run from anywhere after `pnpm build`:
 *
 *   node scripts/desktop-bundle.mjs               # update the CLI tree and the Node runtime
 *   node scripts/desktop-bundle.mjs --skip-node   # reuse the Node runtime already in resources/node
 *   node scripts/desktop-bundle.mjs --skip-cli    # leave resources/cli as it is
 *   node scripts/desktop-bundle.mjs --force-node  # download (or copy) the Node runtime again
 *
 * Re-running is cheap: the CLI tree is reinstalled only when the packed tarballs or the wrappers
 * changed, and the Node runtime is downloaded only when it is missing or older than 22.17. When the
 * download fails (offline), the local `node` running this script (must be >= 22.17) is copied in its
 * place and the script says so. `resources/` is generated and gitignored; never commit it.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "clients", "desktop", "src-tauri");
const resourcesDir = join(tauriDir, "resources");
const cliDir = join(resourcesDir, "cli");
const nodeDir = join(resourcesDir, "node");
const windows = process.platform === "win32";

const NODE_VERSION = "22.17.0";
const MIN_NODE = [22, 17, 0];
const NODE_DIST = `https://nodejs.org/dist/v${NODE_VERSION}`;

/** Official Node archives per platform-arch, the binary inside each, and where it lands in resources/node. */
const NODE_BUILDS = {
	"win32-x64": { archive: `node-v${NODE_VERSION}-win-x64.zip`, member: `node-v${NODE_VERSION}-win-x64/node.exe`, binary: "node.exe" },
	"win32-arm64": { archive: `node-v${NODE_VERSION}-win-arm64.zip`, member: `node-v${NODE_VERSION}-win-arm64/node.exe`, binary: "node.exe" },
	"darwin-x64": { archive: `node-v${NODE_VERSION}-darwin-x64.tar.gz`, member: `node-v${NODE_VERSION}-darwin-x64/bin/node`, binary: "bin/node" },
	"darwin-arm64": { archive: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`, member: `node-v${NODE_VERSION}-darwin-arm64/bin/node`, binary: "bin/node" },
	"linux-x64": { archive: `node-v${NODE_VERSION}-linux-x64.tar.gz`, member: `node-v${NODE_VERSION}-linux-x64/bin/node`, binary: "bin/node" },
	"linux-arm64": { archive: `node-v${NODE_VERSION}-linux-arm64.tar.gz`, member: `node-v${NODE_VERSION}-linux-arm64/bin/node`, binary: "bin/node" },
};

/** SHA-256 of the archive from the official SHASUMS256.txt, used when that file cannot be fetched. */
const PINNED_SHA256 = {
	"node-v22.17.0-win-x64.zip": "721ab118a3aac8584348b132767eadf51379e0616f0db802cc1e66d7f0d98f85",
};

// The wrappers run the packed CLI with the bundled Node runtime, never the system's. `%~dp0` is
// `resources\cli\`, so `%~dp0..\node\node.exe` is `resources\node\node.exe`.
const CMD_WRAPPER = [
	"@echo off",
	'"%~dp0..\\node\\node.exe" "%~dp0node_modules\\@anvil-agent\\cli\\dist\\bin\\anvil.js" %*',
	"",
].join("\r\n");

const SH_WRAPPER = `#!/bin/sh
# The anvil command bundled with the Anvil desktop app: the packed CLI run by the bundled Node runtime.
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
for node in "$here/../node/bin/node" "$here/../node/node"; do
	if [ -x "$node" ]; then
		exec "$node" "$here/node_modules/@anvil-agent/cli/dist/bin/anvil.js" "$@"
	fi
done
echo "anvil: the bundled Node runtime is missing; reinstall Anvil" >&2
exit 1
`;

const USAGE = `Prepares clients/desktop/src-tauri/resources for a desktop release build.

  node scripts/desktop-bundle.mjs [--skip-node] [--skip-cli] [--force-node]

  --skip-node   reuse the Node runtime already in resources/node (no download)
  --skip-cli    leave the CLI tree in resources/cli as it is
  --force-node  download (or copy) the Node runtime even when one is already there
  --help        show this text

Run \`pnpm build\` in the repository root first; the packed tarballs carry each package's dist.`;

function log(message) {
	process.stdout.write(`${message}\n`);
}

/** Run a command to completion; on Windows npm and pnpm are .cmd shims, so they go through the shell. */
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
		const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
		throw new Error(`${command} ${args.join(" ")} exited with ${result.status}${output.length > 0 ? `\n${output}` : ""}`);
	}
	return result.stdout ?? "";
}

function directorySize(dir) {
	let total = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) total += directorySize(path);
		else if (entry.isFile()) total += statSync(path).size;
	}
	return total;
}

function megabytes(bytes) {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------------------------
// resources/cli: the packed CLI tree and its wrappers
// ---------------------------------------------------------------------------------------------

function wrapperFiles() {
	return { "anvil.cmd": CMD_WRAPPER, anvil: SH_WRAPPER };
}

function writeWrappers() {
	for (const [name, content] of Object.entries(wrapperFiles())) {
		writeFileSync(join(cliDir, name), content);
	}
	if (!windows) chmodSync(join(cliDir, "anvil"), 0o755);
}

/** Identifies the packed CLI: every tarball's bytes, plus the wrappers so an edited wrapper reinstalls. */
function cliFingerprint(tarballs) {
	const hash = createHash("sha256");
	for (const tarball of tarballs) {
		hash.update(basename(tarball));
		hash.update("\0");
		hash.update(createHash("sha256").update(readFileSync(tarball)).digest("hex"));
		hash.update("\0");
	}
	for (const [name, content] of Object.entries(wrapperFiles())) {
		hash.update(name);
		hash.update("\0");
		hash.update(content);
		hash.update("\0");
	}
	return hash.digest("hex");
}

function prepareCli() {
	for (const needed of ["apps/cli/dist/bin/anvil.js", "apps/ui/client/index.html"]) {
		if (!existsSync(join(root, needed))) {
			throw new Error(`${needed} is missing: run \`pnpm build\` in the repository root first`);
		}
	}
	const scratch = mkdtempSync(join(tmpdir(), "anvil-desktop-cli-"));
	try {
		const packs = join(scratch, "packs");
		mkdirSync(packs, { recursive: true });
		process.stdout.write("packing packages/* and apps/* ... ");
		run("pnpm", ["-r", "--filter", "./packages/*", "--filter", "./apps/*", "pack", "--pack-destination", packs], root);
		const tarballs = readdirSync(packs)
			.filter((name) => name.endsWith(".tgz"))
			.sort()
			.map((name) => join(packs, name));
		if (tarballs.length === 0) throw new Error("pnpm pack produced no tarballs");
		log(`${tarballs.length} tarballs`);

		const fingerprint = cliFingerprint(tarballs);
		const stampFile = join(cliDir, ".bundle-stamp");
		const installed = join(cliDir, "node_modules", "@anvil-agent", "cli", "dist", "bin", "anvil.js");
		if (existsSync(installed) && existsSync(stampFile) && readFileSync(stampFile, "utf8").trim() === fingerprint) {
			writeWrappers();
			log("CLI tree is up to date");
			return;
		}

		process.stdout.write(`installing ${tarballs.length} tarballs with npm into resources/cli ... `);
		const staging = join(resourcesDir, `.cli-staging-${process.pid}`);
		rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		mkdirSync(staging, { recursive: true });
		writeFileSync(join(staging, "package.json"), '{"name":"anvil-desktop-runtime","private":true}\n');
		run(
			"npm",
			[
				"install",
				"--omit=dev",
				"--no-audit",
				"--no-fund",
				"--prefer-offline",
				"--no-save",
				"--no-package-lock",
				"--loglevel=error",
				...tarballs,
			],
			staging,
		);
		if (!existsSync(join(staging, "node_modules", "@anvil-agent", "cli", "dist", "bin", "anvil.js"))) {
			throw new Error("npm install finished without node_modules/@anvil-agent/cli/dist/bin/anvil.js");
		}
		// Swap the finished tree in only once it is complete, so a failed install leaves the old one.
		rmSync(cliDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		renameSync(staging, cliDir);
		writeWrappers();
		writeFileSync(stampFile, `${fingerprint}\n`);
		log("done");
	} finally {
		rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
}

// ---------------------------------------------------------------------------------------------
// resources/node: the official Node runtime
// ---------------------------------------------------------------------------------------------

function parseVersion(text) {
	const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(text);
	return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function atLeast(version, minimum) {
	for (let index = 0; index < minimum.length; index += 1) {
		if (version[index] !== minimum[index]) return version[index] > minimum[index];
	}
	return true;
}

function formatVersion(version) {
	return version === undefined ? "unknown" : `v${version.join(".")}`;
}

function nodeBuild() {
	return NODE_BUILDS[`${process.platform}-${process.arch}`];
}

function nodeBinary() {
	return join(nodeDir, nodeBuild()?.binary ?? (windows ? "node.exe" : "bin/node"));
}

/** The version a Node binary reports when run, or undefined when it does not run. */
function versionOf(binary) {
	if (!existsSync(binary)) return undefined;
	const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 15_000 });
	if (result.error !== undefined || result.status !== 0) return undefined;
	return parseVersion((result.stdout ?? "").trim());
}

function installBinary(source, target) {
	mkdirSync(dirname(target), { recursive: true });
	const partial = `${target}.partial-${process.pid}`;
	copyFileSync(source, partial);
	if (!windows) chmodSync(partial, 0o755);
	try {
		renameSync(partial, target);
	} catch (error) {
		rmSync(partial, { force: true });
		throw error;
	}
}

async function download(url, destination, timeoutMs = 300_000) {
	const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
	if (!response.ok) throw new Error(`GET ${url} answered ${response.status}`);
	writeFileSync(destination, Buffer.from(await response.arrayBuffer()));
}

function sha256File(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The archive's SHA-256 from the official SHASUMS256.txt, falling back to the pinned hash offline. */
async function expectedSha256(archive) {
	try {
		const response = await fetch(`${NODE_DIST}/SHASUMS256.txt`, { signal: AbortSignal.timeout(30_000) });
		if (response.ok) {
			for (const line of (await response.text()).split(/\r?\n/)) {
				const [hash, name] = line.trim().split(/\s+/);
				if (name?.replace(/^\*/, "") === archive) return { hash, source: "SHASUMS256.txt" };
			}
		}
	} catch {
		// Offline or the checksum file is unreachable: use the pinned hash when there is one.
	}
	if (PINNED_SHA256[archive] !== undefined) return { hash: PINNED_SHA256[archive], source: "pinned hash" };
	throw new Error(`no checksum for ${archive}`);
}

/** Extract one member from the official archive: Windows' tar.exe reads zip, POSIX tar reads .tar.gz. */
function extractMember(archive, member, destination) {
	mkdirSync(destination, { recursive: true });
	const tar = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
	run(tar, [...(windows ? ["-xf"] : ["-xzf"]), archive, "-C", destination, member], destination);
	const extracted = join(destination, ...member.split("/"));
	if (!existsSync(extracted)) throw new Error(`${member} is not in ${basename(archive)}`);
	return extracted;
}

/** Offline fallback: copy the Node running this script (it must be >= 22.17) and say why. */
function copyLocalNode(target, reason) {
	const version = parseVersion(spawnSync(process.execPath, ["--version"], { encoding: "utf8" }).stdout?.trim() ?? "");
	if (version === undefined || !atLeast(version, MIN_NODE)) {
		throw new Error(
			`could not download Node v${NODE_VERSION} (${reason}), and the local Node (${formatVersion(version)} at ${process.execPath}) is older than v${MIN_NODE.join(".")}`,
		);
	}
	installBinary(process.execPath, target);
	log(
		`could not download Node v${NODE_VERSION} (${reason}); copied the local Node ${formatVersion(version)} from ${process.execPath} instead`,
	);
}

async function prepareNode({ skipNode, forceNode }) {
	const target = nodeBinary();
	const current = versionOf(target);
	if (skipNode) {
		if (current === undefined) throw new Error(`--skip-node was given but no Node runtime is in ${nodeDir}; run once without it`);
		if (!atLeast(current, MIN_NODE)) {
			throw new Error(`the Node runtime in ${nodeDir} is ${formatVersion(current)}, older than v${MIN_NODE.join(".")}`);
		}
		log(`reusing the Node runtime already in resources/node (${formatVersion(current)})`);
		return;
	}
	if (!forceNode && current !== undefined && atLeast(current, MIN_NODE)) {
		log(`Node runtime is up to date (${formatVersion(current)})`);
		return;
	}
	const build = nodeBuild();
	if (build === undefined) {
		copyLocalNode(target, `no official Node v${NODE_VERSION} build for ${process.platform}-${process.arch}`);
		return;
	}
	const scratch = mkdtempSync(join(tmpdir(), "anvil-desktop-node-"));
	try {
		process.stdout.write(`downloading Node v${NODE_VERSION} (${build.archive}) ... `);
		let reason;
		try {
			const archive = join(scratch, build.archive);
			await download(`${NODE_DIST}/${build.archive}`, archive);
			const expected = await expectedSha256(build.archive);
			const actual = sha256File(archive);
			if (actual !== expected.hash) {
				throw new Error(`checksum mismatch: expected ${expected.hash} from ${expected.source}, got ${actual}`);
			}
			const extracted = extractMember(archive, build.member, join(scratch, "extract"));
			const version = versionOf(extracted);
			if (version === undefined || !atLeast(version, MIN_NODE)) {
				throw new Error(`the extracted binary did not run as Node >= v${MIN_NODE.join(".")} (got ${formatVersion(version)})`);
			}
			installBinary(extracted, target);
			log(`done (${formatVersion(version)}, ${megabytes(statSync(target).size)})`);
			return;
		} catch (error) {
			reason = error instanceof Error ? error.message : String(error);
			log("failed");
		}
		copyLocalNode(target, reason);
	} finally {
		rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
}

// ---------------------------------------------------------------------------------------------

async function main() {
	const args = new Set(process.argv.slice(2));
	const known = new Set(["--skip-node", "--skip-cli", "--force-node", "--help", "-h"]);
	for (const arg of args) {
		if (!known.has(arg)) {
			console.error(`unknown option ${arg}\n\n${USAGE}`);
			process.exitCode = 2;
			return;
		}
	}
	if (args.has("--help") || args.has("-h")) {
		log(USAGE);
		return;
	}

	mkdirSync(resourcesDir, { recursive: true });
	if (args.has("--skip-cli")) {
		if (!existsSync(join(cliDir, "node_modules", "@anvil-agent", "cli", "dist", "bin", "anvil.js"))) {
			throw new Error(`--skip-cli was given but ${cliDir} has no CLI tree yet; run once without it`);
		}
		log("leaving the CLI tree as it is (--skip-cli)");
	} else {
		prepareCli();
	}
	await prepareNode({ skipNode: args.has("--skip-node"), forceNode: args.has("--force-node") });

	const version = versionOf(nodeBinary());
	log(`resources ready in ${resourcesDir}`);
	log(`  resources/cli   ${megabytes(directorySize(cliDir))} (packed CLI + wrappers)`);
	log(`  resources/node  ${megabytes(directorySize(nodeDir))} (Node ${formatVersion(version)})`);
}

await main().catch((error) => {
	console.error(`desktop-bundle failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
});
