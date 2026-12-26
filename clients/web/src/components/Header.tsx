import { PanelLeft, PanelRight, Plus, RefreshCw, Square } from "lucide-react";
import type { ConversationStatus } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";

const STATUS: Record<ConversationStatus, { label: string; className: string }> = {
	idle: { label: "Idle", className: "border-zinc-800 bg-zinc-900 text-zinc-400" },
	running: { label: "Running", className: "border-amber-500/40 bg-amber-500/10 text-amber-300" },
	done: { label: "Done", className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" },
	error: { label: "Error", className: "border-red-500/40 bg-red-500/10 text-red-300" },
	cancelled: { label: "Cancelled", className: "border-zinc-700 bg-zinc-900 text-zinc-400" },
};

const ICON_BUTTON =
	"flex size-7 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800";

/** The bar above the conversation: which session is open, how it stands, and what can be done to it. */
export function Header() {
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const status = useStore((state) => state.conversation.status);
	const cwd = useStore((state) => state.server?.cwd);
	const running = useStore((state) => state.runId !== undefined);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const togglePanel = useStore((state) => state.togglePanel);
	const newSession = useStore((state) => state.newSession);
	const reload = useStore((state) => state.reload);
	const stop = useStore((state) => state.stop);

	const title = sessions.find((session) => session.id === sessionId)?.title ?? sessionId ?? "New session";
	const badge = STATUS[status];

	return (
		<header className="flex items-center gap-2 border-b border-zinc-800/80 px-3 py-2">
			<button type="button" onClick={toggleSidebar} title="Sessions (Ctrl+B)" className={ICON_BUTTON}>
				<PanelLeft className="size-4" />
			</button>
			<span className="shrink-0 text-sm font-semibold tracking-tight text-zinc-100">Anvil</span>
			<span className="min-w-0 truncate text-xs text-zinc-300">{title}</span>
			<span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${badge.className}`}>{badge.label}</span>
			{cwd === undefined ? null : (
				<span title={cwd} className="hidden min-w-0 flex-1 truncate text-right font-mono text-[11px] text-zinc-600 xl:block">
					{cwd}
				</span>
			)}
			<div className="ml-auto flex shrink-0 items-center gap-1">
				{running ? (
					<button type="button" onClick={() => void stop()} title="Stop the run (Esc)" className={ICON_BUTTON}>
						<Square className="size-3.5" />
					</button>
				) : null}
				<button type="button" onClick={newSession} title="Start a new session" className={ICON_BUTTON}>
					<Plus className="size-4" />
				</button>
				<button type="button" onClick={() => void reload()} title="Reload the session" className={ICON_BUTTON}>
					<RefreshCw className="size-3.5" />
				</button>
				<button type="button" onClick={togglePanel} title="Panel (Ctrl+J)" className={ICON_BUTTON}>
					<PanelRight className="size-4" />
				</button>
			</div>
		</header>
	);
}
