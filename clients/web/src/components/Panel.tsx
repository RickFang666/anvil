import { useState } from "react";
import { ArrowLeft, ChevronRight, ChevronUp, Coins, FileDiff, FileText, Folder, FolderOpen, Undo2, X } from "lucide-react";
import type { CheckpointDiff } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf, useLoad } from "../hooks.ts";
import { useStore, type PanelTab } from "../store.ts";
import { DiffView } from "./Diff.tsx";
import {
	Banner,
	Button,
	EmptyState,
	ErrorNote,
	IconButton,
	Loading,
	StatTile,
	TabPanel,
	Tabs,
	cn,
	type TabItem,
} from "./ui.tsx";

const TABS: TabItem<PanelTab>[] = [
	{ id: "changes", label: "Changes", icon: FileDiff },
	{ id: "files", label: "Files", icon: Folder },
	{ id: "usage", label: "Usage", icon: Coins },
];

function ChangeCard({ diff }: { diff: CheckpointDiff }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="overflow-hidden rounded-card border border-line bg-surface-1/70 shadow-card">
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				aria-expanded={open}
				className="group flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
			>
				<ChevronRight
					className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")}
					aria-hidden
				/>
				<span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg" title={diff.path}>
					{diff.path}
				</span>
				<span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
					<span className="text-emerald-400">+{diff.added}</span>
					<span className="text-red-400">-{diff.removed}</span>
				</span>
			</button>
			{open ? (
				<div className="border-t border-line bg-surface-0/40 p-2">
					<DiffView patch={diff.patch} showHeader={false} />
				</div>
			) : null}
		</div>
	);
}

function ChangesTab({ sessionId, running }: { sessionId?: string; running: boolean }) {
	const state = useLoad(
		(signal) => (sessionId === undefined ? Promise.resolve([]) : client.checkpointDiffs(sessionId, signal)),
		sessionId ?? "",
	);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string }>();

	if (sessionId === undefined) {
		return <EmptyState size="sm" icon={FileDiff} title="No session open" description="Open a session to see what it changed." />;
	}
	if (state.loading) return <Loading label="Loading changes…" className="py-10" />;
	if (state.error !== undefined) return <ErrorNote onRetry={state.reload}>{state.error}</ErrorNote>;
	const diffs = state.data ?? [];

	const undo = async () => {
		setBusy(true);
		setMessage(undefined);
		try {
			const { undone } = await client.undoCheckpoint(sessionId);
			setMessage({ tone: "ok", text: `Put ${undone.path} back the way it was.` });
			state.reload();
		} catch (error) {
			setMessage({ tone: "error", text: messageOf(error) });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-between gap-2">
				<p className="text-xs text-fg-muted">
					<span className="font-medium text-fg">{diffs.length}</span> {diffs.length === 1 ? "file" : "files"} changed
				</p>
				<Button
					variant="secondary"
					size="sm"
					icon={Undo2}
					onClick={() => void undo()}
					disabled={running || busy || diffs.length === 0}
					loading={busy}
					title={running ? "Stop the run before undoing" : "Undo the last checkpoint"}
				>
					Undo last
				</Button>
			</div>
			{message === undefined ? null : (
				<Banner tone={message.tone === "ok" ? "success" : "danger"} onDismiss={() => setMessage(undefined)}>
					{message.text}
				</Banner>
			)}
			{diffs.length === 0 ? (
				<EmptyState size="sm" icon={FileDiff} title="No files changed" description="This session changed no files." />
			) : (
				diffs.map((diff) => <ChangeCard key={diff.path} diff={diff} />)
			)}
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
	const listing = useLoad((signal) => client.files(path, signal), path);
	const opened = useLoad(
		(signal) => (file === undefined ? Promise.resolve(undefined) : client.file(file, signal)),
		file ?? "",
	);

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

function UsageTab({ sessionId }: { sessionId?: string }) {
	const state = useLoad(
		(signal) => (sessionId === undefined ? Promise.resolve(null) : client.sessionUsage(sessionId, signal)),
		sessionId ?? "",
	);
	if (sessionId === undefined) {
		return <EmptyState size="sm" icon={Coins} title="No session open" description="Open a session to see what it spent." />;
	}
	if (state.loading) return <Loading label="Loading usage…" className="py-10" />;
	if (state.error !== undefined) return <ErrorNote onRetry={state.reload}>{state.error}</ErrorNote>;
	const usage = state.data;
	if (usage === null || usage === undefined) {
		return <EmptyState size="sm" icon={Coins} title="No usage recorded" description="This session recorded no usage." />;
	}
	return (
		<div className="flex flex-col gap-3">
			<div className="grid grid-cols-2 gap-2">
				<StatTile label="Input tokens" value={usage.inputTokens.toLocaleString()} />
				<StatTile label="Output tokens" value={usage.outputTokens.toLocaleString()} />
				<StatTile label="Cache read" value={usage.cacheReadTokens.toLocaleString()} />
				<StatTile label="Cache write" value={usage.cacheWriteTokens.toLocaleString()} />
				<StatTile label="Total tokens" value={usage.totalTokens.toLocaleString()} />
				<StatTile label="Cost" value={`$${usage.cost.toFixed(4)}`} tone="accent" />
			</div>
			<p className="px-1 text-[11px] text-fg-subtle">Tokens and cost recorded for this session.</p>
		</div>
	);
}

/** The panel on the right: what the session changed, the files of the workspace, and what it spent. */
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
					className="min-w-0"
				/>
				<IconButton label="Close side panel" icon={X} onClick={close} className="ml-auto lg:hidden" />
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto p-3">
				<TabPanel idPrefix="panel" tab={tab}>
					{tab === "changes" ? <ChangesTab sessionId={sessionId} running={running} /> : null}
					{tab === "files" ? <FilesTab /> : null}
					{tab === "usage" ? <UsageTab sessionId={sessionId} /> : null}
				</TabPanel>
			</div>
		</aside>
	);
}
