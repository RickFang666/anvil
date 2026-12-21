#!/usr/bin/env node
import { resolve } from "node:path";
import { defaultAccounts, startGateway } from "@anvil/gateway";
import { runPrompt } from "@anvil/server";

const USAGE = `anvil - agent kernel with a protocol-translating model gateway

Usage:
  anvil gateway [--port 8787] [--host 127.0.0.1] [--upstream http://127.0.0.1:8799]
  anvil run --cwd <dir> --prompt "<text>" [--gateway http://127.0.0.1:8787]
              [--model mock-anthropic] [--protocol anthropic-messages|openai-chat-completions]
              [--session-dir <dir>] [--no-memory] [--no-skills] [--no-extensions] [--no-codemode]
`;

function parseArgs(argv: readonly string[]): { command: string | undefined; flags: Record<string, string> } {
	const flags: Record<string, string> = {};
	let command: string | undefined;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg.startsWith("--")) {
			const next = argv[index + 1];
			if (next === undefined || next.startsWith("--")) {
				flags[arg.slice(2)] = "true";
			} else {
				flags[arg.slice(2)] = next;
				index++;
			}
			continue;
		}
		if (command === undefined) command = arg;
	}
	return { command, flags };
}

async function gateway(flags: Record<string, string>): Promise<void> {
	const port = Number(flags.port ?? "8787");
	if (!Number.isInteger(port) || port < 0) throw new Error(`invalid --port ${flags.port}`);
	const upstream = flags.upstream ?? "http://127.0.0.1:8799";
	const accounts = defaultAccounts(upstream);
	const { url } = await startGateway({
		port,
		...(flags.host === undefined ? {} : { host: flags.host }),
		accounts,
		logger: (message) => console.log(`[gateway] ${message}`),
	});
	console.log(`[gateway] listening on ${url}, upstream ${upstream}`);
	console.log(`[gateway] accounts: ${accounts.map((account) => `${account.id} (${account.protocol})`).join(", ")}`);
}

async function run(flags: Record<string, string>): Promise<void> {
	const prompt = flags.prompt;
	if (prompt === undefined || prompt === "true") throw new Error("--prompt is required");
	const protocol = flags.protocol;
	if (
		protocol !== undefined &&
		protocol !== "anthropic-messages" &&
		protocol !== "openai-chat-completions"
	) {
		throw new Error(`unknown --protocol ${protocol}`);
	}
	const cwd = resolve(flags.cwd ?? process.cwd());
	const result = await runPrompt({
		cwd,
		prompt,
		gatewayUrl: flags.gateway ?? "http://127.0.0.1:8787",
		model: flags.model ?? "mock-anthropic",
		...(protocol === undefined ? {} : { protocol }),
		...(flags["session-dir"] === undefined ? {} : { sessionDir: resolve(flags["session-dir"]) }),
		...(flags["no-memory"] === "true" ? { memory: false } : {}),
		...(flags["no-skills"] === "true" ? { skills: false } : {}),
		...(flags["no-extensions"] === "true" ? { extensions: false } : {}),
		...(flags["no-codemode"] === "true" ? { codemode: false } : {}),
		onTextDelta: (delta) => process.stdout.write(delta),
		onEvent: (event) => {
			if (event.type === "tool_execution_start") console.error(`[tool] ${event.toolName}`);
			if (event.type === "tool_execution_end" && event.isError) {
				console.error(`[tool] ${event.toolName} failed`);
			}
		},
	});
	console.log(`\n[anvil] session ${result.sessionId} -> ${result.sessionFile}`);
	if (result.memoryFiles.length > 0) console.error(`[anvil] memory: ${result.memoryFiles.join(", ")}`);
	if (result.skills.length > 0) console.error(`[anvil] skills: ${result.skills.join(", ")}`);
	if (result.extensions.length > 0) console.error(`[anvil] extensions: ${result.extensions.join(", ")}`);
	for (const failure of result.extensionFailures) console.error(`[anvil] extension problem: ${failure}`);
	console.log(`[anvil] stop reason: ${result.stopReason}`);
	if (result.error !== undefined) {
		console.error(`[anvil] error: ${result.error}`);
		process.exitCode = 1;
	}
}

const { command, flags } = parseArgs(process.argv.slice(2));

if (command === undefined || command === "help" || flags.help === "true") {
	console.log(USAGE);
	process.exitCode = command === undefined ? 1 : 0;
} else if (command === "gateway") {
	await gateway(flags);
} else if (command === "run") {
	await run(flags);
} else {
	console.error(`unknown command: ${command}\n\n${USAGE}`);
	process.exitCode = 1;
}
