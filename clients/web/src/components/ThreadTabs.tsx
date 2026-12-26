import { useMemo } from "react";
import { LoaderCircle, Plus, X } from "lucide-react";
import { useStore } from "../store.ts";
import { IconButton, cn } from "./ui.tsx";

/**
 * The tab strip under the header on the chat page: every thread opened in this project stays open
 * as a tab, so threads can be switched, closed and reopened without losing their place. Each tab
 * shows the thread's title, a glyph for a run that is working or waiting on the person, and a close
 * button. The strip scrolls sideways when the tabs outgrow the column and never wraps.
 */
export function ThreadTabs() {
	const openTabs = useStore((state) => state.openTabs);
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const runs = useStore((state) => state.runs);
	const runId = useStore((state) => state.runId);
	const needsYou = useStore((state) => state.needsYou);
	const openSession = useStore((state) => state.openSession);
	const closeTab = useStore((state) => state.closeTab);
	const setPage = useStore((state) => state.setPage);
	const setNewThreadOpen = useStore((state) => state.setNewThreadOpen);

	const titles = useMemo(
		() => new Map(sessions.map((session) => [session.id, session.title ?? session.id] as const)),
		[sessions],
	);

	// The same signals the sidebar reads: a run working on the session, and approvals or questions waiting on it.
	const workingIds = useMemo(() => {
		const ids = new Set<string>();
		for (const run of runs) if (run.status === "running" && run.sessionId !== undefined) ids.add(run.sessionId);
		if (runId !== undefined && sessionId !== undefined) ids.add(sessionId);
		return ids;
	}, [runs, runId, sessionId]);

	const waitingIds = useMemo(() => {
		const ids = new Set<string>();
		for (const item of needsYou) {
			if ((item.kind === "approval" || item.kind === "ask") && item.sessionId !== undefined) ids.add(item.sessionId);
		}
		return ids;
	}, [needsYou]);

	if (openTabs.length === 0) return null;

	const pick = (id: string): void => {
		setPage("chat");
		void openSession(id);
	};

	return (
		<div className="flex h-9 shrink-0 items-center gap-1 border-b border-line bg-surface-0 px-2">
			<div
				role="tablist"
				aria-label="Open threads"
				className="scrollbar-none flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto"
			>
				{openTabs.map((id) => {
					const active = id === sessionId;
					const title = titles.get(id) ?? id;
					// A pending approval or question outranks the spinner: the run waits on the person, not on work.
					const waiting = waitingIds.has(id);
					const working = !waiting && workingIds.has(id);
					return (
						<div
							key={id}
							className={cn(
								"group relative flex h-7 shrink-0 items-center rounded-control border transition-colors duration-150 ease-snappy",
								active
									? "border-line-strong/70 bg-surface-2 text-fg shadow-card"
									: "border-transparent text-fg-muted hover:bg-surface-2/60 hover:text-fg",
							)}
							onAuxClick={(event) => {
								// Middle-click closes a tab, the way browser tabs do.
								if (event.button !== 1) return;
								event.preventDefault();
								closeTab(id);
							}}
						>
							<button
								type="button"
								role="tab"
								aria-selected={active}
								tabIndex={active ? 0 : -1}
								title={title}
								onClick={() => pick(id)}
								className={cn(
									"flex h-full min-w-0 items-center gap-1.5 rounded-control bg-transparent pl-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
									active ? "pr-1 text-fg" : "pr-1 text-fg-muted group-hover:text-fg",
								)}
							>
								{waiting ? (
									<span
										role="img"
										aria-label="Waiting for you"
										title="Waiting for you"
										className="flex size-3.5 shrink-0 items-center justify-center text-[11px] leading-none font-bold text-amber-400"
									>
										?
									</span>
								) : working ? (
									<LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-400" aria-label="Working" />
								) : null}
								<span className="max-w-[11rem] truncate">{title}</span>
							</button>
							<IconButton
								label={`Close ${title}`}
								icon={X}
								onClick={() => closeTab(id)}
								className={cn(
									"shrink-0 transition-opacity duration-150",
									active
										? "opacity-60 hover:opacity-100"
										: "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
								)}
							/>
							{active ? (
								<span
									aria-hidden
									className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent"
								/>
							) : null}
						</div>
					);
				})}
				{sessionId === undefined ? (
					// A blank new thread has no session id yet: it rides at the end as a muted tab with no close button.
					<div
						role="tab"
						aria-selected={true}
						tabIndex={-1}
						title="New thread"
						className="flex h-7 shrink-0 items-center rounded-control border border-dashed border-line px-2.5 text-xs text-fg-subtle"
					>
						New thread
					</div>
				) : null}
			</div>
			<IconButton
				label="New thread"
				tooltip="New thread (Ctrl+N)"
				icon={Plus}
				onClick={() => setNewThreadOpen(true)}
				className="shrink-0"
			/>
		</div>
	);
}
