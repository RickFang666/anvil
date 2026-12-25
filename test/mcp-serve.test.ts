import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Session } from "@anvil-agent/session";

const root = process.cwd();

interface Answer {
	id: number;
	result?: unknown;
	error?: { code: number; message: string };
}

interface Served {
	answers: Map<number, Answer>;
	stderr: string;
}

function ask(id: number, method: string, params?: unknown): unknown {
	return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

/** Runs `anvil mcp`, hands it every message at once and collects the answers by id. */
function serve(args: readonly string[], cwd: string, messages: readonly unknown[]): Promise<Served> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), "mcp", ...args],
			{ cwd, windowsHide: true, env },
		);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", reject);
		child.on("close", () => {
			try {
				const answers = new Map<number, Answer>();
				for (const line of stdout.split("\n")) {
					if (line.trim() === "") continue;
					const answer = JSON.parse(line) as Answer;
					answers.set(answer.id, answer);
				}
				resolve({ answers, stderr });
			} catch (error) {
				reject(new Error(`anvil mcp wrote something that is not JSON-RPC (${String(error)}): ${stdout}\n${stderr}`));
			}
		});
		for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
		child.stdin.end();
	});
}

function contents(answer: Answer | undefined): { uri: string; mimeType?: string; text?: string }[] {
	return (answer?.result as { contents: { uri: string; mimeType?: string; text?: string }[] }).contents;
}

async function workspaceWithCommand(name: string, text: string): Promise<string> {
	const workspace = await mkdtemp(join(tmpdir(), `anvil-mcp-${name}-`));
	await mkdir(join(workspace, ".anvil", "commands"), { recursive: true });
	await writeFile(join(workspace, ".anvil", "commands", "review.md"), text, "utf8");
	return workspace;
}

async function sessionIn(dir: string, cwd: string): Promise<string> {
	const session = await Session.create({ dir, cwd, model: { provider: "p", model: "m" } });
	await session.appendMessage({ role: "user", content: "hello from the transcript", timestamp: 1 });
	await session.flush();
	return session.id;
}

describe("anvil mcp", () => {
	it(
		"serves the workspace's sessions as resources and its commands as prompts",
		async () => {
			const workspace = await workspaceWithCommand(
				"serve",
				"---\ndescription: Ask for a review of a path.\nargument-hint: <path>\n---\nReview $ARGUMENTS carefully.\n",
			);
			const dir = await mkdtemp(join(tmpdir(), "anvil-mcp-sessions-"));
			const id = await sessionIn(dir, workspace);

			const served = await serve(
				["--cwd", workspace, "--session-dir", dir],
				workspace,
				[
					ask(1, "initialize"),
					ask(2, "resources/list"),
					ask(3, "resources/templates/list"),
					ask(4, "prompts/list"),
					ask(5, "prompts/get", { name: "review", arguments: { arguments: "src/a.ts" } }),
					ask(6, "resources/read", { uri: "anvil://sessions" }),
					ask(7, "resources/read", { uri: `anvil://sessions/${id}` }),
					ask(8, "resources/read", { uri: "anvil://sessions/nope" }),
					ask(9, "resources/read", { uri: "anvil://sessions/../secret" }),
					ask(10, "tools/list"),
				],
			);

			expect(served.answers.get(1)?.result).toMatchObject({
				capabilities: {
					tools: { listChanged: false },
					resources: { listChanged: false },
					prompts: { listChanged: false },
				},
			});
			expect(served.answers.get(2)?.result).toEqual({
				resources: [
					{
						uri: "anvil://sessions",
						name: "sessions",
						description: "Every Anvil session in this workspace, newest first.",
						mimeType: "application/json",
					},
				],
			});
			expect(served.answers.get(3)?.result).toEqual({
				resourceTemplates: [
					{
						uriTemplate: "anvil://sessions/{id}",
						name: "session",
						description: "The transcript of one session, as Markdown.",
						mimeType: "text/markdown",
					},
				],
			});
			expect(served.answers.get(4)?.result).toEqual({
				prompts: [
					{
						name: "review",
						description: "Ask for a review of a path.",
						arguments: [{ name: "arguments", description: "<path>" }],
					},
				],
			});
			expect(served.answers.get(5)?.result).toEqual({
				description: "Ask for a review of a path.",
				messages: [{ role: "user", content: { type: "text", text: "Review src/a.ts carefully." } }],
			});

			const listed = contents(served.answers.get(6));
			expect(listed[0]).toMatchObject({ uri: "anvil://sessions", mimeType: "application/json" });
			expect(JSON.parse(String(listed[0].text)).map((entry: { id: string }) => entry.id)).toEqual([id]);

			const transcript = contents(served.answers.get(7));
			expect(transcript[0]).toMatchObject({ uri: `anvil://sessions/${id}`, mimeType: "text/markdown" });
			expect(String(transcript[0].text)).toContain("hello from the transcript");

			expect(served.answers.get(8)?.error?.code).toBe(-32602);
			expect(served.answers.get(9)?.error?.code).toBe(-32602);

			const tools = (served.answers.get(10)?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
			expect(tools).toContain("read");
			expect(tools).toContain("session_list");
		},
		60_000,
	);

	it(
		"declares neither when asked to serve neither",
		async () => {
			const workspace = await workspaceWithCommand("plain", "Just the prompt.\n");

			const served = await serve(
				["--cwd", workspace, "--no-sessions", "--no-commands"],
				workspace,
				[
					ask(1, "initialize"),
					ask(2, "resources/list"),
					ask(3, "resources/templates/list"),
					ask(4, "prompts/list"),
					ask(5, "tools/list"),
				],
			);

			expect((served.answers.get(1)?.result as { capabilities: unknown }).capabilities).toEqual({
				tools: { listChanged: false },
			});
			expect(served.answers.get(2)?.error?.code).toBe(-32601);
			expect(served.answers.get(3)?.error?.code).toBe(-32601);
			expect(served.answers.get(4)?.error?.code).toBe(-32601);
			const tools = (served.answers.get(5)?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
			expect(tools).toContain("read");
			expect(tools).not.toContain("session_list");
		},
		60_000,
	);

	it(
		"keeps serving the sessions when one command file cannot be read",
		async () => {
			const workspace = await workspaceWithCommand("broken", "---\nnope: 1\n---\nThe prompt.\n");
			const dir = await mkdtemp(join(tmpdir(), "anvil-mcp-broken-sessions-"));
			const id = await sessionIn(dir, workspace);

			const served = await serve(
				["--cwd", workspace, "--session-dir", dir],
				workspace,
				[ask(1, "initialize"), ask(2, "resources/read", { uri: `anvil://sessions/${id}` })],
			);

			expect((served.answers.get(1)?.result as { capabilities: Record<string, unknown> }).capabilities).toEqual({
				tools: { listChanged: false },
				resources: { listChanged: false },
			});
			expect(served.stderr).toContain("[anvil] no project commands served");
			expect(String(contents(served.answers.get(2))[0].text)).toContain("hello from the transcript");
		},
		60_000,
	);
});
