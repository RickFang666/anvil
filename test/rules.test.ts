import { createServer, type Server } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import type { ApprovalRequest, PermissionMode, PolicyRule } from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
	);
});

function sse(frames: string[]): Response {
	return new Response(frames.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function textStream(text: string): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

/** One turn that asks for a write of `hello.ts`; every later turn answers with text. */
function writeStream(): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"write","input":{}}}\n\n',
		'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"hello.ts\\",\\"content\\":\\"hi\\"}"}}\n\n',
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

async function startTestGateway(reply: (turns: number) => Response, seen: unknown[]): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		seen.push(body);
		const turns = (body.messages ?? []).filter((message) => message.role === "user").length;
		return reply(turns);
	};
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: fetchFn,
		state: new GatewayState(),
	});
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

interface RunInput {
	rules: PolicyRule[];
	mode?: PermissionMode;
	approve?: (request: ApprovalRequest) => "allow" | "deny";
}

async function runWith(input: RunInput): Promise<{
	cwd: string;
	result: Awaited<ReturnType<typeof runPrompt>>;
	events: DomainEvent[];
	seen: unknown[];
	requests: ApprovalRequest[];
}> {
	const seen: unknown[] = [];
	const requests: ApprovalRequest[] = [];
	const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()), seen);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-rules-run-"));
	const events: DomainEvent[] = [];
	const result = await runPrompt({
		cwd,
		prompt: "create hello.ts",
		gatewayUrl,
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
		retry: false,
		rules: input.rules,
		...(input.mode === undefined ? {} : { permissionMode: input.mode }),
		...(input.approve === undefined
			? {}
			: {
					onApproval: (request: ApprovalRequest) => {
						requests.push(request);
						return input.approve?.(request) ?? "deny";
					},
				}),
		onDomainEvent: (event) => events.push(event),
	});
	return { cwd, result, events, seen, requests };
}

async function written(cwd: string): Promise<string | undefined> {
	try {
		return await readFile(join(cwd, "hello.ts"), "utf-8");
	} catch {
		return undefined;
	}
}

describe("a run with permission rules", () => {
	it("lets a deny rule keep a file from being written", async () => {
		const { cwd, result, events, seen } = await runWith({ rules: [{ path: "hello.ts", effect: "deny" }] });

		expect(await written(cwd)).toBeUndefined();
		expect(result.permissionDenials).toEqual([
			{
				tool: "write",
				effect: "write",
				mode: "full-access",
				reason: "rule_denied",
				rule: 'path "hello.ts"',
			},
		]);
		expect(events.filter((event) => event.type === "policy.denied")).toEqual([
			expect.objectContaining({ type: "policy.denied", tool: "write", reason: "rule_denied", rule: 'path "hello.ts"' }),
		]);
		expect(JSON.stringify(seen[seen.length - 1])).toContain("refused by a rule that forbids");
	}, 30_000);

	it("lets an ask rule stop a full-access run for a human", async () => {
		const { cwd, result, requests } = await runWith({
			rules: [{ tool: "write", effect: "ask" }],
			mode: "full-access",
			approve: () => "deny",
		});

		expect(await written(cwd)).toBeUndefined();
		expect(requests.map((request) => request.tool)).toEqual(["write"]);
		expect(result.permissionDenials.map((denial) => denial.reason)).toEqual(["approval_denied"]);
	}, 30_000);

	it("lets an allow rule skip the question an approval-required run would ask", async () => {
		const { cwd, result, requests } = await runWith({
			rules: [{ tool: "write", path: "hello.ts", effect: "allow" }],
			mode: "approval-required",
			approve: () => "deny",
		});

		expect(await written(cwd)).toBe("hi");
		expect(requests).toEqual([]);
		expect(result.permissionDenials).toEqual([]);
	}, 30_000);

	it("leaves a call no rule names to the mode", async () => {
		const { cwd, result } = await runWith({ rules: [{ tool: "bash", effect: "deny" }] });

		expect(await written(cwd)).toBe("hi");
		expect(result.permissionDenials).toEqual([]);
	}, 30_000);
});
