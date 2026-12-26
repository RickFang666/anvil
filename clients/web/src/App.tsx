import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Composer } from "./components/Composer.tsx";
import { Header } from "./components/Header.tsx";
import { Panel } from "./components/Panel.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Timeline, TodoStrip } from "./components/Timeline.tsx";
import { useStore } from "./store.ts";

export function App() {
	const bootstrap = useStore((state) => state.bootstrap);
	const notice = useStore((state) => state.notice);
	const dismissNotice = useStore((state) => state.dismissNotice);
	const reload = useStore((state) => state.reload);
	const todos = useStore((state) => state.conversation.todos);
	const gap = useStore((state) => state.conversation.gap);
	const sidebar = useStore((state) => state.sidebar);
	const panel = useStore((state) => state.panel);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const togglePanel = useStore((state) => state.togglePanel);
	const [draft, setDraft] = useState("");

	useEffect(() => {
		void bootstrap();
	}, [bootstrap]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
			const key = event.key.toLowerCase();
			if (key === "b") {
				event.preventDefault();
				toggleSidebar();
			} else if (key === "j") {
				event.preventDefault();
				togglePanel();
			} else if (key === "i") {
				event.preventDefault();
				document.querySelector("textarea")?.focus();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [toggleSidebar, togglePanel]);

	return (
		<div className="flex h-dvh bg-zinc-950 text-zinc-100">
			<Sidebar />
			{sidebar || panel ? (
				<button
					type="button"
					aria-label="Close the panels"
					onClick={() => {
						if (sidebar) toggleSidebar();
						else togglePanel();
					}}
					className="fixed inset-0 z-20 bg-black/50 lg:hidden"
				/>
			) : null}
			<div className="flex min-w-0 flex-1 flex-col">
				<Header />
				{notice === undefined ? null : (
					<div className="flex items-start gap-2 border-b border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200">
						<p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{notice}</p>
						<button type="button" onClick={dismissNotice} title="Dismiss" className="text-red-300/70 hover:text-red-100">
							<X className="size-3.5" />
						</button>
					</div>
				)}
				{gap === undefined ? null : (
					<div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
						<p className="min-w-0 flex-1">
							The server no longer holds frames {gap.from}–{gap.to} of this run.
						</p>
						<button
							type="button"
							onClick={() => void reload()}
							className="shrink-0 rounded border border-amber-500/40 px-2 py-0.5 hover:bg-amber-500/10"
						>
							Reload
						</button>
					</div>
				)}
				<Timeline onPick={setDraft} />
				<TodoStrip todos={todos} />
				<Composer draft={draft} onDraft={setDraft} />
			</div>
			<Panel />
		</div>
	);
}
