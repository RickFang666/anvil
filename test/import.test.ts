import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Message } from "@anvil-agent/llm";
import {
	eventFileFor,
	importSession,
	loadExport,
	parseImport,
	readEvents,
	renderJson,
	Session,
	type SessionImport,
} from "@anvil-agent/session";

function user(text: string, timestamp: number): Message {
	return { role: "user", content: text, timestamp };
}

async function sessionWith(messages: readonly Message[], title = "Import me"): Promise<Session> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-import-"));
	const session = await Session.create({
		dir,
		cwd: dir,
		model: { provider: "p", model: "m" },
		title,
		events: true,
	});
	for (const message of messages) await session.appendMessage(message);
	session.emit({ type: "run.started", prompt: "hi" });
	session.emit({ type: "run.finished", stopReason: "stop" });
	await session.flush();
	return session;
}

async function dumpOf(session: Session): Promise<string> {
	return renderJson(await loadExport(session.file));
}

async function importDump(text: string): Promise<Awaited<ReturnType<typeof importSession>>> {
	const dir = await mkdtemp(join(tmpdir(), "anvil-import-into-"));
	return importSession(parseImport(text, "dump.json"), { dir });
}

function entry(id: string, parentId: string | null, kind: "meta" | "message", payload: unknown): unknown {
	return { id, parentId, kind, payload, timestamp: 1 };
}

const META = { cwd: "/w", model: { provider: "p", model: "m" } };

describe("importing an exported session", () => {
	it("writes the branch back as a new session, ids and transcript intact", async () => {
		const session = await sessionWith([user("one", 1), user("two", 2)]);

		const imported = await importDump(await dumpOf(session));

		expect(imported.session.id).not.toBe(session.id);
		expect(imported.session.file).not.toBe(session.file);
		expect(imported.entries).toBe(session.entries.length);
		expect(imported.session.entries.map((item) => item.id)).toEqual(session.entries.map((item) => item.id));
		expect(imported.session.meta()).toEqual(session.meta());
		expect(imported.session.messages()).toEqual(session.messages());
	});

	it("keeps what compaction replaced, because the summary still points at its entries", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-import-compacted-"));
		const session = await Session.create({ dir, cwd: dir, model: { provider: "p", model: "m" } });
		await session.appendMessage(user("an ancient message", 1));
		const kept = await session.appendMessage(user("still here", 2));
		await session.compact("the first exchange was dropped", kept.id);
		await session.flush();

		const imported = await importDump(await dumpOf(session));

		expect(imported.session.messages().map((message) => JSON.stringify(message.content))).toEqual([
			JSON.stringify("[Compacted context]\nthe first exchange was dropped"),
			JSON.stringify("still here"),
		]);
	});

	it("brings the event log along, renamed for the new session", async () => {
		const session = await sessionWith([user("hi", 1)]);

		const imported = await importDump(await dumpOf(session));

		const events = await readEvents(eventFileFor(imported.session.file));
		expect(events.map((event) => event.type)).toEqual(
			(await readEvents(eventFileFor(session.file))).map((event) => event.type),
		);
		expect(events.every((event) => event.sessionId === imported.session.id)).toBe(true);
		expect(imported.events).toBe(events.length);
	});

	it("lets the imported session carry on: new entries append, new events continue the sequence", async () => {
		const session = await sessionWith([user("hi", 1)]);
		const imported = await importDump(await dumpOf(session));
		const before = await readEvents(eventFileFor(imported.session.file));
		const lastSeq = Math.max(...before.map((event) => event.seq));

		await imported.session.appendMessage(user("and then", 3));
		imported.session.emit({ type: "run.started", prompt: "and then" });
		await imported.session.flush();

		const after = await readEvents(eventFileFor(imported.session.file));
		expect(after.length).toBe(before.length + 2);
		expect(after.at(-1)?.seq).toBeGreaterThan(lastSeq);
		expect(imported.session.messages().at(-1)?.content).toBe("and then");
	});

	it("leaves the event log out when the caller does not want it", async () => {
		const session = await sessionWith([user("hi", 1)]);
		const dir = await mkdtemp(join(tmpdir(), "anvil-import-noevents-"));

		const imported = await importSession(parseImport(await dumpOf(session), "dump.json"), { dir, events: false });

		expect(imported.events).toBe(0);
		expect(imported.session.eventsFile).toBeUndefined();
		expect(existsSync(eventFileFor(imported.session.file))).toBe(false);
	});
});

describe("reading a dump", () => {
	it("puts entries in an order a session file accepts when the dump is scrambled", async () => {
		const dump: SessionImport = parseImport(
			JSON.stringify({
				entries: [
					entry("b", "a", "message", user("second", 2)),
					entry("c", "b", "message", user("third", 3)),
					entry("a", null, "meta", META),
				],
			}),
			"dump.json",
		);

		const imported = await importSession(dump, { dir: await mkdtemp(join(tmpdir(), "anvil-import-order-")) });

		expect(imported.session.entries.map((item) => item.id)).toEqual(["a", "b", "c"]);
		expect(imported.session.messages().map((message) => message.content)).toEqual(["second", "third"]);
	});

	it("keeps a tree in the order the dump wrote it", async () => {
		const entries = [
			entry("a", null, "meta", META),
			entry("b", "a", "message", user("left", 2)),
			entry("c", "a", "message", user("right", 3)),
			entry("d", "b", "message", user("deeper", 4)),
		];

		const imported = await importSession(parseImport(JSON.stringify({ entries }), "dump.json"), {
			dir: await mkdtemp(join(tmpdir(), "anvil-import-tree-")),
		});

		expect(imported.session.entries.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
		expect(imported.session.leafId).toBe("d");
	});

	it("takes a byte order mark and a dump without events", () => {
		const parsed = parseImport(`\uFEFF${JSON.stringify({ entries: [entry("a", null, "meta", META)] })}`, "dump.json");

		expect(parsed.entries).toHaveLength(1);
		expect(parsed.events).toEqual([]);
	});

	it("refuses a dump that is not a session dump", () => {
		const cases: [string, RegExp][] = [
			["not json", /is not JSON/],
			["[]", /is not a session dump/],
			[JSON.stringify({ entries: [] }), /has no entries/],
			[JSON.stringify({ entries: [1] }), /entries\[0\] is not an object/],
			[JSON.stringify({ entries: [{ ...(entry("a", null, "meta", META) as object), kind: "nope" }] }), /unknown kind/],
			[JSON.stringify({ entries: [entry("a", null, "meta", META)], events: {} }), /events is not an array/],
			[JSON.stringify({ entries: [entry("a", null, "meta", META)], events: [{ type: "run.started" }] }), /events\[0\] has no type and seq/],
		];
		for (const [text, expected] of cases) {
			expect(() => parseImport(text, "dump.json")).toThrow(expected);
		}
	});

	it("refuses a dump that cannot become a session", async () => {
		const dir = await mkdtemp(join(tmpdir(), "anvil-import-bad-"));
		const cases: [unknown[], RegExp][] = [
			[[entry("a", null, "meta", META), entry("a", "a", "message", user("x", 1))], /two entries with id a/],
			[[entry("b", "a", "message", user("x", 1))], /unknown parent a/],
			[[entry("a", null, "meta", META), entry("b", null, "meta", META)], /more than one root/],
			[[entry("a", "b", "meta", META), entry("b", "a", "message", user("x", 1))], /no root entry/],
			[[entry("a", null, "message", user("x", 1))], /must be meta/],
			[[entry("a", null, "meta", { cwd: "/w" })], /needs a cwd and a model/],
		];
		for (const [entries, expected] of cases) {
			const dump = parseImport(JSON.stringify({ entries }), "dump.json");
			await expect(importSession(dump, { dir })).rejects.toThrow(expected);
		}
	});

	it("names entries the root never reaches", async () => {
		const entries = [entry("a", null, "meta", META), entry("b", "c", "message", user("x", 1)), entry("c", "b", "message", user("y", 2))];

		await expect(
			importSession(parseImport(JSON.stringify({ entries }), "dump.json"), {
				dir: await mkdtemp(join(tmpdir(), "anvil-import-cycle-")),
			}),
		).rejects.toThrow(/2 entries the root never reaches/);
	});
});
