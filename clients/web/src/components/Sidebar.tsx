import { useMemo, useState } from "react";
import { FolderGit2, MessageSquare, MessagesSquare, Plus, Search, SearchX, X } from "lucide-react";
import type { SessionSummary } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";
import { ProjectSwitcher } from "./ProjectSwitcher.tsx";
import { Button, EmptyState, IconButton, Input, cn } from "./ui.tsx";

const DAY = 86_400_000;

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

/** The sessions of the workspace, grouped by day, with a search over their titles. */
export function Sidebar() {
	const open = useStore((state) => state.sidebar);
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const cwd = useStore((state) => state.server?.cwd);
	const openSession = useStore((state) => state.openSession);
	const newSession = useStore((state) => state.newSession);
	const setView = useStore((state) => state.setView);
	const close = useStore((state) => state.toggleSidebar);
	const [query, setQuery] = useState("");

	// Picking a session is asking for the conversation, even from the gateway console.
	const pickSession = (id: string) => {
		setView("chat");
		void openSession(id);
	};
	const create = () => {
		setView("chat");
		newSession();
	};

	const needle = query.trim().toLowerCase();
	const groups = useMemo(() => {
		const matching = sessions
			.filter((session) => needle === "" || (session.title ?? session.id).toLowerCase().includes(needle))
			.sort((left, right) => right.updatedAt - left.updatedAt)
			.slice(0, 60);
		const grouped = new Map<string, SessionSummary[]>();
		for (const session of matching) {
			const label = groupOf(session.updatedAt);
			const bucket = grouped.get(label);
			if (bucket === undefined) grouped.set(label, [session]);
			else bucket.push(session);
		}
		return [...grouped.entries()];
	}, [sessions, needle]);

	if (!open) return null;

	return (
		<aside className="fixed inset-y-0 left-0 z-40 flex w-[280px] max-w-[86vw] flex-col border-r border-line bg-surface-1 shadow-dialog lg:static lg:z-auto lg:max-w-none lg:shadow-none">
			<div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
				<span className="text-[13px] font-semibold tracking-tight text-fg">Sessions</span>
				{sessions.length === 0 ? null : (
					<span className="rounded-full border border-line bg-surface-2 px-1.5 py-px font-mono text-[10px] leading-4 text-fg-subtle tabular-nums">
						{sessions.length}
					</span>
				)}
				<Button size="sm" variant="secondary" icon={Plus} onClick={create} className="ml-auto">
					New
				</Button>
				<IconButton label="Close sessions sidebar" icon={X} onClick={close} className="lg:hidden" />
			</div>

			<div className="shrink-0 px-3 pt-3">
				<ProjectSwitcher />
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
						placeholder="Search sessions"
						aria-label="Search sessions"
						className="pr-8 pl-8"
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
			</div>

			<nav aria-label="Sessions" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
				{groups.length === 0 ? (
					sessions.length === 0 ? (
						<EmptyState
							size="sm"
							icon={MessagesSquare}
							title="No sessions yet"
							description="Start a conversation and it shows up here."
							action={
								<Button variant="secondary" size="sm" icon={Plus} onClick={create}>
									New session
								</Button>
							}
						/>
					) : (
						<EmptyState
							size="sm"
							icon={SearchX}
							title="No matching sessions"
							description={`Nothing matches “${query.trim()}”.`}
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
									const active = session.id === sessionId;
									return (
										<button
											key={session.id}
											type="button"
											onClick={() => pickSession(session.id)}
											aria-current={active ? "page" : undefined}
											title={session.title ?? session.id}
											className={cn(
												"group flex w-full items-start gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
												active
													? "bg-surface-3/80 text-fg shadow-card ring-1 ring-accent/25"
													: "text-fg-muted hover:bg-surface-2 hover:text-fg",
											)}
										>
											<MessageSquare
												className={cn(
													"mt-0.5 size-3.5 shrink-0",
													active ? "text-accent-fg" : "text-fg-subtle group-hover:text-fg-muted",
												)}
												aria-hidden
											/>
											<span className="min-w-0 flex-1">
												<span className="block truncate text-[13px] leading-5 font-medium">{session.title ?? session.id}</span>
												<span
													className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-fg-subtle"
													title={new Date(session.updatedAt).toLocaleString()}
												>
													<span>{relativeTime(session.updatedAt)}</span>
													<span aria-hidden>·</span>
													<span>
														{session.messages} {session.messages === 1 ? "message" : "messages"}
													</span>
												</span>
											</span>
										</button>
									);
								})}
							</div>
						</div>
					))
				)}
			</nav>

			{cwd === undefined ? null : (
				<div className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-2.5" title={cwd}>
					<FolderGit2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle">{cwd}</span>
				</div>
			)}
		</aside>
	);
}
