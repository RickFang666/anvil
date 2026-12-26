import { useState } from "react";
import {
	Ban,
	Bell,
	Check,
	CircleCheck,
	CircleX,
	ExternalLink,
	MessageCircle,
	ShieldCheck,
	Wrench,
	X,
	type LucideIcon,
} from "lucide-react";
import type { NeedsYouItem } from "@anvil-agent/client-api";
import { client } from "../client.ts";
import { messageOf } from "../hooks.ts";
import { useStore, visibleNeedsYou } from "../store.ts";
import { Badge, Button, Card, EmptyState, ErrorNote, Input, Modal, cn, type BadgeTone } from "./ui.tsx";

const KIND: Record<NeedsYouItem["kind"], { label: string; tone: BadgeTone; icon: LucideIcon; box: string }> = {
	approval: { label: "Approval", tone: "warn", icon: Wrench, box: "border-amber-500/30 bg-amber-500/10 text-amber-300" },
	ask: { label: "Question", tone: "info", icon: MessageCircle, box: "border-sky-500/30 bg-sky-500/10 text-sky-300" },
	finished: { label: "Finished", tone: "success", icon: CircleCheck, box: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" },
	failed: { label: "Failed", tone: "danger", icon: CircleX, box: "border-red-500/30 bg-red-500/10 text-red-300" },
};

function relativeTime(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ItemCard({ item, onClose }: { item: NeedsYouItem; onClose: () => void }) {
	const poll = useStore((state) => state.pollNeedsYou);
	const dismiss = useStore((state) => state.dismissNeedsYou);
	const openItem = useStore((state) => state.openNeedsYouItem);
	const [busy, setBusy] = useState<string>();
	const [error, setError] = useState<string>();
	const [answer, setAnswer] = useState("");

	const meta = KIND[item.kind];
	const Icon = meta.icon;
	const dismissible = item.kind === "finished" || item.kind === "failed";
	const canOpen = item.sessionId !== undefined || !dismissible;
	const effect = item.effect === undefined || item.effect === "" ? "" : ` · ${item.effect}`;
	const title =
		item.kind === "ask"
			? (item.question ?? item.title ?? "The run asked a question")
			: item.kind === "approval"
				? (item.title ?? `${item.tool ?? "Tool call"}${effect}`)
				: (item.title ?? item.project ?? (item.kind === "failed" ? "Run failed" : "Run finished"));

	const decide = async (decision: "allow" | "deny", scope: "once" | "session"): Promise<void> => {
		if (busy !== undefined) return;
		setError(undefined);
		setBusy(`${decision}:${scope}`);
		try {
			// The inbox names the run explicitly: it may not be the run the conversation is following.
			await client.answerApproval(item.runId, item.id, decision, { scope });
			await poll();
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	const reply = async (text: string | undefined): Promise<void> => {
		if (busy !== undefined) return;
		setError(undefined);
		setBusy("ask");
		try {
			await client.answerAsk(item.runId, item.id, text);
			setAnswer("");
			await poll();
		} catch (caught) {
			setError(messageOf(caught));
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<Card
			className={cn(
				"p-3.5",
				item.kind === "approval" ? "border-amber-500/35" : item.kind === "ask" ? "border-sky-500/30" : undefined,
			)}
		>
			<div className="flex items-start gap-2.5">
				<span className={cn("flex size-7 shrink-0 items-center justify-center rounded-[7px] border", meta.box)}>
					<Icon className="size-3.5" aria-hidden />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge tone={meta.tone} size="xs">
							{meta.label}
						</Badge>
						{item.project === undefined || item.project === "" ? null : (
							<span className="min-w-0 truncate text-[11px] text-fg-subtle" title={item.project}>
								{item.project}
							</span>
						)}
						<span className="ml-auto shrink-0 text-[11px] text-fg-subtle" title={new Date(item.at).toLocaleString()}>
							{relativeTime(item.at)}
						</span>
					</div>
					<p className="mt-1.5 text-[13px] leading-5 font-medium break-words text-fg">{title}</p>
					{item.kind === "approval" ? (
						<p className="mt-0.5 text-[11px] leading-4 text-fg-muted">
							Anvil wants to use {item.tool ?? "a tool"}
							{item.effect === undefined || item.effect === "" ? "" : ` (${item.effect})`}. Allow it once, for this
							session, or deny it.
						</p>
					) : null}
					{item.kind === "finished" || item.kind === "failed" ? (
						<p className="mt-0.5 text-[11px] leading-4 text-fg-muted">
							{item.kind === "finished" ? "The run finished." : "The run ended with an error."} Open the thread to see what it
							did.
						</p>
					) : null}
				</div>
			</div>

			{item.kind === "approval" ? (
				<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
					<Button
						variant="primary"
						size="sm"
						icon={Check}
						loading={busy === "allow:once"}
						disabled={busy !== undefined}
						onClick={() => void decide("allow", "once")}
						title="Allow this one call"
					>
						Allow once
					</Button>
					<Button
						variant="secondary"
						size="sm"
						icon={ShieldCheck}
						loading={busy === "allow:session"}
						disabled={busy !== undefined}
						onClick={() => void decide("allow", "session")}
						title="Allow this tool for the rest of the session"
					>
						Allow for session
					</Button>
					<Button
						variant="danger-ghost"
						size="sm"
						icon={Ban}
						loading={busy === "deny:once"}
						disabled={busy !== undefined}
						onClick={() => void decide("deny", "once")}
						title="Refuse this call"
					>
						Deny
					</Button>
				</div>
			) : null}

			{item.kind === "ask" ? (
				<div className="mt-2.5 flex flex-col gap-2">
					{(item.choices ?? []).length === 0 ? null : (
						<div className="flex flex-wrap gap-1.5">
							{(item.choices ?? []).map((choice) => (
								<Button
									key={choice}
									variant="secondary"
									size="sm"
									disabled={busy !== undefined}
									onClick={() => void reply(choice)}
									className="h-auto min-h-7 py-1.5 text-left whitespace-normal"
								>
									{choice}
								</Button>
							))}
						</div>
					)}
					<div className="flex flex-wrap gap-2 sm:flex-nowrap">
						<Input
							value={answer}
							onChange={(event) => setAnswer(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "Enter") return;
								event.preventDefault();
								if (answer.trim() !== "") void reply(answer.trim());
							}}
							placeholder="Write an answer"
							aria-label="Your answer"
							className="min-w-0 flex-1 basis-40"
						/>
						<Button
							variant="primary"
							size="sm"
							loading={busy === "ask"}
							disabled={busy !== undefined || answer.trim() === ""}
							onClick={() => void reply(answer.trim())}
						>
							Answer
						</Button>
						<Button variant="ghost" size="sm" disabled={busy !== undefined} onClick={() => void reply(undefined)}>
							Skip
						</Button>
					</div>
				</div>
			) : null}

			{error === undefined ? null : <ErrorNote className="mt-2.5">{error}</ErrorNote>}

			<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
				{canOpen ? (
					<Button
						variant="ghost"
						size="sm"
						icon={ExternalLink}
						onClick={() => {
							openItem(item);
							onClose();
						}}
					>
						Open thread
					</Button>
				) : null}
				{dismissible ? (
					<Button variant="ghost" size="sm" icon={X} onClick={() => dismiss(item.id)}>
						Dismiss
					</Button>
				) : null}
			</div>
		</Card>
	);
}

/**
 * The Needs you inbox: every pending approval and question across all runs, plus recently finished
 * and failed runs. Answers name their run explicitly, so a run the conversation is not following can
 * still be answered; finished and failed items stay until dismissed.
 */
export function NeedsYou({ open, onClose }: { open: boolean; onClose: () => void }) {
	const items = useStore((state) => state.needsYou);
	const dismissed = useStore((state) => state.needsYouDismissed);
	const visible = visibleNeedsYou(items, dismissed);
	const pending = visible.filter((item) => item.kind === "approval" || item.kind === "ask");
	const news = visible
		.filter((item) => item.kind === "finished" || item.kind === "failed")
		.sort((left, right) => right.at - left.at);

	return (
		<Modal
			open={open}
			onClose={onClose}
			title="Needs you"
			description="Approvals and questions waiting for you; finished and failed runs are listed below as news, not counted in the badge."
			size="md"
			footer={
				<Button variant="secondary" size="md" onClick={onClose}>
					Close
				</Button>
			}
		>
			{visible.length === 0 ? (
				<EmptyState
					icon={Bell}
					title="Nothing needs you"
					description="Approvals, questions and finished runs show up here."
				/>
			) : (
				<div className="flex flex-col gap-4">
					{pending.length === 0 ? null : (
						<section className="flex flex-col gap-2">
							<h3 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Waiting for you</h3>
							{pending.map((item) => (
								<ItemCard key={`${item.runId}:${item.id}`} item={item} onClose={onClose} />
							))}
						</section>
					)}
					{news.length === 0 ? null : (
						<section className="flex flex-col gap-2">
							<h3 className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Recently finished</h3>
							{news.map((item) => (
								<ItemCard key={`${item.runId}:${item.id}`} item={item} onClose={onClose} />
							))}
						</section>
					)}
				</div>
			)}
		</Modal>
	);
}
