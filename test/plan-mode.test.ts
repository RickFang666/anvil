import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentTool } from "@anvil-agent/agent-core";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import {
	type ApprovalRequest,
	applyPolicy,
	createPolicy,
	disposition,
	isPermissionMode,
	modeRank,
	PERMISSION_MODES,
	type PolicyDenial,
	resolveMode,
} from "@anvil-agent/policy";
import type { DomainEvent } from "@anvil-agent/protocol";
import { runPrompt } from "@anvil-agent/server";
import { startUi, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((closed) => server.close(() => closed()))),
	);
});

function fakeTool(name: string, ran: string[], effect?: string): AgentTool<any> {
	return {
		name,
		label: name,
		description: name,
		parameters: { type: "object" },
		...(effect === undefined ? {} : { effect }),
		async execute() {
			ran.push(name);
			return { content: [{ type: "text" as const, text: "ran" }], details: undefined };
		},
	};
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
	return result.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("");
}

describe("plan permission mode", () => {
	it("lists plan beside read-only, with the authority of read-only", () => {
		expect(PERMISSION_MODES).toContain("plan");
		expect(isPermissionMode("plan")).toBe(true);
		expect(PERMISSION_MODES.indexOf("read-only")).toBeLessThan(PERMISSION_MODES.indexOf("plan"));
		expect(PERMISSION_MODES.indexOf("plan")).toBeLessThan(PERMISSION_MODES.indexOf("approval-required"));

		expect(modeRank("plan")).toBe(modeRank("read-only"));
		expect(modeRank("plan")).toBeLessThan(modeRank("approval-required"));
		expect(disposition("plan", "read")).toBe("allow");
		expect(disposition("plan", "write")).toBe("deny");
		expect(disposition("plan", "execute")).toBe("deny");
		// Other modes are unchanged.
		expect(disposition("approval-required", "write")).toBe("approve");
		expect(disposition("auto-edit", "write")).toBe("allow");
		expect(disposition("full-access", "execute")).toBe("allow");
	});

	it("allows reads and refuses writes and commands with a plan-mode message", async () => {
		const denials: PolicyDenial[] = [];
		const policy = createPolicy({ mode: "plan", onDenied: (denial) => denials.push(denial) });

		expect(policy.disposition("read")).toBe("allow");
		expect(policy.disposition("write")).toBe("deny");
		expect(policy.disposition("execute")).toBe("deny");
		expect(await policy.check({ name: "read" }, { path: "a.txt" })).toBeUndefined();
		expect(await policy.check({ name: "glob" }, {})).toBeUndefined();
		expect(await policy.check({ name: "write" }, { path: "a.txt" })).toBe("mode_read_only");
		expect(await policy.check({ name: "bash" }, { command: "ls" })).toBe("mode_read_only");
		expect(denials).toEqual([
			{ tool: "write", effect: "write", mode: "plan", reason: "mode_read_only" },
			{ tool: "bash", effect: "execute", mode: "plan", reason: "mode_read_only" },
		]);

		const ran: string[] = [];
		const refusedWrite = await applyPolicy(fakeTool("write", ran), policy).execute("call-1", { path: "a.txt" });
		expect(refusedWrite.isError).toBe(true);
		expect(textOf(refusedWrite)).toContain('refused in plan mode');
		expect(textOf(refusedWrite)).toContain("propose the change in your plan instead of making it");
		expect(refusedWrite.details).toEqual({ tool: "write", effect: "write", mode: "plan", reason: "mode_read_only" });

		const refusedBash = await applyPolicy(fakeTool("bash", ran), policy).execute("call-2", { command: "ls" });
		expect(refusedBash.isError).toBe(true);
		expect(textOf(refusedBash)).toContain("propose the command in your plan instead of running it");
		expect(ran).toEqual([]);

		const allowed = await applyPolicy(fakeTool("read", ran), policy).execute("call-3", { path: "a.txt" });
		expect(allowed.isError).toBeUndefined();
		expect(ran).toEqual(["read"]);
	});

	it("is not widened by an allow rule or an approver", async () => {
		const requests: ApprovalRequest[] = [];
		const policy = createPolicy({
			mode: "plan",
			rules: [
				{ tool: "write", path: "**", effect: "allow" },
				{ tool: "bash", effect: "allow" },
				{ tool: "edit", effect: "allow" },
			],
			approve: (request) => {
				requests.push(request);
				return "allow";
			},
		});

		expect(await policy.check({ name: "write" }, { path: "a.txt" })).toBe("mode_read_only");
		expect(await policy.check({ name: "edit" }, { path: "a.txt" })).toBe("mode_read_only");
		expect(await policy.check({ name: "bash" }, { command: "ls" })).toBe("mode_read_only");
		expect(requests).toEqual([]);
		expect(await policy.check({ name: "read" }, { path: "a.txt" })).toBeUndefined();
		expect(requests).toEqual([]);
	});

	it("keeps deny and ask rules in force", async () => {
		const requests: ApprovalRequest[] = [];
		const approving = createPolicy({
			mode: "plan",
			rules: [
				{ path: "secret.txt", effect: "deny" },
				{ tool: "read", path: "notes.txt", effect: "ask" },
				{ tool: "write", path: "docs/**", effect: "ask" },
			],
			approve: (request) => {
				requests.push(request);
				return "allow";
			},
		});

		// A deny rule still denies, for a read as well as for a write.
		expect(await approving.check({ name: "read" }, { path: "secret.txt" })).toBe("rule_denied");
		expect(await approving.check({ name: "write" }, { path: "secret.txt" })).toBe("rule_denied");
		// An ask rule still asks about a call plan mode allows on its own.
		expect(await approving.check({ name: "read" }, { path: "notes.txt" })).toBeUndefined();
		expect(requests.map((request) => request.tool)).toEqual(["read"]);
		expect(requests[0]).toEqual({ tool: "read", effect: "read", mode: "plan", params: { path: "notes.txt" } });
		// A write stays refused even when a rule asks about it: plan mode never offers a change for approval.
		expect(await approving.check({ name: "write" }, { path: "docs/a.md" })).toBe("mode_read_only");
		expect(requests).toHaveLength(1);

		const denying = createPolicy({
			mode: "plan",
			rules: [{ tool: "read", path: "notes.txt", effect: "ask" }],
			approve: () => "deny",
		});
		expect(await denying.check({ name: "read" }, { path: "notes.txt" })).toBe("approval_denied");
	});

	it("resolves plan against a ceiling: read-only narrows it, a plan ceiling narrows wider modes", () => {
		expect(resolveMode({ requested: "plan" })).toEqual({ mode: "plan" });
		expect(resolveMode({ requested: "plan", ceiling: "plan" })).toEqual({ mode: "plan" });
		expect(resolveMode({ requested: "plan", ceiling: "read-only" })).toEqual({ mode: "read-only" });
		expect(resolveMode({ inherited: "plan", ceiling: "read-only" })).toEqual({
			mode: "read-only",
			clamped: { from: "plan", to: "read-only" },
		});
		expect(resolveMode({ inherited: "plan", ceiling: "approval-required" })).toEqual({ mode: "plan" });
		expect(resolveMode({ inherited: "read-only", ceiling: "plan" })).toEqual({ mode: "read-only" });
		expect(resolveMode({ inherited: "approval-required", ceiling: "plan" })).toEqual({
			mode: "plan",
			clamped: { from: "approval-required", to: "plan" },
		});
		expect(resolveMode({ inherited: "auto-edit", ceiling: "plan" })).toEqual({
			mode: "plan",
			clamped: { from: "auto-edit", to: "plan" },
		});
		expect(resolveMode({ inherited: "full-access", ceiling: "plan" })).toEqual({
			mode: "plan",
			clamped: { from: "full-access", to: "plan" },
		});
		expect(resolveMode({ ceiling: "plan" })).toEqual({ mode: "plan", clamped: { from: "full-access", to: "plan" } });
		expect(() => resolveMode({ requested: "approval-required", ceiling: "plan" })).toThrow(/above the ceiling/);
		expect(() => resolveMode({ requested: "auto-edit", ceiling: "plan" })).toThrow(/above the ceiling/);
		expect(() => resolveMode({ requested: "full-access", ceiling: "plan" })).toThrow(/above the ceiling/);
	});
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

function toolStream(name: string, input: Record<string, string>): Response {
	const json = JSON.stringify(input);
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		`event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"${name}","input":{}}}\n\n`,
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

interface UpstreamBody {
	system?: string | { type?: string; text?: string }[];
	messages?: { role: string; content?: unknown }[];
}

function systemText(body: UpstreamBody): string {
	const system = body.system;
	if (typeof system === "string") return system;
	if (!Array.isArray(system)) return "";
	return system.map((block) => (typeof block.text === "string" ? block.text : "")).join("\n");
}

async function startTestGateway(reply: (turns: number) => Response, seen: UpstreamBody[]): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as UpstreamBody;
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

async function runWith(
	mode: "plan" | "read-only" | "approval-required",
	reply: (turns: number) => Response,
	extra: {
		setup?: (cwd: string) => Promise<void>;
		approve?: (request: ApprovalRequest) => "allow" | "deny";
	} = {},
) {
	const seen: UpstreamBody[] = [];
	const requests: ApprovalRequest[] = [];
	const gatewayUrl = await startTestGateway(reply, seen);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-plan-run-"));
	await extra.setup?.(cwd);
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
		permissionMode: mode,
		onApproval: (request: ApprovalRequest) => {
			requests.push(request);
			return extra.approve?.(request) ?? "deny";
		},
		onDomainEvent: (event) => events.push(event),
	});
	return { cwd, result, seen, requests, events };
}

async function written(cwd: string, name = "hello.ts"): Promise<string | undefined> {
	try {
		return await readFile(join(cwd, name), "utf-8");
	} catch {
		return undefined;
	}
}

describe("a run in plan mode", () => {
	it("refuses a write, sends the plan-mode prompt, and records the plan", async () => {
		const { cwd, result, seen, requests, events } = await runWith("plan", (turns) =>
			turns > 1 ? textStream("Plan: create hello.ts that exports hi.") : toolStream("write", { path: "hello.ts", content: "hi" }),
		);

		expect(await written(cwd)).toBeUndefined();
		expect(result.permissionMode).toBe("plan");
		expect(result.permissionDenials).toEqual([
			{ tool: "write", effect: "write", mode: "plan", reason: "mode_read_only" },
		]);
		expect(result.text).toContain("Plan: create hello.ts");
		expect(result.checkpoints).toBe(0);
		// The write was refused by the mode, never put in front of a person as an approval.
		expect(requests).toEqual([]);
		expect(events.filter((event) => event.type === "policy.denied")).toEqual([
			expect.objectContaining({ type: "policy.denied", tool: "write", effect: "write", mode: "plan", reason: "mode_read_only" }),
		]);

		// The first request carries the plan-mode instructions; the second carries the refusal.
		expect(seen.length).toBeGreaterThanOrEqual(2);
		const first = systemText(seen[0] ?? {});
		expect(first).toContain("You are in plan mode");
		expect(first).toContain("investigate with read-only tools");
		expect(first).toContain("Do not write files or run commands");
		const last = JSON.stringify(seen[seen.length - 1]);
		expect(last).toContain("refused in plan mode");
		expect(last).toContain("propose the change in your plan instead of making it");
	}, 30_000);

	it("still runs read tools and answers with a plan", async () => {
		const { result, seen } = await runWith(
			"plan",
			(turns) => (turns > 1 ? textStream("Plan: rename notes.txt.") : toolStream("read", { path: "notes.txt" })),
			{ setup: async (cwd) => writeFile(join(cwd, "notes.txt"), "hello from notes", "utf-8") },
		);

		expect(result.permissionDenials).toEqual([]);
		expect(result.text).toContain("Plan: rename notes.txt.");
		expect(JSON.stringify(seen[seen.length - 1])).toContain("hello from notes");
		expect(systemText(seen[0] ?? {})).toContain("You are in plan mode");
	}, 30_000);

	it("keeps approval-required asking before a write and writing when allowed", async () => {
		const { cwd, result, seen, requests } = await runWith(
			"approval-required",
			(turns) => (turns > 1 ? textStream("done") : toolStream("write", { path: "hello.ts", content: "hi" })),
			{ approve: () => "allow" },
		);

		expect(await written(cwd)).toBe("hi");
		expect(result.permissionMode).toBe("approval-required");
		expect(result.permissionDenials).toEqual([]);
		expect(requests).toEqual([
			{ tool: "write", effect: "write", mode: "approval-required", params: { path: "hello.ts", content: "hi" } },
		]);
		expect(systemText(seen[0] ?? {})).not.toContain("You are in plan mode");
	}, 30_000);

	it("keeps read-only wording and authority in read-only mode", async () => {
		const { cwd, result, seen, requests } = await runWith(
			"read-only",
			(turns) => (turns > 1 ? textStream("done") : toolStream("write", { path: "hello.ts", content: "hi" })),
			{ approve: () => "allow" },
		);

		expect(await written(cwd)).toBeUndefined();
		expect(result.permissionDenials).toEqual([
			{ tool: "write", effect: "write", mode: "read-only", reason: "mode_read_only" },
		]);
		expect(requests).toEqual([]);
		expect(systemText(seen[0] ?? {})).not.toContain("You are in plan mode");
		const last = JSON.stringify(seen[seen.length - 1]);
		expect(last).toContain("refused in read-only mode: read-only mode forbids it");
		expect(last).not.toContain("plan mode");
	}, 30_000);

	it("is offered in the UI state and accepted by the run API without an approval prompt", async () => {
		const seen: UpstreamBody[] = [];
		const gatewayUrl = await startTestGateway(
			(turns) => (turns > 1 ? textStream("Plan: create hello.ts.") : toolStream("write", { path: "hello.ts", content: "hi" })),
			seen,
		);
		const cwd = await mkdtemp(join(tmpdir(), "anvil-plan-ui-"));
		const ui = await startUi({
			port: 0,
			run: {
				cwd,
				gatewayUrl,
				model: "mock-anthropic",
				memory: false,
				skills: false,
				extensions: false,
				codemode: false,
				delegate: false,
				mcp: false,
			},
		});
		uis.push(ui);

		const state = (await (await fetch(`${ui.url}/api/state`)).json()) as { permissionModes: string[] };
		expect(state.permissionModes).toContain("plan");
		expect(state.permissionModes.indexOf("plan")).toBeLessThan(state.permissionModes.indexOf("approval-required"));

		const response = await fetch(`${ui.url}/api/run`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ prompt: "plan how to create hello.ts", permissionMode: "plan" }),
		});
		expect(response.status).toBe(200);
		const stream = await response.text();
		expect(stream).not.toContain("event: approval");
		expect(stream).toContain("policy.denied");
		expect(stream).toContain("Plan: create hello.ts.");
		expect(await written(cwd)).toBeUndefined();
		expect(systemText(seen[0] ?? {})).toContain("You are in plan mode");
	}, 30_000);
});
