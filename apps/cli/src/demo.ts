/**
 * A whole turn with no key and no configuration: a scripted upstream stands in for a provider, so
 * `anvil demo` shows the gateway, the agent loop, the workspace tools and the session file working
 * together in a directory of its own.
 */

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayState, startGateway, type GatewayAccount } from "@anvil-agent/gateway";
import { runPrompt } from "@anvil-agent/server";

const WRITE_ARGS = { path: "hello.ts", content: 'export const hello = "world";\n' };
const READ_ARGS = { path: "hello.ts" };
const ANSWER = "Created hello.ts and read it back.";

function frame(event: string, data: unknown): string {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function stream(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function started(id: string): string {
	return frame("message_start", {
		type: "message_start",
		message: { id, type: "message", role: "assistant", model: "demo", content: [], usage: { input_tokens: 10, output_tokens: 0 } },
	});
}

function toolStream(name: string, args: unknown): Response {
	return stream([
		started(`msg_demo_${name}`),
		frame("content_block_start", {
			type: "content_block_start",
			index: 0,
			content_block: { type: "tool_use", id: `toolu_demo_${name}`, name, input: {} },
		}),
		frame("content_block_delta", {
			type: "content_block_delta",
			index: 0,
			delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
		}),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", {
			type: "message_delta",
			delta: { stop_reason: "tool_use", stop_sequence: null },
			usage: { output_tokens: 20 },
		}),
		frame("message_stop", { type: "message_stop" }),
	]);
}

function textStream(text: string): Response {
	return stream([
		started("msg_demo_answer"),
		frame("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
		frame("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
		frame("content_block_stop", { type: "content_block_stop", index: 0 }),
		frame("message_delta", {
			type: "message_delta",
			delta: { stop_reason: "end_turn", stop_sequence: null },
			usage: { output_tokens: 20 },
		}),
		frame("message_stop", { type: "message_stop" }),
	]);
}

/** How many tool results the request carries, which is where the script is in the turn. */
function toolResults(body: unknown): number {
	let count = 0;
	const messages = (body as { messages?: unknown }).messages;
	if (!Array.isArray(messages)) return count;
	for (const message of messages) {
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const block of content) if ((block as { type?: unknown }).type === "tool_result") count++;
	}
	return count;
}

/** The upstream a demo talks to: write hello.ts, read it back, then answer. */
function demoUpstream(): typeof globalThis.fetch {
	return async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown };
		if (!Array.isArray(body.tools) || body.tools.length === 0) return textStream(ANSWER);
		const done = toolResults(body);
		if (done === 0) return toolStream("write", WRITE_ARGS);
		if (done === 1) return toolStream("read", READ_ARGS);
		return textStream(ANSWER);
	};
}

export async function runDemo(): Promise<void> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-demo-"));
	const account: GatewayAccount = {
		id: "demo",
		provider: "demo",
		protocol: "anthropic-messages",
		baseUrl: "http://demo.invalid",
		apiKey: "demo",
		models: ["demo"],
	};
	const gateway = await startGateway({
		port: 0,
		accounts: [account],
		state: new GatewayState(),
		fetch: demoUpstream(),
	});
	try {
		console.log("[demo] no key and no configuration: a scripted upstream stands in for a provider");
		console.log(`[demo] gateway ${gateway.url}, workspace ${cwd}`);
		const result = await runPrompt({
			cwd,
			prompt: "Create hello.ts, read it back, and say what it holds.",
			gatewayUrl: gateway.url,
			model: "demo",
			permissionMode: "full-access",
			tools: ["read", "write"],
			memory: false,
			skills: false,
			extensions: false,
			web: false,
			mcp: false,
			codemode: false,
			todos: false,
			ask: false,
			delegate: false,
			hooks: false,
			lsp: false,
			onTextDelta: (delta) => process.stdout.write(delta),
			onEvent: (event) => {
				if (event.type === "tool_execution_start") console.log(`[demo] tool: ${event.toolName}`);
				if (event.type === "tool_execution_end" && event.isError) console.log(`[demo] tool: ${event.toolName} failed`);
			},
		});
		console.log(`\n[demo] session ${result.sessionId} -> ${result.sessionFile}`);
		console.log(`[demo] tokens: ${result.usage.totalTokens} (in ${result.usage.input}, out ${result.usage.output})`);
		console.log(`[demo] the workspace stays at ${cwd}; delete it when you are done`);
		console.log("[demo] next: anvil gateway --upstream <a provider's base url>, then anvil chat or anvil ui");
		if (result.error !== undefined) {
			console.error(`[demo] error: ${result.error}`);
			process.exitCode = 1;
		}
	} finally {
		gateway.server.closeAllConnections();
		await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
	}
}
