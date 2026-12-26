import { useCallback, useEffect, useRef, useState } from "react";
import {
	ArrowLeft,
	Check,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	CircleX,
	Coins,
	Copy,
	FileDiff,
	FileText,
	Folder,
	FolderOpen,
	GitBranch,
	GitCommit,
	GitPullRequest,
	LoaderCircle,
	Play,
	Sparkles,
	Terminal,
	Trash2,
	Undo2,
	Upload,
	X,
} from "lucide-react";
import type {
	CheckpointDiff,
	DelegationRecord,
	GitDiffResult,
	GitPrResult,
	GitStatus,
	PendingDelegation,
	TerminalRunResult,
} from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { copyText, messageOf, useLoad } from "../hooks.ts";
import { useStore, type DiffAnnotation, type PanelTab } from "../store.ts";
import { DiffView } from "./Diff.tsx";
import { PrDialog, type PrDialogInput } from "./PrDialog.tsx";
import {
	Badge,
	Banner,
	Button,
	EmptyState,
	ErrorNote,
	IconButton,
	Input,
	Loading,
	StatTile,
	TabPanel,
	Tabs,
	Textarea,
	cn,
	type TabItem,
} from "./ui.tsx";

const TABS: TabItem<PanelTab>[] = [
	{ id: "changes", label: "Changes", icon: FileDiff },
	{ id: "files", label: "Files", icon: Folder },
	{ id: "usage", label: "Usage", icon: Coins },
	{ id: "terminal", label: "Terminal", icon: Terminal },
];

/** One shared empty list, so a selector for a session with no comments keeps returning the same value. */
const NO_ANNOTATIONS: DiffAnnotation[] = [];

function ChangeCard({ diff, sessionId }: { diff: CheckpointDiff; sessionId: string }) {
	const [open, setOpen] = useState(false);
	const annotations = useStore((state) => state.annotations[sessionId] ?? NO_ANNOTATIONS);
	const addAnnotation = useStore((state) => state.addAnnotation);
	const removeAnnotation = useStore((state) => state.removeAnnotation);
	const openFile = useStore((state) => state.openFile);
	const mine = annotations.filter((annotation) => annotation.path === diff.path);

	return (
		<div className="overflow-hidden rounded-card border border-line bg-surface-1/70 shadow-card">
			<div className="flex items-center gap-1 pr-1.5">
				<button
					type="button"
					onClick={() => setOpen((value) => !value)}
					aria-expanded={open}
					className="group flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
				>
					<ChevronRight
						className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")}
						aria-hidden
					/>
					<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg" title={diff.path}>
						{diff.path}
					</span>
					{mine.length === 0 ? null : (
						<span
							className="shrink-0 rounded-full bg-accent/15 px-1.5 py-px text-[10px] leading-4 text-accent-fg tabular-nums"
							title={`${mine.length} review ${mine.length === 1 ? "comment" : "comments"} on this file`}
						>
							{mine.length}
						</span>
					)}
					<span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
						<span className="text-emerald-400">+{diff.added}</span>
						<span className="text-red-400">-{diff.removed}</span>
					</span>
				</button>
				<Button
					variant="ghost"
					size="xs"
					icon={FileText}
					onClick={() => openFile(diff.path)}
					title={`Open ${diff.path} in the Files tab`}
					className="shrink-0 text-fg-subtle hover:text-fg"
				>
					Open
				</Button>
			</div>
			{open ? (
				<div className="border-t border-line bg-surface-0/40 p-2">
					<DiffView
						patch={diff.patch}
						showHeader={false}
						path={diff.path}
						annotations={annotations}
						onAddAnnotation={(annotation) => addAnnotation(sessionId, annotation)}
						onRemoveAnnotation={(id) => removeAnnotation(sessionId, id)}
					/>
				</div>
			) : null}
		</div>
	);
}

type CommitBusy = "undo" | "commit" | "push" | "pr" | "draft";

function ChangesTab({ sessionId, running }: { sessionId?: string; running: boolean }) {
	const title = useStore((state) => state.sessions.find((session) => session.id === sessionId)?.title);
	const annotations = useStore((state) => (sessionId === undefined ? NO_ANNOTATIONS : (state.annotations[sessionId] ?? NO_ANNOTATIONS)));
	const clearAnnotations = useStore((state) => state.clearAnnotations);
	const sendAnnotations = useStore((state) => state.sendAnnotations);

	const [diffs, setDiffs] = useState<CheckpointDiff[]>();
	const [loadError, setLoadError] = useState<string>();
	const [tick, setTick] = useState(0);
	const [git, setGit] = useState<GitStatus>();
	const [gitDiff, setGitDiff] = useState<GitDiffResult>();
	const [gitTick, setGitTick] = useState(0);

	const [busy, setBusy] = useState<CommitBusy>();
	const [flash, setFlash] = useState<{ tone: "ok" | "error"; text: string }>();
	const [message, setMessage] = useState("");
	const [committed, setCommitted] = useState<string>();
	const [pr, setPr] = useState<GitPrResult>();
	const [prOpen, setPrOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	const touched = useRef(false);
	const copiedTimer = useRef<number | undefined>(undefined);

	// The changes as last read. A reload keeps what is shown until the answer arrives, so a live refresh
	// never flashes the tab back to its loading state.
	const refreshDiffs = useCallback(() => {
		if (sessionId === undefined) return;
		void client.checkpointDiffs(sessionId).then(
			(next) => {
				setDiffs(next);
				setLoadError(undefined);
			},
			() => undefined,
		);
	}, [sessionId]);

	// Another session starts with its own message, commit and pull request state.
	useEffect(() => {
		setMessage("");
		setCommitted(undefined);
		setPr(undefined);
		setFlash(undefined);
		setGit(undefined);
		setGitDiff(undefined);
		setDiffs(undefined);
		setLoadError(undefined);
		touched.current = false;
	}, [sessionId]);

	useEffect(() => {
		if (sessionId === undefined) return;
		let cancelled = false;
		const controller = new AbortController();
		setDiffs(undefined);
		setLoadError(undefined);
		client.checkpointDiffs(sessionId, controller.signal).then(
			(next) => {
				if (!cancelled) setDiffs(next);
			},
			(error: unknown) => {
				if (!cancelled) setLoadError(messageOf(error));
			},
		);
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [sessionId, tick]);

	// A run at work changes files as it goes: read the changes again every two seconds while it runs,
	// and once more as soon as it ends.
	useEffect(() => {
		if (sessionId === undefined || !running) return;
		const timer = window.setInterval(() => {
			refreshDiffs();
			setGitTick((value) => value + 1);
		}, 2_000);
		return () => window.clearInterval(timer);
	}, [sessionId, running, refreshDiffs]);

	const wasRunning = useRef(running);
	useEffect(() => {
		if (wasRunning.current && !running) {
			refreshDiffs();
			setGitTick((value) => value + 1);
		}
		wasRunning.current = running;
	}, [running, refreshDiffs]);

	useEffect(() => {
		if (sessionId === undefined) return;
		let cancelled = false;
		const controller = new AbortController();
		client.gitStatus(sessionId, controller.signal).then(
			(next) => {
				if (!cancelled) setGit(next);
			},
			() => {
				if (!cancelled) setGit(undefined);
			},
		);
		// The uncommitted changes with their patches: worktree runs keep no checkpoints, so this is their diff.
		client.gitDiff(sessionId, controller.signal).then(
			(next) => {
				if (!cancelled) setGitDiff(next);
			},
			() => {
				if (!cancelled) setGitDiff(undefined);
			},
		);
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [sessionId, gitTick]);

	// The commit message starts as the session's title until the person writes their own.
	useEffect(() => {
		if (!touched.current && title !== undefined && title !== "") setMessage(title);
	}, [title, sessionId]);

	useEffect(
		() => () => {
			window.clearTimeout(copiedTimer.current);
		},
		[],
	);

	if (sessionId === undefined) {
		return <EmptyState size="sm" icon={FileDiff} title="No session open" description="Open a session to see what it changed." />;
	}
	if (diffs === undefined && loadError === undefined) return <Loading label="Loading changes…" className="py-10" />;

	const list = diffs ?? [];
	// A worktree run keeps no checkpoints, so the uncommitted git changes stand in for its diff.
	const gitFiles: CheckpointDiff[] | undefined =
		gitDiff?.repo === true
			? gitDiff.files.map((file) => ({
					path: file.path,
					tool: "git",
					patch: file.patch,
					added: file.added,
					removed: file.removed,
					created: file.created,
					deleted: file.deleted,
				}))
			: undefined;
	const repo = git?.repo === true;
	// What the Changes tab counts: checkpoint diffs, or the git diff standing in for a worktree session.
	const shownCount = list.length > 0 ? list.length : (gitFiles?.length ?? 0);
	const clean = git?.clean === true;
	const branch = git?.branch ?? "";
	const cannotCommitReason = !repo
		? git === undefined
			? "Checking the git status of this session…"
			: "This folder is not a git repository."
		: running
			? "Stop the run before committing."
			: clean
				? "Nothing to commit — the working tree is clean."
				: message.trim() === ""
					? "Write a commit message first."
					: undefined;

	const undo = async () => {
		if (busy !== undefined) return;
		setBusy("undo");
		setFlash(undefined);
		try {
			const { undone } = await client.undoCheckpoint(sessionId);
			setFlash({ tone: "ok", text: `Put ${undone.path} back the way it was.` });
			setTick((value) => value + 1);
			setGitTick((value) => value + 1);
		} catch (error) {
			setFlash({ tone: "error", text: messageOf(error) });
		} finally {
			setBusy(undefined);
		}
	};

	const commit = async () => {
		if (busy !== undefined || cannotCommitReason !== undefined) return;
		setBusy("commit");
		setFlash(undefined);
		setPr(undefined);
		try {
			const result = await client.gitCommit(message.trim(), sessionId);
			const short = result.commit.slice(0, 7);
			setCommitted(result.commit);
			setFlash({ tone: "ok", text: `Committed ${short}${result.branch === undefined || result.branch === "" ? "" : ` on ${result.branch}`}` });
			refreshDiffs();
			setGitTick((value) => value + 1);
		} catch (error) {
			setFlash({ tone: "error", text: messageOf(error) });
		} finally {
			setBusy(undefined);
		}
	};

	const push = async () => {
		if (busy !== undefined || !repo || running) return;
		setBusy("push");
		setFlash(undefined);
		try {
			const result = await client.gitPush(sessionId);
			if (result.pushed) {
				setFlash({ tone: "ok", text: `Pushed${result.branch === undefined || result.branch === "" ? "" : ` ${result.branch}`} to origin.` });
			} else {
				setFlash({ tone: "error", text: result.error ?? "Push failed." });
			}
			setGitTick((value) => value + 1);
		} catch (error) {
			setFlash({ tone: "error", text: messageOf(error) });
		} finally {
			setBusy(undefined);
		}
	};

	// Asks the model for a commit subject from the uncommitted changes; the person can still edit it.
	const draftMessage = async () => {
		if (busy !== undefined || sessionId === undefined) return;
		setBusy("draft");
		setFlash(undefined);
		try {
			const { message: drafted } = await client.suggestCommitMessage(sessionId);
			touched.current = true;
			setMessage(drafted);
		} catch (error) {
			setFlash({ tone: "error", text: messageOf(error) });
		} finally {
			setBusy(undefined);
		}
	};

	// Creates the pull request from the dialog: pushes first when asked, then opens it with gh (or
	// answers with the command to run by hand). Resolves to the error to show in the dialog, if any.
	const createPr = async (input: PrDialogInput): Promise<string | undefined> => {
		if (busy !== undefined || !repo || running) return "Another git step is still running.";
		setBusy("pr");
		setFlash(undefined);
		setPr(undefined);
		try {
			if (input.pushFirst) {
				const pushed = await client.gitPush(sessionId);
				setGitTick((value) => value + 1);
				if (!pushed.pushed) return pushed.error ?? "Push failed.";
			}
			const result = await client.gitPr({
				title: input.title,
				...(input.body === undefined ? {} : { body: input.body }),
				...(input.base === undefined ? {} : { base: input.base }),
				...(input.draft ? { draft: true } : {}),
				session: sessionId,
			});
			setPr(result);
			return undefined;
		} catch (error) {
			return messageOf(error);
		} finally {
			setBusy(undefined);
		}
	};

	const copyCommand = async (command: string) => {
		const ok = await copyText(command);
		if (!ok) return;
		setCopied(true);
		window.clearTimeout(copiedTimer.current);
		copiedTimer.current = window.setTimeout(() => setCopied(false), 1_500);
	};

	return (
		<div className="flex flex-col gap-3">
			{repo ? (
				<div className="flex min-w-0 flex-wrap items-center gap-1.5 px-0.5 text-[11px] text-fg-muted">
					<GitBranch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="min-w-0 truncate font-mono text-fg" title={git?.root ?? branch}>
						{branch === "" ? "(detached HEAD)" : branch}
					</span>
					{git?.worktree === true ? (
						<Badge tone="info" size="xs" title="This session works in its own git worktree">
							worktree
						</Badge>
					) : null}
					{clean ? <span className="text-fg-subtle">· clean</span> : null}
				</div>
			) : null}

			<div className="flex items-center justify-between gap-2">
				<p className="text-xs text-fg-muted">
					<span className="font-medium text-fg">{shownCount}</span> {shownCount === 1 ? "file" : "files"} changed
				</p>
				<Button
					variant="secondary"
					size="sm"
					icon={Undo2}
					onClick={() => void undo()}
					disabled={running || busy !== undefined || list.length === 0}
					loading={busy === "undo"}
					title={
						running
							? "Stop the run before undoing"
							: list.length === 0
								? "Undo needs checkpoints, which sessions in the main checkout keep; worktree sessions are undone with git"
								: "Undo the last checkpoint"
					}
				>
					Undo last
				</Button>
			</div>

			<div className="flex flex-wrap items-center gap-1.5 rounded-control border border-line bg-surface-1/60 px-2.5 py-2">
				<span className="text-[11px] text-fg-muted">
					<span className="font-medium text-fg">{annotations.length}</span>{" "}
					{annotations.length === 1 ? "comment" : "comments"}
				</span>
				<span className="min-w-0 flex-1 truncate text-[11px] text-fg-subtle">Click a line number in a diff to comment</span>
				<Button
					variant="secondary"
					size="xs"
					onClick={() => sendAnnotations(sessionId)}
					disabled={annotations.length === 0}
					title="Put the comments in the composer as a prompt — nothing is sent until you send it"
				>
					Send to agent
				</Button>
				<Button
					variant="ghost"
					size="xs"
					onClick={() => clearAnnotations(sessionId)}
					disabled={annotations.length === 0}
					title="Remove all review comments of this session"
				>
					Clear
				</Button>
			</div>

			{flash === undefined ? null : (
				<Banner tone={flash.tone === "ok" ? "success" : "danger"} onDismiss={() => setFlash(undefined)}>
					<span className="break-words">{flash.text}</span>
				</Banner>
			)}

			{loadError === undefined ? null : <ErrorNote onRetry={() => setTick((value) => value + 1)}>{loadError}</ErrorNote>}

			{diffs === undefined ? null : list.length === 0 ? (
				(gitFiles?.length ?? 0) > 0 ? (
					// Worktree runs keep no checkpoints (the store would live inside the worktree), so the
					// uncommitted git changes with their patches are what this thread has to ship.
					<div className="flex flex-col gap-1.5">
						<p className="px-0.5 text-[11px] text-fg-subtle">Uncommitted changes in this checkout (git diff):</p>
						{(gitFiles ?? []).map((diff) => (
							<ChangeCard key={diff.path} diff={diff} sessionId={sessionId} />
						))}
					</div>
				) : (git?.changed?.length ?? 0) > 0 ? (
					// Worktree runs keep no checkpoints (the store would live inside the worktree), so the
					// files git reports as uncommitted are what this thread has to ship.
					<div className="flex flex-col gap-1.5">
						<p className="px-0.5 text-[11px] text-fg-subtle">Uncommitted changes in this checkout (git status):</p>
						<div className="overflow-hidden rounded-card border border-line bg-surface-1/70 shadow-card">
							{(git?.changed ?? []).map((change, index) => (
								<div
									key={change.path}
									className={cn(
										"flex items-center gap-2 px-3 py-1.5 text-[11px]",
										index > 0 && "border-t border-line/70",
									)}
								>
									<span className="min-w-0 flex-1 truncate font-mono text-fg" title={change.path}>
										{change.path}
									</span>
									<span className="shrink-0 font-mono text-fg-subtle">{change.status}</span>
									<span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
										<span className="text-emerald-400">+{change.added ?? 0}</span>
										<span className="text-red-400">-{change.removed ?? 0}</span>
									</span>
								</div>
							))}
						</div>
					</div>
				) : (
					<EmptyState size="sm" icon={FileDiff} title="No files changed" description="This session changed no files." />
				)
			) : (
				list.map((diff) => <ChangeCard key={diff.path} diff={diff} sessionId={sessionId} />)
			)}

			<div className="flex flex-col gap-2 rounded-card border border-line bg-surface-1/70 p-3 shadow-card">
				<div className="flex items-center gap-2">
					<GitCommit className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
					<span className="text-xs font-medium text-fg">Commit &amp; ship</span>
					{committed === undefined ? null : (
						<Badge tone="success" size="xs" icon={Check} className="ml-auto font-mono">
							{committed.slice(0, 7)}
						</Badge>
					)}
				</div>
				{repo ? null : (
					<p className="text-[11px] leading-4 text-fg-subtle">
						{git === undefined
							? "Git status is not available for this session, so committing, pushing and pull requests are off."
							: "This folder is not a git repository, so there is nothing to commit, push or open a pull request for."}
					</p>
				)}
				<div className="flex items-center justify-between gap-2">
					<span className="text-[11px] font-medium text-fg-muted">Commit message</span>
					<Button
						variant="ghost"
						size="xs"
						icon={Sparkles}
						onClick={() => void draftMessage()}
						disabled={!repo || running || clean || busy !== undefined}
						loading={busy === "draft"}
						title={
							!repo
								? "Not a git repository"
								: running
									? "Stop the run before drafting a message"
									: clean
										? "Nothing to summarize — the working tree is clean"
										: "Draft a commit message from the changes with the model"
						}
					>
						Draft with AI
					</Button>
				</div>
				<Textarea
					value={message}
					rows={2}
					onChange={(event) => {
						touched.current = true;
						setMessage(event.target.value);
					}}
					placeholder="Commit message"
					aria-label="Commit message"
					disabled={!repo || running}
					title={running ? "Stop the run before committing" : undefined}
					className="min-h-[3.25rem] font-mono text-[11px]"
				/>
				<div className="flex flex-wrap items-center gap-1.5">
					<Button
						variant="primary"
						size="sm"
						icon={GitCommit}
						onClick={() => void commit()}
						disabled={cannotCommitReason !== undefined || busy !== undefined}
						loading={busy === "commit"}
						title={cannotCommitReason ?? "Stage every change and commit it"}
					>
						Commit
					</Button>
					<Button
						variant="secondary"
						size="sm"
						icon={Upload}
						onClick={() => void push()}
						disabled={!repo || running || busy !== undefined}
						loading={busy === "push"}
						title={!repo ? "Not a git repository" : running ? "Stop the run before pushing" : "Push this branch to origin"}
					>
						Push
					</Button>
					<Button
						variant="secondary"
						size="sm"
						icon={GitPullRequest}
						onClick={() => setPrOpen(true)}
						disabled={!repo || running || busy !== undefined}
						title={!repo ? "Not a git repository" : running ? "Stop the run before opening a pull request" : "Open a pull request with gh, or get the command to run by hand"}
					>
						Create PR
					</Button>
				</div>
				{pr === undefined ? null : pr.via === "gh" && pr.url !== undefined ? (
					<p className="flex flex-wrap items-center gap-1.5 rounded-control border border-emerald-500/25 bg-emerald-500/8 px-2.5 py-2 text-[11px] text-emerald-100">
						<GitPullRequest className="size-3.5 shrink-0" aria-hidden />
						<span>Pull request opened:</span>
						<a
							href={pr.url}
							target="_blank"
							rel="noreferrer"
							className="min-w-0 font-mono break-all text-accent-fg underline underline-offset-2 transition-colors hover:text-accent-hover"
						>
							{pr.url}
						</a>
					</p>
				) : (
					<div className="flex flex-col gap-1.5 rounded-control border border-amber-500/25 bg-amber-500/8 px-2.5 py-2 text-[11px] text-amber-50">
						<p className="flex items-center gap-1.5">
							<GitPullRequest className="size-3.5 shrink-0 text-amber-300" aria-hidden />
							<span>{pr.reason ?? "Open the pull request by hand with this command:"}</span>
						</p>
						{pr.command === undefined ? null : (
							<div className="flex items-start gap-1.5">
								<code className="min-w-0 flex-1 rounded bg-black/30 px-2 py-1.5 font-mono text-[11px] leading-4 break-all text-fg">
									{pr.command}
								</code>
								<Button
									variant="secondary"
									size="xs"
									icon={copied ? Check : Copy}
									onClick={() => void copyCommand(pr.command ?? "")}
									title="Copy the command"
									className="shrink-0"
								>
									{copied ? "Copied" : "Copy"}
								</Button>
							</div>
						)}
					</div>
				)}
			</div>

			<PrDialog
				open={prOpen}
				onClose={() => setPrOpen(false)}
				defaultTitle={title?.trim() || message.trim() || "Anvil changes"}
				branch={branch}
				dirty={repo && !clean}
				canPush={repo && !running}
				onSubmit={createPr}
			/>
		</div>
	);
}

function join(path: string, name: string): string {
	return path === "." || path === "" ? name : `${path}/${name}`;
}

function parent(path: string): string {
	const parts = path.split("/").filter((part) => part !== "" && part !== ".");
	parts.pop();
	return parts.length === 0 ? "." : parts.join("/");
}

function size(bytes: number | undefined): string {
	if (bytes === undefined) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FilesTab() {
	const [path, setPath] = useState(".");
	const [file, setFile] = useState<string>();
	const pendingFile = useStore((state) => state.pendingFile);
	const consumePendingFile = useStore((state) => state.consumePendingFile);
	const listing = useLoad((signal) => client.files(path, signal), path);
	const opened = useLoad(
		(signal) => (file === undefined ? Promise.resolve(undefined) : client.file(file, signal)),
		file ?? "",
	);

	// "Open" on a change card lands here: show that file at once, and put the listing at its folder for Back.
	useEffect(() => {
		if (pendingFile === undefined) return;
		setFile(pendingFile.path);
		setPath(parent(pendingFile.path));
		consumePendingFile();
	}, [pendingFile, consumePendingFile]);

	if (file !== undefined) {
		return (
			<div className="flex flex-col gap-3">
				<div className="flex items-center gap-2">
					<Button variant="secondary" size="sm" icon={ArrowLeft} onClick={() => setFile(undefined)}>
						Back
					</Button>
					<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-muted" title={file}>
						{file}
					</span>
				</div>
				{opened.error !== undefined ? (
					<ErrorNote onRetry={opened.reload}>{opened.error}</ErrorNote>
				) : opened.loading ? (
					<Loading label="Loading file…" className="py-10" />
				) : (
					<pre className="overflow-auto rounded-card border border-line bg-surface-0 p-3 font-mono text-[11px] leading-5 text-fg-muted">
						{opened.data?.text ?? ""}
					</pre>
				)}
			</div>
		);
	}

	const entries = listing.data?.entries ?? [];

	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex items-center gap-1.5">
				<IconButton
					label="Up one directory"
					icon={ChevronUp}
					variant="secondary"
					onClick={() => setPath(parent(path))}
					disabled={path === "." || path === ""}
				/>
				<span
					className="flex min-w-0 flex-1 items-center gap-1.5 rounded-control border border-line bg-surface-1 px-2 py-1.5 font-mono text-[11px] text-fg-muted"
					title={path}
				>
					<Folder className="size-3.5 shrink-0 text-amber-400/90" aria-hidden />
					<span className="truncate">{path === "." ? "workspace root" : path}</span>
				</span>
			</div>
			{listing.error !== undefined ? (
				<ErrorNote onRetry={listing.reload}>{listing.error}</ErrorNote>
			) : listing.loading ? (
				<Loading label="Loading files…" className="py-10" />
			) : entries.length === 0 ? (
				<EmptyState size="sm" icon={FolderOpen} title="Empty directory" description="There are no files here." />
			) : (
				<div className="flex flex-col gap-0.5">
					{entries.map((entry) => (
						<button
							key={entry.name}
							type="button"
							onClick={() => (entry.kind === "dir" ? setPath(join(path, entry.name)) : setFile(join(path, entry.name)))}
							className="group flex items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							{entry.kind === "dir" ? (
								<Folder className="size-3.5 shrink-0 text-amber-400/90" aria-hidden />
							) : (
								<FileText className="size-3.5 shrink-0 text-fg-subtle group-hover:text-fg-muted" aria-hidden />
							)}
							<span className="min-w-0 flex-1 truncate">{entry.name}</span>
							{entry.kind === "dir" ? (
								<ChevronRight
									className="size-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100"
									aria-hidden
								/>
							) : (
								<span className="shrink-0 font-mono text-[11px] text-fg-subtle tabular-nums">{size(entry.size)}</span>
							)}
						</button>
					))}
					{listing.data?.truncated === true ? (
						<p className="px-2 pt-2 text-[11px] text-fg-subtle">The directory holds more than this page shows.</p>
					) : null}
				</div>
			)}
		</div>
	);
}

function compactCount(count: number): string {
	if (count < 1000) return String(count);
	if (count < 1_000_000) return `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

function compactDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	return `${Math.round(ms / 60_000)}m`;
}

function DelegationRow({ record }: { record: DelegationRecord }) {
	const failed = record.failed === true;
	const worktree = record.name ?? record.branch;
	const who = record.agent ?? worktree ?? "Sub-agent";
	const extras: string[] = [];
	if (typeof record.tokens === "number") extras.push(`${compactCount(record.tokens)} tokens`);
	if (typeof record.cost === "number") extras.push(`$${record.cost.toFixed(4)}`);
	if (typeof record.durationMs === "number") extras.push(compactDuration(record.durationMs));
	return (
		<li className="flex items-start gap-2 rounded-control border border-line bg-surface-1/70 px-2.5 py-2 text-xs">
			{failed ? (
				<CircleX className="mt-0.5 size-3.5 shrink-0 text-red-400" aria-hidden />
			) : (
				<CircleCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-400" aria-hidden />
			)}
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="min-w-0 truncate font-medium text-fg">{who}</span>
					<Badge tone={failed ? "danger" : "success"} size="xs">
						{failed ? "failed" : (record.stopReason ?? "done")}
					</Badge>
					{worktree !== undefined && worktree !== who ? (
						<span className="min-w-0 truncate font-mono text-[10px] text-fg-subtle" title={record.path}>
							{worktree}
						</span>
					) : null}
				</div>
				{record.task === undefined || record.task === "" ? null : (
					<p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-fg-muted">{record.task}</p>
				)}
				{extras.length === 0 ? null : <p className="mt-0.5 font-mono text-[10px] text-fg-subtle tabular-nums">{extras.join(" · ")}</p>}
			</div>
		</li>
	);
}

function PendingDelegationRow({ item }: { item: PendingDelegation }) {
	return (
		<li className="flex items-start gap-2 rounded-control border border-line bg-surface-1/70 px-2.5 py-2 text-xs">
			<LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-amber-400" aria-hidden />
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="min-w-0 truncate font-medium text-fg">{item.agent ?? "Sub-agent"}</span>
					<Badge tone="accent" size="xs">
						working
					</Badge>
				</div>
				{item.task === undefined || item.task === "" ? null : (
					<p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-fg-muted">{item.task}</p>
				)}
			</div>
		</li>
	);
}

function UsageTab({ sessionId }: { sessionId?: string }) {
	const state = useLoad(
		(signal) => (sessionId === undefined ? Promise.resolve(null) : client.sessionUsage(sessionId, signal)),
		sessionId ?? "",
	);
	// Delegations are extra: a server without the route just shows none.
	const delegations = useLoad(
		(signal) =>
			sessionId === undefined ? Promise.resolve(undefined) : client.sessionDelegations(sessionId, signal).catch(() => undefined),
		sessionId ?? "",
	);
	if (sessionId === undefined) {
		return <EmptyState size="sm" icon={Coins} title="No session open" description="Open a session to see what it spent." />;
	}
	if (state.loading) return <Loading label="Loading usage…" className="py-10" />;
	if (state.error !== undefined) return <ErrorNote onRetry={state.reload}>{state.error}</ErrorNote>;
	const usage = state.data;
	const pending = delegations.data?.pending ?? [];
	const records = delegations.data?.records ?? [];
	const hasDelegations = pending.length > 0 || records.length > 0;
	if ((usage === null || usage === undefined) && !hasDelegations) {
		return <EmptyState size="sm" icon={Coins} title="No usage recorded" description="This session recorded no usage." />;
	}
	return (
		<div className="flex flex-col gap-3">
			{usage === null || usage === undefined ? (
				<p className="px-1 text-[11px] text-fg-subtle">This session recorded no token usage yet.</p>
			) : (
				<>
					<div className="grid grid-cols-2 gap-2">
						<StatTile label="Input tokens" value={usage.inputTokens.toLocaleString()} />
						<StatTile label="Output tokens" value={usage.outputTokens.toLocaleString()} />
						<StatTile label="Cache read" value={usage.cacheReadTokens.toLocaleString()} />
						<StatTile label="Cache write" value={usage.cacheWriteTokens.toLocaleString()} />
						<StatTile label="Total tokens" value={usage.totalTokens.toLocaleString()} />
						<StatTile label="Cost" value={`$${usage.cost.toFixed(4)}`} tone="accent" />
					</div>
					<p className="px-1 text-[11px] text-fg-subtle">Tokens and cost recorded for this session.</p>
				</>
			)}
			{hasDelegations ? (
				<section className="flex flex-col gap-2">
					<h3 className="flex items-center gap-2 px-1 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
						Delegations
						<span className="font-mono text-[10px] tracking-normal tabular-nums">
							{pending.length} working · {records.length} done
						</span>
					</h3>
					<ul className="flex flex-col gap-1.5">
						{pending.map((item) => (
							<PendingDelegationRow key={`pending:${item.toolCallId}`} item={item} />
						))}
						{records.map((record) => (
							<DelegationRow key={record.toolCallId} record={record} />
						))}
					</ul>
				</section>
			) : null}
		</div>
	);
}

function TerminalTab({ sessionId }: { sessionId?: string }) {
	const [command, setCommand] = useState("");
	const [history, setHistory] = useState<string[]>([]);
	const [at, setAt] = useState<number>();
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<TerminalRunResult>();
	const [error, setError] = useState<string>();
	const outputRef = useRef<HTMLPreElement>(null);

	// Another session runs in another folder (its worktree): what the last one printed no longer applies.
	useEffect(() => {
		setResult(undefined);
		setError(undefined);
		setAt(undefined);
	}, [sessionId]);

	useEffect(() => {
		const element = outputRef.current;
		if (element !== null) element.scrollTop = element.scrollHeight;
	}, [result]);

	const run = async (raw?: string) => {
		const text = (raw ?? command).trim();
		if (text === "" || running) return;
		setRunning(true);
		setError(undefined);
		setResult(undefined);
		setAt(undefined);
		setHistory((previous) => (previous.at(-1) === text ? previous : [...previous, text]));
		try {
			const next = await client.runTerminal({
				command: text,
				...(sessionId === undefined ? {} : { session: sessionId }),
			});
			setResult(next);
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setRunning(false);
		}
	};

	const browse = (direction: -1 | 1) => {
		if (history.length === 0) return;
		if (direction === -1) {
			const next = at === undefined ? history.length - 1 : Math.max(0, at - 1);
			setAt(next);
			setCommand(history[next] ?? "");
			return;
		}
		if (at === undefined) return;
		if (at >= history.length - 1) {
			setAt(undefined);
			setCommand("");
			return;
		}
		const next = at + 1;
		setAt(next);
		setCommand(history[next] ?? "");
	};

	const clear = () => {
		setResult(undefined);
		setError(undefined);
	};

	return (
		<div className="flex flex-col gap-3">
			<form
				onSubmit={(event) => {
					event.preventDefault();
					void run();
				}}
				className="flex flex-col gap-1.5"
			>
				<div className="flex items-center gap-1.5">
					<span aria-hidden className="shrink-0 font-mono text-xs text-accent-fg">
						$
					</span>
					<Input
						value={command}
						onChange={(event) => {
							setCommand(event.target.value);
							setAt(undefined);
						}}
						onKeyDown={(event) => {
							if (event.key === "ArrowUp") {
								event.preventDefault();
								browse(-1);
							} else if (event.key === "ArrowDown") {
								event.preventDefault();
								browse(1);
							}
						}}
						placeholder={sessionId === undefined ? "Run a command in the project folder…" : "Run a command in this session's folder…"}
						aria-label="Terminal command"
						autoComplete="off"
						spellCheck={false}
						disabled={running}
						className="flex-1 font-mono"
					/>
					<Button
						type="submit"
						variant="primary"
						size="sm"
						icon={Play}
						loading={running}
						disabled={command.trim() === "" || running}
						title="Run the command (Enter)"
					>
						Run
					</Button>
					<Button
						variant="ghost"
						size="sm"
						icon={Trash2}
						onClick={clear}
						disabled={running || (result === undefined && error === undefined)}
						title="Clear the output"
					>
						Clear
					</Button>
				</div>
				<p className="px-1 text-[11px] text-fg-subtle">Enter runs · ↑/↓ recalls earlier commands</p>
			</form>

			{error === undefined ? null : <ErrorNote>{error}</ErrorNote>}
			{running ? <Loading label="Running…" className="py-6" /> : null}
			{result === undefined ? null : (
				<div className="flex flex-col gap-1.5">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 font-mono text-[11px] text-fg-subtle">
						<span className={result.exitCode === 0 && result.timedOut !== true ? "text-emerald-300" : "text-red-300"}>
							exit {result.exitCode === null ? "—" : result.exitCode}
						</span>
						<span aria-hidden>·</span>
						<span className="tabular-nums">{Math.round(result.durationMs)}ms</span>
						{result.timedOut === true ? (
							<>
								<span aria-hidden>·</span>
								<span className="text-amber-300">timed out</span>
							</>
						) : null}
						{result.cwd === "" ? null : (
							<>
								<span aria-hidden>·</span>
								<span className="min-w-0 truncate" title={result.cwd}>
									{result.cwd}
								</span>
							</>
						)}
					</div>
					<pre
						ref={outputRef}
						className="max-h-[55vh] overflow-auto rounded-card border border-line bg-surface-0 p-3 font-mono text-[11px] leading-5 break-words whitespace-pre-wrap text-fg-muted"
					>
						{result.output === "" ? "(no output)" : result.output}
					</pre>
				</div>
			)}
			{!running && result === undefined && error === undefined ? (
				<EmptyState
					size="sm"
					icon={Terminal}
					title="Run a command here"
					description="Commands run in the session's folder, so they see its worktree. Output and the exit code show up here."
				/>
			) : null}
		</div>
	);
}

/** The panel on the right: what the session changed, the files of the workspace, what it spent, and a terminal. */
export function Panel() {
	const open = useStore((state) => state.panel);
	const tab = useStore((state) => state.panelTab);
	const setTab = useStore((state) => state.setPanelTab);
	const close = useStore((state) => state.togglePanel);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const running = useStore((state) => state.runId !== undefined);

	if (!open) return null;

	return (
		<aside className="fixed inset-y-0 right-0 z-40 flex w-96 max-w-[100vw] flex-col border-l border-line bg-surface-0 shadow-dialog lg:static lg:z-auto lg:max-w-none lg:shadow-none">
			<div className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-2.5">
				<Tabs
					ariaLabel="Side panel"
					idPrefix="panel"
					variant="pill"
					tabs={TABS}
					value={tab}
					onChange={setTab}
					className="min-w-0 overflow-x-auto scrollbar-none"
				/>
				<IconButton label="Close side panel" icon={X} onClick={close} className="ml-auto lg:hidden" />
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto p-3">
				<TabPanel idPrefix="panel" tab={tab}>
					{tab === "changes" ? <ChangesTab sessionId={sessionId} running={running} /> : null}
					{tab === "files" ? <FilesTab key={sessionId ?? ""} /> : null}
					{tab === "usage" ? <UsageTab sessionId={sessionId} /> : null}
					{tab === "terminal" ? <TerminalTab sessionId={sessionId} /> : null}
				</TabPanel>
			</div>
		</aside>
	);
}
