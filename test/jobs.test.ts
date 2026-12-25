import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState, type GatewayAccount } from "@anvil-agent/gateway";
import {
	cancelJob,
	finishJob,
	jobFile,
	jobLog,
	jobsDir,
	listJobs,
	newJobId,
	readJob,
	readJobLog,
	startJob,
	viewOf,
	type JobRecord,
} from "@anvil-agent/jobs";

const root = process.cwd();

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-jobs-")), windowsHide: true, env },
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

async function workspace(): Promise<string> {
	return mkdtemp(join(tmpdir(), "anvil-jobs-"));
}

async function writeRecord(cwd: string, record: JobRecord): Promise<string> {
	await mkdir(jobsDir(cwd), { recursive: true });
	const file = jobFile(cwd, record.id);
	await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, "utf8");
	return file;
}

function record(id: string, over: Partial<JobRecord> = {}): JobRecord {
	return {
		id,
		prompt: "build it",
		cwd: ".",
		pid: 1,
		startedAt: "2026-12-24T08:00:00.000Z",
		status: "running",
		...over,
	};
}

/** Waits for something that a detached process only becomes true of after a moment. */
async function until(condition: () => Promise<boolean> | boolean, what: string): Promise<void> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		if (await condition()) return;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

async function gone(pid: number): Promise<boolean> {
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "EPERM";
	}
}

/** A pid whose process has ended, so a record that names it reads as lost on every platform. */
async function aPidThatIsGone(): Promise<number> {
	const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
	const pid = child.pid ?? 0;
	await new Promise<void>((resolve) => child.once("close", () => resolve()));
	await until(() => gone(pid), "the process to be gone");
	return pid;
}

describe("a job record", () => {
	it("mints ids that sort by the time they were minted", () => {
		const first = newJobId(new Date("2026-12-24T08:35:12.000Z"));
		const second = newJobId(new Date("2026-12-24T08:35:13.000Z"));
		expect(first).toMatch(/^job-20261224-083512-[0-9a-f]{4}$/);
		expect(second > first).toBe(true);
		expect(newJobId()).not.toBe(newJobId());
	});

	it("refuses an id that is not one, and a job that is not there", async () => {
		const cwd = await workspace();
		await expect(readJob(cwd, "../../etc/passwd")).rejects.toThrow(/is not a job id/);
		await expect(readJob(cwd, "job-20261224-083512-9f3a")).rejects.toThrow(/no job job-20261224-083512-9f3a/);
	});

	it("reads a job whose process is gone as lost, and one that is still there as running", async () => {
		const cwd = await workspace();
		await writeRecord(cwd, record("job-20261224-083512-9f3a", { pid: await aPidThatIsGone() }));
		await writeRecord(cwd, record("job-20261224-083513-9f3b", { pid: process.pid }));
		await writeRecord(cwd, record("job-20261224-083514-9f3c", { pid: 1, status: "done", endedAt: "2026-12-24T08:40:00.000Z" }));

		const jobs = await listJobs(cwd);
		expect(jobs.map((job) => [job.id, job.status, job.alive])).toEqual([
			["job-20261224-083514-9f3c", "done", false],
			["job-20261224-083513-9f3b", "running", true],
			["job-20261224-083512-9f3a", "lost", false],
		]);
		expect(jobs[0]?.log).toBe(jobLog(cwd, "job-20261224-083514-9f3c"));
	});

	it("has none when the workspace started none", async () => {
		expect(await listJobs(await workspace())).toEqual([]);
	});

	it("keeps how a job already ended", async () => {
		const cwd = await workspace();
		const file = await writeRecord(
			cwd,
			record("job-20261224-083512-9f3a", { status: "cancelled", endedAt: "2026-12-24T08:40:00.000Z" }),
		);

		expect(await finishJob(file, { status: "done", exitCode: 0 })).toMatchObject({ status: "cancelled" });
	});

	it("waits for a record that is still being written", async () => {
		const cwd = await workspace();
		await mkdir(jobsDir(cwd), { recursive: true });
		const file = jobFile(cwd, "job-20261224-083512-9f3a");
		const finished = finishJob(file, { status: "done", exitCode: 0, sessionId: "s1" });
		await new Promise((resolve) => setTimeout(resolve, 60));
		await writeFile(file, `${JSON.stringify(record("job-20261224-083512-9f3a", { pid: 4242 }))}\n`, "utf8");

		const ended = await finished;
		expect(ended).toMatchObject({ status: "done", exitCode: 0, sessionId: "s1", pid: 4242 });
		expect(ended.endedAt).toBeDefined();
	});
});

describe("a job process", () => {
	it("runs detached, keeps what it printed, and is lost once it is gone", async () => {
		const cwd = await workspace();
		const started = await startJob({
			cwd,
			prompt: "say hi",
			command: process.execPath,
			args: ["-e", "console.log('hi from the job')"],
		});

		expect(started).toMatchObject({ status: "running", prompt: "say hi", cwd });
		expect(started.pid).toBeGreaterThan(0);
		await until(() => gone(started.pid), "the job to end");
		expect(await readJobLog(cwd, started.id)).toContain("hi from the job");
		expect(viewOf(await readJob(cwd, started.id), cwd).status).toBe("lost");
	});

	it("refuses an id that is not one", async () => {
		await expect(
			startJob({ cwd: await workspace(), prompt: "x", command: process.execPath, args: ["-e", ""], id: "nope" }),
		).rejects.toThrow(/is not a job id/);
	});

	it("stops a job and everything it started", async () => {
		const cwd = await workspace();
		const started = await startJob({
			cwd,
			prompt: "sleep",
			command: process.execPath,
			args: ["-e", "setTimeout(() => {}, 60000)"],
		});

		const cancelled = await cancelJob(cwd, started.id);
		expect(cancelled).toMatchObject({ status: "cancelled" });
		expect(cancelled.endedAt).toBeDefined();
		await until(() => gone(started.pid), "the job to stop");
		await expect(cancelJob(cwd, started.id)).rejects.toThrow(/already ended as cancelled/);
	});
});

const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

/** One account that answers every turn with the same word. */
async function startGateway(): Promise<string> {
	const account: GatewayAccount = {
		id: "a",
		provider: "mock-anthropic",
		protocol: "anthropic-messages",
		baseUrl: "http://upstream.test",
		apiKey: "a",
		models: ["mock-anthropic"],
	};
	const fetchFn: typeof globalThis.fetch = async () =>
		new Response(
			[
				'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_up","type":"message","role":"assistant","model":"mock-anthropic","content":[],"usage":{"input_tokens":10,"output_tokens":0}}}\n\n',
				'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
				'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"done"}}\n\n',
				'event: content_block_stop\ndata: {"type":"content_block_stop","index":0,"content_block":{"type":"text","text":""}}\n\n',
				'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":2}}\n\n',
				'event: message_stop\ndata: {"type":"message_stop"}\n\n',
			].join(""),
			{ status: 200, headers: { "content-type": "text/event-stream" } },
		);
	const handler = createGatewayHandler({ accounts: [account], fetch: fetchFn, state: new GatewayState() });
	const server = createServer((req, res) => {
		void handler(req, res);
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const { port } = server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

const QUIET = ["--no-memory", "--no-skills", "--no-extensions", "--no-codemode", "--no-delegate", "--no-mcp"];

describe("anvil run --background", () => {
	it("starts a run that finishes on its own, and says how it ended", async () => {
		const cwd = await workspace();
		const gateway = await startGateway();

		const started = await anvil(["run", "--background", "--cwd", cwd, "--prompt", "build it", "--gateway", gateway, "--model", "mock-anthropic", ...QUIET]);
		expect(started.status).toBe(0);
		const id = /job (job-\d{8}-\d{6}-[0-9a-f]{4}) started as pid \d+/.exec(started.stdout)?.[1];
		expect(id).toBeDefined();
		if (id === undefined) return;

		const waited = await anvil(["jobs", "wait", id, "--cwd", cwd, "--timeout", "60", "--json"]);
		expect(waited.status).toBe(0);
		const job = JSON.parse(waited.stdout) as { status: string; exitCode: number; sessionId?: string; prompt: string };
		expect(job).toMatchObject({ status: "done", exitCode: 0, prompt: "build it" });
		expect(job.sessionId).toBeDefined();

		const log = await anvil(["jobs", "logs", id, "--cwd", cwd]);
		expect(log.status).toBe(0);
		expect(log.stdout).toContain("done");
		expect(log.stdout).toContain(`[anvil] session ${job.sessionId}`);

		const table = await anvil(["jobs", "--cwd", cwd]);
		expect(table.status).toBe(0);
		expect(table.stdout).toMatch(new RegExp(`${id}\\s+done\\s+\\d+\\s+${job.sessionId}\\s+build it`));

		const cancelled = await anvil(["jobs", "cancel", id, "--cwd", cwd]);
		expect(cancelled.status).toBe(1);
		expect(cancelled.stderr).toContain(`job ${id} already ended as done`);
	}, 120_000);

	it("records a run that could not finish", async () => {
		const cwd = await workspace();

		const started = await anvil(["run", "--background", "--cwd", cwd, "--prompt", "build it", "--gateway", "http://127.0.0.1:9", "--model", "mock-anthropic", "--no-retry", ...QUIET]);
		expect(started.status).toBe(0);
		const id = /job (job-\d{8}-\d{6}-[0-9a-f]{4}) started/.exec(started.stdout)?.[1];
		expect(id).toBeDefined();
		if (id === undefined) return;

		const waited = await anvil(["jobs", "wait", id, "--cwd", cwd, "--timeout", "60", "--json"]);
		expect(waited.status).toBe(1);
		const job = JSON.parse(waited.stdout) as { status: string; error?: string };
		expect(job.status).toBe("failed");
		expect(job.error).toBeDefined();
	}, 120_000);

	it("refuses to start without a prompt, and says where jobs would be when there are none", async () => {
		const cwd = await workspace();

		const refused = await anvil(["run", "--background", "--cwd", cwd]);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain("[anvil] --prompt is required");

		const empty = await anvil(["jobs", "--cwd", cwd]);
		expect(empty.status).toBe(0);
		expect(empty.stdout).toContain(`no jobs in ${jobsDir(cwd)}`);
	}, 60_000);
});

describe("a job that is still running", () => {
	it("can be cancelled, and its log followed to the end", async () => {
		const cwd = await workspace();
		const started = await startJob({
			cwd,
			prompt: "sleep",
			command: process.execPath,
			args: ["-e", "console.log('starting'); setTimeout(() => {}, 60000)"],
		});
		await until(async () => (await readJobLog(cwd, started.id)).includes("starting"), "the job to print");

		const listed = await anvil(["jobs", "--cwd", cwd, "--json"]);
		expect(listed.status).toBe(0);
		expect(JSON.parse(listed.stdout)).toMatchObject([{ id: started.id, status: "running", alive: true }]);

		const followed = anvil(["jobs", "logs", started.id, "--cwd", cwd, "--follow"]);
		const cancelled = await anvil(["jobs", "cancel", started.id, "--cwd", cwd]);
		expect(cancelled.status).toBe(0);
		expect(cancelled.stdout).toContain(`[anvil] job ${started.id} cancelled`);

		const log = await followed;
		expect(log.status).toBe(0);
		expect(log.stdout).toContain("starting");
		expect((await readJob(cwd, started.id)).status).toBe("cancelled");
		await until(() => gone(started.pid), "the job to stop");
	}, 120_000);
});

describe("what a job wrote", () => {
	it("is read back exactly", async () => {
		const cwd = await workspace();
		const started = await startJob({
			cwd,
			prompt: "say hi",
			command: process.execPath,
			args: ["-e", "process.stdout.write('no newline')"],
		});
		await until(() => gone(started.pid), "the job to end");
		expect(await readJobLog(cwd, started.id)).toBe("no newline");
		expect(await readFile(jobLog(cwd, started.id), "utf8")).toBe("no newline");
	});
});
