import { createServer, type Server } from "node:http";
import { access, mkdtemp, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { startUi, type UiOptions, type UiRunOptions, type UiServer } from "@anvil-agent/ui";

const servers: Server[] = [];
const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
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

/** One turn that asks for a write; the next turn answers with text. */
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

async function startTestGateway(reply: (turns: number) => Response): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: { role: string }[] };
		// The first request carries only the prompt; every later one also carries a tool result.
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

async function startTestUi(
	gatewayUrl: string,
	overrides: Partial<UiRunOptions> = {},
	options: Partial<UiOptions> = {},
): Promise<{ ui: UiServer; cwd: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-ui-"));
	const ui = await startUi({
		port: 0,
		...options,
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
			...overrides,
		},
	});
	uis.push(ui);
	return { ui, cwd };
}

interface Frame {
	event: string;
	data: any;
}

/** The frames of a server-sent event stream, yielded as they arrive. */
async function* framesOf(response: Response): AsyncGenerator<Frame> {
	if (response.body === null) throw new Error("the response has no body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		buffer += decoder.decode(chunk.value, { stream: true });
		let index = buffer.indexOf("\n\n");
		while (index !== -1) {
			const raw = buffer.slice(0, index);
			buffer = buffer.slice(index + 2);
			const event = /^event: (.*)$/m.exec(raw)?.[1] ?? "message";
			const data = /^data: (.*)$/m.exec(raw)?.[1] ?? "null";
			yield { event, data: JSON.parse(data) };
			index = buffer.indexOf("\n\n");
		}
	}
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

describe("the web UI", () => {
	it("serves the client it is given and sends the root to it", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const dir = await mkdtemp(join(tmpdir(), "anvil-client-"));
		await writeFile(join(dir, "index.html"), '<!doctype html><div id="root"></div>');
		const { ui } = await startTestUi(gatewayUrl, {}, { assets: { dir } });

		const root = await fetch(`${ui.url}/`, { redirect: "manual" });
		expect(root.status).toBe(302);
		expect(root.headers.get("location")).toBe("/app/");

		const page = await fetch(`${ui.url}/app/`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
		expect(await page.text()).toContain('id="root"');
		expect((await fetch(`${ui.url}/app.js`)).status).toBe(404);
	});

	it("serves the built-in page and the state of the workspace when it ships no client", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui, cwd } = await startTestUi(gatewayUrl, {}, { assets: { bundled: false } });

		const page = await fetch(`${ui.url}/`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
		const html = await page.text();
		expect(html).toContain("Anvil");
		expect(html).toContain("/app.js");

		expect((await fetch(`${ui.url}/app.js`)).headers.get("content-type")).toContain("javascript");
		expect((await fetch(`${ui.url}/app.css`)).headers.get("content-type")).toContain("text/css");

		const state = (await (await fetch(`${ui.url}/api/state`)).json()) as {
			cwd: string;
			model: string;
			permissionMode: string;
			permissionModes: string[];
			sessions: unknown[];
		};
		expect(state.cwd).toBe(resolve(cwd));
		expect(state.model).toBe("mock-anthropic");
		expect(state.permissionMode).toBe("full-access");
		expect(state.permissionModes).toContain("approval-required");
		expect(state.permissionModes).toContain("plan");
		expect(state.sessions).toEqual([]);
	});

	it("streams a run as server-sent events and serves the session it wrote", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("hello from the page"));
		const { ui } = await startTestUi(gatewayUrl);

		const response = await post(`${ui.url}/api/run`, { prompt: "say hello" });
		expect(response.headers.get("content-type")).toContain("text/event-stream");

		const frames: Frame[] = [];
		for await (const frame of framesOf(response)) frames.push(frame);

		expect(frames.filter((frame) => frame.event === "text").map((frame) => frame.data.delta)).toEqual([
			"hello from the page",
		]);
		expect(frames.some((frame) => frame.event === "domain" && frame.data.type === "run.finished")).toBe(true);
		const result = frames.at(-1);
		expect(result?.event).toBe("result");
		expect(result?.data.stopReason).toBe("stop");
		expect(result?.data.text).toBe("hello from the page");

		const sessions = (await (await fetch(`${ui.url}/api/sessions`)).json()) as { id: string }[];
		expect(sessions).toHaveLength(1);
		const session = (await (await fetch(`${ui.url}/api/sessions/${sessions[0]?.id}`)).json()) as {
			id: string;
			messages: { role: string; text: string }[];
		};
		expect(session.id).toBe(sessions[0]?.id);
		expect(session.messages.map((message) => [message.role, message.text])).toEqual([
			["user", "say hello"],
			["assistant", "hello from the page"],
		]);

		const events = (await (await fetch(`${ui.url}/api/sessions/${sessions[0]?.id}/events`)).json()) as {
			type: string;
		}[];
		expect(events.some((event) => event.type === "run.started")).toBe(true);
	});

	it("asks the page before a write the mode does not allow, and refuses it when the page says no", async () => {
		const gatewayUrl = await startTestGateway((turns) => (turns > 1 ? textStream("done") : writeStream()));
		const { ui, cwd } = await startTestUi(gatewayUrl);

		const response = await post(`${ui.url}/api/run`, {
			prompt: "create hello.ts",
			permissionMode: "approval-required",
		});

		const frames: Frame[] = [];
		let asked = false;
		for await (const frame of framesOf(response)) {
			frames.push(frame);
			if (frame.event !== "approval" || asked) continue;
			asked = true;
			expect(frame.data.tool).toBe("write");
			expect(frame.data.effect).toBe("write");
			const answer = await post(`${ui.url}/api/approvals/${frame.data.id}`, { decision: "deny" });
			expect(answer.status).toBe(200);
		}

		expect(asked).toBe(true);
		expect(frames.at(-1)?.data.permissionDenials).toEqual([
			{ tool: "write", effect: "write", mode: "approval-required", reason: "approval_denied" },
		]);
		await expect(access(join(cwd, "hello.ts"))).rejects.toThrow();
	});

	it("refuses a request it cannot serve", async () => {
		const gatewayUrl = await startTestGateway(() => textStream("unused"));
		const { ui } = await startTestUi(gatewayUrl);

		expect((await post(`${ui.url}/api/run`, {})).status).toBe(400);
		expect((await post(`${ui.url}/api/run`, { prompt: "hi", permissionMode: "everything" })).status).toBe(400);
		expect((await post(`${ui.url}/api/run`, { prompt: "hi", resume: "../escape" })).status).toBe(400);
		expect((await fetch(`${ui.url}/api/sessions/..%2f..%2fpackage.json`)).status).toBe(400);
		expect((await fetch(`${ui.url}/api/sessions/does-not-exist`)).status).toBe(404);
		expect((await fetch(`${ui.url}/api/nope`)).status).toBe(404);
		expect((await post(`${ui.url}/api/approvals/${randomUUID()}`, { decision: "allow" })).status).toBe(404);
	});
});
