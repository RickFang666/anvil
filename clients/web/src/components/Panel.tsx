import { useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Coins, FileDiff, FileText, Folder, Undo2, X } from "lucide-react";
import type { CheckpointDiff } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf, useLoad } from "../hooks.ts";
import { useStore, type PanelTab } from "../store.ts";
import { DiffView } from "./Diff.tsx";

const TABS: { id: PanelTab; label: string; icon: typeof FileDiff }[] = [
	{ id: "changes", label: "Changes", icon: FileDiff },
	{ id: "files", label: "Files", icon: Folder },
	{ id: "usage", label: "Usage", icon: Coins },
];

const NOTE = "px-1 py-4 text-center text-xs text-zinc-600";

function ChangeCard({ diff }: { diff: CheckpointDiff }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="overflow-hidden rounded-lg border border-zinc-800">
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-zinc-900/60"
			>
				{open ? (
					<ChevronDown className="size-3.5 shrink-0 text-zinc-500" />
				) : (
					<ChevronRight className="size-3.5 shrink-0 text-zinc-500" />
				)}
				<span className="truncate font-mono text-[11px] text-zinc-300">{diff.path}</span>
				<span className="ml-auto shrink-0">
					<span className="text-emerald-400">+{diff.added}</span> <span className="text-red-400">-{diff.removed}</span>
				</span>
			</button>
			{open ? (
				<div className="border-t border-zinc-800 p-2">
					<DiffView patch={diff.patch} />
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
	const [message, setMessage] = useState<string>();

	if (sessionId === undefined) return <p className={NOTE}>Open a session to see what it changed.</p>;
	if (state.loading) return <p className={NOTE}>loading…</p>;
	if (state.error !== undefined) return <p className="px-1 py-4 text-center text-xs text-red-300">{state.error}</p>;
	const diffs = state.data ?? [];

	const undo = async () => {
		setBusy(true);
		setMessage(undefined);
		try {
			const { undone } = await client.undoCheckpoint(sessionId);
			setMessage(`Put ${undone.path} back the way it was.`);
			state.reload();
		} catch (error) {
			setMessage(messageOf(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<p className="text-xs text-zinc-400">
					{diffs.length} {diffs.length === 1 ? "file" : "files"} changed
				</p>
				<button
					type="button"
					onClick={() => void undo()}
					disabled={running || busy || diffs.length === 0}
					className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
				>
					<Undo2 className="size-3.5" />
					Undo last
				</button>
			</div>
			{message === undefined ? null : <p className="text-[11px] text-zinc-500">{message}</p>}
			{diffs.length === 0 ? <p className={NOTE}>This session changed no files.</p> : diffs.map((diff) => <ChangeCard key={diff.path} diff={diff} />)}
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
			<div className="flex flex-col gap-2">
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => setFile(undefined)}
						className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
					>
						Back
					</button>
					<span className="truncate font-mono text-[11px] text-zinc-400">{file}</span>
				</div>
				{opened.error !== undefined ? (
					<p className="px-1 py-4 text-center text-xs text-red-300">{opened.error}</p>
				) : opened.loading ? (
					<p className={NOTE}>loading…</p>
				) : (
					<pre className="overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] leading-5 text-zinc-300">
						{opened.data?.text ?? ""}
					</pre>
				)}
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				<button
					type="button"
					onClick={() => setPath(parent(path))}
					disabled={path === "." || path === ""}
					title="Up one directory"
					className="flex size-6 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
				>
					<ChevronUp className="size-3.5" />
				</button>
				<span className="truncate font-mono text-[11px] text-zinc-400">{path}</span>
			</div>
			{listing.error !== undefined ? (
				<p className="px-1 py-4 text-center text-xs text-red-300">{listing.error}</p>
			) : listing.loading ? (
				<p className={NOTE}>loading…</p>
			) : (
				<div className="flex flex-col">
					{(listing.data?.entries ?? []).map((entry) => (
						<button
							key={entry.name}
							type="button"
							onClick={() => (entry.kind === "dir" ? setPath(join(path, entry.name)) : setFile(join(path, entry.name)))}
							className="flex items-center gap-2 rounded px-2 py-1 text-left text-xs text-zinc-300 hover:bg-zinc-900"
						>
							{entry.kind === "dir" ? (
								<Folder className="size-3.5 shrink-0 text-amber-400/80" />
							) : (
								<FileText className="size-3.5 shrink-0 text-zinc-500" />
							)}
							<span className="truncate">{entry.name}</span>
							{entry.kind === "dir" ? null : (
								<span className="ml-auto shrink-0 text-[11px] text-zinc-600">{size(entry.size)}</span>
							)}
						</button>
					))}
					{listing.data?.truncated === true ? (
						<p className="px-2 py-2 text-[11px] text-zinc-600">The directory holds more than this page shows.</p>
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
	if (sessionId === undefined) return <p className={NOTE}>Open a session to see what it spent.</p>;
	if (state.loading) return <p className={NOTE}>loading…</p>;
	if (state.error !== undefined) return <p className="px-1 py-4 text-center text-xs text-red-300">{state.error}</p>;
	const usage = state.data;
	if (usage === null || usage === undefined) return <p className={NOTE}>This session recorded no usage.</p>;
	const rows: [string, string][] = [
		["Input tokens", usage.inputTokens.toLocaleString()],
		["Output tokens", usage.outputTokens.toLocaleString()],
		["Cache read", usage.cacheReadTokens.toLocaleString()],
		["Cache write", usage.cacheWriteTokens.toLocaleString()],
		["Total", usage.totalTokens.toLocaleString()],
		["Cost", `$${usage.cost.toFixed(4)}`],
	];
	return (
		<dl className="flex flex-col divide-y divide-zinc-800/60 text-xs">
			{rows.map(([label, value]) => (
				<div key={label} className="flex items-center justify-between px-1 py-1.5">
					<dt className="text-zinc-500">{label}</dt>
					<dd className="font-mono text-zinc-200">{value}</dd>
				</div>
			))}
		</dl>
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
		<aside className="fixed inset-y-0 right-0 z-30 flex w-96 max-w-full flex-col border-l border-zinc-800/80 bg-zinc-950 lg:static">
			<div className="flex items-center gap-1 border-b border-zinc-800/80 px-2 py-1.5">
				{TABS.map((entry) => {
					const Icon = entry.icon;
					return (
						<button
							key={entry.id}
							type="button"
							onClick={() => setTab(entry.id)}
							className={`flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition ${
								tab === entry.id ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
							}`}
						>
							<Icon className="size-3.5" />
							{entry.label}
						</button>
					);
				})}
				<button type="button" onClick={close} title="Close" className="ml-auto text-zinc-500 hover:text-zinc-200 lg:hidden">
					<X className="size-4" />
				</button>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto p-3">
				{tab === "changes" ? <ChangesTab sessionId={sessionId} running={running} /> : null}
				{tab === "files" ? <FilesTab /> : null}
				{tab === "usage" ? <UsageTab sessionId={sessionId} /> : null}
			</div>
		</aside>
	);
}
