import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bell, Clock, FolderGit2, FolderPlus, LoaderCircle, MessagesSquare, Network, Pencil, Plus, Search, SearchX, X } from "lucide-react";
import type { RunSummary, SessionMatch, SessionSummary } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { actionableNeedsYou, useStore } from "../store.ts";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { Button, EmptyState, IconButton, Input, Spinner, cn } from "./ui.tsx";

const DAY = 86_400_000;

/** How long the search box waits after the last keystroke before asking the server. */
const SEARCH_DEBOUNCE_MS = 250;

/** Longest title the rename route accepts, counted after trimming. */
const TITLE_MAX = 200;

/** What a thread row's glyph says about the thread: its latest run and whether the person is needed. */
type ThreadStatus = "working" | "waiting" | "done" | "failed" | "cancelled" | "idle";

const STATUS_LABEL: Record<ThreadStatus, string> = {
	working: "Working",
	waiting: "Needs you",
	done: "Done",
	failed: "Failed",
	cancelled: "Cancelled",
	idle: "Idle",
};

function relativeTime(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
	const days = Math.floor(seconds / 86_400);
	if (days === 1) return "yesterday";
	if (days < 7) return `${days}d ago`;
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function groupOf(at: number): string {
	const now = new Date();
	const day = new Date(at);
	if (now.toDateString() === day.toDateString()) return "Today";
	if (new Date(now.getTime() - DAY).toDateString() === day.toDateString()) return "Yesterday";
	return "Earlier";
}

/** The glyph beside a thread: a spinner while working, `?` when the person is needed, a dot otherwise. */
function StatusGlyph({ status }: { status: ThreadStatus }) {
	const label = STATUS_LABEL[status];
	return (
		<span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center" role="img" aria-label={label} title={label}>
			{status === "working" ? (
				<LoaderCircle className="size-3.5 animate-spin text-amber-400" aria-hidden />
			) : status === "waiting" ? (
				<span
					className="flex size-3.5 items-center justify-center rounded-full border border-amber-400/80 bg-amber-400/15 text-[9px] leading-none font-semibold text-amber-300"
					aria-hidden
				>
					?
				</span>
			) : (
				<span
					className={cn(
						"size-2 rounded-full",
						status === "done" && "bg-emerald-400",
						status === "failed" && "bg-red-400",
						status === "cancelled" && "bg-zinc-500",
						status === "idle" && "bg-zinc-600/80",
					)}
					aria-hidden
				/>
			)}
		</span>
	);
}

interface ThreadRowProps {
	session: SessionSummary;
	active: boolean;
	status: ThreadStatus;
	snippet?: string;
	onPick: (id: string) => void;
	onRename: (id: string, title: string) => Promise<void>;
}

/**
 * One thread row: the status glyph, the title, the optional search snippet and the time and
 * message count. The pencil button, F2 or a double-click on the title turns the title into an
 * input: Enter or blur saves, Escape cancels, and an empty or unchanged title is not sent.
 */
function ThreadRow({ session, active, status, snippet, onPick, onRename }: ThreadRowProps) {
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState("");
	const inputRef = useRef<HTMLInputElement | null>(null);
	// Enter, Escape and blur can all end the same edit; only the first one counts.
	const settled = useRef(false);

	const title = session.title ?? session.id;

	useEffect(() => {
		if (!renaming) return;
		const input = inputRef.current;
		if (input === null) return;
		input.focus();
		input.select();
	}, [renaming]);

	const startRename = () => {
		settled.current = false;
		setDraft(title);
		setRenaming(true);
	};

	const finish = (save: boolean) => {
		if (settled.current) return;
		settled.current = true;
		const next = draft.trim();
		setRenaming(false);
		if (!save || next.length === 0 || next === title.trim()) return;
		void onRename(session.id, next);
	};

	const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			finish(true);
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			finish(false);
		}
	};

	const meta = (
		<span
			className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-4 text-fg-subtle"
			title={new Date(session.updatedAt).toLocaleString()}
		>
			<span>{relativeTime(session.updatedAt)}</span>
			<span aria-hidden>·</span>
			<span>
				{session.messages} {session.messages === 1 ? "message" : "messages"}
			</span>
		</span>
	);

	return (
		<div
			className={cn(
				"group relative flex w-full items-start rounded-control transition-colors duration-150 ease-snappy",
				active ? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
			)}
		>
			{renaming ? (
				<div className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2">
					<StatusGlyph status={status} />
					<span className="min-w-0 flex-1">
						<Input
							ref={inputRef}
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							onBlur={() => finish(true)}
							onKeyDown={onInputKeyDown}
							maxLength={TITLE_MAX}
							aria-label="Thread title"
							className="h-5 px-1.5 py-0 text-[13px] leading-5 font-medium"
						/>
						{meta}
					</span>
				</div>
			) : (
				<>
					<button
						type="button"
						onClick={(event) => {
							// The second click of a double-click on the title only starts the rename.
							if (event.detail > 1) return;
							onPick(session.id);
						}}
						onKeyDown={(event) => {
							if (event.key === "F2") {
								event.preventDefault();
								startRename();
							}
						}}
						aria-current={active ? "page" : undefined}
						title={title}
						className="flex min-w-0 flex-1 items-start gap-2.5 rounded-control px-2.5 py-2 pr-7 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
					>
						<StatusGlyph status={status} />
						<span className="min-w-0 flex-1">
							<span
								className="block truncate text-[13px] leading-5 font-medium"
								onDoubleClick={(event) => {
									event.preventDefault();
									event.stopPropagation();
									startRename();
								}}
							>
								{title}
							</span>
							{snippet === undefined ? null : (
								<span className="mt-0.5 block truncate text-[11px] leading-4 text-fg-muted" title={snippet}>
									{snippet}
								</span>
							)}
							{meta}
						</span>
					</button>
					<IconButton
						label="Rename thread"
						tooltip="Rename thread (F2)"
						icon={Pencil}
						onClick={(event) => {
							event.stopPropagation();
							startRename();
						}}
						className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
					/>
				</>
			)}
		</div>
	);
}

/**
 * The sessions of the workspace, grouped by day, with a search over their titles (instant, local)
 * merged with the messages the server found (debounced `GET /api/sessions?q=`), a status glyph and
 * inline rename on each row, and the Gateway and Automations entries at the bottom.
 */
export function Sidebar() {
	const open = useStore((state) => state.sidebar);
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const cwd = useStore((state) => state.server?.cwd);
	const openSession = useStore((state) => state.openSession);
	const refreshSessions = useStore((state) => state.refreshSessions);
	const setNotice = useStore((state) => state.setNotice);
	const setNewThreadOpen = useStore((state) => state.setNewThreadOpen);
	const setAddProjectOpen = useStore((state) => state.setAddProjectOpen);
	const setPage = useStore((state) => state.setPage);
	const setPaletteOpen = useStore((state) => state.setPaletteOpen);
	const page = useStore((state) => state.page);
	const runs = useStore((state) => state.runs);
	const runId = useStore((state) => state.runId);
	const needsYou = useStore((state) => state.needsYou);
	const needsYouDismissed = useStore((state) => state.needsYouDismissed);
	const setNeedsYouOpen = useStore((state) => state.setNeedsYouOpen);
	const gatewayRunning = useStore((state) => state.gatewayRunning);
	const close = useStore((state) => state.toggleSidebar);
	const [query, setQuery] = useState("");
	const [matches, setMatches] = useState<SessionMatch[]>([]);
	const [searching, setSearching] = useState(false);

	// Picking a session is asking for the conversation, even from another page.
	const pickSession = (id: string) => {
		setPage("chat");
		void openSession(id);
	};
	// "New thread" opens the launcher: project, executor, worktree and an optional first message.
	const create = () => {
		setNewThreadOpen(true);
	};
	// The row shows what the server stored: save the title first, then re-read the list.
	const renameThread = async (id: string, title: string): Promise<void> => {
		try {
			await client.renameSession(id, title);
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error));
			return;
		}
		await refreshSessions();
	};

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

	// Approvals and questions waiting on the person: the badge of the Needs you entry in the footer.
	const waitingCount = useMemo(() => actionableNeedsYou(needsYou, needsYouDismissed).length, [needsYou, needsYouDismissed]);

	// The newest run of each session by `startedAt`: its status decides the done, failed and cancelled glyphs.
	const latestRun = useMemo(() => {
		const latest = new Map<string, RunSummary>();
		for (const run of runs) {
			if (run.sessionId === undefined) continue;
			const current = latest.get(run.sessionId);
			if (current === undefined || run.startedAt > current.startedAt) latest.set(run.sessionId, run);
		}
		return latest;
	}, [runs]);

	// Working wins over everything, then a pending approval or question, then how the newest run ended.
	const statusOf = (id: string): ThreadStatus => {
		if (workingIds.has(id)) return "working";
		if (waitingIds.has(id)) return "waiting";
		const run = latestRun.get(id);
		if (run === undefined) return "idle";
		if (run.status === "running") return "working";
		if (run.status === "done") return "done";
		if (run.status === "error") return "failed";
		return "cancelled";
	};

	const needle = query.trim();
	const lower = needle.toLowerCase();

	// The server searches message text: ask it once typing pauses, and drop the answer if the query moved on.
	useEffect(() => {
		if (needle === "") {
			setMatches([]);
			setSearching(false);
			return;
		}
		const controller = new AbortController();
		// Results of the last query are dropped at once: they matched a different text.
		setMatches([]);
		setSearching(true);
		const timer = window.setTimeout(() => {
			client.searchSessions(needle, controller.signal).then(
				(found) => {
					if (controller.signal.aborted) return;
					setMatches(Array.isArray(found) ? found : []);
					setSearching(false);
				},
				() => {
					if (controller.signal.aborted) return;
					setMatches([]);
					setSearching(false);
				},
			);
		}, SEARCH_DEBOUNCE_MS);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [needle]);

	const { groups, snippets } = useMemo(() => {
		const byId = new Map(sessions.map((session) => [session.id, session] as const));
		const matchBySession = new Map<string, SessionMatch>();
		if (lower !== "") {
			for (const match of matches) {
				if (!matchBySession.has(match.sessionId)) matchBySession.set(match.sessionId, match);
			}
		}
		// Local title matches are instant; sessions the server found in their messages join them.
		const matched: SessionSummary[] = [];
		const seen = new Set<string>();
		for (const session of sessions) {
			if (lower === "" || (session.title ?? session.id).toLowerCase().includes(lower)) {
				matched.push(session);
				seen.add(session.id);
			}
		}
		if (lower !== "") {
			for (const id of matchBySession.keys()) {
				const session = byId.get(id);
				if (session !== undefined && !seen.has(id)) {
					matched.push(session);
					seen.add(id);
				}
			}
		}
		matched.sort((left, right) => right.updatedAt - left.updatedAt);
		const limited = matched.slice(0, 60);
		const grouped = new Map<string, SessionSummary[]>();
		for (const session of limited) {
			const label = groupOf(session.updatedAt);
			const bucket = grouped.get(label);
			if (bucket === undefined) grouped.set(label, [session]);
			else bucket.push(session);
		}
		const found = new Map<string, string>();
		if (lower !== "") {
			for (const session of limited) {
				const match = matchBySession.get(session.id);
				if (match !== undefined && match.snippet.trim() !== "") found.set(session.id, match.snippet.trim());
			}
		}
		return { groups: [...grouped.entries()], snippets: found };
	}, [sessions, matches, lower]);

	if (!open) return null;

	return (
		<aside className="fixed inset-y-0 left-0 z-40 flex w-[280px] max-w-[86vw] flex-col border-r border-line bg-surface-1 shadow-dialog lg:static lg:z-auto lg:max-w-none lg:shadow-none">
			<div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
				<span className="text-[13px] font-semibold tracking-tight text-fg">Threads</span>
				{sessions.length === 0 ? null : (
					<span className="rounded-full border border-line bg-surface-2 px-1.5 py-px font-mono text-[10px] leading-4 text-fg-subtle tabular-nums">
						{sessions.length}
					</span>
				)}
				<IconButton
					label="Open command palette"
					tooltip="Search and jump (Ctrl+K)"
					icon={Search}
					onClick={() => setPaletteOpen(true)}
					className="ml-auto"
				/>
				<Button size="sm" variant="secondary" icon={Plus} onClick={create} title="New thread (Ctrl+N)">
					New thread
				</Button>
				<IconButton label="Close threads sidebar" icon={X} onClick={close} className="lg:hidden" />
			</div>

			<div className="flex shrink-0 items-center gap-1.5 px-3 pt-3">
				<div className="min-w-0 flex-1">
					<ProjectSwitcher />
				</div>
				<IconButton
					label="Add project"
					tooltip="Add project — open a folder or create a new one"
					icon={FolderPlus}
					variant="secondary"
					size="md"
					onClick={() => setAddProjectOpen(true)}
					className="shrink-0"
				/>
			</div>

			<div className="shrink-0 px-3 pt-2 pb-2">
				<div className="relative flex items-center">
					<Search className="pointer-events-none absolute left-2.5 size-3.5 text-fg-subtle" aria-hidden />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape" && query !== "") {
								event.stopPropagation();
								setQuery("");
							}
						}}
						placeholder="Search threads"
						aria-label="Search threads"
						aria-busy={searching}
						className={cn("pl-8", query === "" ? "pr-2.5" : "pr-8")}
					/>
					{query === "" ? null : (
						<button
							type="button"
							onClick={() => setQuery("")}
							aria-label="Clear search"
							title="Clear search"
							className="absolute right-1.5 flex size-5 items-center justify-center rounded-[5px] text-fg-subtle transition hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							<X className="size-3" aria-hidden />
						</button>
					)}
				</div>
				{searching && needle !== "" ? (
					<p className="mt-1.5 flex items-center gap-1.5 px-1 text-[11px] text-fg-subtle" role="status">
						<Spinner className="size-3" />
						Searching messages…
					</p>
				) : null}
			</div>

			<nav aria-label="Threads" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
				{groups.length === 0 ? (
					sessions.length === 0 ? (
						<EmptyState
							size="sm"
							icon={MessagesSquare}
							title="No threads yet"
							description="Start a thread in this project and it shows up here."
							action={
								<div className="flex flex-wrap items-center justify-center gap-1.5">
									<Button variant="primary" size="sm" icon={Plus} onClick={create}>
										New thread
									</Button>
									<Button variant="secondary" size="sm" icon={FolderPlus} onClick={() => setAddProjectOpen(true)}>
										Add project
									</Button>
								</div>
							}
						/>
					) : (
						<EmptyState
							size="sm"
							icon={SearchX}
							title="No matching threads"
							description={`Nothing matches “${needle}”.`}
							action={
								<Button variant="ghost" size="sm" onClick={() => setQuery("")}>
									Clear search
								</Button>
							}
						/>
					)
				) : (
					groups.map(([label, items]) => (
						<div key={label} className="mb-1">
							<p className="flex items-center gap-2 px-2.5 pt-3 pb-1.5 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
								{label}
								<span className="h-px flex-1 bg-line/70" aria-hidden />
								<span className="font-mono text-[10px] tracking-normal tabular-nums">{items.length}</span>
							</p>
							<div className="flex flex-col gap-0.5">
								{items.map((session) => {
									const snippet = snippets.get(session.id);
									return (
										<ThreadRow
											key={session.id}
											session={session}
											active={session.id === sessionId}
											status={statusOf(session.id)}
											{...(snippet === undefined ? {} : { snippet })}
											onPick={pickSession}
											onRename={renameThread}
										/>
									);
								})}
							</div>
						</div>
					))
				)}
			</nav>

			<div className="shrink-0 border-t border-line">
				{cwd === undefined ? null : (
					<div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5" title={cwd}>
						<FolderGit2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
						<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle">{cwd}</span>
					</div>
				)}
				<button
					type="button"
					onClick={() => setNeedsYouOpen(true)}
					title="Needs you — approvals, questions and finished runs"
					className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-fg-muted transition-colors duration-150 ease-snappy outline-none hover:bg-surface-2 hover:text-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60"
				>
					<Bell className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="text-xs font-medium">Needs you</span>
					{waitingCount > 0 ? (
						<span className="ml-auto rounded-full bg-amber-500/15 px-1.5 py-px font-mono text-[10px] leading-4 font-medium text-amber-300 tabular-nums">
							{waitingCount}
						</span>
					) : (
						<span className="ml-auto text-[11px] text-fg-subtle">Inbox</span>
					)}
				</button>
				<button
					type="button"
					onClick={() => setPage("automations")}
					aria-current={page === "automations" ? "page" : undefined}
					title="Automations — scheduled runs in .anvil/schedule.json"
					className={cn(
						"flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60",
						page === "automations" ? "bg-surface-3/80 text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
					)}
				>
					<Clock
						className={cn("size-3.5 shrink-0", page === "automations" ? "text-accent-fg" : "text-fg-subtle")}
						aria-hidden
					/>
					<span className="text-xs font-medium">Automations</span>
					<span className="ml-auto text-[11px] text-fg-subtle">Scheduled</span>
				</button>
				<button
					type="button"
					onClick={() => setPage("gateway")}
					aria-current={page === "gateway" ? "page" : undefined}
					title="Model routing gateway — accounts, routes and usage"
					className={cn(
						"flex w-full items-center gap-2 px-3 py-2.5 text-left transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60",
						page === "gateway" ? "bg-surface-3/80 text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
					)}
				>
					<Network
						className={cn("size-3.5 shrink-0", page === "gateway" ? "text-accent-fg" : "text-fg-subtle")}
						aria-hidden
					/>
					<span className="text-xs font-medium">Gateway</span>
					<span className="ml-auto flex items-center gap-1.5 text-[11px] text-fg-subtle">
						<span
							aria-hidden
							className={cn(
								"size-1.5 rounded-full",
								gatewayRunning === true
									? "bg-emerald-400"
									: gatewayRunning === false
										? "bg-zinc-500"
										: "bg-zinc-600",
							)}
						/>
						{gatewayRunning === true ? "Running" : gatewayRunning === false ? "Offline" : "Checking…"}
					</span>
				</button>
			</div>
		</aside>
	);
}
