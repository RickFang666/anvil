import { memo, useState } from "react";
import {
	describeToolCall,
	toolResultPatch,
	toolResultText,
	type ApprovalRow,
	type AskRow,
	type AssistantRow,
	type NoticeRow,
	type ToolRow,
	type UserRow,
} from "@anvil-agent/client-api";
import { Ban, ChevronDown, ChevronRight, CircleCheck, CircleX, LoaderCircle, MessageCircle, Wrench } from "lucide-react";
import { useExpand } from "../expand.ts";
import type { DisplayRow } from "../group.ts";
import { pretty } from "../hooks.ts";
import { useStore } from "../store.ts";
import { DiffView } from "./Diff.tsx";
import { MarkdownView } from "./Markdown.tsx";

const TONE_CLASS = {
	info: "border-zinc-800 bg-zinc-900/40 text-zinc-400",
	warn: "border-amber-500/30 bg-amber-500/5 text-amber-200",
	error: "border-red-500/40 bg-red-500/10 text-red-200",
} as const;

function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	return `${Math.round(ms / 60_000)} min`;
}

function StatusIcon({ status }: { status: ToolRow["status"] }) {
	if (status === "running") return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-400" />;
	if (status === "error") return <CircleX className="size-3.5 shrink-0 text-red-400" />;
	if (status === "abandoned") return <Ban className="size-3.5 shrink-0 text-zinc-500" />;
	return <CircleCheck className="size-3.5 shrink-0 text-emerald-400/80" />;
}

const UserRowView = memo(function UserRowView({ row }: { row: UserRow }) {
	return (
		<div className="flex justify-end">
			<div className="max-w-[85%] rounded-2xl rounded-br-sm border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-zinc-100">
				<p className="whitespace-pre-wrap break-words">{row.text}</p>
				{row.images > 0 ? <p className="mt-1 text-[11px] text-zinc-500">{row.images} image(s)</p> : null}
				{row.queued === undefined ? null : (
					<p className="mt-1 text-[11px] text-amber-300/80">
						{row.queued === "steer" ? "sent while the run worked · steering it" : "queued until the turn ends"}
					</p>
				)}
			</div>
		</div>
	);
});

const AssistantRowView = memo(function AssistantRowView({ row }: { row: AssistantRow }) {
	const thinkingId = `${row.id}:thinking`;
	const thinkingOpen = useExpand((state) => state.open[thinkingId] === true);
	const toggle = useExpand((state) => state.toggle);
	return (
		<div className="text-sm text-zinc-100">
			{row.thinking === "" ? null : (
				<div className="mb-2">
					<button
						type="button"
						onClick={() => toggle(thinkingId)}
						className="flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-300"
					>
						{thinkingOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
						Reasoning
					</button>
					{thinkingOpen ? (
						<pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-900/40 p-2 font-mono text-xs text-zinc-400">
							{row.thinking}
						</pre>
					) : null}
				</div>
			)}
			{row.text === "" ? null : <MarkdownView text={row.text} />}
			{row.streaming ? (
				<span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-amber-400 align-text-bottom" />
			) : null}
		</div>
	);
});

const ToolRowView = memo(function ToolRowView({ row }: { row: ToolRow }) {
	const open = useExpand((state) => state.open[row.id] === true);
	const toggle = useExpand((state) => state.toggle);
	const summary = describeToolCall(row.toolName, row.args, row.result);
	const text = row.result === undefined ? "" : toolResultText(row.result);
	const patch = row.result === undefined ? undefined : toolResultPatch(row.result);
	return (
		<div>
			<button
				type="button"
				onClick={() => toggle(row.id)}
				className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-zinc-900/60"
			>
				{open ? (
					<ChevronDown className="size-3.5 shrink-0 text-zinc-500" />
				) : (
					<ChevronRight className="size-3.5 shrink-0 text-zinc-500" />
				)}
				<StatusIcon status={row.status} />
				<span className="shrink-0 font-medium text-zinc-200">{summary.label}</span>
				<span className="truncate font-mono text-[11px] text-zinc-500">{summary.detail}</span>
				{row.durationMs === undefined ? null : (
					<span className="ml-auto shrink-0 text-[11px] text-zinc-600">{formatDuration(row.durationMs)}</span>
				)}
			</button>
			{open ? (
				<div className="flex flex-col gap-2 border-t border-zinc-800/60 bg-zinc-950/40 px-3 py-2">
					{row.args === undefined ? null : (
						<div>
							<p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">Arguments</p>
							<pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-400">
								{pretty(row.args, 2000)}
							</pre>
						</div>
					)}
					{patch === undefined ? null : <DiffView patch={patch} />}
					{text === "" ? null : (
						<div>
							<p className="mb-1 text-[10px] uppercase tracking-wide text-zinc-600">
								{row.status === "error" ? "Error" : "Result"}
							</p>
							<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-400">
								{text}
							</pre>
						</div>
					)}
					{row.status === "abandoned" ? (
						<p className="text-[11px] text-zinc-500">The session ended before this call returned a result.</p>
					) : null}
				</div>
			) : null}
		</div>
	);
});

const ToolGroupView = memo(function ToolGroupView({ rows }: { rows: ToolRow[] }) {
	const id = `group:${rows[0]?.id ?? "tools"}`;
	const open = useExpand((state) => state.open[id] === true);
	const toggle = useExpand((state) => state.toggle);
	const running = rows.some((row) => row.status === "running");
	const failed = rows.some((row) => row.status === "error");
	const last = rows.at(-1);
	const summary = last === undefined ? undefined : describeToolCall(last.toolName, last.args, last.result);
	return (
		<div className="overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/30">
			<button
				type="button"
				onClick={() => toggle(id)}
				className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-zinc-400 hover:text-zinc-200"
			>
				{open ? (
					<ChevronDown className="size-3.5 shrink-0 text-zinc-500" />
				) : (
					<ChevronRight className="size-3.5 shrink-0 text-zinc-500" />
				)}
				{running ? (
					<LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-400" />
				) : failed ? (
					<CircleX className="size-3.5 shrink-0 text-red-400" />
				) : (
					<CircleCheck className="size-3.5 shrink-0 text-emerald-400/80" />
				)}
				<span className="shrink-0 font-medium text-zinc-300">
					{rows.length} tool calls
				</span>
				{open || summary === undefined ? null : (
					<span className="truncate font-mono text-[11px] text-zinc-500">
						{summary.label} {summary.detail}
					</span>
				)}
			</button>
			{open ? (
				<div className="divide-y divide-zinc-800/60 border-t border-zinc-800/80">
					{rows.map((row) => (
						<ToolRowView key={row.id} row={row} />
					))}
				</div>
			) : null}
		</div>
	);
});

const ApprovalView = memo(function ApprovalView({ row }: { row: ApprovalRow }) {
	const answer = useStore((state) => state.answerApproval);
	const [comment, setComment] = useState("");
	const { approval, resolution } = row;
	return (
		<div
			className={`rounded-lg border px-3 py-2.5 text-xs ${
				resolution === undefined ? "border-amber-500/50 bg-amber-500/5" : "border-zinc-800 bg-zinc-900/30"
			}`}
		>
			<div className="flex flex-wrap items-center gap-2">
				<Wrench className="size-3.5 text-amber-400" />
				<span className="font-medium text-zinc-100">{approval.tool}</span>
				{approval.effect === undefined ? null : (
					<span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-zinc-400">
						{approval.effect}
					</span>
				)}
				{approval.mode === undefined ? null : <span className="text-[11px] text-zinc-500">{approval.mode}</span>}
			</div>
			{approval.params === undefined ? null : (
				<pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-400">
					{pretty(approval.params, 1500)}
				</pre>
			)}
			{resolution === undefined ? (
				<div className="mt-2 flex flex-wrap items-center gap-2">
					<button
						type="button"
						onClick={() => void answer(approval.id, "allow", "once", comment)}
						className="rounded border border-amber-500/60 bg-amber-500 px-2.5 py-1 font-medium text-zinc-950 hover:bg-amber-400"
					>
						Allow
					</button>
					<button
						type="button"
						onClick={() => void answer(approval.id, "allow", "session", comment)}
						className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-200 hover:bg-zinc-800"
					>
						Allow for this session
					</button>
					<button
						type="button"
						onClick={() => void answer(approval.id, "deny", "once", comment)}
						className="rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-red-200 hover:bg-red-500/20"
					>
						Deny
					</button>
					<input
						value={comment}
						onChange={(event) => setComment(event.target.value)}
						placeholder="a note for the run (optional)"
						className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100 outline-none focus:border-amber-500"
					/>
				</div>
			) : (
				<p className="mt-2 text-[11px] text-zinc-500">
					{resolution.decision === "allow" ? "Allowed" : "Denied"}
					{resolution.scope === "session" ? " for the session" : ""}
					{resolution.auto === true ? " · the session already allowed it" : ""}
					{resolution.comment === undefined ? "" : ` · ${resolution.comment}`}
				</p>
			)}
		</div>
	);
});

const AskView = memo(function AskView({ row }: { row: AskRow }) {
	const answer = useStore((state) => state.answerAsk);
	const [text, setText] = useState("");
	const { ask, settled } = row;
	const choices = ask.choices ?? [];
	return (
		<div
			className={`rounded-lg border px-3 py-2.5 text-xs ${
				settled ? "border-zinc-800 bg-zinc-900/30" : "border-sky-500/40 bg-sky-500/5"
			}`}
		>
			<div className="flex items-start gap-2">
				<MessageCircle className="mt-0.5 size-3.5 shrink-0 text-sky-400" />
				<p className="text-sm text-zinc-100">{ask.question}</p>
			</div>
			{settled ? (
				<p className="mt-2 text-[11px] text-zinc-500">
					{row.answer === undefined ? "Nobody answered; the run decided for itself." : `Answered: ${row.answer}`}
				</p>
			) : (
				<>
					{choices.length === 0 ? null : (
						<div className="mt-2 flex flex-wrap gap-1.5">
							{choices.map((choice) => (
								<button
									key={choice}
									type="button"
									onClick={() => void answer(ask.id, choice)}
									className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200 hover:border-sky-500/60 hover:bg-zinc-800"
								>
									{choice}
								</button>
							))}
						</div>
					)}
					<div className="mt-2 flex gap-2">
						<input
							value={text}
							onChange={(event) => setText(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								void answer(ask.id, text);
							}}
							placeholder="or write an answer"
							className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100 outline-none focus:border-sky-500"
						/>
						<button
							type="button"
							onClick={() => void answer(ask.id, text)}
							className="rounded border border-sky-500/60 bg-sky-500/20 px-2.5 py-1 text-sky-100 hover:bg-sky-500/30"
						>
							Answer
						</button>
						<button
							type="button"
							onClick={() => void answer(ask.id)}
							className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-zinc-400 hover:bg-zinc-800"
						>
							Skip
						</button>
					</div>
				</>
			)}
		</div>
	);
});

const NoticeView = memo(function NoticeView({ row }: { row: NoticeRow }) {
	return (
		<div className={`rounded-lg border px-2.5 py-1.5 text-xs ${TONE_CLASS[row.tone]}`}>
			<p className="font-medium">{row.title}</p>
			{row.text === "" ? null : <p className="mt-0.5 whitespace-pre-wrap text-[11px] opacity-80">{row.text}</p>}
		</div>
	);
});

/** One row of the timeline. */
export function RowView({ display }: { display: DisplayRow }) {
	if (display.kind === "tools") return <ToolGroupView rows={display.rows} />;
	const { row } = display;
	switch (row.kind) {
		case "user":
			return <UserRowView row={row} />;
		case "assistant":
			return <AssistantRowView row={row} />;
		case "tool":
			return (
				<div className="overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/30">
					<ToolRowView row={row} />
				</div>
			);
		case "approval":
			return <ApprovalView row={row} />;
		case "ask":
			return <AskView row={row} />;
		case "notice":
			return <NoticeView row={row} />;
	}
}
