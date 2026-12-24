/**
 * Installing an outside agent, and signing in to one. A preset that does either with a single
 * command carries it, and Anvil runs it as a child process so the program's own output — and the
 * browser or device flow it opens — reaches the terminal unfiltered.
 */

import { errorText } from "./connection.ts";
import type { OutsideAgentPreset } from "./registry.ts";
import { spawnProgram } from "./spawn.ts";

export type InstallOutcome =
	| { ok: true }
	/** The agent cannot be installed by one command; its preset says how to install it by hand. */
	| { ok: false; reason: "no-installer" }
	| { ok: false; reason: "start-failed"; error: string }
	| { ok: false; reason: "failed"; exitCode: number | null };

export type SignInOutcome =
	| { ok: true }
	/** The agent cannot be signed in to by one command; its preset says how to do it by hand. */
	| { ok: false; reason: "no-command" }
	| { ok: false; reason: "start-failed"; error: string }
	| { ok: false; reason: "failed"; exitCode: number | null };

type CommandOutcome =
	| { ok: true }
	| { ok: false; reason: "start-failed"; error: string }
	| { ok: false; reason: "failed"; exitCode: number | null };

async function runCommand(command: string, args: readonly string[]): Promise<CommandOutcome> {
	let child;
	try {
		child = spawnProgram(command, args, { stdio: "inherit", windowsHide: true });
	} catch (error) {
		return { ok: false, reason: "start-failed", error: errorText(error) };
	}
	// A command that is not there fails asynchronously on every platform, so the error is an event.
	return await new Promise<CommandOutcome>((resolveOutcome) => {
		child.once("error", (error) => resolveOutcome({ ok: false, reason: "start-failed", error: errorText(error) }));
		child.once("exit", (exitCode) =>
			resolveOutcome(exitCode === 0 ? { ok: true } : { ok: false, reason: "failed", exitCode }),
		);
	});
}

export async function installOutsideAgent(
	preset: Pick<OutsideAgentPreset, "installCommand">,
): Promise<InstallOutcome> {
	const install = preset.installCommand;
	if (install === undefined) return { ok: false, reason: "no-installer" };
	return await runCommand(install.command, install.args);
}

/** Run the preset's sign-in with the terminal in the user's hands; the agent owns the interaction. */
export async function signInToOutsideAgent(
	preset: Pick<OutsideAgentPreset, "signInCommand">,
): Promise<SignInOutcome> {
	const signIn = preset.signInCommand;
	if (signIn === undefined) return { ok: false, reason: "no-command" };
	return await runCommand(signIn.command, signIn.args);
}
