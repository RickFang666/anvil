import {
	FolderGit2,
	Hammer,
	MessageSquare,
	Network,
	PanelLeft,
	PanelRight,
	Plus,
	RefreshCw,
	Square,
} from "lucide-react";
import type { ConversationStatus } from "@anvil-agent/client-api";
import { useStore, type View } from "../store.ts";
import { Badge, IconButton, Segmented, type BadgeTone } from "./ui.tsx";

const STATUS: Record<ConversationStatus, { label: string; tone: BadgeTone; pulse?: boolean }> = {
	idle: { label: "Idle", tone: "neutral" },
	running: { label: "Running", tone: "accent", pulse: true },
	done: { label: "Done", tone: "success" },
	error: { label: "Error", tone: "danger" },
	cancelled: { label: "Cancelled", tone: "neutral" },
};

const VIEWS: { id: View; label: string; icon: typeof MessageSquare; title: string }[] = [
	{ id: "chat", label: "Chat", icon: MessageSquare, title: "Chat" },
	{ id: "gateway", label: "Gateway", icon: Network, title: "Gateway" },
];

/** The project the workspace belongs to, between the view switch and the session title. */
function ProjectLabel({ name, path }: { name?: string; path?: string }) {
	if (name === undefined) return null;
	return (
		<>
			<span className="hidden min-w-0 items-center gap-1.5 sm:flex" title={path ?? name}>
				<FolderGit2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
				<span className="max-w-[10rem] truncate text-xs font-medium text-fg-muted">{name}</span>
			</span>
			<span aria-hidden className="hidden h-4 w-px bg-line sm:block" />
		</>
	);
}

/** The bar above the workspace: which view is open, which session, how it stands, and what can be done to it. */
export function Header() {
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const status = useStore((state) => state.conversation.status);
	const cwd = useStore((state) => state.server?.cwd);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const projectName = currentProject?.name ?? serverProject?.name;
	const projectPath = currentProject?.path ?? serverProject?.path;
	const running = useStore((state) => state.runId !== undefined);
	const view = useStore((state) => state.view);
	const panel = useStore((state) => state.panel);
	const setView = useStore((state) => state.setView);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const togglePanel = useStore((state) => state.togglePanel);
	const newSession = useStore((state) => state.newSession);
	const reload = useStore((state) => state.reload);
	const stop = useStore((state) => state.stop);

	const gateway = view === "gateway";
	const title = sessions.find((session) => session.id === sessionId)?.title ?? sessionId ?? "New session";
	const badge = STATUS[status];

	return (
		<header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface-0/90 px-2.5 backdrop-blur sm:px-3">
			<IconButton label="Toggle sessions sidebar" tooltip="Sessions (Ctrl+B)" icon={PanelLeft} onClick={toggleSidebar} />

			<div className="hidden items-center gap-2 lg:flex">
				<span className="flex size-6 items-center justify-center rounded-[7px] border border-accent/30 bg-accent/12 text-accent-fg">
					<Hammer className="size-3.5" aria-hidden />
				</span>
				<span className="text-sm font-semibold tracking-tight text-fg">Anvil</span>
			</div>

			<span aria-hidden className="hidden h-5 w-px bg-line lg:block" />

			<Segmented
				ariaLabel="Workspace view"
				options={VIEWS}
				value={view}
				onChange={setView}
				compactLabels
				className="bg-surface-1/80"
			/>

			<span aria-hidden className="hidden h-5 w-px bg-line sm:block" />

			{gateway ? (
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<ProjectLabel name={projectName} path={projectPath} />
					<span className="min-w-0 truncate text-[13px] text-fg-muted">Gateway console</span>
				</div>
			) : (
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<ProjectLabel name={projectName} path={projectPath} />
					<span className="min-w-0 truncate text-[13px] font-medium text-fg" title={title}>
						{title}
					</span>
					<Badge tone={badge.tone} dot pulse={badge.pulse} className="shrink-0">
						{badge.label}
					</Badge>
				</div>
			)}

			{cwd === undefined ? null : (
				<span
					title={cwd}
					className="hidden max-w-[280px] min-w-0 items-center gap-1.5 truncate font-mono text-[11px] text-fg-subtle 2xl:flex"
				>
					<FolderGit2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="truncate">{cwd}</span>
				</span>
			)}

			{gateway ? null : (
				<>
					<span aria-hidden className="hidden h-5 w-px bg-line 2xl:block" />
					<div className="flex shrink-0 items-center gap-0.5">
						{running ? (
							<IconButton
								label="Stop the run"
								tooltip="Stop the run (Esc)"
								icon={Square}
								variant="danger-ghost"
								onClick={() => void stop()}
							/>
						) : null}
						<IconButton label="Start a new session" icon={Plus} onClick={newSession} />
						<IconButton label="Reload the session" icon={RefreshCw} onClick={() => void reload()} />
						<IconButton
							label="Toggle side panel"
							tooltip="Panel (Ctrl+J)"
							icon={PanelRight}
							variant={panel ? "active" : "ghost"}
							aria-pressed={panel}
							onClick={togglePanel}
						/>
					</div>
				</>
			)}
		</header>
	);
}
