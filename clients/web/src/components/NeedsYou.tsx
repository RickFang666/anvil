import { useEffect, useMemo, useRef, useState } from "react";
import {
	Ban,
	Bell,
	Check,
	CheckCheck,
	CircleCheck,
	CircleX,
	ExternalLink,
	Eye,
	EyeOff,
	MessageCircle,
	Search,
	SearchX,
	ShieldCheck,
	Wrench,
	X,
	type LucideIcon,
} from "lucide-react";
import type { NeedsYouItem } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf } from "../hooks.ts";
import {
	NEEDS_YOU_FILTERS,
	canOpenNeedsYouItem,
	isNeedsYouNews,
	isNeedsYouPending,
	needsYouKey,
	selectNeedsYou,
	type NeedsYouFilter,
} from "../needs-you-filter.ts";
import { useStore } from "../store.ts";
import {
	Badge,
	Button,
	Card,
	EmptyState,
	ErrorNote,
	IconButton,
	Input,
	Kbd,
	Modal,
	Segmented,
	cn,
	type BadgeTone,
} from "./ui.tsx";

const KIND: Record<NeedsYouItem["kind"], { label: string; tone: BadgeTone; icon: LucideIcon; box: string }> = {
	approval: { label: "Approval", tone: "warn", icon: Wrench, box: "border-amber-500/30 bg-amber-500/10 text-amber-300" },
	ask: { label: "Question", tone: "info", icon: MessageCircle, box: "border-sky-500/30 bg-sky-500/10 text-sky-300" },
	finished: { label: "Finished", tone: "success", icon: CircleCheck, box: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" },
	failed: { label: "Failed", tone: "danger", icon: CircleX, box: "border-red-500/30 bg-red-500/10 text-red-300" },
};

const FILTER_LABELS: Record<NeedsYouFilter, string> = {
	all: "All",
	"needs-you": "Needs you",
	done: "Done",
	failed: "Failed",
};

function relativeTime(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ItemCard({
	item,
	active,
	read,
	onClose,
	onHighlight,
}: {
	item: NeedsYouItem;
	/** Whether the row is the keyboard highlight. */
	active: boolean;
	/** Whether the item was dismissed and is only shown because Show read is on. */
	read: boolean;
	onClose: () => void;
	onHighlight: () => void;
}) {
	const poll = useStore((state) => state.pollNeedsYou);
	const dismiss = useStore((state) => state.dismissNeedsYou);
	const openItem = useStore((state) => state.openNeedsYouItem);
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState<string>();
	const [answer, setAnswer] = useState("");

	const meta = KIND[item.kind];
	const Icon = meta.icon;
	const dismissible = isNeedsYouNews(item);
	const canOpen = canOpenNeedsYouItem(item);
	const effect = item.effect === undefined || item.effect === "" ? "" : ` · ${item.effect}`;
	const title =
		item.kind === "ask"
			? (item.question ?? item.title ?? "The run asked a question")
			: item.kind === "approval"
				? (item.title ?? `${item.tool ?? "Tool call"}${effect}`)
				: (item.title ?? item.project ?? (item.kind === "failed" ? "Run failed" : "Run finished"));

	const decide = async (decision: "allow" | "deny", scope: "once" | "session"): Promise<void> => {
		if (busy !== undefined) return;
		setError(undefined);
		setBusy(`${decision}:${scope}`);
		try {
			// The inbox names the run explicitly: it may not be the run the conversation is following.
			await client.answerApproval(item.runId, item.id, decision, { scope });
			await poll();
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const reply = async (text: string | undefined): Promise<void> => {
		if (busy !== undefined) return;
		setError(undefined);
		setBusy("ask");
		try {
			await client.answerAsk(item.runId, item.id, text);
			setAnswer("");
			await poll();
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<Card
			aria-current={active ? "true" : undefined}
			onMouseMove={onHighlight}
			className={cn(
				"p-3.5",
				item.kind === "approval" ? "border-amber-500/35" : item.kind === "ask" ? "border-sky-500/30" : undefined,
				active && "ring-2 ring-accent/60 ring-offset-2 ring-offset-surface-1",
				read && "opacity-70",
			)}
		>
			<div className="flex items-start gap-2.5">
				<span className={cn("flex size-7 shrink-0 items-center justify-center rounded-[7px] border", meta.box)}>
					<Icon className="size-3.5" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge tone={meta.tone} size="xs">
							{meta.label}
						</Badge>
						{item.project === undefined || item.project === "" ? null : (
							<span className="min-w-0 truncate text-[11px] text-fg-subtle" title={item.project}>
								{item.project}
							</span>
						)}
						{read ? (
							<Badge tone="outline" size="xs">
								Read
							</Badge>
						) : null}
						<span className="ml-auto shrink-0 text-[11px] text-fg-subtle" title={new Date(item.at).toLocaleString()}>
							{relativeTime(item.at)}
						</span>
					</div>
					<p className="mt-1.5 text-[13px] leading-5 font-medium break-words text-fg">{title}</p>
					{item.kind === "approval" ? (
						<p className="mt-0.5 text-[11px] leading-4 text-fg-muted">
							Anvil wants to use {item.tool ?? "a tool"}
							{item.effect === undefined || item.effect === "" ? "" : ` (${item.effect})`}. Allow it once, for this
							session, or deny it.
						</p>
					) : null}
					{item.kind === "finished" || item.kind === "failed" ? (
						<p className="mt-0.5 text-[11px] leading-4 text-fg-muted">
							{item.kind === "finished" ? "The run finished." : "The run ended with an error."} Open the thread to see what it
							did.
						</p>
					) : null}
				</div>
			</div>

			{item.kind === "approval" ? (
				<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
					<Button
						variant="primary"
						size="sm"
						icon={Check}
						loading={busy === "allow:once"}
						disabled={busy !== undefined}
						onClick={() => void decide("allow", "once")}
						title="Allow this one call"
					>
						Allow once
					</Button>
					<Button
						variant="secondary"
						size="sm"
						icon={ShieldCheck}
						loading={busy === "allow:session"}
						disabled={busy !== undefined}
						onClick={() => void decide("allow", "session")}
						title="Allow this tool for the rest of the session"
					>
						Allow for session
					</Button>
					<Button
						variant="danger-ghost"
						size="sm"
						icon={Ban}
						loading={busy === "deny:once"}
						disabled={busy !== undefined}
						onClick={() => void decide("deny", "once")}
						title="Refuse this call"
					>
						Deny
					</Button>
				</div>
			) : null}

			{item.kind === "ask" ? (
				<div className="mt-2.5 flex flex-col gap-2">
					{(item.choices ?? []).length === 0 ? null : (
						<div className="flex flex-wrap gap-1.5">
							{(item.choices ?? []).map((choice) => (
								<Button
									key={choice}
									variant="secondary"
									size="sm"
									disabled={busy !== undefined}
									onClick={() => void reply(choice)}
									className="h-auto min-h-7 py-1.5 text-left whitespace-normal"
								>
									{choice}
								</Button>
							))}
						</div>
					)}
					<div className="flex flex-wrap gap-2 sm:flex-nowrap">
						<Input
							value={answer}
							onChange={(event) => setAnswer(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								if (answer.trim() !== "") void reply(answer.trim());
							}}
							placeholder="Write an answer"
							aria-label="Your answer"
							className="min-w-0 flex-1 basis-40"
						/>
						<Button
							variant="primary"
							size="sm"
							loading={busy === "ask"}
							disabled={busy !== undefined || answer.trim() === ""}
							onClick={() => void reply(answer.trim())}
						>
							Answer
						</Button>
						<Button variant="ghost" size="sm" disabled={busy !== undefined} onClick={() => void reply(undefined)}>
							Skip
						</Button>
					</div>
				</div>
			) : null}

			{error === undefined ? null : <ErrorNote className="mt-2.5">{error}</ErrorNote>}

			{canOpen || (dismissible && !read) ? (
				<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
					{canOpen ? (
						<Button
							variant="ghost"
							size="sm"
							icon={ExternalLink}
							onClick={() => {
								openItem(item);
								onClose();
							}}
						>
							Open thread
						</Button>
					) : null}
					{dismissible && !read ? (
						<Button variant="ghost" size="sm" icon={X} onClick={() => dismiss(item.id)}>
							Dismiss
						</Button>
					) : null}
				</div>
			) : null}
		</Card>
	);
}

/**
 * The Needs you inbox: every pending approval and question across all runs, plus recently finished
 * and failed runs. Answers name their run explicitly, so a run the conversation is not following can
 * still be answered; finished and failed items stay until dismissed. The toolbar filters, searches
 * and marks news as read, and the keyboard moves a highlight through the visible items.
 */
export function NeedsYou({ open, onClose }: { open: boolean; onClose: () => void }) {
	const items = useStore((state) => state.needsYou);
	const dismissed = useStore((state) => state.needsYouDismissed);
	const dismiss = useStore((state) => state.dismissNeedsYou);
	const openItem = useStore((state) => state.openNeedsYouItem);
	const [filter, setFilter] = useState<NeedsYouFilter>("all");
	const [query, setQuery] = useState("");
	const [showRead, setShowRead] = useState(false);
	const [highlighted, setHighlighted] = useState<string>();

	const view = useMemo(
		() => selectNeedsYou(items, { dismissed, showRead, filter, query }),
		[items, dismissed, showRead, filter, query],
	);
	const pending = view.visible.filter(isNeedsYouPending);
	const news = view.visible.filter((item) => !isNeedsYouPending(item));
	const activeIndex = highlighted === undefined ? -1 : view.visible.findIndex((item) => needsYouKey(item) === highlighted);
	const activeItem = activeIndex < 0 ? undefined : view.visible[activeIndex];
	const activeKey = activeItem === undefined ? undefined : needsYouKey(activeItem);
	const trimmedQuery = query.trim();
	const showToolbar = items.length > 0 || filter !== "all" || trimmedQuery !== "";
	const newsHeading = news.length > 0 && news.every((item) => item.kind === "failed") ? "Recently failed" : "Recently finished";
	const noMatchesDescription =
		trimmedQuery === ""
			? `Nothing in the ${FILTER_LABELS[filter]} tab.`
			: filter === "all"
				? `Nothing matches “${trimmedQuery}”.`
				: `Nothing matches “${trimmedQuery}” in the ${FILTER_LABELS[filter]} tab.`;

	// Refs the document key listener reads, so it subscribes once per open drawer and sees fresh state.
	const visibleRef = useRef(view.visible);
	visibleRef.current = view.visible;
	const highlightedRef = useRef(highlighted);
	highlightedRef.current = highlighted;
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;
	const rowRefs = useRef(new Map<string, HTMLDivElement>());

	// A closed drawer forgets its highlight, so reopening starts from the top.
	useEffect(() => {
		if (!open) setHighlighted(undefined);
	}, [open]);

	// Keep the highlighted row in view when the keyboard moves it.
	useEffect(() => {
		if (!open || activeKey === undefined) return;
		rowRefs.current.get(activeKey)?.scrollIntoView({ block: "nearest" });
	}, [open, activeKey]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
			const target = event.target;
			if (target instanceof HTMLElement) {
				// Typing in a field keeps its own keys; Escape is handled by the Modal.
				if (target.isContentEditable) return;
				const tag = target.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
			}
			const list = visibleRef.current;
			const key = highlightedRef.current;
			const index = key === undefined ? -1 : list.findIndex((item) => needsYouKey(item) === key);
			const focusIndex = (next: number): void => {
				const item = list[next];
				if (item !== undefined) setHighlighted(needsYouKey(item));
			};
			const name = event.key.toLowerCase();
			if (name === "arrowdown" || name === "j") {
				if (list.length === 0) return;
				event.preventDefault();
				focusIndex(index < 0 ? 0 : (index + 1) % list.length);
				return;
			}
			if (name === "arrowup" || name === "k") {
				if (list.length === 0) return;
				event.preventDefault();
				focusIndex(index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length);
				return;
			}
			if (name === "home" || name === "end") {
				if (list.length === 0) return;
				event.preventDefault();
				focusIndex(name === "home" ? 0 : list.length - 1);
				return;
			}
			if (event.key === "Enter") {
				if (index < 0) return;
				// A focused button or link keeps Enter for itself.
				if (target instanceof Element && target.closest("button, a, [role='button'], [role='menuitem']") !== null) return;
				const item = list[index];
				if (item === undefined || !canOpenNeedsYouItem(item)) return;
				event.preventDefault();
				openItem(item);
				onCloseRef.current();
				return;
			}
			if (event.key === "Delete" || event.key === "Backspace") {
				if (index < 0) return;
				event.preventDefault();
				const item = list[index];
				if (item === undefined || !isNeedsYouNews(item)) return;
				const next = list[index + 1] ?? list[index - 1];
				setHighlighted(next === undefined ? undefined : needsYouKey(next));
				dismiss(item.id);
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [open, dismiss, openItem]);

	const markAllRead = (): void => {
		for (const item of view.unreadNews) dismiss(item.id);
	};
	const clearFilters = (): void => {
		setFilter("all");
		setQuery("");
	};

	const renderRow = (item: NeedsYouItem) => {
		const key = needsYouKey(item);
		return (
			<div
				key={key}
				ref={(element) => {
					if (element === null) rowRefs.current.delete(key);
					else rowRefs.current.set(key, element);
				}}
				className="scroll-mt-28"
			>
				<ItemCard
					item={item}
					active={key === activeKey}
					read={isNeedsYouNews(item) && dismissed[item.id] === true}
					onClose={onClose}
					onHighlight={() => setHighlighted(key)}
				/>
			</div>
		);
	};

	return (
		<Modal
			open={open}
			onClose={onClose}
			title="Needs you"
			description="Approvals and questions waiting for you; finished and failed runs are listed below as news, not counted in the badge."
			size="md"
			footer={
				<div className="flex w-full flex-wrap items-center gap-2">
					<div className="hidden flex-wrap items-center gap-1.5 text-[11px] text-fg-subtle sm:flex">
						<Kbd>↑</Kbd>
						<Kbd>↓</Kbd>
						<span>or</span>
						<Kbd>j</Kbd>
						<Kbd>k</Kbd>
						<span>move</span>
						<Kbd>Enter</Kbd>
						<span>open</span>
						<Kbd>Del</Kbd>
						<span>dismiss</span>
						<Kbd>Esc</Kbd>
						<span>close</span>
					</div>
					<Button variant="secondary" size="md" onClick={onClose} className="ml-auto">
						Close
					</Button>
				</div>
			}
		>
			{showToolbar ? (
				<div className="sticky top-0 z-10 -mx-5 -mt-4 mb-4 flex flex-col gap-2.5 border-b border-line bg-surface-1 px-5 py-3">
					<Segmented
						options={NEEDS_YOU_FILTERS.map((id) => ({ id, label: `${FILTER_LABELS[id]} (${view.counts[id]})` }))}
						value={filter}
						onChange={setFilter}
						ariaLabel="Filter needs you items"
					/>
					<div className="flex flex-wrap items-center gap-1.5">
						<div className="relative min-w-40 flex-1 basis-48">
							<Search
								className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle"
								aria-hidden
							/>
							<Input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder="Search needs you…"
								aria-label="Search needs you"
								className={cn("pl-8", query === "" ? undefined : "pr-8")}
							/>
							{query === "" ? null : (
								<IconButton
									label="Clear search"
									icon={X}
									onClick={() => setQuery("")}
									className="absolute top-1/2 right-0 -translate-y-1/2"
								/>
							)}
						</div>
						<Button
							variant="secondary"
							size="sm"
							icon={CheckCheck}
							disabled={view.unreadNews.length === 0}
							onClick={markAllRead}
							title="Dismiss finished and failed runs; approvals and questions stay"
						>
							Mark all read{view.unreadNews.length === 0 ? "" : ` (${view.unreadNews.length})`}
						</Button>
						{view.readNews.length === 0 ? null : (
							<Button
								variant={showRead ? "active" : "secondary"}
								size="sm"
								icon={showRead ? EyeOff : Eye}
								aria-pressed={showRead}
								onClick={() => setShowRead((value) => !value)}
								title={showRead ? "Hide dismissed runs again" : "Show dismissed runs again"}
							>
								Show read ({view.readNews.length})
							</Button>
						)}
					</div>
				</div>
			) : null}

			{view.inbox.length === 0 ? (
				<EmptyState
					icon={Bell}
					title="Nothing needs you"
					description={
						view.readNews.length > 0
							? "Nothing unread. Turn on Show read to see runs you dismissed."
							: "Approvals, questions and finished runs show up here."
					}
				/>
			) : view.visible.length === 0 ? (
				<EmptyState
					icon={SearchX}
					title="No matches"
					description={noMatchesDescription}
					action={
						<Button variant="secondary" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					}
				/>
			) : (
				<div className="flex flex-col gap-4">
					{pending.length === 0 ? null : (
						<section className="flex flex-col gap-2">
							<h3 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Waiting for you</h3>
							{pending.map(renderRow)}
						</section>
					)}
					{news.length === 0 ? null : (
						<section className="flex flex-col gap-2">
							<h3 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">{newsHeading}</h3>
							{news.map(renderRow)}
						</section>
					)}
				</div>
			)}
		</Modal>
	);
}
