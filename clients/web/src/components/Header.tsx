import { useState } from "react";
import { Bell, FolderGit2, Hammer, PanelLeft, PanelRight, Plus, RefreshCw, Square } from "lucide-react";
import type { ConversationStatus } from "@anvil-agent/client-api";
import { useStore, visibleNeedsYou } from "../store.ts";
import { NeedsYou } from "./NeedsYou.tsx";
import { Badge, Button, IconButton, type BadgeTone } from "./ui.tsx";

const STATUS: Record<ConversationStatus, { label: string; tone: BadgeTone; pulse?: boolean }> = {
	idle: { label: "Idle", tone: "neutral" },
	running: { label: "Working", tone: "accent", pulse: true },
	done: { label: "Done", tone: "success" },
	error: { label: "Error", tone: "danger" },
	cancelled: { label: "Cancelled", tone: "neutral" },
};

/** The project the workspace belongs to, between the brand and the session title. */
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

/**
 * The bar above the workspace: which session is open and how it stands, what needs the person, and
 * what can be done to the session. The gateway console is not a view switch here: it opens from the
 * sidebar, and this bar only names it while it is open.
 */
export function Header() {
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const status = useStore((state) => state.conversation.status);
	const cwd = useStore((state) => state.server?.cwd);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const projectName = currentProject?.name ?? serverProject?.name;
	const projectPath = currentProject?.path ?? serverProject?.path;
	const runId = useStore((state) => state.runId);
	const runs = useStore((state) => state.runs);
	const page = useStore((state) => state.page);
	const panel = useStore((state) => state.panel);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const togglePanel = useStore((state) => state.togglePanel);
	const newSession = useStore((state) => state.newSession);
	const reload = useStore((state) => state.reload);
	const stop = useStore((state) => state.stop);
	const needsYou = useStore((state) => state.needsYou);
	const needsYouDismissed = useStore((state) => state.needsYouDismissed);
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const recordedExecutor = useStore((state) => state.recordedExecutor);
	const [needsYouOpen, setNeedsYouOpen] = useState(false);

	const gateway = page === "gateway";
	const title = sessions.find((session) => session.id === sessionId)?.title ?? sessionId ?? "New session";
	// Following a run, or a run working elsewhere: both read as Working.
	const active = runId !== undefined || status === "running";
	const workingElsewhere = !active && runs.some((run) => run.status === "running");
	const badge = STATUS[status];
	const needsYouCount = visibleNeedsYou(needsYou, needsYouDismissed).length;
	// The executor a thread's transcript recorded, shown as information when it is not the one picked now.
	const recordedLabel =
		recordedExecutor === undefined
			? undefined
			: recordedExecutor.kind === "agent"
				? (agents.find((choice) => choice.name === recordedExecutor.name)?.title ?? recordedExecutor.name)
				: "Anvil agent";
	const showRecorded =
		recordedExecutor !== undefined &&
		(recordedExecutor.kind === "agent" ? recordedExecutor.name !== agent : agent !== undefined);

	return (
		<>
			<header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface-0/90 px-2.5 backdrop-blur sm:px-3">
				<IconButton label="Toggle sessions sidebar" tooltip="Sessions (Ctrl+B)" icon={PanelLeft} onClick={toggleSidebar} />

				<div className="hidden items-center gap-2 lg:flex">
					<span className="flex size-6 items-center justify-center rounded-[7px] border border-accent/30 bg-accent/12 text-accent-fg">
						<Hammer className="size-3.5" aria-hidden />
					</span>
					<span className="text-sm font-semibold tracking-tight text-fg">Anvil</span>
				</div>

				<span aria-hidden className="hidden h-5 w-px bg-line lg:block" />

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
						{active ? (
							<Badge tone="accent" dot pulse className="shrink-0">
								Working
							</Badge>
						) : (
							<Badge tone={badge.tone} dot pulse={badge.pulse} className="shrink-0">
								{badge.label}
							</Badge>
						)}
						{workingElsewhere ? (
							<Badge tone="accent" dot pulse className="shrink-0" title="A run is working in another thread">
								Working
							</Badge>
						) : null}
						{showRecorded && recordedLabel !== undefined ? (
							<span
								className="hidden shrink-0 text-[11px] text-fg-subtle md:inline"
								title="The executor this thread's transcript was recorded with — the next message still uses the executor picked in the composer"
							>
								ran with {recordedLabel}
							</span>
						) : null}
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

				<div className="flex shrink-0 items-center gap-0.5">
					{needsYouCount > 0 ? (
						<Button
							variant="active"
							size="sm"
							icon={Bell}
							onClick={() => setNeedsYouOpen(true)}
							title="Approvals, questions and finished runs waiting for you"
							className="mr-1"
						>
							Needs you {needsYouCount}
						</Button>
					) : null}
					{runId === undefined ? null : (
						<IconButton
							label="Stop the run"
							tooltip="Stop the run (Esc)"
							icon={Square}
							variant="danger-ghost"
							onClick={() => void stop()}
						/>
					)}
					{gateway ? null : (
						<>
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
						</>
					)}
				</div>
			</header>
			<NeedsYou open={needsYouOpen} onClose={() => setNeedsYouOpen(false)} />
		</>
	);
}
