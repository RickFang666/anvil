/**
 * MCP server configuration. The file layout follows the convention other agents already use, so a
 * `mcpServers` block can be copied from a Claude or Codex configuration as is:
 *
 * ```json
 * { "mcpServers": { "docs": { "command": "docs-mcp", "args": ["--stdio"] } } }
 * ```
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ConnectOptions, connectHttp, connectStdio, type McpClient } from "./client.ts";
import { errorText } from "./jsonrpc.ts";

export interface McpServerConfig {
	name: string;
	/** A stdio server: the command to spawn. */
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	/** An HTTP server: the endpoint that accepts JSON-RPC over POST. */
	url?: string;
	headers?: Record<string, string>;
}

export interface LoadMcpConfigOptions {
	cwd: string;
	/** Default: `~/.anvil/mcp.json`. */
	userFile?: string;
	/** Default: `<cwd>/.anvil/mcp.json`. */
	projectFile?: string;
}

export interface LoadedMcpConfig {
	servers: McpServerConfig[];
	/** Everything a configuration file got wrong, one line each. */
	failures: string[];
}

function isStringRecord(value: unknown): value is Record<string, string> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	return Object.values(value).every((entry) => typeof entry === "string");
}

async function readServers(file: string, servers: Map<string, McpServerConfig>, failures: string[]): Promise<void> {
	let text: string;
	try {
		text = await readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(`${file}: ${errorText(error)}`);
		return;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		failures.push(`${file}: ${errorText(error)}`);
		return;
	}

	const entries = (parsed as { mcpServers?: unknown } | null)?.mcpServers;
	if (entries === null || typeof entries !== "object" || Array.isArray(entries)) {
		failures.push(`${file}: expected an object under "mcpServers"`);
		return;
	}

	for (const [name, value] of Object.entries(entries as Record<string, unknown>)) {
		if (value === null || typeof value !== "object" || Array.isArray(value)) {
			failures.push(`${file}: server "${name}" is not an object`);
			continue;
		}
		const config = value as Record<string, unknown>;
		const hasCommand = typeof config.command === "string";
		const hasUrl = typeof config.url === "string";
		if (!hasCommand && !hasUrl) {
			failures.push(`${file}: server "${name}" needs a command or a url`);
			continue;
		}
		servers.set(name, {
			name,
			...(hasCommand ? { command: config.command as string } : {}),
			...(Array.isArray(config.args) ? { args: config.args.map(String) } : {}),
			...(isStringRecord(config.env) ? { env: config.env } : {}),
			...(typeof config.cwd === "string" ? { cwd: config.cwd } : {}),
			...(hasUrl ? { url: config.url as string } : {}),
			...(isStringRecord(config.headers) ? { headers: config.headers } : {}),
		});
	}
}

/** Reads the user's file first, then the project's, so a project entry wins by name. */
export async function loadMcpConfig(options: LoadMcpConfigOptions): Promise<LoadedMcpConfig> {
	const servers = new Map<string, McpServerConfig>();
	const failures: string[] = [];
	await readServers(options.userFile ?? join(homedir(), ".anvil", "mcp.json"), servers, failures);
	await readServers(options.projectFile ?? join(options.cwd, ".anvil", "mcp.json"), servers, failures);
	return { servers: [...servers.values()], failures };
}

export async function connectMcpServer(config: McpServerConfig, options: ConnectOptions = {}): Promise<McpClient> {
	if (config.command !== undefined) {
		return connectStdio(
			config.name,
			{
				command: config.command,
				...(config.args === undefined ? {} : { args: config.args }),
				...(config.env === undefined ? {} : { env: config.env }),
				...(config.cwd === undefined ? {} : { cwd: config.cwd }),
			},
			options,
		);
	}
	if (config.url !== undefined) {
		return connectHttp(
			config.name,
			{ url: config.url, ...(config.headers === undefined ? {} : { headers: config.headers }) },
			options,
		);
	}
	throw new Error(`mcp server "${config.name}" has neither a command nor a url`);
}
