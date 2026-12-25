import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chat } from "@anvil-agent/cli";
import { commandsDir, loadCommands, parseCommand, renderCommand, type PromptCommand } from "@anvil-agent/config";
import { createGatewayHandler, GatewayState, type GatewayAccount } from "@anvil-agent/gateway";

async function workspace(files: Record<string, string>): Promise<string> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-commands-"));
	await mkdir(commandsDir(cwd), { recursive: true });
	for (const [name, text] of Object.entries(files)) {
		await writeFile(join(commandsDir(cwd), name), text, "utf8");
	}
	return cwd;
}

function command(file: string, text: string): PromptCommand {
	return parseCommand(text, file);
}

describe("a command file", () => {
	const file = join("C:", "commands", "review.md");

	it("reads what the front matter says and what the body asks for", () => {
		expect(
			command(
				file,
				["---", "description: Review a branch", "argument-hint: <branch>", "model: mock-anthropic", "---", "", "Review $ARGUMENTS"].join(
					"\n",
				),
			),
		).toEqual({
			name: "review",
			description: "Review a branch",
			argumentHint: "<branch>",
			model: "mock-anthropic",
			body: "Review $ARGUMENTS",
			file,
		});
	});

	it("takes a body on its own", () => {
		expect(command(file, "Look at the diff\n")).toEqual({
			name: "review",
			description: "",
			body: "Look at the diff",
			file,
		});
	});

	it("refuses a file it cannot use", () => {
		expect(() => command(join("C:", "commands", "bad name.md"), "Review")).toThrow(
			/a command name may only hold letters, digits, "-" and "_"/,
		);
		expect(() => command(file, "---\ndescription: x\nReview")).toThrow(/the front matter is never closed with "---"/);
		expect(() => command(file, "---\ndescription\n---\nReview")).toThrow(/front matter line "description" is not "key: value"/);
		expect(() => command(file, "---\ntools: none\n---\nReview")).toThrow(
			/unknown front matter key "tools"; known keys: description, argument-hint, model/,
		);
		expect(() => command(file, "---\nmodel: a\nmodel: b\n---\nReview")).toThrow(/front matter key "model" is set twice/);
		expect(() => command(file, "---\nmodel:\n---\nReview")).toThrow(/front matter key "model" has no value/);
		expect(() => command(file, "---\ndescription: x\n---\n\n")).toThrow(/the prompt is empty/);
	});
});

describe("rendering a command", () => {
	const review = command("/commands/review.md", "Review $1 against $2.\n\nNotes: $ARGUMENTS\n\nMissing: [$3]");

	it("puts the arguments where the body asks for them", () => {
		expect(renderCommand(review, ["main", "develop", "be brief"])).toBe(
			"Review main against develop.\n\nNotes: main develop be brief\n\nMissing: [be brief]",
		);
		expect(renderCommand(review, ["main"])).toBe("Review main against .\n\nNotes: main\n\nMissing: []");
	});

	it("appends arguments the body never named", () => {
		const plain = command("/commands/plan.md", "Plan the work.");
		expect(renderCommand(plain, ["the", "parser"])).toBe("Plan the work.\n\nArguments: the parser");
		expect(renderCommand(plain, [])).toBe("Plan the work.");
	});

	it("keeps what an argument holds", () => {
		expect(renderCommand(command("/commands/echo.md", "Say $ARGUMENTS"), ["$& $1 $$"])).toBe("Say $& $1 $$");
	});
});

describe("the commands of a workspace", () => {
	it("reads every Markdown file, by name, and leaves the rest alone", async () => {
		const cwd = await workspace({
			"review.md": "---\ndescription: Review a branch\n---\nReview $ARGUMENTS",
			"plan.md": "Plan the work.",
			"notes.txt": "not a command",
		});
		const commands = await loadCommands(cwd);
		expect(commands.map((entry) => entry.name)).toEqual(["plan", "review"]);
		expect(commands[1]?.description).toBe("Review a branch");
	});

	it("has none when the workspace defines none", async () => {
		expect(await loadCommands(await mkdtemp(join(tmpdir(), "anvil-commands-")))).toEqual([]);
	});

	it("names the file it could not read", async () => {
		const cwd = await workspace({ "plan.md": "---\ndescription: x\n---\n" });
		await expect(loadCommands(cwd)).rejects.toThrow(/the prompt is empty/);
		await expect(loadCommands(cwd)).rejects.toThrow(/plan\.md/);
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

interface UpstreamRequest {
	model: string;
	raw: string;
}

/** Two accounts on the Anthropic protocol, so a command may name a model of its own. */
async function startGateway(requests: UpstreamRequest[]): Promise<string> {
	const account = (id: string, model: string): GatewayAccount => ({
		id,
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: id,
		models: [model],
	});
	const fetchFn: typeof globalThis.fetch = async (_input, init) => {
		const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
		requests.push({ model: body.model ?? "", raw: JSON.stringify(body) });
		return new Response(
			[
				'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
				'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
				'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"content_block":{"type":"text","text":"done"}}\n\n',
				'event: content_block_stop\ndata: {"type":"content_block_stop","index":0,"content_block":{"type":"text","text":""}}\n\n',
				'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}\n\n',
				'event: message_stop\ndata: {"type":"message_stop"}\n\n',
			].join(""),
			{ status: 200, headers: { "content-type": "text/event-stream" } },
		);
	};
	const handler = createGatewayHandler({
		accounts: [account("a", "mock-anthropic"), account("b", "mock-other")],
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

async function* lines(values: readonly string[]): AsyncIterable<string> {
	for (const value of values) yield value;
}

async function chatWith(values: readonly string[], commands: readonly PromptCommand[]) {
	const requests: UpstreamRequest[] = [];
	const output: string[] = [];
	const gatewayUrl = await startGateway(requests);
	const cwd = await mkdtemp(join(tmpdir(), "anvil-chat-"));
	await chat(
		{ lines: lines(values), write: (text) => output.push(text) },
		{
			cwd,
			gatewayUrl,
			model: "mock-anthropic",
			memory: false,
			skills: false,
			extensions: false,
			codemode: false,
			delegate: false,
			mcp: false,
			commands,
		},
	);
	return { output: output.join(""), requests };
}

describe("a chat that knows the workspace's commands", () => {
	const review: PromptCommand = {
		name: "review",
		description: "Review a branch",
		argumentHint: "<branch>",
		model: "mock-other",
		body: "Review $ARGUMENTS and say what is wrong.",
		file: "/commands/review.md",
	};

	it("runs the prompt the command holds, with the model it names", async () => {
		const { output, requests } = await chatWith(["/review main", "/help", "/exit"], [review]);

		expect(requests).toHaveLength(1);
		expect(requests[0]?.model).toBe("mock-other");
		expect(requests[0]?.raw).toContain("Review main and say what is wrong.");
		expect(output).toContain("model mock-other");
		expect(output).toContain("/review <branch>  Review a branch");
	});

	it("leaves a built-in command alone", async () => {
		const { output, requests } = await chatWith(["/help", "/exit"], [
			{ ...review, name: "help", file: "/commands/help.md" },
		]);

		expect(requests).toHaveLength(0);
		expect(output).toContain("[anvil] /help is built in: /commands/help.md is ignored");
		expect(output).not.toContain("/help <branch>");
	});

	it("still refuses a command nobody defined", async () => {
		const { output, requests } = await chatWith(["/nope", "/exit"], [review]);
		expect(requests).toHaveLength(0);
		expect(output).toContain("[anvil] unknown command /nope: try /help");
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
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-commands-")), windowsHide: true, env },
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

describe("anvil commands", () => {
	it("lists what the workspace defines", async () => {
		const cwd = await workspace({
			"review.md": "---\ndescription: Review a branch\nargument-hint: <branch>\nmodel: mock-anthropic\n---\nReview $ARGUMENTS",
			"plan.md": "Plan the work.",
		});

		const table = await anvil(["commands", "--cwd", cwd]);
		expect(table.status).toBe(0);
		expect(table.stdout).toContain("/plan                -                (no description)");
		expect(table.stdout).toContain("/review <branch>     mock-anthropic   Review a branch");

		const asJson = await anvil(["commands", "--cwd", cwd, "--json"]);
		expect(asJson.status).toBe(0);
		expect(JSON.parse(asJson.stdout)).toMatchObject([
			{ name: "plan", body: "Plan the work." },
			{ name: "review", model: "mock-anthropic", argumentHint: "<branch>" },
		]);
	}, 60_000);

	it("says where a command would go when there is none", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "anvil-commands-"));
		const empty = await anvil(["commands", "--cwd", cwd]);
		expect(empty.status).toBe(0);
		expect(empty.stdout).toContain(`no commands in ${commandsDir(cwd)}`);
	}, 60_000);
});
