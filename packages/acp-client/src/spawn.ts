/**
 * Starting a program that may be a Windows shim. Installers put `.cmd` wrappers on the PATH, and
 * Node refuses to start one without a shell, so a command that resolves to a wrapper goes through
 * cmd.exe — with its arguments quoted here, because cmd.exe would otherwise split them on spaces.
 */

import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

const SHIM = /\.(cmd|bat)$/i;
/** Characters cmd.exe reinterprets; nothing carrying one can be handed to it as an argument. */
const UNSAFE = /["%^&|<>\r\n]/;

/** The file a command names on this machine, the way a shell finds it. */
function resolveOnWindows(command: string, env: NodeJS.ProcessEnv): string | undefined {
	if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
		return existsSync(command) ? command : undefined;
	}
	const extensions = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((part) => part !== "");
	for (const directory of (env.PATH ?? "").split(delimiter)) {
		if (directory === "") continue;
		for (const extension of ["", ...extensions]) {
			const candidate = join(directory, `${command}${extension}`);
			if (existsSync(candidate)) return candidate;
		}
	}
	return undefined;
}

/** Every caller pipes stdout and stderr, so those streams are there to read and write. */
export function spawnProgram(
	command: string,
	args: readonly string[],
	options: SpawnOptions,
): ChildProcessWithoutNullStreams {
	if (process.platform !== "win32") return spawn(command, [...args], options) as ChildProcessWithoutNullStreams;
	const resolved = resolveOnWindows(command, options.env ?? process.env);
	if (resolved === undefined || !SHIM.test(resolved)) {
		return spawn(command, [...args], options) as ChildProcessWithoutNullStreams;
	}
	const unsafe = [resolved, ...args].find((part) => UNSAFE.test(part));
	if (unsafe !== undefined) {
		throw new Error(`cannot start ${command} through cmd.exe: "${unsafe}" holds a character cmd.exe reinterprets`);
	}
	const quote = (part: string): string => (/\s/.test(part) ? `"${part}"` : part);
	return spawn(quote(resolved), args.map(quote), { ...options, shell: true }) as ChildProcessWithoutNullStreams;
}
