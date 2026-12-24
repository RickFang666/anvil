/**
 * An outside agent's process and the ACP connection to it. Started here, stopped here, and never
 * left running once the delegation or the check that started it is over.
 */

import type { OutsideAgentConfig } from "./agents.ts";
import { type AcpConnection, type AcpHandlers, errorText, serveAcp } from "./connection.ts";
import { spawnProgram } from "./spawn.ts";

/** How long a finished or cancelled agent gets to exit before it is killed. */
export const GRACE_MS = 2000;
const STDERR_LIMIT = 8 * 1024;

export interface AgentProcess {
	readonly connection: AcpConnection;
	/** What the agent wrote to stderr, up to a limit. */
	stderr(): string;
	/** Whether the process is still running. */
	alive(): boolean;
	/** Kills the process without waiting for it. */
	kill(): void;
	/** Closes the connection and makes sure the process is gone. */
	stop(): Promise<void>;
}

export interface StartAgentOptions {
	agent: OutsideAgentConfig;
	cwd: string;
	handlers: AcpHandlers;
	logger?: (message: string) => void;
}

export async function startAgentProcess(input: StartAgentOptions): Promise<AgentProcess> {
	const log = input.logger ?? (() => {});
	const child = spawnProgram(input.agent.command, input.agent.args ?? [], {
		cwd: input.cwd,
		env: { ...process.env, ...input.agent.env },
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	// An agent that dies mid-conversation must not take the run down with an unhandled stream error.
	child.stdin.on("error", () => {});

	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => {
		if (stderr.length >= STDERR_LIMIT) return;
		stderr += chunk;
		for (const line of chunk.split("\n")) {
			if (line.trim() !== "") log(`[${input.agent.command}] ${line.trim()}`);
		}
	});

	let spawned = false;
	const started = new Promise<void>((resolveStarted, rejectStarted) => {
		child.once("spawn", () => {
			spawned = true;
			resolveStarted();
		});
		child.once("error", (error) => rejectStarted(error));
	});

	let connection: AcpConnection | undefined;
	const server = serveAcp({
		input: child.stdout,
		output: child.stdin,
		create: (created) => {
			connection = created;
			return input.handlers;
		},
		logger: (message) => log(`[acp] ${message}`),
	});
	server.done.catch(() => undefined);

	const alive = (): boolean => spawned && child.exitCode === null && child.signalCode === null;
	const kill = (): void => {
		if (alive()) child.kill();
	};
	const stop = async (): Promise<void> => {
		if (!alive()) return;
		child.stdin.end();
		const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
		const timer = setTimeout(kill, GRACE_MS);
		await Promise.race([exited, new Promise<void>((resolveExit) => setTimeout(resolveExit, GRACE_MS * 2))]);
		clearTimeout(timer);
		if (alive()) child.kill("SIGKILL");
	};

	try {
		await started;
	} catch (error) {
		throw new Error(`could not start ${input.agent.command}: ${errorText(error)}`);
	}
	return { connection: connection as AcpConnection, stderr: () => stderr, alive, kill, stop };
}
