import { useEffect, useRef, useState } from "react";
import { ArrowUp, GitBranch, GitFork, KeyRound, Send, Square, Trash2, X } from "lucide-react";
import type { MessageMode } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { useSessionUsage } from "../hooks.ts";
import { useStore } from "../store.ts";
import { AgentPicker } from "./AgentPicker.tsx";
import { Button, ErrorNote, IconButton, Kbd, Select, cn, type BadgeTone } from "./ui.tsx";

const MAX_HEIGHT = 220;

/** The context window a session's usage is measured against, when the server does not say otherwise. */
export const CONTEXT_WINDOW = 200_000;

/** A token count as the context meter writes it: `999`, `12.3k`, `200k`, `1.2M`. */
export function formatTokens(count: number): string {
	if (count < 1000) return String(Math.round(count));
	if (count < 999_500) {
		const k = count / 1000;
		return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
	}
	return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** A compact context usage meter: total tokens against the window, with a thin progress bar. */
export function ContextMeter({ tokens, window = CONTEXT_WINDOW }: { tokens: number; window?: number }) {
	const ratio = Math.min(1, Math.max(0, tokens / window));
	const tone = ratio >= 0.9 ? "bg-red-400" : ratio >= 0.7 ? "bg-amber-400" : "bg-accent";
	return (
		<span
			role="img"
			aria-label={`Context usage: ${tokens.toLocaleString()} of ${window.toLocaleString()} tokens`}
			title={`Context usage: ${tokens.toLocaleString()} of ${window.toLocaleString()} tokens used in this session`}
			className="inline-flex shrink-0 items-center gap-1.5 rounded-control border border-line bg-surface-1/60 px-2 py-1"
		>
			<span className="font-mono text-[10px] leading-none text-fg-muted tabular-nums">
				{formatTokens(tokens)} / {formatTokens(window)}
			</span>
			<span aria-hidden className="h-1 w-10 overflow-hidden rounded-full bg-surface-3">
				<span
					className={cn("block h-full rounded-full transition-[width] duration-300 ease-out-soft", tone)}
					style={{ width: `${Math.max(3, ratio * 100)}%` }}
				/>
			</span>
		</span>
	);
}


/** What each permission mode means, in plain words, with the tone its risk reads as. */
export const PERMISSION_MODE_INFO: Record<string, { label: string; description: string; tone: BadgeTone }> = {
	"read-only": { label: "Read only", description: "no edits, no commands", tone: "info" },
	plan: { label: "Plan", description: "investigate and propose, no edits", tone: "info" },
	"approval-required": { label: "Ask first", description: "approve every edit and command", tone: "accent" },
	"auto-edit": { label: "Auto-edit", description: "edits run, commands ask", tone: "warn" },
	"full-access": { label: "Full access", description: "no prompts (risky)", tone: "danger" },
};

export function permissionModeInfo(mode: string): { label: string; description: string; tone: BadgeTone } {
	return PERMISSION_MODE_INFO[mode] ?? { label: mode, description: "custom permission mode", tone: "neutral" };
}

/** "Label — description", the way the picker and its tooltip spell a permission mode out. */
export function permissionModeText(mode: string): string {
	const info = permissionModeInfo(mode);
	return `${info.label} — ${info.description}`;
}

const TONE_DOT: Record<BadgeTone, string> = {
	neutral: "bg-zinc-500",
	accent: "bg-amber-400",
	success: "bg-emerald-400",
	warn: "bg-amber-400",
	danger: "bg-red-400",
	info: "bg-sky-400",
	outline: "bg-zinc-500",
};

/** Where a message is written: it starts a run, or steers the one that is already at work. */
export function Composer({ draft, onDraft }: { draft: string; onDraft: (value: string) => void }) {
	const running = useStore((state) => state.runId !== undefined);
	const send = useStore((state) => state.send);
	const stop = useStore((state) => state.stop);
	const models = useStore((state) => state.models);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const agent = useStore((state) => state.agent);
	const queued = useStore((state) => state.queued);
	const sendQueuedNow = useStore((state) => state.sendQueuedNow);
	const removeQueued = useStore((state) => state.removeQueued);
	const onboarding = useStore((state) => state.onboarding);
	const reopenOnboarding = useStore((state) => state.reopenOnboarding);
	const permissionModes = useStore((state) => state.server?.permissionModes);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);
	const sessionId = useStore((state) => state.conversation.sessionId);
	const status = useStore((state) => state.conversation.status);
	const sessions = useStore((state) => state.sessions);
	const forkFrom = useStore((state) => state.forkFrom);
	const setForkFrom = useStore((state) => state.setForkFrom);
	const worktreeNext = useStore((state) => state.worktreeNext);
	const setWorktreeNext = useStore((state) => state.setWorktreeNext);
	const queueFollowUps = useStore((state) => state.queueFollowUps);
	const projectKey = useStore((state) => state.currentProject?.id ?? state.server?.cwd ?? "");

	// Whether the project is a git repository, which is what makes "New worktree" possible.
	const [gitRepo, setGitRepo] = useState(false);
	useEffect(() => {
		let cancelled = false;
		const controller = new AbortController();
		client.gitStatus(undefined, controller.signal).then(
			(next) => {
				if (!cancelled) setGitRepo(next.repo === true);
			},
			() => {
				if (!cancelled) setGitRepo(false);
			},
		);
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, [projectKey]);

	// A worktree is only for Anvil's own agent: picking an outside agent lets the pending toggle go.
	useEffect(() => {
		if (agent !== undefined && worktreeNext) setWorktreeNext(false);
	}, [agent, worktreeNext, setWorktreeNext]);

	const usage = useSessionUsage(sessionId, running || status === "running");
	const forkTitle =
		forkFrom === undefined
			? undefined
			: (forkFrom.title ?? sessions.find((session) => session.id === forkFrom.sessionId)?.title ?? forkFrom.sessionId);

	const [error, setError] = useState<string>();
	const [sending, setSending] = useState(false);
	const [queueError, setQueueError] = useState<string>();
	const [busyQueued, setBusyQueued] = useState<string>();
	const [permissionNote, setPermissionNote] = useState(false);
	const ref = useRef<HTMLTextAreaElement>(null);
	const noteTimer = useRef<number | undefined>(undefined);

	useEffect(() => {
		const element = ref.current;
		if (element === null) return;
		element.style.height = "auto";
		element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
	}, [draft]);

	useEffect(
		() => () => {
			window.clearTimeout(noteTimer.current);
		},
		[],
	);

	// Anvil's own agent with no model connected cannot run: offer to connect one instead of failing the send.
	const needsModel = agent === undefined && onboarding?.needsSetup === true;

	// While a run works, Enter does the default action and Ctrl/Cmd+Enter the other one: queuing a
	// follow-up by default, steering at once when the setting is flipped.
	const defaultMode: MessageMode = queueFollowUps ? "followUp" : "steer";
	const alternateMode: MessageMode = queueFollowUps ? "steer" : "followUp";

	const submit = async (delivery?: MessageMode) => {
		const text = draft.trim();
		if (text === "" || sending) return;
		setSending(true);
		setError(undefined);
		try {
			const result = await send(text, running ? (delivery ?? defaultMode) : undefined);
			if (result.ok) {
				onDraft("");
			} else {
				// Keep the draft, put the cursor back, and say why right here instead of only in the top banner.
				setError(result.error ?? "Could not send the message.");
				ref.current?.focus();
			}
		} finally {
			setSending(false);
		}
	};

	const sendNow = async (id: string) => {
		if (busyQueued !== undefined) return;
		setQueueError(undefined);
		setBusyQueued(id);
		try {
			const result = await sendQueuedNow(id);
			if (!result.ok) setQueueError(result.error ?? "Could not send the queued message.");
		} finally {
			setBusyQueued(undefined);
		}
	};

	const removeItem = async (id: string) => {
		if (busyQueued !== undefined) return;
		setQueueError(undefined);
		setBusyQueued(id);
		try {
			const result = await removeQueued(id);
			if (!result.ok) setQueueError(result.error ?? "Could not remove the queued message.");
		} finally {
			setBusyQueued(undefined);
		}
	};

	const modelIds = [...new Set([...(model === undefined ? [] : [model]), ...(models?.models ?? []).map((choice) => choice.id)])];
	const modes = [...new Set([...(permissionMode === undefined ? [] : [permissionMode]), ...(permissionModes ?? [])])];
	const currentPermission = permissionMode === undefined ? undefined : permissionModeInfo(permissionMode);
	const sendLabel = running ? (defaultMode === "steer" ? "Steer the run" : "Queue a follow-up") : "Send message";
	const sendTitle = running
		? defaultMode === "steer"
			? "Steer the run (Enter) · Ctrl+Enter queues a follow-up"
			: "Queue a follow-up (Enter) · Ctrl+Enter steers the run"
		: "Send (Enter)";
	const placeholder = running
		? queueFollowUps
			? "Queue a follow-up, or Ctrl+Enter to steer the run…"
			: "Steer the run, or Ctrl+Enter to queue a follow-up…"
		: agent === undefined
			? "Ask Anvil to build, fix or explain…"
			: `Ask ${agent} to work in this workspace…`;

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-4 sm:px-6">
			{queued.length === 0 ? null : (
				<div className="mb-2 flex flex-col gap-1.5">
					<p className="px-1 text-[11px] font-medium tracking-wider text-fg-subtle uppercase">
						Queued follow-ups · sent when the turn ends
					</p>
					{queued.map((message) => (
						<div
							key={message.id}
							className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-1/90 px-3 py-2 shadow-card"
						>
							<span className="min-w-0 flex-1 basis-40 truncate text-xs text-fg" title={message.text}>
								{message.text}
							</span>
							<Button
								size="xs"
								variant="secondary"
								icon={Send}
								loading={busyQueued === message.id}
								disabled={busyQueued !== undefined}
								onClick={() => void sendNow(message.id)}
								title="Send this message into the run now as a steer"
							>
								Send now
							</Button>
							<Button
								size="xs"
								variant="ghost"
								icon={Trash2}
								disabled={busyQueued !== undefined}
								onClick={() => void removeItem(message.id)}
								title="Remove this queued message"
							>
								Remove
							</Button>
						</div>
					))}
				</div>
			)}

			<div className="relative rounded-2xl border border-line-strong/70 bg-surface-2/80 shadow-card transition-[border-color,box-shadow] duration-150 ease-snappy focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/15">
				{forkFrom === undefined || needsModel ? null : (
					<div className="flex items-center gap-2 border-b border-line/70 px-3.5 py-2">
						<GitFork className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
						<span
							className="min-w-0 flex-1 truncate text-[11px] leading-4 text-fg-muted"
							title={
								forkFrom.entryId === undefined
									? `The next message starts a new thread forked from “${forkTitle ?? forkFrom.sessionId}”`
									: `The next message starts a new thread branched from a message of “${forkTitle ?? forkFrom.sessionId}”`
							}
						>
							Forked from <span className="font-medium text-fg">{forkTitle ?? forkFrom.sessionId}</span>
							{forkFrom.entryId === undefined ? null : <span className="text-fg-subtle"> · from a message</span>}
						</span>
						<button
							type="button"
							onClick={() => setForkFrom(undefined)}
							aria-label="Cancel forking"
							title="Cancel fork"
							className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							<X className="size-3" aria-hidden />
						</button>
					</div>
				)}
				{needsModel ? (
					<div className="flex flex-col items-start gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
						<div className="min-w-0">
							<p className="flex items-center gap-2 text-sm font-medium text-fg">
								<KeyRound className="size-4 shrink-0 text-accent-fg" aria-hidden />
								Connect a model to start
							</p>
							<p className="mt-1 text-xs leading-relaxed text-fg-muted">
								Anvil's own agent needs a model. Connect one, or switch to an outside agent that signs in on its own.
							</p>
						</div>
						<Button variant="primary" size="md" icon={KeyRound} onClick={() => reopenOnboarding("model")}>
							Connect a model
						</Button>
					</div>
				) : (
					<textarea
						ref={ref}
						value={draft}
						rows={1}
						aria-label="Message"
						data-composer=""
						onChange={(event) => onDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								if (!running) return;
								event.preventDefault();
								void stop();
								return;
							}
							if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
							event.preventDefault();
							const modified = event.ctrlKey || event.metaKey;
							if (!running) {
								void submit();
								return;
							}
							// On an empty composer, Ctrl/Cmd+Enter sends the first queued follow-up now.
							if (draft.trim() === "") {
								const head = queued[0];
								if (modified && head !== undefined) void sendNow(head.id);
								return;
							}
							void submit(modified ? alternateMode : defaultMode);
						}}
						placeholder={placeholder}
						className="block max-h-[220px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm leading-6 text-fg outline-none placeholder:text-fg-subtle focus-visible:outline-none"
					/>
				)}
				<div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-2.5 pt-1 pb-2.5">
					{running ? (
						<div className="flex min-w-0 items-center gap-2">
							<span className="hidden items-center gap-1.5 px-1 text-[11px] text-fg-subtle md:flex">
								<Kbd>Enter</Kbd> {queueFollowUps ? "queue" : "steer"}
								<span aria-hidden className="text-line-strong">
									·
								</span>
								<Kbd>Ctrl</Kbd>
								<Kbd>Enter</Kbd> {queueFollowUps ? "steer" : "queue"}
								<span aria-hidden className="text-line-strong">
									·
								</span>
								<Kbd>Esc</Kbd> stops the run
							</span>
						</div>
					) : (
						<span className="hidden items-center gap-1.5 px-1 text-[11px] text-fg-subtle sm:flex">
							<Kbd>Enter</Kbd> send
							<span aria-hidden className="text-line-strong">
								·
							</span>
							<Kbd>Shift</Kbd>
							<Kbd>Enter</Kbd> new line
						</span>
					)}
					<div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">
						{gitRepo && !running ? (
							<label
								className={cn(
									"flex shrink-0 items-center gap-1.5 rounded-control border border-transparent px-1.5 py-1 text-[11px] leading-4 transition-colors",
									agent === undefined
										? "cursor-pointer text-fg-muted hover:border-line hover:bg-surface-1/70 hover:text-fg"
										: "cursor-not-allowed text-fg-subtle opacity-60",
								)}
								title={
									agent === undefined
										? "Start the next run in a new git worktree on its own anvil/… branch, so this thread does not touch the project's checkout"
										: "Only for Anvil's own agent"
								}
							>
								<input
									type="checkbox"
									checked={worktreeNext && agent === undefined}
									disabled={agent !== undefined}
									onChange={(event) => setWorktreeNext(event.target.checked)}
									aria-label="New worktree"
									title={agent === undefined ? undefined : "Only for Anvil's own agent"}
									className="size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed"
								/>
								<GitBranch className="size-3.5 shrink-0" aria-hidden />
								<span>New worktree</span>
							</label>
						) : null}
						<AgentPicker />
						{agent === undefined && !needsModel ? (
							<Select
								value={model ?? ""}
								onChange={(event) => setModel(event.target.value === "" ? undefined : event.target.value)}
								aria-label="Model"
								title="The model a run starts with"
								wrapperClassName="max-w-36 sm:max-w-48"
								className="bg-surface-1/70 text-fg-muted"
							>
								{modelIds.length === 0 ? <option value="">model</option> : null}
								{modelIds.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</Select>
						) : null}
						{usage === undefined || usage.totalTokens <= 0 ? null : <ContextMeter tokens={usage.totalTokens} />}
						{currentPermission === undefined ? null : (
							<span
								aria-hidden
								className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[currentPermission.tone])}
							/>
						)}
						<Select
							value={permissionMode ?? ""}
							onChange={(event) => {
								setPermissionMode(event.target.value === "" ? undefined : event.target.value);
								setPermissionNote(true);
								window.clearTimeout(noteTimer.current);
								noteTimer.current = window.setTimeout(() => setPermissionNote(false), 4000);
							}}
							aria-label="Permission mode"
							title={
								currentPermission === undefined
									? "How much a run may do without asking"
									: `${permissionModeText(permissionMode ?? "")}. Changes apply from the next turn.`
							}
							wrapperClassName="max-w-44 sm:max-w-64"
							className="bg-surface-1/70 text-fg-muted"
						>
							{modes.length === 0 ? <option value="">permissions</option> : null}
							{modes.map((value) => (
								<option key={value} value={value} title={permissionModeInfo(value).description}>
									{permissionModeText(value)}
								</option>
							))}
						</Select>
						{running ? (
							<IconButton
								label="Stop the run"
								tooltip="Stop the run (Esc)"
								icon={Square}
								variant="secondary"
								size="md"
								onClick={() => void stop()}
							/>
						) : null}
						{needsModel ? null : (
							<Button
								variant="primary"
								size="icon"
								onClick={() => void submit()}
								disabled={draft.trim() === "" || sending}
								loading={sending}
								aria-label={sendLabel}
								title={sendTitle}
								icon={ArrowUp}
								className="disabled:border-line disabled:bg-surface-3 disabled:text-fg-disabled disabled:opacity-100"
							/>
						)}
					</div>
				</div>
				{permissionNote ? (
					<p className="px-4 pb-2.5 text-[11px] leading-4 text-fg-subtle">
						Permission change{currentPermission === undefined ? "" : ` to ${currentPermission.label}`} applies from the next turn.
					</p>
				) : null}
			</div>

			{error === undefined ? null : (
				<ErrorNote className="mt-2" onRetry={() => void submit()}>
					{error}
				</ErrorNote>
			)}
			{queueError === undefined ? null : <ErrorNote className="mt-2">{queueError}</ErrorNote>}
		</div>
	);
}
