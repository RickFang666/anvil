import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { FolderGit2, LoaderCircle, Pencil, Plus, Search, X } from "lucide-react";
import { ApiError, type ProjectView, type RunSummary, type SessionMatch, type SessionSummary } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf } from "../hooks.ts";
import { useStore } from "../store.ts";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { Button, IconButton, Input, Spinner, cn } from "./ui.tsx";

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

/** A compact age: `now`, `5m`, `2h`, `3d`, then the date. */
function relativeTime(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return "now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
	const days = Math.floor(seconds / 86_400);
	if (days < 7) return `${days}d`;
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The glyph beside a thread: a spinner while working, `?` when the person is needed, a dot otherwise. */
function StatusGlyph({ status }: { status: ThreadStatus }) {
	const label = STATUS_LABEL[status];
	return (
		<span className="flex size-3.5 shrink-0 items-center justify-center" role="img" aria-label={label} title={label}>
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
 * One thread row under its project: the status glyph, the title and the age on the right. The
 * pencil button, F2 or a double-click on the title turns the title into an input: Enter or blur
 * saves, Escape cancels, and an empty or unchanged title is not sent.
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

	return (
		<div
			className={cn(
				"group relative flex h-8 w-full items-center rounded-control transition-colors duration-150 ease-snappy",
				active ? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
			)}
		>
			{renaming ? (
				<div className="flex min-w-0 flex-1 items-center gap-2 px-2">
					<StatusGlyph status={status} />
					<Input
						ref={inputRef}
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
						onBlur={() => finish(true)}
						onKeyDown={onInputKeyDown}
						maxLength={TITLE_MAX}
						aria-label="Thread title"
						className="h-6 px-1.5 py-0 text-[13px] leading-5 font-medium"
					/>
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
						title={snippet ?? title}
						className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-control px-2 pr-11 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
					>
						<StatusGlyph status={status} />
						<span
							className="min-w-0 flex-1 truncate text-[13px] leading-5"
							onDoubleClick={(event) => {
								event.preventDefault();
								event.stopPropagation();
								startRename();
							}}
						>
							{title}
						</span>
						<span
							className="shrink-0 font-mono text-[10px] text-fg-subtle tabular-nums"
							title={new Date(session.updatedAt).toLocaleString()}
						>
							{relativeTime(session.updatedAt)}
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
						className="absolute top-1/2 right-1 -translate-y-1/2 bg-surface-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
					/>
				</>
			)}
		</div>
	);
}

/**
 * The sidebar: a search box, then the projects as a tree. The active project is expanded and its
 * threads sit directly beneath it — one line each, with a status glyph, the title and the age —
 * while the other projects stay collapsed to a single row and switch the workspace when clicked.
 * Each project row has a `+` that starts a new thread in it; the Projects header opens a folder or
 * creates a project.
 */
export function Sidebar() {
	const open = useStore((state) => state.sidebar);
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const projects = useStore((state) => state.projects);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const selectProject = useStore((state) => state.selectProject);
	const openSession = useStore((state) => state.openSession);
	const setPage = useStore((state) => state.setPage);
	const setNewThreadOpen = useStore((state) => state.setNewThreadOpen);
	const setNotice = useStore((state) => state.setNotice);
	const refreshSessions = useStore((state) => state.refreshSessions);
	const runs = useStore((state) => state.runs);
	const runId = useStore((state) => state.runId);
	const needsYou = useStore((state) => state.needsYou);
	const close = useStore((state) => state.toggleSidebar);
	const [query, setQuery] = useState("");
	const [matches, setMatches] = useState<SessionMatch[]>([]);
	const [searching, setSearching] = useState(false);
	const [switching, setSwitching] = useState<string>();

	const currentId = currentProject?.id ?? serverProject?.id;

	// Picking a thread is asking for the conversation, even from another page.
	const pickSession = (id: string) => {
		setPage("chat");
		void openSession(id);
	};

	// The row shows what the server stored: save the title first, then re-read the list.
	const renameThread = async (id: string, title: string): Promise<void> => {
		try {
			await client.renameSession(id, title);
		} catch (error) {
			setNotice(messageOf(error));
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

	// The newest run of each session by `startedAt`: its status decides the done, failed and cancelled glyphs.
	const latestRun = useMemo(() => {
		const map = new Map<string, RunSummary>();
		for (const run of runs) {
			if (run.sessionId === undefined) continue;
			const previous = map.get(run.sessionId);
			if (previous === undefined || run.startedAt > previous.startedAt) map.set(run.sessionId, run);
		}
		return map;
	}, [runs]);

	const statusOf = (id: string): ThreadStatus => {
		if (waitingIds.has(id)) return "waiting";
		if (workingIds.has(id)) return "working";
		const latest = latestRun.get(id);
		if (latest?.status === "done") return "done";
		if (latest?.status === "error") return "failed";
		if (latest?.status === "cancelled") return "cancelled";
		return "idle";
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

	const { threads, snippets } = useMemo(() => {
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
		const found = new Map<string, string>();
		if (lower !== "") {
			for (const session of matched) {
				const match = matchBySession.get(session.id);
				if (match !== undefined && match.snippet.trim() !== "") found.set(session.id, match.snippet.trim());
			}
		}
		return { threads: matched, snippets: found };
	}, [sessions, matches, lower]);

	if (!open) return null;

	// The registry may lag behind the server (or be absent on older servers): the active project always shows.
	const listed: ProjectView[] = [...projects];
	if (currentProject !== undefined && !listed.some((project) => project.id === currentProject.id)) listed.unshift(currentProject);
	if (currentProject === undefined && serverProject !== undefined && !listed.some((project) => project.id === serverProject.id)) {
		listed.unshift(serverProject);
	}

	// Switching to another project switches the whole workspace; a run still working holds it and the
	// banner above the workspace says so, so nothing is repeated here.
	const chooseProject = async (project: ProjectView): Promise<void> => {
		if (switching !== undefined || project.id === currentId) return;
		setSwitching(project.id);
		try {
			await selectProject(project.id);
		} catch (error) {
			if (!(error instanceof ApiError && error.status === 409)) setNotice(messageOf(error));
		} finally {
			setSwitching(undefined);
		}
	};

	// `+` on a project row: switch to that project first when it is not the active one, then launch.
	const newThreadIn = async (project: ProjectView): Promise<void> => {
		if (project.id !== currentId) {
			setSwitching(project.id);
			try {
				await selectProject(project.id);
			} catch (error) {
				if (!(error instanceof ApiError && error.status === 409)) setNotice(messageOf(error));
				return;
			} finally {
				setSwitching(undefined);
			}
		}
		setNewThreadOpen(true);
	};

	return (
		<aside className="fixed inset-y-0 left-[52px] z-40 flex w-[280px] max-w-[86vw] flex-col border-r border-line bg-surface-1 shadow-dialog lg:static lg:z-auto lg:max-w-none lg:shadow-none">
			<div className="shrink-0 px-3 pt-3 pb-2">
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

			<div className="shrink-0 px-3">
				<ProjectSwitcher />
			</div>

			<nav aria-label="Projects and threads" className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-3">
				{listed.length === 0 ? (
					<p className="px-2 py-2 text-[11px] leading-relaxed text-fg-subtle">No projects yet. Use the + above to add one.</p>
				) : null}
				{listed.map((project) => {
					const active = project.id === currentId;
					const busy = switching === project.id;
					return (
						<div key={project.id} className="mb-0.5">
							<div
								className={cn(
									"group flex h-8 items-center gap-0.5 rounded-control pr-1 transition-colors duration-150 ease-snappy",
									active
										? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25"
										: "text-fg-muted hover:bg-surface-2 hover:text-fg",
								)}
							>
								<button
									type="button"
									onClick={() => void chooseProject(project)}
									aria-current={active ? "true" : undefined}
									aria-expanded={active}
									disabled={switching !== undefined}
									title={project.path}
									className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:opacity-60"
								>
									{busy ? (
										<Spinner className="size-3.5 shrink-0" />
									) : (
										<FolderGit2
											className={cn("size-3.5 shrink-0", active ? "text-accent-fg" : "text-fg-subtle")}
											aria-hidden
										/>
									)}
									<span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium">{project.name}</span>
								</button>
								<IconButton
									label={`New thread in ${project.name}`}
									tooltip={`New thread in ${project.name} (Ctrl+N)`}
									icon={Plus}
									onClick={() => void newThreadIn(project)}
									disabled={switching !== undefined}
									className={cn(
										"shrink-0 transition-opacity duration-150",
										active ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
									)}
								/>
							</div>
							{active ? (
								<div className="mt-0.5 ml-3.5 flex flex-col gap-0.5 border-l border-line/70 pb-1 pl-2">
									{threads.length === 0 ? (
										<p className="px-2 py-1.5 text-[11px] text-fg-subtle">
											{needle === "" ? "No threads yet — start one with +." : `No threads match “${needle}”.`}
										</p>
									) : (
										threads.map((session) => (
											<ThreadRow
												key={session.id}
												session={session}
												active={session.id === sessionId}
												status={statusOf(session.id)}
												{...(snippets.get(session.id) === undefined ? {} : { snippet: snippets.get(session.id) })}
												onPick={pickSession}
												onRename={renameThread}
											/>
										))
									)}
									{needle !== "" && threads.length > 0 ? (
										<Button variant="ghost" size="xs" onClick={() => setQuery("")} className="mt-0.5 self-start">
											Clear search
										</Button>
									) : null}
								</div>
							) : null}
						</div>
					);
				})}
			</nav>
		</aside>
	);
}
