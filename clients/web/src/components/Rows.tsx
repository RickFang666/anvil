import { memo, useState, type ComponentType, type ReactNode } from "react";
import {
	describeToolCall,
	summarizeToolGroup,
	toolResultPatch,
	toolResultText,
	type ApprovalRow,
	type AskRow,
	type AssistantRow,
	type NoticeRow,
	type PatchStats,
	type ToolRow,
	type UserRow,
} from "@anvil-agent/client-api";
import {
	Ban,
	Check,
	ChevronRight,
	CircleAlert,
	CircleCheck,
	CircleX,
	Clock,
	GitBranch,
	Hammer,
	Image as ImageIcon,
	Info,
	LoaderCircle,
	MessageCircle,
	ShieldCheck,
	TriangleAlert,
	Wrench,
} from "lucide-react";
import { useExpand } from "../expand.ts";
import type { DisplayRow } from "../group.ts";
import { pretty } from "../hooks.ts";
import { useStore } from "../store.ts";
import { DiffView } from "./Diff.tsx";
import { MarkdownView } from "./Markdown.tsx";
import { Badge, Button, Input, cn } from "./ui.tsx";

function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
	return `${Math.round(ms / 60_000)} min`;
}

function StatusIcon({ status }: { status: ToolRow["status"] }) {
	if (status === "running") return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-400" aria-hidden />;
	if (status === "error") return <CircleX className="size-3.5 shrink-0 text-red-400" aria-hidden />;
	if (status === "abandoned") return <Ban className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
	return <CircleCheck className="size-3.5 shrink-0 text-emerald-400" aria-hidden />;
}

/** The lines a patch added and removed, in the diff's colours. */
function PatchStat({ stats }: { stats: PatchStats }) {
	return (
		<span className="flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
			<span className="text-emerald-400">+{stats.added}</span>
			<span className="text-red-400">−{stats.removed}</span>
		</span>
	);
}

/** A disclosure chevron that turns when its section opens. */
function Twist({ open }: { open: boolean }) {
	return (
		<ChevronRight
			className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform duration-150", open && "rotate-90")}
			aria-hidden
		/>
	);
}

function DetailSection({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="min-w-0">
			<p className="mb-1.5 text-[10px] font-medium tracking-wider text-fg-subtle uppercase">{label}</p>
			{children}
		</div>
	);
}

const CODE_BLOCK =
	"max-h-64 overflow-auto rounded-control border border-line bg-surface-0 p-2.5 font-mono text-[11px] leading-5 whitespace-pre-wrap break-words text-fg-muted";

/** The transcript entry a conversation row came from: `e<entryId>` or `e<entryId>:<part>`. Live frames (`f<seq>`) have none. */
function entryIdOf(rowId: string): string | undefined {
	if (!rowId.startsWith("e")) return undefined;
	const entry = rowId.slice(1).split(":")[0];
	return entry === undefined || entry === "" ? undefined : entry;
}

/** Starts the next message as a new thread branched from the message this row shows. */
function BranchButton({ rowId }: { rowId: string }) {
	const sessionId = useStore((state) => state.conversation.sessionId);
	const forkFrom = useStore((state) => state.forkFrom);
	const setForkFrom = useStore((state) => state.setForkFrom);
	const entryId = entryIdOf(rowId);
	if (sessionId === undefined || entryId === undefined) return null;
	const active = forkFrom !== undefined && forkFrom.sessionId === sessionId && forkFrom.entryId === entryId;
	return (
		<button
			type="button"
			onClick={() => setForkFrom(active ? undefined : { sessionId, entryId })}
			aria-pressed={active}
			aria-label="Branch from here"
			title={active ? "Cancel branching from here" : "Branch from here — continue in a new thread from this message"}
			className={cn(
				"inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-4 transition-colors duration-150 ease-snappy outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
				active
					? "bg-accent/15 text-accent-fg ring-1 ring-accent/30"
					: "text-fg-subtle opacity-70 hover:bg-surface-2 hover:text-fg hover:opacity-100",
			)}
		>
			<GitBranch className="size-3 shrink-0" aria-hidden />
			<span className="hidden sm:inline">Branch from here</span>
		</button>
	);
}

const UserRowView = memo(function UserRowView({ row }: { row: UserRow }) {
	return (
		<div className="group flex items-start justify-end gap-1.5">
			<div className="mt-0.5 empty:hidden">
				<BranchButton rowId={row.id} />
			</div>
			<div className="min-w-0 max-w-[88%] rounded-bubble rounded-br-md border border-line-strong/70 bg-surface-2 px-3.5 py-2.5 text-sm leading-relaxed text-fg shadow-card">
				<p className="whitespace-pre-wrap break-words">{row.text}</p>
				{row.images > 0 ? (
					<p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
						<ImageIcon className="size-3" aria-hidden />
						{row.images} image(s)
					</p>
				) : null}
				{row.queued === undefined ? null : (
					<p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-300/90">
						<Clock className="size-3" aria-hidden />
						{row.queued === "steer" ? "Sent while the run worked · steering it" : "Queued until the turn ends"}
					</p>
				)}
			</div>
		</div>
	);
});

const AssistantRowView = memo(function AssistantRowView({ row }: { row: AssistantRow }) {
	// Expand state is scoped to the session: streamed rows share ids like `f3` across sessions.
	const scope = useStore((state) => state.conversation.sessionId ?? "");
	const thinkingId = `${scope}:${row.id}:thinking`;
	const thinkingOpen = useExpand((state) => state.open[thinkingId] === true);
	const toggle = useExpand((state) => state.toggle);
	// The transcript times the whole assistant response; live frames carry no timing, so the label stays untimed.
	const thought = row.streaming
		? "Thinking…"
		: row.durationMs === undefined
			? "Thought"
			: `Thought for ${formatDuration(row.durationMs)}`;
	return (
		<div className="flex items-start gap-3">
			<span
				aria-hidden
				className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-[7px] border border-accent/25 bg-accent/10 text-accent-fg"
			>
				<Hammer className="size-3.5" />
			</span>
			<div className="min-w-0 flex-1 pt-0.5 text-sm text-fg">
				{row.thinking === "" ? null : (
					<div className="mb-2">
						<button
							type="button"
							onClick={() => toggle(thinkingId)}
							aria-expanded={thinkingOpen}
							className="flex items-center gap-1 rounded-md text-xs text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							<Twist open={thinkingOpen} />
							{thought}
						</button>
						{thinkingOpen ? (
							<pre className="mt-1.5 max-h-64 overflow-auto rounded-control border border-line bg-surface-0 p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg-muted">
								{row.thinking}
							</pre>
						) : null}
					</div>
				)}
				{row.text === "" ? null : <MarkdownView text={row.text} />}
				{row.streaming ? (
					<span aria-hidden className="animate-caret ml-0.5 inline-block h-4 w-1.5 rounded-[1px] bg-accent align-text-bottom" />
				) : null}
				<div className="mt-1 empty:hidden">
					<BranchButton rowId={row.id} />
				</div>
			</div>
		</div>
	);
});

const ToolRowView = memo(function ToolRowView({ row }: { row: ToolRow }) {
	const scope = useStore((state) => state.conversation.sessionId ?? "");
	const expandId = `${scope}:${row.id}`;
	const open = useExpand((state) => state.open[expandId] === true);
	const toggle = useExpand((state) => state.toggle);
	const summary = describeToolCall(row.toolName, row.args, row.result);
	const text = row.result === undefined ? "" : toolResultText(row.result);
	const patch = row.result === undefined ? undefined : toolResultPatch(row.result);
	return (
		<div className="min-w-0">
			<button
				type="button"
				onClick={() => toggle(expandId)}
				aria-expanded={open}
				className="group flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
			>
				<Twist open={open} />
				<StatusIcon status={row.status} />
				<span className="shrink-0 font-medium text-fg">{summary.label}</span>
				<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle">{summary.detail}</span>
				{summary.stats === undefined ? null : <PatchStat stats={summary.stats} />}
				{row.durationMs === undefined ? null : (
					<span className="ml-auto shrink-0 font-mono text-[11px] text-fg-subtle tabular-nums">
						{formatDuration(row.durationMs)}
					</span>
				)}
			</button>
			{open ? (
				<div className="flex flex-col gap-3 border-t border-line/70 bg-surface-0/50 px-3 py-3">
					{row.args === undefined ? null : (
						<DetailSection label="Arguments">
							<pre className={cn(CODE_BLOCK, "max-h-48")}>{pretty(row.args, 2000)}</pre>
						</DetailSection>
					)}
					{patch === undefined ? null : <DiffView patch={patch} />}
					{text === "" ? null : (
						<DetailSection label={row.status === "error" ? "Error" : "Result"}>
							<pre className={cn(CODE_BLOCK, row.status === "error" && "border-red-500/25 text-red-200/90")}>{text}</pre>
						</DetailSection>
					)}
					{row.status === "abandoned" ? (
						<p className="text-[11px] text-fg-subtle">The session ended before this call returned a result.</p>
					) : null}
				</div>
			) : null}
		</div>
	);
});

const ToolGroupView = memo(function ToolGroupView({ rows }: { rows: ToolRow[] }) {
	const scope = useStore((state) => state.conversation.sessionId ?? "");
	const id = `${scope}:group:${rows[0]?.id ?? "tools"}`;
	const open = useExpand((state) => state.open[id] === true);
	const toggle = useExpand((state) => state.toggle);
	const running = rows.some((row) => row.status === "running");
	const failed = rows.filter((row) => row.status === "error").length;
	const group = summarizeToolGroup(rows, { collapsed: !open });
	return (
		<div className="overflow-hidden rounded-card border border-line bg-surface-1/70 shadow-card">
			<button
				type="button"
				onClick={() => toggle(id)}
				aria-expanded={open}
				className="group flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-fg-muted transition-colors hover:bg-surface-2/60 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
			>
				<Twist open={open} />
				{running ? (
					<LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-400" aria-hidden />
				) : failed > 0 ? (
					<CircleX className="size-3.5 shrink-0 text-red-400" aria-hidden />
				) : (
					<CircleCheck className="size-3.5 shrink-0 text-emerald-400" aria-hidden />
				)}
				<span className="min-w-0 truncate font-medium text-fg">{group.label}</span>
				{group.stats === undefined ? null : <PatchStat stats={group.stats} />}
				{group.commands === undefined ? null : (
					<span className="shrink-0 text-[11px] text-fg-subtle">
						· {group.commands} command{group.commands === 1 ? "" : "s"}
					</span>
				)}
				{open || group.detail === "" ? null : (
					<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle">{group.detail}</span>
				)}
				<span className="ml-auto flex shrink-0 items-center gap-2">
					{failed > 0 ? (
						<Badge tone="danger" size="xs">
							{failed} failed
						</Badge>
					) : null}
					{group.durationMs > 0 ? (
						<span className="font-mono text-[11px] text-fg-subtle tabular-nums">{formatDuration(group.durationMs)}</span>
					) : null}
				</span>
			</button>
			{open ? (
				<div className="divide-y divide-line/70 border-t border-line">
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
	const scope = useStore((state) => state.conversation.sessionId ?? "");
	const expandId = `${scope}:approval:${row.id}`;
	const open = useExpand((state) => state.open[expandId] === true);
	const toggle = useExpand((state) => state.toggle);
	const [comment, setComment] = useState("");
	const { approval, resolution } = row;
	const pending = resolution === undefined;

	// A settled approval reads as one compact line — what was decided and for how long — with the
	// arguments and the note a click away, so a long run does not turn into a stack of JSON cards.
	if (resolution !== undefined) {
		const allowed = resolution.decision === "allow";
		return (
			<div className="overflow-hidden rounded-card border border-line bg-surface-1/60 shadow-card">
				<button
					type="button"
					onClick={() => toggle(expandId)}
					aria-expanded={open}
					className="group flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50"
				>
					<Twist open={open} />
					{allowed ? (
						<CircleCheck className="size-3.5 shrink-0 text-emerald-400" aria-hidden />
					) : (
						<Ban className="size-3.5 shrink-0 text-red-400" aria-hidden />
					)}
					<span className="shrink-0 font-medium text-fg">{allowed ? "Allowed" : "Denied"}</span>
					<span className="shrink-0 text-[11px] text-fg-subtle">
						{resolution.auto === true ? "automatically" : resolution.scope === "session" ? "for this session" : "once"}
					</span>
					<span className="min-w-0 truncate font-mono text-[11px] text-fg-subtle">
						{approval.tool}
						{approval.effect === undefined ? "" : ` · ${approval.effect}`}
					</span>
					{resolution.comment === undefined ? null : (
						<span className="hidden min-w-0 truncate text-[11px] text-fg-muted sm:inline" title={resolution.comment}>
							· {resolution.comment}
						</span>
					)}
				</button>
				{open ? (
					<div className="flex flex-col gap-2 border-t border-line/70 bg-surface-0/50 px-3 py-3">
						{approval.params === undefined ? (
							<p className="text-[11px] text-fg-subtle">No arguments were recorded for this call.</p>
						) : (
							<pre className={cn(CODE_BLOCK, "max-h-48")}>{pretty(approval.params, 2000)}</pre>
						)}
						{resolution.comment === undefined ? null : (
							<p className="text-[11px] text-fg-muted">
								Note: <span className="text-fg">{resolution.comment}</span>
							</p>
						)}
					</div>
				) : null}
			</div>
		);
	}

	return (
		<div className="overflow-hidden rounded-card border border-amber-500/40 bg-surface-1 shadow-card">
			<div className="h-0.5 bg-amber-500/70" aria-hidden />
			<div className="px-3.5 py-3">
				<div className="flex flex-wrap items-center gap-2">
					<span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] border border-amber-500/30 bg-amber-500/10 text-amber-300">
						<Wrench className="size-3.5" aria-hidden />
					</span>
					<span className="text-[13px] font-medium text-fg">{approval.tool}</span>
					{approval.effect === undefined ? null : (
						<Badge tone="neutral" size="xs" className="uppercase">
							{approval.effect}
						</Badge>
					)}
					{approval.mode === undefined ? null : <span className="text-[11px] text-fg-subtle">{approval.mode}</span>}
					<span className="ml-auto text-[11px] text-fg-subtle">Waiting for your decision</span>
				</div>
				{approval.params === undefined ? null : (
					<pre className={cn(CODE_BLOCK, "mt-2.5 max-h-44")}>{pretty(approval.params, 1500)}</pre>
				)}
				<div className="mt-3 flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Button
							variant="primary"
							size="sm"
							icon={Check}
							onClick={() => void answer(approval.id, "allow", "once", comment)}
							title="Allow this one call"
						>
							Allow once
						</Button>
						<Button
							variant="secondary"
							size="sm"
							icon={ShieldCheck}
							onClick={() => void answer(approval.id, "allow", "session", comment)}
							title="Allow this tool for the rest of the session"
						>
							Allow for session
						</Button>
						<Button
							variant="danger-ghost"
							size="sm"
							icon={Ban}
							onClick={() => void answer(approval.id, "deny", "once", comment)}
							title="Refuse this call"
						>
							Deny
						</Button>
					</div>
					<Input
						value={comment}
						onChange={(event) => setComment(event.target.value)}
						placeholder="Add a note for the run (optional)"
						aria-label="Note for the run"
					/>
				</div>
			</div>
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
			className={cn(
				"overflow-hidden rounded-card border shadow-card",
				settled ? "border-line bg-surface-1/60" : "border-sky-500/35 bg-surface-1",
			)}
		>
			{settled ? null : <div className="h-0.5 bg-sky-400/70" aria-hidden />}
			<div className="px-3.5 py-3 text-xs">
				<div className="flex items-start gap-2.5">
					<span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] border border-sky-500/30 bg-sky-500/10 text-sky-300">
						<MessageCircle className="size-3.5" aria-hidden />
					</span>
					<div className="min-w-0 flex-1">
						<p className="text-[11px] font-medium tracking-wide text-sky-300/90 uppercase">Anvil asks</p>
						<p className="mt-0.5 text-sm leading-relaxed text-fg">{ask.question}</p>
					</div>
				</div>
				{settled ? (
					<p className="mt-3 border-t border-line/70 pt-2.5 text-[11px] text-fg-muted">
						{row.answer === undefined ? "Nobody answered; the run decided for itself." : `Answered: ${row.answer}`}
					</p>
				) : (
					<div className="mt-3 flex flex-col gap-2">
						{choices.length === 0 ? null : (
							<div className="flex flex-wrap gap-1.5">
								{choices.map((choice) => (
									<Button
										key={choice}
										variant="secondary"
										size="sm"
										onClick={() => void answer(ask.id, choice)}
										className="h-auto min-h-7 py-1.5 text-left whitespace-normal"
									>
										{choice}
									</Button>
								))}
							</div>
						)}
						<div className="flex flex-wrap gap-2 sm:flex-nowrap">
							<Input
								value={text}
								onChange={(event) => setText(event.target.value)}
								onKeyDown={(event) => {
									if (event.key !== "Enter") return;
									event.preventDefault();
									void answer(ask.id, text);
								}}
								placeholder="Or write an answer"
								aria-label="Your answer"
								className="min-w-0 flex-1 basis-48"
							/>
							<Button variant="primary" size="sm" onClick={() => void answer(ask.id, text)}>
								Answer
							</Button>
							<Button variant="ghost" size="sm" onClick={() => void answer(ask.id)}>
								Skip
							</Button>
						</div>
					</div>
				)}
			</div>
		</div>
	);
});

const NOTICE_TONES: Record<NoticeRow["tone"], { box: string; icon: string; Icon: ComponentType<{ className?: string }> }> = {
	info: { box: "border-line bg-surface-1/70 text-fg-muted", icon: "text-fg-subtle", Icon: Info },
	warn: { box: "border-amber-500/30 bg-amber-500/8 text-amber-100", icon: "text-amber-300", Icon: TriangleAlert },
	error: { box: "border-red-500/35 bg-red-500/10 text-red-100", icon: "text-red-300", Icon: CircleAlert },
};

const NoticeView = memo(function NoticeView({ row }: { row: NoticeRow }) {
	const style = NOTICE_TONES[row.tone];
	const Icon = style.Icon;
	return (
		<div className={cn("flex items-start gap-2.5 rounded-card border px-3 py-2.5 text-xs", style.box)}>
			<Icon className={cn("mt-0.5 size-3.5 shrink-0", style.icon)} />
			<div className="min-w-0 flex-1">
				<p className="font-medium">{row.title}</p>
				{row.text === "" ? null : <p className="mt-0.5 text-[11px] leading-relaxed whitespace-pre-wrap opacity-85">{row.text}</p>}
			</div>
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
				<div className="overflow-hidden rounded-card border border-line bg-surface-1/70 shadow-card">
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
