import { mkdtemp } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentToolResult } from "@anvil-agent/agent-core";
import { parseConfig } from "@anvil-agent/config";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { createPolicy } from "@anvil-agent/policy";
import { runPrompt } from "@anvil-agent/server";
import {
	createWebTools,
	fetchPage,
	htmlToText,
	isPrivateAddress,
	isPrivateHostname,
	parseWebConfig,
	searchWeb,
	WebError,
} from "@anvil-agent/web";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** A local site. Loopback is private, so a fetch only reaches it when the run opts in. */
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

function textOf(result: AgentToolResult<unknown>): string {
	return result.content.map((part) => (part as { text?: string }).text ?? "").join("");
}

function json(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

describe("reading a page", () => {
	it("keeps what a reader would see and drops the rest", () => {
		const text = htmlToText(
			"<html><head><style>b{color:red}</style><script>alert(1)</script></head><body><h1>Title</h1>" +
				"<p>Hello &amp; welcome &#8212; caf&#233; &quot;here&quot;</p><ul><li>one</li><li>two</li></ul></body></html>",
		);
		expect(text).not.toContain("alert");
		expect(text).not.toContain("color:red");
		expect(text).toContain("Title");
		expect(text).toContain('Hello & welcome — café "here"');
		expect(text).toContain("one\ntwo");
	});

	it("knows which addresses and names are not public", () => {
		for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.4.2", "192.168.1.1", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
			expect(isPrivateAddress(address), address).toBe(true);
		}
		for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700::1111"]) {
			expect(isPrivateAddress(address), address).toBe(false);
		}
		for (const host of ["localhost", "printer.local", "metadata.internal", "2130706433", "0x7f000001", "127.0.0.1"]) {
			expect(isPrivateHostname(host), host).toBe(true);
		}
		expect(isPrivateHostname("example.com")).toBe(false);
	});

	it("refuses a private host unless the run opts in", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "text/html" });
			res.end("<p>hi</p>");
		});
		await expect(fetchPage(`${base}/`)).rejects.toThrow(WebError);
		await expect(fetchPage(`${base}/`)).rejects.toThrow(/is not a public host/);
		const page = await fetchPage(`${base}/`, { allowPrivate: true });
		expect(page.status).toBe(200);
		expect(page.contentType).toBe("text/html");
		expect(page.text).toBe("hi");
	});

	it("reads http and https only", async () => {
		await expect(fetchPage("file:///etc/passwd")).rejects.toThrow(/only http and https/);
		await expect(fetchPage("not a url")).rejects.toThrow(/is not a URL/);
	});

	it("checks every hop of a redirect, not just the first", async () => {
		const hops: string[] = [];
		const fake: typeof globalThis.fetch = async (input) => {
			const url = String(input);
			hops.push(url);
			if (url.endsWith("/a")) return new Response(null, { status: 302, headers: { location: "https://93.184.216.34/b" } });
			if (url.endsWith("/b")) return new Response("arrived", { status: 200, headers: { "content-type": "text/plain" } });
			return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
		};
		const page = await fetchPage("https://93.184.216.34/a", { fetch: fake });
		expect(page.url).toBe("https://93.184.216.34/b");
		expect(page.text).toBe("arrived");
		expect(hops).toEqual(["https://93.184.216.34/a", "https://93.184.216.34/b"]);

		await expect(fetchPage("https://93.184.216.34/secret", { fetch: fake })).rejects.toThrow(/is not a public host/);
	});

	it("gives up on a redirect loop", async () => {
		const fake: typeof globalThis.fetch = async () =>
			new Response(null, { status: 302, headers: { location: "https://93.184.216.34/again" } });
		await expect(fetchPage("https://93.184.216.34/again", { fetch: fake, maxRedirects: 2 })).rejects.toThrow(
			/redirects more than 2 times/,
		);
	});

	it("cuts a body at the byte cap and says so", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("x".repeat(5000));
		});
		const page = await fetchPage(`${base}/big`, { allowPrivate: true, maxBytes: 100 });
		expect(page.truncated).toBe(true);
		expect(page.bytes).toBe(100);
		expect(page.text).toHaveLength(100);
	});

	it("refuses a body that is not text, and indents JSON", async () => {
		const base = await serve((req, res) => {
			if (req.url === "/logo") {
				res.writeHead(200, { "content-type": "image/png" });
				res.end("binary");
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end('{"a":1}');
		});
		await expect(fetchPage(`${base}/logo`, { allowPrivate: true })).rejects.toThrow(/is not text a fetch can read/);
		const page = await fetchPage(`${base}/data`, { allowPrivate: true });
		expect(page.text).toBe('{\n  "a": 1\n}');
	});

	it("can hand back the body as it arrived", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "text/html" });
			res.end("<p>hi</p>");
		});
		const page = await fetchPage(`${base}/`, { allowPrivate: true, raw: true });
		expect(page.text).toBe("<p>hi</p>");
	});
});

describe("searching", () => {
	it("reads the results of an endpoint the project names", async () => {
		const asked: string[] = [];
		const base = await serve((req, res) => {
			asked.push(req.url ?? "");
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					results: [
						{ title: "First", url: "https://one.test/a", content: "about one" },
						{ title: "Bad", url: "javascript:alert(1)" },
						{ title: "", url: "https://two.test/b", snippet: "about two" },
						{ title: "Third", url: "https://three.test/c", description: "about three" },
					],
				}),
			);
		});
		const found = await searchWeb("anvil agent", { endpoint: `${base}/search`, limit: 2 });
		expect(asked[0]).toContain("q=anvil+agent");
		expect(asked[0]).toContain("format=json");
		expect(found.source).toBe(new URL(base).host);
		expect(found.results).toEqual([
			{ title: "First", url: "https://one.test/a", snippet: "about one" },
			{ title: "https://two.test/b", url: "https://two.test/b", snippet: "about two" },
		]);
	});

	it("asks Brave with the key it is given", async () => {
		let seen: { url: URL; headers: Headers } | undefined;
		const fake: typeof globalThis.fetch = async (input, init) => {
			seen = { url: new URL(String(input)), headers: new Headers(init?.headers) };
			return json({ web: { results: [{ title: "T", url: "https://a.test/", description: "D" }] } });
		};
		const found = await searchWeb("anvil", { apiKey: "secret", fetch: fake });
		expect(seen?.url.host).toBe("api.search.brave.com");
		expect(seen?.url.searchParams.get("q")).toBe("anvil");
		expect(seen?.url.searchParams.get("count")).toBe("5");
		expect(seen?.headers.get("x-subscription-token")).toBe("secret");
		expect(found.source).toBe("brave");
		expect(found.results).toEqual([{ title: "T", url: "https://a.test/", snippet: "D" }]);
	});

	it("says what to set when no backend is named", async () => {
		const saved = process.env.BRAVE_API_KEY;
		delete process.env.BRAVE_API_KEY;
		try {
			await expect(searchWeb("anvil")).rejects.toThrow(/BRAVE_API_KEY/);
		} finally {
			if (saved !== undefined) process.env.BRAVE_API_KEY = saved;
		}
	});

	it("reports a backend that refuses the search", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(401, { "content-type": "application/json" });
			res.end("{}");
		});
		await expect(searchWeb("anvil", { endpoint: `${base}/search` })).rejects.toThrow(/answered 401/);
	});
});

describe("the web tools", () => {
	it("are reads, so a read-only run may research", async () => {
		const tools = createWebTools();
		expect(tools.map((tool) => tool.name)).toEqual(["web_fetch", "web_search"]);
		for (const tool of tools) expect((tool as { effect?: string }).effect).toBe("read");
		const policy = createPolicy({ mode: "read-only" });
		expect(policy.effectOf({ name: "web_fetch" })).toBe("read");
		expect(await policy.check({ name: "web_search" }, {})).toBeUndefined();
	});

	it("fetch a page and name it in the result", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "text/html" });
			res.end("<h1>Docs</h1><p>hello</p>");
		});
		const [fetchTool] = createWebTools({ allowPrivate: true });
		const result = await fetchTool!.execute("call", { url: `${base}/page` });
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain(`${base}/page (200, text/html)`);
		expect(textOf(result)).toContain("Docs\nhello");
		expect(result.details).toMatchObject({ url: `${base}/page`, status: 200, contentType: "text/html", truncated: false });
	});

	it("cut a long page at the character limit", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("y".repeat(500));
		});
		const [fetchTool] = createWebTools({ allowPrivate: true });
		const result = await fetchTool!.execute("call", { url: `${base}/long`, maxChars: 5 });
		expect(textOf(result)).toContain("showing the first 5 of 500 characters");
		expect(result.details).toMatchObject({ chars: 5 });
	});

	it("turn a refused fetch into a result the model can read", async () => {
		const base = await serve((_req, res) => res.end("secret"));
		const [fetchTool] = createWebTools();
		const result = await fetchTool!.execute("call", { url: `${base}/` });
		expect(result.isError).toBe(true);
		expect(textOf(result)).toContain("is not a public host");
	});

	it("search through the endpoint of the run", async () => {
		const base = await serve((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ results: [{ title: "One", url: "https://one.test/", content: "about one" }] }));
		});
		const [, searchTool] = createWebTools({ endpoint: `${base}/search` });
		const result = await searchTool!.execute("call", { query: "anvil" });
		expect(result.isError).toBeUndefined();
		expect(textOf(result)).toContain("1. One");
		expect(textOf(result)).toContain("https://one.test/");
		expect(textOf(result)).toContain("about one");
		expect(result.details).toMatchObject({ query: "anvil", results: [{ title: "One" }] });
	});

	it("tell the model how to get a search backend", async () => {
		const saved = process.env.BRAVE_API_KEY;
		delete process.env.BRAVE_API_KEY;
		try {
			const [, searchTool] = createWebTools();
			const result = await searchTool!.execute("call", { query: "anvil" });
			expect(result.isError).toBe(true);
			expect(textOf(result)).toContain("BRAVE_API_KEY");
		} finally {
			if (saved !== undefined) process.env.BRAVE_API_KEY = saved;
		}
	});
});

describe("the web setting", () => {
	it("reads the backend and the reach of a fetch", () => {
		expect(parseConfig('{"web":{"endpoint":"https://searx.test/search","allowPrivate":true}}', "cfg.json")).toEqual({
			web: { endpoint: "https://searx.test/search", allowPrivate: true },
		});
		expect(parseWebConfig({ apiKey: " k ", maxBytes: 1024, timeoutMs: 5000 })).toEqual({
			apiKey: "k",
			maxBytes: 1024,
			timeoutMs: 5000,
		});
		const broken: [string, RegExp][] = [
			['{"web":[]}', /cfg\.json: "web" must be an object/],
			['{"web":{"endpoint":"ftp://x"}}', /"web" must be an object whose "endpoint" is an absolute http or https URL/],
			['{"web":{"apiKey":""}}', /"web" must be an object whose "apiKey" is a non-empty string/],
			['{"web":{"allowPrivate":"yes"}}', /"web" must be an object whose "allowPrivate" is true or false/],
			['{"web":{"maxBytes":0}}', /"web" must be an object whose "maxBytes" is a whole number of at least 1/],
			['{"web":{"nope":1}}', /"web" must be an object without "nope"/],
		];
		for (const [text, expected] of broken) {
			expect(() => parseConfig(text, "cfg.json"), text).toThrow(expected);
		}
	});
});

describe("a run and the web", () => {
	async function gateway(): Promise<string> {
		const fetchFn: typeof globalThis.fetch = async () =>
			new Response(
				[
					'event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":1,"output_tokens":0}}}\n\n',
					'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
					'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"done"}}\n\n',
					'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
					'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n',
					'event: message_stop\ndata: {"type":"message_stop"}\n\n',
				].join(""),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			);
		const handler = createGatewayHandler({ accounts: defaultAccounts("http://upstream.test"), fetch: fetchFn, state: new GatewayState() });
		const base = await serve((req, res) => {
			void handler(req, res);
		});
		return base;
	}

	it("offers both tools, and offers neither when the web is off", async () => {
		const gatewayUrl = await gateway();
		const cwd = await mkdtemp(join(tmpdir(), "anvil-web-"));
		const base = {
			cwd,
			prompt: "research",
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
		};
		const result = await runPrompt({ ...base, tools: ["web_fetch", "web_search"] });
		expect(result.error).toBeUndefined();
		expect(result.text).toBe("done");
		await expect(runPrompt({ ...base, web: false, tools: ["web_fetch", "web_search"] })).rejects.toThrow(
			/unknown tools "web_fetch", "web_search"/,
		);
	});
});
