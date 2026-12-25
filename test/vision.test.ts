import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import { runPrompt } from "@anvil-agent/server";
import {
	createReadTool,
	createWorkspace,
	imageMimeType,
	MAX_IMAGE_BYTES,
	readImageFile,
	type WorkspaceHost,
} from "@anvil-agent/tools";

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

const PIXELS = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function textOf(content: { type: string; text?: string }[]): string {
	return content.map((part) => part.text ?? "").join("");
}

async function workspaceWith(name: string, bytes: Buffer | string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-vision-"));
	await writeFile(join(dir, name), bytes);
	return dir;
}

describe("reading an image", () => {
	it("hands the model the picture and names the file", async () => {
		const workspace = createWorkspace(await workspaceWith("shot.png", PIXELS));
		const read = await createReadTool(workspace).execute("call", { path: "shot.png" });

		expect(read.isError).toBeUndefined();
		expect(textOf(read.content)).toContain("shot.png (image/png, 8 bytes)");
		expect(read.content[1]).toEqual({
			type: "image",
			data: PIXELS.toString("base64"),
			mimeType: "image/png",
		});
		expect(read.details).toMatchObject({
			path: "shot.png",
			totalLines: 0,
			returnedLines: 0,
			truncated: false,
			image: { mimeType: "image/png", bytes: 8 },
		});
	});

	it("knows which extensions are pictures", () => {
		expect(imageMimeType("a/b/shot.PNG")).toBe("image/png");
		expect(imageMimeType("photo.jpeg")).toBe("image/jpeg");
		expect(imageMimeType("clip.webp")).toBe("image/webp");
		expect(imageMimeType("loop.gif")).toBe("image/gif");
		expect(imageMimeType("notes.md")).toBeUndefined();
		expect(imageMimeType("png")).toBeUndefined();
	});

	it("refuses a picture past the size cap", async () => {
		const workspace = createWorkspace(await workspaceWith("huge.png", Buffer.alloc(MAX_IMAGE_BYTES + 1)));
		const read = await createReadTool(workspace).execute("call", { path: "huge.png" });

		expect(read.isError).toBe(true);
		expect(textOf(read.content)).toContain(`an image may be at most ${MAX_IMAGE_BYTES}`);
	});

	it("reads the picture through a host that can hand over bytes", async () => {
		const workspace = createWorkspace(await mkdtemp(join(tmpdir(), "anvil-vision-host-")));
		const asked: string[] = [];
		const host: WorkspaceHost = {
			async readText() {
				throw new Error("the host must not read an image as text");
			},
			async readBytes(path) {
				asked.push(path);
				return PIXELS;
			},
		};
		const read = await createReadTool(workspace, host).execute("call", { path: "shot.png" });

		expect(read.isError).toBeUndefined();
		expect(read.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
		expect(asked).toEqual([workspace.assertInside("shot.png")]);
	});

	it("says so when the host reads text only", async () => {
		const workspace = createWorkspace(await mkdtemp(join(tmpdir(), "anvil-vision-text-")));
		const host: WorkspaceHost = { async readText() { return "alpha"; } };
		const read = await createReadTool(workspace, host).execute("call", { path: "shot.png" });

		expect(read.isError).toBe(true);
		expect(textOf(read.content)).toContain("this host reads text only");
	});

	it("refuses a picture outside the workspace", async () => {
		const workspace = createWorkspace(await mkdtemp(join(tmpdir(), "anvil-vision-inside-")));
		const read = await createReadTool(workspace).execute("call", { path: "../outside.png" });

		expect(read.isError).toBe(true);
		expect(textOf(read.content)).toContain("escapes the workspace root");
	});

	it("still numbers the lines of a text file", async () => {
		const workspace = createWorkspace(await workspaceWith("notes.md", "alpha\nbeta\n"));
		const read = await createReadTool(workspace).execute("call", { path: "notes.md" });

		expect(read.isError).toBeUndefined();
		expect(textOf(read.content)).toBe("1: alpha\n2: beta");
		expect(read.details).toMatchObject({ totalLines: 2, returnedLines: 2, truncated: false });
		expect(read.details.image).toBeUndefined();
	});
});

describe("readImageFile", () => {
	it("reads a picture and refuses what is not one", async () => {
		const dir = await workspaceWith("shot.png", PIXELS);
		await writeFile(join(dir, "notes.md"), "alpha", "utf8");

		expect(await readImageFile(join(dir, "shot.png"))).toEqual({
			type: "image",
			data: PIXELS.toString("base64"),
			mimeType: "image/png",
		});
		await expect(readImageFile(join(dir, "notes.md"))).rejects.toThrow(/is not a png, jpeg, gif or webp image/);
		await expect(readImageFile(join(dir, "missing.png"))).rejects.toThrow(/ENOENT/);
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

/** The first turn asks for one `read`, so the second request carries the tool result. */
function readStream(path: string): Response {
	return sse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
		'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_up","name":"read","input":{}}}\n\n',
		`event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"${path}\\"}"}}\n\n`,
		'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":20}}\n\n',
		'event: message_stop\ndata: {"type":"message_stop"}\n\n',
	]);
}

interface WireBlock {
	type: string;
	text?: string;
	source?: { type: string; media_type: string; data: string };
	content?: WireBlock[];
}

/** Every content block of every message in one upstream request. */
function blocks(body: unknown): WireBlock[] {
	const messages = (body as { messages?: { content?: unknown }[] }).messages ?? [];
	return messages.flatMap((message) => (Array.isArray(message.content) ? (message.content as WireBlock[]) : []));
}

async function startGateway(bodies: unknown[], turn: (index: number) => Response): Promise<string> {
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		bodies.push(JSON.parse(String(init?.body ?? "{}")));
		return turn(bodies.length);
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
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

const QUIET = {
	memory: false,
	skills: false,
	extensions: false,
	codemode: false,
	delegate: false,
	mcp: false,
	web: false,
	checkpoints: false,
} as const;

describe("a run that sees images", () => {
	it("sends the pictures of the prompt with the first message", async () => {
		const bodies: unknown[] = [];
		const gatewayUrl = await startGateway(bodies, () => textStream("seen"));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-vision-run-"));

		const result = await runPrompt({
			cwd,
			prompt: "what is in the picture?",
			images: [{ type: "image", data: PIXELS.toString("base64"), mimeType: "image/png" }],
			gatewayUrl,
			model: "mock-anthropic",
			...QUIET,
		});

		expect(result.text).toBe("seen");
		const sent = blocks(bodies[0]);
		expect(sent.find((block) => block.type === "text")?.text).toBe("what is in the picture?");
		expect(sent.find((block) => block.type === "image")?.source).toEqual({
			type: "base64",
			media_type: "image/png",
			data: PIXELS.toString("base64"),
		});
	});

	it("carries a picture the read tool returns into the next request", async () => {
		const bodies: unknown[] = [];
		const gatewayUrl = await startGateway(bodies, (index) => (index === 1 ? readStream("shot.png") : textStream("done")));
		const cwd = await workspaceWith("shot.png", PIXELS);

		const result = await runPrompt({ cwd, prompt: "look at shot.png", gatewayUrl, model: "mock-anthropic", ...QUIET });

		expect(result.text).toBe("done");
		const toolResult = blocks(bodies[1]).find((block) => block.type === "tool_result");
		expect(toolResult?.content?.find((block) => block.type === "image")?.source).toEqual({
			type: "base64",
			media_type: "image/png",
			data: PIXELS.toString("base64"),
		});
	});

	it("sends no image block when the run has none", async () => {
		const bodies: unknown[] = [];
		const gatewayUrl = await startGateway(bodies, () => textStream("seen"));
		const cwd = await mkdtemp(join(tmpdir(), "anvil-vision-plain-"));

		await runPrompt({ cwd, prompt: "hello", gatewayUrl, model: "mock-anthropic", ...QUIET });

		expect(blocks(bodies[0]).some((block) => block.type === "image")).toBe(false);
	});
});

const root = process.cwd();

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-vision-cli-")), windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});
}

describe("anvil run --image", () => {
	it(
		"reads every picture the flag names",
		async () => {
			const bodies: unknown[] = [];
			const gatewayUrl = await startGateway(bodies, () => textStream("seen"));
			const cwd = await workspaceWith("shot.png", PIXELS);

			const run = await anvil([
				"run",
				"--cwd",
				cwd,
				"--prompt",
				"what is in the picture?",
				"--image",
				join(cwd, "shot.png"),
				"--gateway",
				gatewayUrl,
				"--model",
				"mock-anthropic",
				"--no-memory",
				"--no-skills",
				"--no-extensions",
				"--no-codemode",
				"--no-delegate",
				"--no-mcp",
				"--no-web",
				"--no-checkpoints",
				"--no-events",
			]);

			expect(run.status).toBe(0);
			expect(run.stdout).toContain("seen");
			expect(blocks(bodies[0]).find((block) => block.type === "image")?.source?.media_type).toBe("image/png");
		},
		120_000,
	);

	it(
		"refuses a file that is not a picture, in one line",
		async () => {
			const cwd = await workspaceWith("notes.md", "alpha");
			const run = await anvil([
				"run",
				"--cwd",
				cwd,
				"--prompt",
				"hello",
				"--image",
				join(cwd, "notes.md"),
				"--gateway",
				"http://127.0.0.1:1",
				"--model",
				"mock-anthropic",
			]);

			expect(run.status).toBe(1);
			expect(run.stderr).toContain("is not a png, jpeg, gif or webp image");
			expect(run.stderr.trim().split("\n")).toHaveLength(1);
		},
		120_000,
	);
});
