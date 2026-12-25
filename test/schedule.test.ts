import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGatewayHandler, GatewayState, type GatewayAccount } from "@anvil-agent/gateway";
import { cancelJob, listJobs, startJob } from "@anvil-agent/jobs";
import {
	addScheduleEntry,
	isDue,
	isEnabled,
	nextRunAt,
	parseEvery,
	readSchedule,
	readScheduleState,
	recordScheduleRun,
	removeScheduleEntry,
	scheduleFile,
	scheduleStateFile,
	writeSchedule,
	type ScheduleEntry,
} from "@anvil-agent/schedule";

const root = process.cwd();
const servers: Server[] = [];

afterEach(async () => {
	await Promise.all(
		servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
	);
});

function anvil(args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
	const env = { ...process.env };
	delete env.ANVIL_DEBUG;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "apps", "cli", "bin", "anvil.ts"), ...args],
			{ cwd: mkdtempSync(join(tmpdir(), "anvil-cli-schedule-")), windowsHide: true, env },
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
	return mkdtemp(join(tmpdir(), "anvil-schedule-"));
}

async function writeJson(file: string, value: unknown): Promise<void> {
	await mkdir(join(file, ".."), { recursive: true });
	await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

const NIGHTLY: ScheduleEntry = { id: "nightly", prompt: "build it", every: "1h" };

/** A gateway that answers one turn with the word `done`. */
async function gateway(): Promise<string> {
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

describe("a schedule", () => {
	it("reads how often an entry runs, and refuses what is not a duration", () => {
		expect(parseEvery("30s")).toBe(30_000);
		expect(parseEvery("15m")).toBe(900_000);
		expect(parseEvery("2h")).toBe(7_200_000);
		expect(parseEvery("1d")).toBe(86_400_000);
		expect(parseEvery(" 1h ")).toBe(3_600_000);
		for (const bad of ["1x", "0m", "", "hour", "1.5h", "-5m"]) {
			expect(() => parseEvery(bad)).toThrow(/is not a duration; try 30s, 15m, 2h or 1d/);
		}
	});

	it("knows what is due, and when an entry runs next", () => {
		const now = new Date("2026-12-24T08:00:00.000Z");
		expect(isDue(NIGHTLY, undefined, now)).toBe(true);
		expect(nextRunAt(NIGHTLY, undefined, now)).toEqual(now);
		expect(isDue(NIGHTLY, { at: "2026-12-24T07:30:00.000Z" }, now)).toBe(false);
		expect(nextRunAt(NIGHTLY, { at: "2026-12-24T07:30:00.000Z" }, now)).toEqual(new Date("2026-12-24T08:30:00.000Z"));
		expect(isDue(NIGHTLY, { at: "2026-12-24T07:00:00.000Z" }, now)).toBe(true);
		expect(isEnabled(NIGHTLY)).toBe(true);
		expect(isEnabled({ ...NIGHTLY, enabled: false })).toBe(false);
	});

	it("has none when a workspace never scheduled anything", async () => {
		const cwd = await workspace();
		expect(await readSchedule(cwd)).toEqual([]);
		expect(await readScheduleState(cwd)).toEqual({});
	});

	it("adds and removes entries, and refuses the ones it cannot", async () => {
		const cwd = await workspace();
		await addScheduleEntry(cwd, NIGHTLY);
		await addScheduleEntry(cwd, { id: "hourly", prompt: "check the build", every: "15m", model: "mock-anthropic" });
		expect((await readSchedule(cwd)).map((entry) => entry.id)).toEqual(["nightly", "hourly"]);
		await expect(addScheduleEntry(cwd, NIGHTLY)).rejects.toThrow(/entry "nightly" is already scheduled/);
		await expect(addScheduleEntry(cwd, { id: "bad", prompt: "x", every: "1x" })).rejects.toThrow(
			/every "1x" is not a duration/,
		);
		await removeScheduleEntry(cwd, "nightly");
		expect((await readSchedule(cwd)).map((entry) => entry.id)).toEqual(["hourly"]);
		await expect(removeScheduleEntry(cwd, "nightly")).rejects.toThrow(/no entry "nightly"/);
	});

	it("refuses a file it cannot read", async () => {
		const cwd = await workspace();
		const file = scheduleFile(cwd);
		await mkdir(join(cwd, ".anvil"), { recursive: true });
		await writeFile(file, "{ not json", "utf8");
		await expect(readSchedule(cwd)).rejects.toThrow(`${file} is not JSON`);
		await writeJson(file, { entries: [] });
		await expect(readSchedule(cwd)).rejects.toThrow(`${file} needs a "jobs" array`);
		await writeJson(file, { jobs: ["nightly"] });
		await expect(readSchedule(cwd)).rejects.toThrow(/entry 1 is not an object/);
		await writeJson(file, { jobs: [{ id: "nightly", prompt: "x", every: "1h", when: "noon" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/unknown key "when"/);
		await writeJson(file, { jobs: [{ id: "nightly", every: "1h" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/entry "nightly" needs a prompt/);
		await writeJson(file, { jobs: [{ id: "nightly", prompt: "x" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/entry "nightly" needs an every/);
		await writeJson(file, { jobs: [{ id: "nightly", prompt: "x", every: "1h", permission: "root" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/unknown permission "root"/);
		await writeJson(file, { jobs: [{ id: "nightly", prompt: "x", every: "1h", enabled: "no" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/enabled that is not true or false/);
		await writeJson(file, { jobs: [{ id: "n 1", prompt: "x", every: "1h" }] });
		await expect(readSchedule(cwd)).rejects.toThrow(/needs an id of letters, digits/);
		await writeJson(file, { jobs: [NIGHTLY, NIGHTLY] });
		await expect(readSchedule(cwd)).rejects.toThrow(/entry "nightly" is listed twice/);
	});

	it("remembers what it started, and refuses a state it cannot read", async () => {
		const cwd = await workspace();
		await recordScheduleRun(cwd, "nightly", new Date("2026-12-24T08:00:00.000Z"), "job-20261224-080000-9f3a");
		expect(await readScheduleState(cwd)).toEqual({
			nightly: { at: "2026-12-24T08:00:00.000Z", jobId: "job-20261224-080000-9f3a" },
		});
		await recordScheduleRun(cwd, "hourly", new Date("2026-12-24T08:05:00.000Z"));
		expect((await readScheduleState(cwd)).hourly).toEqual({ at: "2026-12-24T08:05:00.000Z" });
		await writeFile(scheduleStateFile(cwd), JSON.stringify({ nightly: { at: "never" } }), "utf8");
		await expect(readScheduleState(cwd)).rejects.toThrow(/entry "nightly" has no time it ran at/);
	});
});

describe("anvil schedule", () => {
	it("says where a schedule would be when there is none", async () => {
		const cwd = await workspace();
		const listed = await anvil(["schedule", "--cwd", cwd]);
		expect(listed.status).toBe(0);
		expect(listed.stdout).toContain(`no schedule in ${scheduleFile(cwd)}`);
		expect(JSON.parse((await anvil(["schedule", "--cwd", cwd, "--json"])).stdout)).toEqual([]);
	}, 60_000);

	it("adds an entry, lists it, and removes it again", async () => {
		const cwd = await workspace();
		const added = await anvil(["schedule", "add", "nightly", "--every", "1h", "--prompt", "build it", "--cwd", cwd]);
		expect(added.status).toBe(0);
		expect(added.stdout).toContain("[anvil] scheduled nightly every 1h");
		expect(JSON.parse(await readFile(scheduleFile(cwd), "utf8"))).toEqual({ jobs: [NIGHTLY] });

		const listed = await anvil(["schedule", "--cwd", cwd]);
		expect(listed.stdout).toMatch(/nightly\s+1h\s+\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+build it/);

		const removed = await anvil(["schedule", "remove", "nightly", "--cwd", cwd]);
		expect(removed.status).toBe(0);
		expect(removed.stdout).toContain("[anvil] removed nightly from the schedule");
		expect((await anvil(["schedule", "--cwd", cwd])).stdout).toContain("no schedule in");
	}, 60_000);

	it("refuses what it cannot do in one line", async () => {
		const cwd = await workspace();
		await anvil(["schedule", "add", "nightly", "--every", "1h", "--prompt", "build it", "--cwd", cwd]);
		const cases: [string[], RegExp][] = [
			[["schedule", "add", "nightly", "--every", "1h", "--prompt", "again", "--cwd", cwd], /already scheduled/],
			[["schedule", "add", "other", "--prompt", "x", "--cwd", cwd], /--every is required/],
			[["schedule", "add", "other", "--every", "1h", "--cwd", cwd], /--prompt is required/],
			[["schedule", "add", "other", "--every", "1x", "--prompt", "x", "--cwd", cwd], /is not a duration/],
			[["schedule", "add", "other", "--every", "1h", "--prompt", "x", "--permission", "root", "--cwd", cwd], /unknown --permission root/],
			[["schedule", "add", "--every", "1h", "--prompt", "x", "--cwd", cwd], /needs an id/],
			[["schedule", "remove", "hourly", "--cwd", cwd], /no entry "hourly"/],
			[["schedule", "remove", "--cwd", cwd], /needs an id/],
			[["schedule", "start", "--cwd", cwd], /unknown schedule action "start"/],
			[["schedule", "run", "--cwd", cwd, "--now", "noon"], /invalid --now noon/],
			[["schedule", "run", "--cwd", cwd, "--loop", "--now", "2026-12-24T08:00:00.000Z"], /--loop runs in the foreground/],
		];
		for (const [args, expected] of cases) {
			const refused = await anvil(args);
			expect(refused.status, args.join(" ")).toBe(1);
			expect(refused.stderr.trim(), args.join(" ")).toMatch(expected);
			expect(refused.stderr.trim().split("\n"), args.join(" ")).toHaveLength(1);
		}
	}, 120_000);

	it("starts the entry that is due as a job that finishes on its own", async () => {
		const cwd = await workspace();
		const url = await gateway();
		await writeJson(join(cwd, ".anvil", "config.json"), { gatewayUrl: url, model: "mock-anthropic" });
		await anvil(["schedule", "add", "nightly", "--every", "1h", "--prompt", "build it", "--cwd", cwd]);

		const started = await anvil(["schedule", "run", "--cwd", cwd, "--now", "2026-12-24T08:00:00.000Z"]);
		expect(started.status).toBe(0);
		const id = /started job (job-\d{8}-\d{6}-[0-9a-f]{4})/.exec(started.stdout)?.[1];
		expect(id).toBeDefined();
		if (id === undefined) return;

		const waited = await anvil(["jobs", "wait", id, "--cwd", cwd, "--timeout", "90", "--json"]);
		expect(waited.status).toBe(0);
		expect(JSON.parse(waited.stdout)).toMatchObject({ status: "done", exitCode: 0, prompt: "build it" });
		expect((await anvil(["jobs", "logs", id, "--cwd", cwd])).stdout).toContain("done");
		expect((await readScheduleState(cwd)).nightly).toEqual({ at: "2026-12-24T08:00:00.000Z", jobId: id });

		const listed = JSON.parse((await anvil(["schedule", "--cwd", cwd, "--json"])).stdout) as { nextRunAt: string }[];
		expect(listed[0]?.nextRunAt).toBe("2026-12-24T09:00:00.000Z");

		const soon = await anvil(["schedule", "run", "--cwd", cwd, "--now", "2026-12-24T08:30:00.000Z"]);
		expect(soon.stdout.trim()).toBe("nothing due");
		expect(await listJobs(cwd)).toHaveLength(1);

		const later = await anvil(["schedule", "run", "--cwd", cwd, "--now", "2026-12-24T09:00:00.000Z", "--json"]);
		const report = JSON.parse(later.stdout) as { started: { id: string; jobId: string }[]; skipped: unknown[] };
		expect(report.started).toHaveLength(1);
		expect(report.skipped).toEqual([]);
		const second = report.started[0]?.jobId ?? "";
		await anvil(["jobs", "wait", second, "--cwd", cwd, "--timeout", "90"]);
		expect(await listJobs(cwd)).toHaveLength(2);
	}, 120_000);

	it("leaves an entry whose last job is still running, and one that is switched off", async () => {
		const cwd = await workspace();
		await writeSchedule(cwd, [
			{ ...NIGHTLY, enabled: false },
			{ id: "hourly", prompt: "check the build", every: "15m" },
		]);
		const long = await startJob({
			cwd,
			prompt: "check the build",
			command: process.execPath,
			args: ["-e", "setTimeout(() => {}, 60000)"],
		});
		await writeJson(scheduleStateFile(cwd), {
			hourly: { at: "2026-12-24T07:00:00.000Z", jobId: long.id },
		});

		const ran = await anvil(["schedule", "run", "--cwd", cwd, "--now", "2026-12-24T08:00:00.000Z"]);
		expect(ran.status).toBe(0);
		expect(ran.stdout.trim()).toBe(`[anvil] hourly still running as ${long.id}`);
		expect((await listJobs(cwd)).map((job) => job.id)).toEqual([long.id]);
		expect((await anvil(["schedule", "--cwd", cwd])).stdout).toMatch(/nightly\s+1h\s+off\s+build it/);
		await cancelJob(cwd, long.id);

		const free = await anvil(["schedule", "run", "--cwd", cwd, "--now", "2026-12-24T08:01:00.000Z", "--json"]);
		const report = JSON.parse(free.stdout) as { started: { id: string; jobId: string }[] };
		expect(report.started.map((entry) => entry.id)).toEqual(["hourly"]);
		const started = report.started[0]?.jobId ?? "";
		if ((await listJobs(cwd)).find((job) => job.id === started)?.status === "running") await cancelJob(cwd, started);
	}, 120_000);

	it("stops a loop that has nothing to run", async () => {
		const cwd = await workspace();
		const looped = await anvil(["schedule", "run", "--cwd", cwd, "--loop"]);
		expect(looped.status).toBe(0);
		expect(looped.stdout.trim()).toBe(`no entry to run in ${scheduleFile(cwd)}`);
	}, 60_000);
});
