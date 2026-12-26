/**
 * A whole turn with no key and no configuration: a scripted upstream stands in for a provider, so
 * `anvil demo` shows the gateway, the agent loop, the workspace tools and the session file working
 * together in a directory of its own. Two pooled accounts sit behind the gateway: the first answers
 * HTTP 429 on its first request, the gateway benches it and fails over to the second, and the turn
 * carries on there, so the pool and the usage ledger show the failover with no key at all.
 */

import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GatewayState, startGateway, type GatewayAccount, type UsageSnapshot } from "@anvil-agent/gateway";
import { runPrompt } from "@anvil-agent/server";
import { startUi, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const WRITE_ARGS = { path: "hello.ts", content: 'export const hello = "world";\n' };
const READ_ARGS = { path: "hello.ts" };
const ANSWER = "Created hello.ts and read it back.";

const FIRST_ACCOUNT = "acct-a";
const SECOND_ACCOUNT = "acct-b";
/**
 * How long the first account stays benched after its 429. Nothing waits on it: the gateway moves the
 * request to the second account at once. It is long enough that the pool still shows the account
 * cooling when the console is opened.
 */
const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

/** The two accounts the demo gateway pools. Their hosts only tell the scripted upstream which account a request is for. */
const DEMO_ACCOUNTS: readonly GatewayAccount[] = [
	{
		id: FIRST_ACCOUNT,
		provider: "demo",
		protocol: "anthropic-messages",
		baseUrl: "http://demo-a.invalid",
		apiKey: "demo-a",
		models: ["demo"],
	},
	{
		id: SECOND_ACCOUNT,
		provider: "demo",
		protocol: "anthropic-messages",
		baseUrl: "http://demo-b.invalid",
		apiKey: "demo-b",
		models: ["demo"],
	},
];

const DEMO_HOSTS: Readonly<Record<string, string>> = {
	"demo-a.invalid": FIRST_ACCOUNT,
	"demo-b.invalid": SECOND_ACCOUNT,
};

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

function requestUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
	return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

/**
 * The upstream a demo talks to: the first account answers HTTP 429 on its first request, and the
 * request the gateway fails over with lands on the second account; there the script writes hello.ts,
 * reads it back and answers. `onFailover` hears about the switch the moment the second account is asked.
 */
function demoUpstream(onFailover: (from: string, to: string, status: number) => void): typeof globalThis.fetch {
	let limited = false;
	let failed: { account: string; status: number } | undefined;
	return async (input, init) => {
		const account = DEMO_HOSTS[new URL(requestUrl(input)).hostname];
		if (failed !== undefined) {
			const previous = failed;
			failed = undefined;
			if (account !== undefined && account !== previous.account) onFailover(previous.account, account, previous.status);
		}
		if (account === FIRST_ACCOUNT && !limited) {
			limited = true;
			failed = { account, status: 429 };
			return new Response(
				JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "the demo's first account is rate limited" } }),
				{
					status: 429,
					headers: { "content-type": "application/json", "retry-after": String(RATE_LIMIT_RETRY_AFTER_SECONDS) },
				},
			);
		}
		const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown };
		if (!Array.isArray(body.tools) || body.tools.length === 0) return textStream(ANSWER);
		const done = toolResults(body);
		if (done === 0) return toolStream("write", WRITE_ARGS);
		if (done === 1) return toolStream("read", READ_ARGS);
		return textStream(ANSWER);
	};
}

/** What the gateway's usage ledger counted, per account, in one line: the failed attempt and the turn that followed. */
async function demoLedger(url: string): Promise<string | undefined> {
	try {
		const response = await fetch(`${url}/usage`);
		if (!response.ok) return undefined;
		const snapshot = (await response.json()) as UsageSnapshot;
		if (snapshot.entries.length === 0) return undefined;
		const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
		return snapshot.entries
			.map((entry) => {
				const parts = [
					...(entry.requests === 0 ? [] : [plural(entry.requests, "request")]),
					...(entry.failures === 0 ? [] : [plural(entry.failures, "failure")]),
					...(entry.totalTokens === 0 ? [] : [plural(entry.totalTokens, "token")]),
				];
				return `${entry.accountId}: ${parts.join(", ")}`;
			})
			.join("; ");
	} catch {
		// The ledger is a bonus line; a demo that ran its turn must not fail for it.
		return undefined;
	}
}

/** Opens a URL in the machine's browser; a machine with no browser is not a reason for the demo to fail. */
function openInBrowser(url: string): void {
	const [command, args] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["cmd", ["/c", "start", "", url]]
				: ["xdg-open", [url]];
	try {
		const child = spawn(command, args, { stdio: "ignore", detached: true });
		child.on("error", () => {});
		child.unref();
	} catch {
		// Ignored on purpose: the URL is printed either way.
	}
}

/** Stays up until the person at the terminal stops the demo. */
function waitForInterrupt(): Promise<void> {
	return new Promise((resolve) => {
		const stop = (): void => {
			process.off("SIGINT", stop);
			process.off("SIGTERM", stop);
			resolve();
		};
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
	});
}

export async function runDemo(flags: Record<string, string> = {}): Promise<void> {
	const ui = flags.ui === "true";
	const open = flags.open === "true";
	const port = Number(flags.port ?? "8788");
	if (ui && (!Number.isInteger(port) || port < 0)) throw new Error(`invalid --port ${flags.port}`);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-demo-"));
	const gateway = await startGateway({
		port: 0,
		accounts: [...DEMO_ACCOUNTS],
		state: new GatewayState(),
		fetch: demoUpstream((from, to, status) => {
			console.log(`[demo] account ${from} answered ${status}; failed over to ${to}`);
		}),
	});
	let uiServer: UiServer | undefined;
	try {
		console.log("[demo] no key and no configuration: a scripted upstream stands in for a provider");
		console.log(`[demo] gateway ${gateway.url}, workspace ${cwd}`);
		console.log(`[demo] pooled accounts: ${FIRST_ACCOUNT} (answers HTTP 429 once) and ${SECOND_ACCOUNT} (takes the failover)`);
		const runOptions: UiRunOptions = {
			cwd,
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
		};
		const result = await runPrompt({
			...runOptions,
			prompt: "Create hello.ts, read it back, and say what it holds.",
			onTextDelta: (delta) => process.stdout.write(delta),
			onEvent: (event) => {
				if (event.type === "tool_execution_start") console.log(`[demo] tool: ${event.toolName}`);
				if (event.type === "tool_execution_end" && event.isError) console.log(`[demo] tool: ${event.toolName} failed`);
			},
		});
		console.log(`\n[demo] session ${result.sessionId} -> ${result.sessionFile}`);
		console.log(`[demo] tokens: ${result.usage.totalTokens} (in ${result.usage.input}, out ${result.usage.output})`);
		const ledger = await demoLedger(gateway.url);
		if (ledger !== undefined) console.log(`[demo] ledger: ${ledger}`);
		console.log(`[demo] the workspace stays at ${cwd}; delete it when you are done`);
		if (result.error !== undefined) {
			console.error(`[demo] error: ${result.error}`);
			process.exitCode = 1;
			return;
		}
		if (!ui) {
			console.log("[demo] next: anvil gateway --upstream <a provider's base url>, then anvil chat or anvil ui");
			return;
		}
		uiServer = await startUi({
			run: runOptions,
			port,
			demo: true,
			...(flags.host === undefined ? {} : { host: flags.host }),
			...(flags.token === undefined ? {} : { token: flags.token }),
		});
		const sessionUrl = `${uiServer.url}/app/?session=${encodeURIComponent(result.sessionId)}`;
		console.log(`[demo] ui ${sessionUrl} (Ctrl+C to stop)`);
		if (open) openInBrowser(sessionUrl);
		await waitForInterrupt();
	} finally {
		if (uiServer !== undefined) await uiServer.close();
		gateway.server.closeAllConnections();
		await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
	}
}
