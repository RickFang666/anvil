/**
 * Installing an outside agent. A preset that installs with a single command carries it, and Anvil
 * runs it as a child process so the installer's own output reaches the terminal unfiltered.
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

export async function installOutsideAgent(
	preset: Pick<OutsideAgentPreset, "installCommand">,
): Promise<InstallOutcome> {
	const install = preset.installCommand;
	if (install === undefined) return { ok: false, reason: "no-installer" };

	let child;
	try {
		child = spawnProgram(install.command, install.args, { stdio: "inherit", windowsHide: true });
	} catch (error) {
		return { ok: false, reason: "start-failed", error: errorText(error) };
	}
	// A command that is not there fails asynchronously on every platform, so the error is an event.
	return await new Promise<InstallOutcome>((resolveOutcome) => {
		child.once("error", (error) => resolveOutcome({ ok: false, reason: "start-failed", error: errorText(error) }));
		child.once("exit", (exitCode) =>
			resolveOutcome(exitCode === 0 ? { ok: true } : { ok: false, reason: "failed", exitCode }),
		);
	});
}
