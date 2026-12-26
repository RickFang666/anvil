import { describe, expect, it } from "vitest";
import type { NeedsYouItem } from "@anvil-agent/client-api";
import {
	NEEDS_YOU_FILTERS,
	canOpenNeedsYouItem,
	isNeedsYouNews,
	isNeedsYouPending,
	matchesNeedsYouFilter,
	matchesNeedsYouSearch,
	needsYouCounts,
	needsYouKey,
	orderNeedsYou,
	selectNeedsYou,
} from "../clients/web/src/needs-you-filter.ts";

function item(overrides: Partial<NeedsYouItem> & Pick<NeedsYouItem, "id" | "kind">): NeedsYouItem {
	return { runId: "run-1", at: 1_000, ...overrides };
}

const approval = item({ id: "a1", kind: "approval", tool: "write", title: "Write notes.md", project: "anvil", at: 4_000 });
const ask = item({
	id: "q1",
	kind: "ask",
	question: "Which branch should I use?",
	project: "anvil",
	sessionId: "session-1",
	at: 3_000,
});
const finished = item({ id: "f1", kind: "finished", title: "Deploy done", project: "website", sessionId: "session-2", at: 2_000 });
const failed = item({ id: "x1", kind: "failed", title: "Build broke", project: "website", at: 5_000 });
const all = [approval, ask, finished, failed];

describe("needs-you item kinds", () => {
	it("treats finished and failed as news and approval and ask as pending", () => {
		expect(isNeedsYouNews(finished)).toBe(true);
		expect(isNeedsYouNews(failed)).toBe(true);
		expect(isNeedsYouNews(approval)).toBe(false);
		expect(isNeedsYouNews(ask)).toBe(false);
		expect(isNeedsYouPending(approval)).toBe(true);
		expect(isNeedsYouPending(ask)).toBe(true);
		expect(isNeedsYouPending(finished)).toBe(false);
		expect(isNeedsYouPending(failed)).toBe(false);
	});
});

describe("matchesNeedsYouFilter", () => {
	it("lists the filter tabs in display order", () => {
		expect(NEEDS_YOU_FILTERS).toEqual(["all", "needs-you", "done", "failed"]);
	});

	it("matches every item for all", () => {
		expect(all.filter((entry) => matchesNeedsYouFilter(entry, "all"))).toEqual(all);
	});

	it("matches approvals and questions for needs-you", () => {
		expect(all.filter((entry) => matchesNeedsYouFilter(entry, "needs-you"))).toEqual([approval, ask]);
	});

	it("matches only finished runs for done and only failed runs for failed", () => {
		expect(all.filter((entry) => matchesNeedsYouFilter(entry, "done"))).toEqual([finished]);
		expect(all.filter((entry) => matchesNeedsYouFilter(entry, "failed"))).toEqual([failed]);
	});
});

describe("matchesNeedsYouSearch", () => {
	it("matches everything for an empty or blank query", () => {
		expect(all.every((entry) => matchesNeedsYouSearch(entry, ""))).toBe(true);
		expect(all.every((entry) => matchesNeedsYouSearch(entry, "   "))).toBe(true);
	});

	it("matches title, tool, question and project ignoring case and surrounding spaces", () => {
		expect(matchesNeedsYouSearch(approval, "  NOTES  ")).toBe(true);
		expect(matchesNeedsYouSearch(approval, "WRITE")).toBe(true);
		expect(matchesNeedsYouSearch(ask, "branch")).toBe(true);
		expect(matchesNeedsYouSearch(finished, "website")).toBe(true);
		expect(matchesNeedsYouSearch(failed, "Website")).toBe(true);
		expect(matchesNeedsYouSearch(ask, "anvil")).toBe(true);
	});

	it("does not match fields that are absent or unrelated", () => {
		expect(matchesNeedsYouSearch(approval, "branch")).toBe(false);
		expect(matchesNeedsYouSearch(finished, "write")).toBe(false);
		expect(matchesNeedsYouSearch(failed, "zzz")).toBe(false);
	});
});

describe("needsYouKey and canOpenNeedsYouItem", () => {
	it("keys an item by its run and id", () => {
		expect(needsYouKey(item({ id: "n1", kind: "approval", runId: "run-9" }))).toBe("run-9:n1");
	});

	it("opens pending items and news that name a session", () => {
		expect(canOpenNeedsYouItem(approval)).toBe(true);
		expect(canOpenNeedsYouItem(ask)).toBe(true);
		expect(canOpenNeedsYouItem(finished)).toBe(true);
		expect(canOpenNeedsYouItem(failed)).toBe(false);
	});
});

describe("needsYouCounts", () => {
	it("counts each tab", () => {
		expect(needsYouCounts(all)).toEqual({ all: 4, "needs-you": 2, done: 1, failed: 1 });
	});

	it("returns zeros for no items", () => {
		expect(needsYouCounts([])).toEqual({ all: 0, "needs-you": 0, done: 0, failed: 0 });
	});
});

describe("orderNeedsYou", () => {
	it("keeps pending items first and sorts news newest first", () => {
		const shuffled = [finished, failed, ask, approval];
		expect(orderNeedsYou(shuffled).map((entry) => entry.id)).toEqual(["q1", "a1", "x1", "f1"]);
	});
});

describe("selectNeedsYou", () => {
	const base = { dismissed: {}, showRead: false, filter: "all" as const, query: "" };

	it("shows every item with pending first and news newest first", () => {
		const view = selectNeedsYou(all, base);
		expect(view.visible.map((entry) => entry.id)).toEqual(["a1", "q1", "x1", "f1"]);
		expect(view.inbox).toHaveLength(4);
		expect(view.counts).toEqual({ all: 4, "needs-you": 2, done: 1, failed: 1 });
		expect(view.unreadNews.map((entry) => entry.id)).toEqual(["f1", "x1"]);
		expect(view.readNews).toEqual([]);
		expect(view.narrowed).toBe(false);
	});

	it("hides dismissed news by default and reports it as read", () => {
		const view = selectNeedsYou(all, { ...base, dismissed: { f1: true } });
		expect(view.visible.map((entry) => entry.id)).toEqual(["a1", "q1", "x1"]);
		expect(view.counts).toEqual({ all: 3, "needs-you": 2, done: 0, failed: 1 });
		expect(view.unreadNews.map((entry) => entry.id)).toEqual(["x1"]);
		expect(view.readNews.map((entry) => entry.id)).toEqual(["f1"]);
	});

	it("brings dismissed news back when Show read is on", () => {
		const view = selectNeedsYou(all, { ...base, dismissed: { f1: true }, showRead: true });
		expect(view.visible.map((entry) => entry.id)).toEqual(["a1", "q1", "x1", "f1"]);
		expect(view.counts).toEqual({ all: 4, "needs-you": 2, done: 1, failed: 1 });
		expect(view.readNews.map((entry) => entry.id)).toEqual(["f1"]);
		expect(view.unreadNews.map((entry) => entry.id)).toEqual(["x1"]);
	});

	it("never hides approvals or questions, even when their id is in the dismissed map", () => {
		const view = selectNeedsYou(all, { ...base, dismissed: { a1: true, q1: true } });
		expect(view.visible.map((entry) => entry.id)).toEqual(["a1", "q1", "x1", "f1"]);
		expect(view.readNews).toEqual([]);
		expect(view.unreadNews.map((entry) => entry.id)).toEqual(["f1", "x1"]);
	});

	it("narrows the list by tab while counts stay over the searched inbox", () => {
		const pendingView = selectNeedsYou(all, { ...base, filter: "needs-you" });
		expect(pendingView.visible.map((entry) => entry.id)).toEqual(["a1", "q1"]);
		expect(pendingView.counts).toEqual({ all: 4, "needs-you": 2, done: 1, failed: 1 });
		expect(pendingView.narrowed).toBe(true);

		expect(selectNeedsYou(all, { ...base, filter: "done" }).visible.map((entry) => entry.id)).toEqual(["f1"]);
		expect(selectNeedsYou(all, { ...base, filter: "failed" }).visible.map((entry) => entry.id)).toEqual(["x1"]);
	});

	it("filters by search across fields and counts the matches per tab", () => {
		const view = selectNeedsYou(all, { ...base, query: "website" });
		expect(view.visible.map((entry) => entry.id)).toEqual(["x1", "f1"]);
		expect(view.counts).toEqual({ all: 2, "needs-you": 0, done: 1, failed: 1 });
		expect(view.narrowed).toBe(true);
	});

	it("returns nothing visible with zero counts when nothing matches", () => {
		const view = selectNeedsYou(all, { ...base, query: "zzz" });
		expect(view.visible).toEqual([]);
		expect(view.counts).toEqual({ all: 0, "needs-you": 0, done: 0, failed: 0 });
		expect(view.inbox).toHaveLength(4);
		expect(view.narrowed).toBe(true);
	});

	it("treats a blank query as no search", () => {
		const view = selectNeedsYou(all, { ...base, query: "   " });
		expect(view.visible).toHaveLength(4);
		expect(view.narrowed).toBe(false);
	});

	it("keeps unread news over the whole inbox regardless of tab and search", () => {
		const view = selectNeedsYou(all, { ...base, filter: "done", query: "deploy" });
		expect(view.visible.map((entry) => entry.id)).toEqual(["f1"]);
		expect(view.unreadNews.map((entry) => entry.id)).toEqual(["f1", "x1"]);
	});

	it("reports an empty inbox when every item is dismissed news and Show read is off", () => {
		const view = selectNeedsYou([finished, failed], { ...base, dismissed: { f1: true, x1: true } });
		expect(view.inbox).toEqual([]);
		expect(view.visible).toEqual([]);
		expect(view.readNews).toHaveLength(2);
		expect(view.unreadNews).toEqual([]);
	});
});
