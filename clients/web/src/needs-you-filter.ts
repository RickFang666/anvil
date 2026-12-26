import type { NeedsYouItem } from "@anvil-agent/client-api";

/** The filter tabs of the Needs you inbox, in the order the segmented control shows them. */
export const NEEDS_YOU_FILTERS = ["all", "needs-you", "done", "failed"] as const;

/** Which slice of the inbox the drawer shows. */
export type NeedsYouFilter = (typeof NEEDS_YOU_FILTERS)[number];

/** Whether the item is news the person can dismiss: a finished or failed run. */
export function isNeedsYouNews(item: NeedsYouItem): boolean {
	return item.kind === "finished" || item.kind === "failed";
}

/** Whether the item waits for a decision: an approval or a question. */
export function isNeedsYouPending(item: NeedsYouItem): boolean {
	return item.kind === "approval" || item.kind === "ask";
}

/**
 * Whether the item belongs to a filter tab. "Needs you" holds approvals and questions, "Done" holds
 * finished runs and "Failed" holds failed ones.
 */
export function matchesNeedsYouFilter(item: NeedsYouItem, filter: NeedsYouFilter): boolean {
	switch (filter) {
		case "all":
			return true;
		case "needs-you":
			return isNeedsYouPending(item);
		case "done":
			return item.kind === "finished";
		case "failed":
			return item.kind === "failed";
		default:
			return false;
	}
}

/** Whether the item matches a search query against its title, tool, question and project, ignoring case. */
export function matchesNeedsYouSearch(item: NeedsYouItem, query: string): boolean {
	const needle = query.trim().toLowerCase();
	if (needle === "") return true;
	return [item.title, item.tool, item.question, item.project].some(
		(field) => field !== undefined && field.toLowerCase().includes(needle),
	);
}

/** Stable identity of an item across polls: the same run may reuse an id. */
export function needsYouKey(item: NeedsYouItem): string {
	return `${item.runId}:${item.id}`;
}

/** Whether the drawer can open the item's thread or run: anything pending, or news that names a session. */
export function canOpenNeedsYouItem(item: NeedsYouItem): boolean {
	return item.sessionId !== undefined || !isNeedsYouNews(item);
}

/** Number of items each filter tab holds. */
export function needsYouCounts(items: readonly NeedsYouItem[]): Record<NeedsYouFilter, number> {
	const counts: Record<NeedsYouFilter, number> = { all: items.length, "needs-you": 0, done: 0, failed: 0 };
	for (const item of items) {
		if (isNeedsYouPending(item)) counts["needs-you"] += 1;
		else if (item.kind === "finished") counts.done += 1;
		else counts.failed += 1;
	}
	return counts;
}

/** Pending approvals and questions first in their given order, then finished and failed news newest first. */
export function orderNeedsYou(items: readonly NeedsYouItem[]): NeedsYouItem[] {
	const pending = items.filter(isNeedsYouPending);
	const news = items.filter((item) => !isNeedsYouPending(item)).sort((left, right) => right.at - left.at);
	return [...pending, ...news];
}

/** What the drawer needs to know to render the inbox. */
export interface NeedsYouSelectionOptions {
	/** Finished and failed items the person put away. */
	dismissed: Readonly<Record<string, true>>;
	/** Whether dismissed news comes back as read items. */
	showRead: boolean;
	filter: NeedsYouFilter;
	query: string;
}

/** The inbox sliced for the current filter, search and read setting. */
export interface NeedsYouSelection {
	/** Items the inbox holds under the current read setting, before search and filter. */
	inbox: NeedsYouItem[];
	/** Items to render: filtered and searched, pending first and news newest first. */
	visible: NeedsYouItem[];
	/** Counts per filter tab over the searched inbox, before the active filter narrows it. */
	counts: Record<NeedsYouFilter, number>;
	/** Non-dismissed news across the whole inbox: exactly what Mark all read dismisses. */
	unreadNews: NeedsYouItem[];
	/** Dismissed news the server still reports: what Show read brings back. */
	readNews: NeedsYouItem[];
	/** True when a filter or a search is hiding items from the inbox. */
	narrowed: boolean;
}

/**
 * Slices the inbox items for the current filter tab, search query and read setting. Approvals and
 * questions are never hidden as read, so a dismissed id that belongs to one changes nothing.
 */
export function selectNeedsYou(items: readonly NeedsYouItem[], options: NeedsYouSelectionOptions): NeedsYouSelection {
	const { dismissed, showRead, filter, query } = options;
	const readNews = items.filter((item) => isNeedsYouNews(item) && dismissed[item.id] === true);
	const unreadNews = items.filter((item) => isNeedsYouNews(item) && dismissed[item.id] !== true);
	const inbox = showRead ? [...items] : items.filter((item) => !isNeedsYouNews(item) || dismissed[item.id] !== true);
	const searched = inbox.filter((item) => matchesNeedsYouSearch(item, query));
	const visible = orderNeedsYou(searched.filter((item) => matchesNeedsYouFilter(item, filter)));
	return {
		inbox,
		visible,
		counts: needsYouCounts(searched),
		unreadNews,
		readNews,
		narrowed: filter !== "all" || query.trim() !== "",
	};
}
