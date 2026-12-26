import { useMemo, useState } from "react";
import { MessageSquare, Plus, Search, X } from "lucide-react";
import type { SessionSummary } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";

const DAY = 86_400_000;

function relativeTime(at: number): string {
	const seconds = Math.round((Date.now() - at) / 1000);
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
	const days = Math.floor(seconds / 86_400);
	return days === 1 ? "yesterday" : `${days} days ago`;
}

function groupOf(at: number): string {
	const now = new Date();
	const day = new Date(at);
	if (now.toDateString() === day.toDateString()) return "Today";
	if (new Date(now.getTime() - DAY).toDateString() === day.toDateString()) return "Yesterday";
	return "Earlier";
}

/** The sessions of the workspace, newest first, with a search over their titles. */
export function Sidebar() {
	const open = useStore((state) => state.sidebar);
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const openSession = useStore((state) => state.openSession);
	const newSession = useStore((state) => state.newSession);
	const close = useStore((state) => state.toggleSidebar);
	const [query, setQuery] = useState("");

	const groups = useMemo(() => {
		const needle = query.trim().toLowerCase();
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
	}, [sessions, query]);

	if (!open) return null;

	return (
		<aside className="fixed inset-y-0 left-0 z-30 flex w-72 flex-col border-r border-zinc-800/80 bg-zinc-950 lg:static">
			<div className="flex items-center gap-2 border-b border-zinc-800/80 px-3 py-2">
				<span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Sessions</span>
				<button
					type="button"
					onClick={newSession}
					className="ml-auto flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
				>
					<Plus className="size-3.5" />
					New
				</button>
				<button type="button" onClick={close} title="Close" className="text-zinc-500 hover:text-zinc-200 lg:hidden">
					<X className="size-4" />
				</button>
			</div>
			<div className="px-3 py-2">
				<div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2 py-1">
					<Search className="size-3.5 shrink-0 text-zinc-500" />
					<input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Search sessions"
						className="w-full bg-transparent text-xs text-zinc-200 outline-none placeholder:text-zinc-600"
					/>
				</div>
			</div>
			<nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
				{groups.length === 0 ? (
					<p className="px-2 py-6 text-center text-xs text-zinc-600">No sessions yet</p>
				) : (
					groups.map(([label, items]) => (
						<div key={label} className="mb-2">
							<p className="px-2 py-1 text-[10px] uppercase tracking-wide text-zinc-600">{label}</p>
							{items.map((session) => (
								<button
									key={session.id}
									type="button"
									onClick={() => void openSession(session.id)}
									className={`flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left transition ${
										session.id === sessionId
											? "bg-zinc-800/80 text-zinc-100"
											: "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
									}`}
								>
									<span className="truncate text-xs font-medium">{session.title ?? session.id}</span>
									<span className="flex items-center gap-1.5 text-[11px] text-zinc-600">
										<MessageSquare className="size-3" />
										{session.messages}
										<span>·</span>
										{relativeTime(session.updatedAt)}
									</span>
								</button>
							))}
						</div>
					))
				)}
			</nav>
		</aside>
	);
}
