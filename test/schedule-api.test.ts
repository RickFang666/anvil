import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startUi, type UiServer } from "@anvil-agent/ui";

const uis: UiServer[] = [];

afterEach(async () => {
	await Promise.all(uis.splice(0).map((ui) => ui.close()));
});

interface EntryView {
	id: string;
	prompt: string;
	every: string;
	model?: string;
	permission?: string;
	enabled: boolean;
	nextRunAt: string;
}

interface EntriesBody {
	entries: EntryView[];
}

async function startScheduleUi(): Promise<{ ui: UiServer; cwd: string }> {
	const cwd = await mkdtemp(join(tmpdir(), "anvil-schedule-api-"));
	const ui = await startUi({
		port: 0,
		run: {
			cwd,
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
	return { ui, cwd };
}

const post = (url: string, body: unknown): Promise<Response> =>
	fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function entriesOf(ui: UiServer): Promise<EntryView[]> {
	const response = await fetch(`${ui.url}/api/schedule`);
	expect(response.status).toBe(200);
	return ((await response.json()) as EntriesBody).entries;
}

async function postEntries(ui: UiServer, path: string, body: unknown): Promise<{ status: number; entries?: EntryView[]; error?: string }> {
	const response = await post(`${ui.url}${path}`, body);
	const parsed = (await response.json()) as { entries?: EntryView[]; error?: string };
	return { status: response.status, ...parsed };
}

describe("the schedule routes", { timeout: 60_000 }, () => {
	it("lists, adds, switches on and off, and removes entries", async () => {
		const { ui, cwd } = await startScheduleUi();
		expect(await entriesOf(ui)).toEqual([]);

		const added = await postEntries(ui, "/api/schedule", { id: "nightly", prompt: "tidy the repo", every: "1d" });
		expect(added.status).toBe(200);
		expect(added.entries).toHaveLength(1);
		expect(added.entries?.[0]).toMatchObject({ id: "nightly", prompt: "tidy the repo", every: "1d", enabled: true });
		expect(Number.isNaN(Date.parse(added.entries?.[0]?.nextRunAt ?? ""))).toBe(false);
		// The list is the same shape the add answered with (nextRunAt is "now" for an entry that never ran).
		const withoutNext = (entries: EntryView[]): Omit<EntryView, "nextRunAt">[] =>
			entries.map(({ nextRunAt: _next, ...rest }) => rest);
		expect(withoutNext(await entriesOf(ui))).toEqual(withoutNext(added.entries ?? []));

		const withOptions = await postEntries(ui, "/api/schedule", {
			id: "tidy_2",
			prompt: "check the tests",
			every: "15m",
			model: "mock-sonnet",
			permission: "read-only",
			enabled: false,
		});
		expect(withOptions.status).toBe(200);
		expect(withOptions.entries?.map((entry) => entry.id)).toEqual(["nightly", "tidy_2"]);
		expect(withOptions.entries?.[1]).toMatchObject({
			id: "tidy_2",
			prompt: "check the tests",
			every: "15m",
			model: "mock-sonnet",
			permission: "read-only",
			enabled: false,
		});
		expect((await entriesOf(ui)).map((entry) => entry.id)).toEqual(["nightly", "tidy_2"]);

		const off = await postEntries(ui, "/api/schedule/nightly/enabled", { enabled: false });
		expect(off.status).toBe(200);
		expect(off.entries?.find((entry) => entry.id === "nightly")?.enabled).toBe(false);
		expect((await entriesOf(ui)).find((entry) => entry.id === "nightly")?.enabled).toBe(false);
		// Switching one entry leaves the others as they were.
		expect((await entriesOf(ui)).find((entry) => entry.id === "tidy_2")?.enabled).toBe(false);

		const on = await postEntries(ui, "/api/schedule/nightly/enabled", { enabled: true });
		expect(on.status).toBe(200);
		expect(on.entries?.find((entry) => entry.id === "nightly")?.enabled).toBe(true);

		const removed = await fetch(`${ui.url}/api/schedule/nightly`, { method: "DELETE" });
		expect(removed.status).toBe(200);
		expect(((await removed.json()) as EntriesBody).entries.map((entry) => entry.id)).toEqual(["tidy_2"]);
		expect((await entriesOf(ui)).map((entry) => entry.id)).toEqual(["tidy_2"]);

		const stored = JSON.parse(await readFile(join(cwd, ".anvil", "schedule.json"), "utf8")) as {
			jobs: { id: string; enabled?: boolean }[];
		};
		expect(stored.jobs).toEqual([
			{ id: "tidy_2", prompt: "check the tests", every: "15m", model: "mock-sonnet", permission: "read-only", enabled: false },
		]);
	});

	it("refuses an invalid entry and a duplicate id, and reports an unknown id as 404", async () => {
		const { ui } = await startScheduleUi();

		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "p", every: "often" })).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "p" })).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule", { id: "bad id", prompt: "p", every: "1m" })).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "  ", every: "1m" })).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "p", every: "1m", permission: "everything" })).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "p", every: "1m", enabled: "yes" })).status).toBe(400);
		expect(await entriesOf(ui)).toEqual([]);

		expect((await postEntries(ui, "/api/schedule", { id: "x", prompt: "p", every: "1m" })).status).toBe(200);
		const duplicate = await postEntries(ui, "/api/schedule", { id: "x", prompt: "other", every: "2m" });
		expect(duplicate.status).toBe(400);
		expect(duplicate.error).toMatch(/already scheduled/);
		expect((await entriesOf(ui)).map((entry) => entry.prompt)).toEqual(["p"]);

		expect((await postEntries(ui, "/api/schedule/nope/enabled", { enabled: false })).status).toBe(404);
		expect((await postEntries(ui, "/api/schedule/x/enabled", {})).status).toBe(400);
		expect((await postEntries(ui, "/api/schedule/x/enabled", { enabled: "no" })).status).toBe(400);
		expect((await fetch(`${ui.url}/api/schedule/nope`, { method: "DELETE" })).status).toBe(404);
		expect((await fetch(`${ui.url}/api/schedule/bad%20id`, { method: "DELETE" })).status).toBe(400);
		// The refused calls changed nothing.
		expect(await entriesOf(ui)).toMatchObject([{ id: "x", prompt: "p", enabled: true }]);
	});
});
