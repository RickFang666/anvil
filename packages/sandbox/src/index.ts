/**
 * An OS-level boundary for the shell commands a run executes. The permission gate decides which
 * calls may happen; this decides what a command that was allowed can still reach — the rest of the
 * filesystem stays read-only, and the network follows the mode. Two mechanisms are built: Seatbelt
 * through `sandbox-exec` on macOS, and bubblewrap on Linux. Windows has neither available to a
 * Node process, so a plan there is `none` and says why.
 */

import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";

/** The sandboxes Anvil can build. `none` runs a command with the user's own permissions. */
export type SandboxKind = "none" | "seatbelt" | "bwrap";

/** `off` never sandboxes, `auto` sandboxes when the machine offers one, `required` refuses to run without. */
export type SandboxMode = "off" | "auto" | "required";

export interface SandboxPolicy {
	/** Absolute paths a command may write to; everything else is read-only. */
	writable: readonly string[];
	/** Whether a command may open a network connection. */
	network: boolean;
}

export interface SandboxAvailability {
	kind: SandboxKind;
	/** The program that applies the sandbox. */
	program?: string;
	/** Why nothing is available, when `kind` is `none`. */
	reason?: string;
}

export interface SandboxPlan {
	kind: SandboxKind;
	program?: string;
	/** Arguments that come before the command itself. */
	args: readonly string[];
	reason?: string;
}

export interface SandboxRequest {
	mode: SandboxMode;
	cwd: string;
	policy: SandboxPolicy;
}

/** A mode asked for a sandbox this machine cannot build. */
export class SandboxUnavailableError extends Error {}

const SEATBELT = "/usr/bin/sandbox-exec";
const SHELL = "/bin/sh";

export interface DetectOptions {
	platform?: NodeJS.Platform;
	env?: Record<string, string | undefined>;
	/** Whether a program can be executed. Default: an `X_OK` check. */
	executable?: (path: string) => boolean;
}

function isExecutable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function which(program: string, env: Record<string, string | undefined>, executable: (path: string) => boolean): string | undefined {
	for (const directory of (env.PATH ?? "").split(":")) {
		if (directory === "") continue;
		const candidate = directory.endsWith("/") ? `${directory}${program}` : `${directory}/${program}`;
		if (executable(candidate)) return candidate;
	}
	return undefined;
}

/** What this machine can enforce, before anything is run. */
export function findSandbox(options: DetectOptions = {}): SandboxAvailability {
	const platform = options.platform ?? process.platform;
	const executable = options.executable ?? isExecutable;
	if (platform === "darwin") {
		return executable(SEATBELT)
			? { kind: "seatbelt", program: SEATBELT }
			: { kind: "none", reason: `${SEATBELT} is missing, so macOS cannot sandbox a command` };
	}
	if (platform === "linux") {
		const program = which("bwrap", options.env ?? process.env, executable);
		return program === undefined
			? { kind: "none", reason: "bubblewrap (bwrap) is not on PATH; install it to sandbox a command" }
			: { kind: "bwrap", program };
	}
	return { kind: "none", reason: `${platform} has no sandbox a Node process can enforce` };
}

export interface ProbeOptions {
	timeoutMs?: number;
	/** Runs a program to completion. Default: `child_process.execFile`. */
	run?: (program: string, args: readonly string[]) => Promise<{ code: number | null; stderr: string }>;
}

function execFileOutcome(program: string, args: readonly string[], timeoutMs: number): Promise<{ code: number | null; stderr: string }> {
	return new Promise((done) => {
		execFile(program, [...args], { timeout: timeoutMs, windowsHide: true }, (error, _stdout, stderr) => {
			const code: unknown = error === null ? 0 : (error as { code?: unknown }).code;
			done({
				code: typeof code === "number" ? code : null,
				stderr: error === null ? String(stderr) : `${String(stderr)}${error.message}`,
			});
		});
	});
}

/**
 * An installed sandbox can still refuse to start — bubblewrap needs unprivileged user namespaces,
 * which some kernels turn off — so it is asked to run nothing before a run trusts it.
 */
export async function probeSandbox(
	availability: SandboxAvailability,
	options: ProbeOptions = {},
): Promise<SandboxAvailability> {
	if (availability.kind === "none" || availability.program === undefined) return availability;
	const plan = planSandbox({ mode: "required", cwd: "/", policy: { writable: [], network: false } }, availability);
	const spec = sandboxedShell(plan, SHELL, "exit 0");
	const run = options.run ?? ((program, args) => execFileOutcome(program, args, options.timeoutMs ?? 5000));
	let outcome: { code: number | null; stderr: string };
	try {
		outcome = await run(spec.file, spec.args);
	} catch (error) {
		outcome = { code: null, stderr: error instanceof Error ? error.message : String(error) };
	}
	if (outcome.code === 0) return availability;
	const detail = outcome.stderr.trim().split("\n").at(-1) ?? `exit code ${outcome.code ?? "null"}`;
	return { kind: "none", reason: `${availability.program} refused to start a sandbox: ${detail}` };
}

/**
 * A profile in the language `sandbox-exec` reads: deny everything, then allow what a command needs
 * to run at all. Reads stay open — a build reads the toolchain and the user's configuration — while
 * writes are the paths the policy names.
 */
export function seatbeltProfile(policy: SandboxPolicy): string {
	return [
		"(version 1)",
		"(deny default)",
		"(allow process*)",
		"(allow signal (target same-sandbox))",
		"(allow sysctl-read)",
		// Without this a process cannot resolve a name, which reads as a network failure rather than a policy one.
		"(allow mach-lookup)",
		"(allow file-read*)",
		"(allow file-ioctl)",
		'(allow file-write* (subpath "/dev"))',
		...policy.writable.map((path) => `(allow file-write* (subpath ${JSON.stringify(path)}))`),
		policy.network ? "(allow network*)" : "(deny network*)",
	].join("\n");
}

/**
 * Bubblewrap's mounts: the whole filesystem read-only, a fresh `/dev` and `/proc`, and a writable
 * bind for every path the policy names. Later options overlay earlier ones.
 */
export function bwrapArguments(policy: SandboxPolicy, cwd: string): string[] {
	const args = ["--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
	for (const path of policy.writable) args.push("--bind", path, path);
	if (!policy.network) args.push("--unshare-net");
	args.push("--chdir", cwd, "--");
	return args;
}

/** How a command is wrapped, or why it is not. Throws when the mode demands a sandbox this machine lacks. */
export function planSandbox(request: SandboxRequest, availability: SandboxAvailability): SandboxPlan {
	if (request.mode === "off") return { kind: "none", args: [], reason: "sandboxing is off" };
	if (availability.kind === "none" || availability.program === undefined) {
		const reason = availability.reason ?? "no sandbox is available on this machine";
		if (request.mode === "required") throw new SandboxUnavailableError(`a sandbox is required, but ${reason}`);
		return { kind: "none", args: [], reason };
	}
	return availability.kind === "seatbelt"
		? { kind: "seatbelt", program: availability.program, args: ["-p", seatbeltProfile(request.policy)] }
		: { kind: "bwrap", program: availability.program, args: bwrapArguments(request.policy, request.cwd) };
}

/** The program and arguments that run one shell command under a plan. */
export function sandboxedShell(
	plan: SandboxPlan,
	shell: string,
	command: string,
): { file: string; args: string[] } {
	if (plan.kind === "none" || plan.program === undefined) return { file: shell, args: ["-c", command] };
	return { file: plan.program, args: [...plan.args, shell, "-c", command] };
}

export interface PolicyInput {
	/** The directory the run works in. */
	workspace: string;
	/** Whether the workspace itself may be written. */
	writeWorkspace: boolean;
	/** Whether a command may reach the network. */
	network: boolean;
	/** More directories a command may write, such as a repository's git directory. */
	extraWritable?: readonly string[];
	/** Temporary directories a command may write. Default: the system temp directory and `/tmp`. */
	tempDirs?: readonly string[];
}

/**
 * A policy keeps the temporary directories writable even when the workspace is not: compilers and
 * package managers write there whatever they are asked to build.
 */
export function sandboxPolicy(input: PolicyInput): SandboxPolicy {
	const writable = [
		...(input.tempDirs ?? [tmpdir(), "/tmp"]),
		...(input.writeWorkspace ? [input.workspace, ...(input.extraWritable ?? [])] : []),
	];
	return { writable: [...new Set(writable)], network: input.network };
}
