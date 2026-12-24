/**
 * Language servers: the programs a run may ask for diagnostics. Each one speaks LSP on stdio, so
 * all the configuration says is how to start it and which files it answers for.
 */

export interface LspServerConfig {
	/** The program to start. It has to speak LSP on stdio. */
	command: string;
	args?: string[];
	/** Environment variables added to the ones this process already has. */
	env?: Record<string, string>;
	/**
	 * File extensions this server answers for, such as `[".ts", ".tsx"]`. Without it the server is
	 * asked about every file, and it decides what it can say about the file's language.
	 */
	extensions?: string[];
}

const SERVER_FIELDS = ["command", "args", "env", "extensions"];

/** One `lsp` setting into language servers, or an error that says what is wrong with it. */
export function parseLspServers(value: unknown): Record<string, LspServerConfig> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("an object that maps a server name to the command that starts it");
	}
	const servers: Record<string, LspServerConfig> = {};
	for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
		const at = `server "${name}"`;
		if (name.trim() === "") throw new Error("server names must not be blank");
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			throw new Error(`${at} must be an object`);
		}
		const record = entry as Record<string, unknown>;
		for (const key of Object.keys(record)) {
			if (!SERVER_FIELDS.includes(key)) throw new Error(`${at} has an unknown field "${key}"`);
		}
		if (typeof record.command !== "string" || record.command.trim() === "") {
			throw new Error(`${at}: "command" must be a program to start`);
		}
		const server: LspServerConfig = { command: record.command };
		if (record.args !== undefined) {
			if (!Array.isArray(record.args) || record.args.some((arg) => typeof arg !== "string")) {
				throw new Error(`${at}: "args" must be a list of strings`);
			}
			server.args = [...(record.args as string[])];
		}
		if (record.env !== undefined) {
			if (typeof record.env !== "object" || record.env === null || Array.isArray(record.env)) {
				throw new Error(`${at}: "env" must be an object of variable names and values`);
			}
			const env: Record<string, string> = {};
			for (const [variable, contents] of Object.entries(record.env as Record<string, unknown>)) {
				if (typeof contents !== "string") throw new Error(`${at}: "env.${variable}" must be a string`);
				env[variable] = contents;
			}
			server.env = env;
		}
		if (record.extensions !== undefined) {
			if (!Array.isArray(record.extensions) || record.extensions.some((extension) => typeof extension !== "string")) {
				throw new Error(`${at}: "extensions" must be a list of file extensions such as ".ts"`);
			}
			const extensions = (record.extensions as string[]).map((extension) => extension.toLowerCase());
			for (const extension of extensions) {
				if (!/^\.[^./\\]+$/.test(extension)) {
					throw new Error(`${at}: "extensions" must be a list of file extensions such as ".ts"`);
				}
			}
			server.extensions = extensions;
		}
		servers[name] = server;
	}
	return servers;
}

/** Whether a server answers for a file: always, when it names no extensions. */
export function handles(server: LspServerConfig, path: string): boolean {
	if (server.extensions === undefined) return true;
	const dot = path.lastIndexOf(".");
	if (dot < 0) return false;
	return server.extensions.includes(path.slice(dot).toLowerCase());
}
