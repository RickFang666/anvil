import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, defaultAccounts, GatewayState } from "@anvil-agent/gateway";
import {
	bwrapArguments,
	findSandbox,
	planSandbox,
	probeSandbox,
	sandboxedShell,
	sandboxPolicy,
	seatbeltProfile,
	SandboxUnavailableError,
	type SandboxAvailability,
	type SandboxPlan,
} from "@anvil-agent/sandbox";
import { runPrompt, type RunOptions } from "@anvil-agent/server";
import { createBashTool, createWorkspace } from "@anvil-agent/tools";

const NONE: SandboxAvailability = { kind: "none", reason: "nothing here" };
const SEATBELT: SandboxAvailability = { kind: "seatbelt", program: "/usr/bin/sandbox-exec" };
const BWRAP: SandboxAvailability = { kind: "bwrap", program: "/usr/bin/bwrap" };
const POLICY = { writable: ["/work", "/tmp"], network: false };

function executableOnly(...paths: readonly string[]): (path: string) => boolean {
	return (path) => paths.includes(path);
}

describe("finding a sandbox", () => {
	it("takes Seatbelt on macOS and bubblewrap from PATH on Linux", () => {
		expect(findSandbox({ platform: "darwin", executable: executableOnly("/usr/bin/sandbox-exec") })).toEqual({
			kind: "seatbelt",
			program: "/usr/bin/sandbox-exec",
		});
		expect(
			findSandbox({ platform: "linux", env: { PATH: "/nope:/opt/bin" }, executable: executableOnly("/opt/bin/bwrap") }),
		).toEqual({ kind: "bwrap", program: "/opt/bin/bwrap" });
	});

	it("says why when the platform offers nothing", () => {
		expect(findSandbox({ platform: "win32" })).toEqual({
			kind: "none",
			reason: "win32 has no sandbox a Node process can enforce",
		});
		expect(findSandbox({ platform: "darwin", executable: executableOnly() }).reason).toContain("sandbox-exec");
		expect(
			findSandbox({ platform: "linux", env: { PATH: "/opt/bin" }, executable: executableOnly() }).reason,
		).toContain("bwrap");
	});
});

describe("the Seatbelt profile", () => {
	it("denies everything, then allows reads, the writable paths and nothing else", () => {
		const profile = seatbeltProfile(POLICY);
		const rules = profile.split("\n");
		expect(rules[0]).toBe("(version 1)");
		expect(rules[1]).toBe("(deny default)");
		expect(profile).toContain("(allow file-read*)");
		expect(profile).toContain('(allow file-write* (subpath "/work"))');
		expect(profile).toContain('(allow file-write* (subpath "/tmp"))');
		expect(profile).toContain("(deny network*)");
		expect(profile).not.toContain("(allow network*)");
		expect(profile).not.toContain('(allow file-write* (subpath "/"))');
	});

	it("opens the network only when the policy does, and quotes a path with a quote in it", () => {
		const profile = seatbeltProfile({ writable: ['/we"ird'], network: true });
		expect(profile).toContain('(allow file-write* (subpath "/we\\"ird"))');
		expect(profile).toContain("(allow network*)");
		expect(profile).not.toContain("(deny network*)");
	});
});

describe("the bubblewrap arguments", () => {
	it("mounts the filesystem read-only and binds only the writable paths", () => {
		expect(bwrapArguments(POLICY, "/work")).toEqual([
			"--die-with-parent",
			"--ro-bind",
			"/",
			"/",
			"--dev",
			"/dev",
			"--proc",
			"/proc",
			"--bind",
			"/work",
			"/work",
			"--bind",
			"/tmp",
			"/tmp",
			"--unshare-net",
			"--chdir",
			"/work",
			"--",
		]);
	});

	it("leaves the network alone when the policy allows it", () => {
		expect(bwrapArguments({ writable: [], network: true }, "/work")).not.toContain("--unshare-net");
	});
});

describe("planning a run", () => {
	it("runs a command as before when sandboxing is off", () => {
		expect(planSandbox({ mode: "off", cwd: "/work", policy: POLICY }, SEATBELT)).toEqual({
			kind: "none",
			args: [],
			reason: "sandboxing is off",
		});
	});

	it("falls back with a reason in auto mode, and refuses in required mode", () => {
		expect(planSandbox({ mode: "auto", cwd: "/work", policy: POLICY }, NONE)).toEqual({
			kind: "none",
			args: [],
			reason: "nothing here",
		});
		expect(() => planSandbox({ mode: "required", cwd: "/work", policy: POLICY }, NONE)).toThrow(SandboxUnavailableError);
	});

	it("builds the wrapper for each mechanism", () => {
		const seatbelt = planSandbox({ mode: "auto", cwd: "/work", policy: POLICY }, SEATBELT);
		expect(seatbelt.kind).toBe("seatbelt");
		expect(seatbelt.args.slice(0, 1)).toEqual(["-p"]);
		expect(sandboxedShell(seatbelt, "/bin/sh", "ls")).toEqual({
			file: "/usr/bin/sandbox-exec",
			args: ["-p", seatbeltProfile(POLICY), "/bin/sh", "-c", "ls"],
		});

		const bwrap = planSandbox({ mode: "required", cwd: "/work", policy: POLICY }, BWRAP);
		expect(sandboxedShell(bwrap, "/bin/sh", "ls").args.at(-4)).toBe("--");
		expect(sandboxedShell(bwrap, "/bin/sh", "ls").args.slice(-3)).toEqual(["/bin/sh", "-c", "ls"]);
	});

	it("leaves a command unwrapped when there is no plan", () => {
		expect(sandboxedShell({ kind: "none", args: [] }, "/bin/sh", "ls")).toEqual({
			file: "/bin/sh",
			args: ["-c", "ls"],
		});
	});
});

describe("the policy a mode produces", () => {
	it("keeps the temporary directories writable and the workspace read-only in a read-only run", () => {
		const policy = sandboxPolicy({
			workspace: "/work",
			writeWorkspace: false,
			network: false,
			tempDirs: ["/tmp"],
		});
		expect(policy).toEqual({ writable: ["/tmp"], network: false });
	});

	it("adds the workspace and the extra roots, once each", () => {
		const policy = sandboxPolicy({
			workspace: "/work",
			writeWorkspace: true,
			network: true,
			extraWritable: ["/repo/.git"],
			tempDirs: ["/tmp", "/tmp"],
		});
		expect(policy).toEqual({ writable: ["/tmp", "/work", "/repo/.git"], network: true });
	});

	it("uses the system temporary directories by default", () => {
		const policy = sandboxPolicy({ workspace: "/work", writeWorkspace: true, network: false });
		expect(policy.writable).toContain(tmpdir());
		expect(policy.writable).toContain("/work");
	});
});

describe("probing a sandbox", () => {
	it("keeps a sandbox that runs nothing, and drops one that fails", async () => {
		const calls: string[][] = [];
		const ok = await probeSandbox(BWRAP, {
			run: async (program, args) => {
				calls.push([program, ...args]);
				return { code: 0, stderr: "" };
			},
		});
		expect(ok).toEqual(BWRAP);
		expect(calls[0]?.[0]).toBe("/usr/bin/bwrap");
		expect(calls[0]?.slice(-3)).toEqual(["/bin/sh", "-c", "exit 0"]);

		const refused = await probeSandbox(SEATBELT, {
			run: async () => ({ code: 1, stderr: "sandbox-exec: sandbox_apply: Operation not permitted\n" }),
		});
		expect(refused.kind).toBe("none");
		expect(refused.reason).toContain("Operation not permitted");

		const thrown = await probeSandbox(SEATBELT, {
			run: async () => {
				throw new Error("spawn ENOENT");
			},
		});
		expect(thrown.reason).toContain("spawn ENOENT");
	});

	it("has nothing to probe when nothing is available", async () => {
		expect(await probeSandbox(NONE)).toEqual(NONE);
	});
});

/** The real thing, wherever a machine has one: a command may write its workspace and nothing else. */
const available = await probeSandbox(findSandbox());
const sandboxed = available.kind !== "none";

describe.skipIf(!sandboxed)("a sandboxed command", () => {
	it("writes inside the workspace, is refused outside it, and reads everywhere", async () => {
		const workspace = await mkdtemp(join(tmpdir(), "anvil-sandbox-"));
		const outside = await mkdtemp(join(tmpdir(), "anvil-outside-"));
		const plan = planSandbox(
			{
				mode: "required",
				cwd: workspace,
				policy: sandboxPolicy({ workspace, writeWorkspace: true, network: false, tempDirs: [] }),
			},
			available,
		);
		const tool = createBashTool(createWorkspace(workspace), undefined, { sandbox: plan });

		const inside = await tool.execute("call_1", { command: "echo hi > inside.txt" }, undefined);
		expect(inside.isError ?? false).toBe(false);
		expect(await readFile(join(workspace, "inside.txt"), "utf-8")).toBe("hi\n");

		const denied = await tool.execute("call_2", { command: `echo hi > ${join(outside, "escape.txt")}` }, undefined);
		expect(denied.isError).toBe(true);
		expect(await readFile(join(outside, "escape.txt"), "utf-8").catch(() => "absent")).toBe("absent");

		await writeFile(join(outside, "readable.txt"), "seen\n");
		const reads = await tool.execute("call_3", { command: `cat ${join(outside, "readable.txt")}` }, undefined);
		expect(reads.isError ?? false).toBe(false);
		expect(JSON.stringify(reads)).toContain("seen");
	});
});

describe("a plan that cannot apply", () => {
	it("runs the command with the user's own permissions", async () => {
		const workspace = await mkdtemp(join(tmpdir(), "anvil-plain-"));
		const plan: SandboxPlan = { kind: "none", args: [], reason: "sandboxing is off" };
		const tool = createBashTool(createWorkspace(workspace), undefined, { sandbox: plan });
		const result = await tool.execute("call_1", { command: "echo hi" }, undefined);
		expect(result.isError ?? false).toBe(false);
		expect(JSON.stringify(result)).toContain("hi");
	});

	it("reports a sandbox program that does not exist instead of running the command", async () => {
		if (process.platform === "win32") return;
		const workspace = await mkdtemp(join(tmpdir(), "anvil-missing-"));
		const tool = createBashTool(createWorkspace(workspace), undefined, {
			sandbox: { kind: "bwrap", program: "/nonexistent/bwrap", args: ["--"] },
		});
		const result = await tool.execute("call_1", { command: "echo hi" }, undefined);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).toContain("bwrap");
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

async function startGateway(): Promise<string> {
	const handler = createGatewayHandler({
		accounts: defaultAccounts("http://upstream.test"),
		fetch: async () =>
			new Response(
				[
					'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":1,"output_tokens":0}}}\n\n',
					'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
					'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
					'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
					'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n',
					'event: message_stop\ndata: {"type":"message_stop"}\n\n',
				].join(""),
				{ status: 200, headers: { "content-type": "text/event-stream" } },
			),
		state: new GatewayState(),
	});
	const server = createServer((request, response) => {
		void handler(request, response);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

async function run(overrides: Partial<RunOptions>) {
	return await runPrompt({
		cwd: await mkdtemp(join(tmpdir(), "anvil-sandbox-run-")),
		prompt: "say ok",
		gatewayUrl: await startGateway(),
		model: "mock-anthropic",
		memory: false,
		skills: false,
		extensions: false,
		codemode: false,
		delegate: false,
		mcp: false,
		...overrides,
	});
}

describe("a run's sandbox", () => {
	it("leaves commands alone unless a sandbox is asked for", async () => {
		const result = await run({});
		expect(result.sandbox).toBe("none");
		expect(result.sandboxReason).toBe("sandboxing is off");
	});

	it("takes the machine's sandbox in auto mode, and says why when there is none", async () => {
		const result = await run({ sandbox: "auto" });
		if (available.kind === "none") {
			expect(result.sandbox).toBe("none");
			expect(result.sandboxReason).toContain("no sandbox");
		} else {
			expect(result.sandbox).toBe(available.kind);
			expect(result.sandboxReason).toBeUndefined();
		}
	});

	it("refuses to start a run that requires a sandbox this machine lacks", async () => {
		if (available.kind !== "none") {
			expect((await run({ sandbox: "required" })).sandbox).toBe(available.kind);
			return;
		}
		await expect(run({ sandbox: "required" })).rejects.toThrow(/required/);
	});
});
