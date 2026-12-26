import { FolderGit2, GitBranch, GitFork, PanelLeft, RefreshCw } from "lucide-react";
import type { ConversationStatus } from "@anvil-agent/client-api";
import { samePath, useGitStatus } from "../hooks.ts";
import { useStore } from "../store.ts";
import { Badge, IconButton, type BadgeTone } from "./ui.tsx";

const STATUS: Record<ConversationStatus, { label: string; tone: BadgeTone; pulse?: boolean }> = {
	idle: { label: "Idle", tone: "neutral" },
	running: { label: "Working", tone: "accent", pulse: true },
	done: { label: "Done", tone: "success" },
	error: { label: "Error", tone: "danger" },
	cancelled: { label: "Cancelled", tone: "neutral" },
};

const PAGE_TITLES: Record<string, string> = {
	gateway: "Gateway console",
	automations: "Automations",
	settings: "Settings",
};

/**
 * The slim bar above the pages that are not the chat (gateway console, automations, settings):
 * the sidebar toggle, the project it belongs to and the page name. The chat page uses the tab
 * strip instead and has no bar of its own.
 */
export function PageHeader() {
	const page = useStore((state) => state.page);
	const toggleSidebar = useStore((state) => state.toggleSidebar);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const name = currentProject?.name ?? serverProject?.name;
	const path = currentProject?.path ?? serverProject?.path;

	return (
		<header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface-0 px-2.5 sm:px-3">
			<IconButton label="Toggle threads sidebar" tooltip="Threads (Ctrl+B)" icon={PanelLeft} onClick={toggleSidebar} />
			{name === undefined ? null : (
				<>
					<span className="flex min-w-0 items-center gap-1.5" title={path ?? name}>
						<FolderGit2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
						<span className="max-w-[12rem] truncate text-xs font-medium text-fg-muted">{name}</span>
					</span>
					<span aria-hidden className="h-4 w-px bg-line" />
				</>
			)}
			<span className="min-w-0 truncate text-[13px] font-medium text-fg">{PAGE_TITLES[page] ?? page}</span>
		</header>
	);
}

/**
 * The context line above an open thread: the git branch it works on (and whether that is a worktree
 * of its own), how the thread stands, which executor its transcript recorded, and the fork and reload
 * actions. Quiet enough to sit above the conversation without competing with it.
 */
export function ThreadMeta() {
	const sessions = useStore((state) => state.sessions);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const status = useStore((state) => state.conversation.status);
	const cwd = useStore((state) => state.server?.cwd);
	const currentProject = useStore((state) => state.currentProject);
	const serverProject = useStore((state) => state.server?.project);
	const runId = useStore((state) => state.runId);
	const runs = useStore((state) => state.runs);
	const reload = useStore((state) => state.reload);
	const agents = useStore((state) => state.agents);
	const agent = useStore((state) => state.agent);
	const recordedExecutor = useStore((state) => state.recordedExecutor);
	const forkFrom = useStore((state) => state.forkFrom);
	const setForkFrom = useStore((state) => state.setForkFrom);
	// The branch chip follows the active session and reads again whenever a run starts or ends.
	const git = useGitStatus(sessionId, `${runId ?? ""}:${status}`);

	if (sessionId === undefined) return null;

	const projectPath = currentProject?.path ?? serverProject?.path;
	const title = sessions.find((session) => session.id === sessionId)?.title ?? sessionId;
	const active = runId !== undefined || status === "running";
	const workingElsewhere = !active && runs.some((run) => run.status === "running");
	const badge = STATUS[status];
	const branch = git.status?.repo === true ? (git.status.branch ?? "") : "";
	const sessionCwd = sessions.find((session) => session.id === sessionId)?.cwd ?? cwd;
	const worktree =
		git.status?.repo === true &&
		(git.status.worktree === true ||
			(projectPath !== undefined && projectPath !== "" && sessionCwd !== undefined && !samePath(sessionCwd, projectPath)));
	const forking = forkFrom !== undefined && forkFrom.sessionId === sessionId && forkFrom.entryId === undefined;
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
	const forkTitle = active
		? "Stop the run before forking the thread"
		: forking
			? "Stop forking — send normally again"
			: "Continue in a new thread from here";

	return (
		<div className="mx-auto flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-1.5 px-4 pt-2.5 pb-0.5 text-[11px] text-fg-subtle sm:px-6">
			{branch === "" ? null : (
				<span
					className="inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full border border-line bg-surface-1/70 px-2 py-0.5 font-mono text-[11px] leading-4 text-fg-muted"
					title={`Git branch ${branch}`}
				>
					<GitBranch className="size-3 shrink-0 text-fg-subtle" aria-hidden />
					<span className="max-w-[10rem] truncate">{branch}</span>
				</span>
			)}
			{worktree ? (
				<Badge tone="info" size="xs" title="This thread works in its own git worktree">
					worktree
				</Badge>
			) : null}
			{active ? (
				<Badge tone="accent" size="xs" dot pulse>
					Working
				</Badge>
			) : (
				<Badge tone={badge.tone} size="xs" dot pulse={badge.pulse}>
					{badge.label}
				</Badge>
			)}
			{workingElsewhere ? (
				<Badge tone="accent" size="xs" dot pulse title="A run is working in another thread">
					Working
				</Badge>
			) : null}
			{showRecorded && recordedLabel !== undefined ? (
				<span
					className="hidden truncate md:inline"
					title="The executor this thread's transcript was recorded with — the next message still uses the executor picked in the composer"
				>
					ran with {recordedLabel}
				</span>
			) : null}
			<span className="flex-1" />
			<IconButton
				label="Fork thread"
				tooltip={forkTitle}
				icon={GitFork}
				variant={forking ? "active" : "ghost"}
				aria-pressed={forking}
				disabled={active}
				onClick={() => {
					if (forking) setForkFrom(undefined);
					else setForkFrom({ sessionId, title });
				}}
			/>
			<IconButton label="Reload the thread" tooltip="Reload the thread" icon={RefreshCw} onClick={() => void reload()} />
		</div>
	);
}
