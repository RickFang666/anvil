import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { GitPullRequest } from "lucide-react";
import { Button, Field, Input, Modal, Textarea } from "./ui.tsx";

/** What the pull request dialog collects: title, optional description and base, draft and push choices. */
export interface PrDialogInput {
	title: string;
	body?: string;
	base?: string;
	draft: boolean;
	pushFirst: boolean;
}

/**
 * The pull request dialog: title, description, target branch, draft and whether to push the branch
 * first. It stays open with the error when the request fails, and closes once `onSubmit` resolves
 * to undefined.
 */
export function PrDialog({
	open,
	onClose,
	defaultTitle,
	branch,
	dirty,
	canPush,
	onSubmit,
}: {
	open: boolean;
	onClose: () => void;
	defaultTitle: string;
	branch: string;
	/** True when the checkout has uncommitted changes, which a pull request would not carry. */
	dirty: boolean;
	/** False while a run works (or the folder is no git repository): pushing is not offered then. */
	canPush: boolean;
	/** Creates the pull request; resolves to an error message, or undefined when it went through. */
	onSubmit: (input: PrDialogInput) => Promise<string | undefined>;
}) {
	const [title, setTitle] = useState(defaultTitle);
	const [body, setBody] = useState("");
	const [base, setBase] = useState("");
	const [draft, setDraft] = useState(false);
	const [pushFirst, setPushFirst] = useState(canPush);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const wasOpen = useRef(false);

	const formId = useId();
	const titleId = useId();
	const bodyId = useId();
	const baseId = useId();

	// Every opening starts from the current defaults, never from the last attempt.
	useEffect(() => {
		if (!open) {
			wasOpen.current = false;
			return;
		}
		if (wasOpen.current) return;
		wasOpen.current = true;
		setTitle(defaultTitle);
		setBody("");
		setBase("");
		setDraft(false);
		setPushFirst(canPush);
		setBusy(false);
		setError(undefined);
	}, [open, defaultTitle, canPush]);

	const close = () => {
		if (!busy) onClose();
	};

	const submit = async (event?: FormEvent<HTMLFormElement>) => {
		event?.preventDefault();
		if (busy) return;
		const cleanTitle = title.trim();
		if (cleanTitle === "") {
			setError("Give the pull request a title.");
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			const failure = await onSubmit({
				title: cleanTitle,
				...(body.trim() === "" ? {} : { body: body.trim() }),
				...(base.trim() === "" ? {} : { base: base.trim() }),
				draft,
				pushFirst: pushFirst && canPush,
			});
			if (failure !== undefined) {
				setError(failure);
				return;
			}
			onClose();
		} finally {
			setBusy(false);
		}
	};

	return (
		<Modal
			open={open}
			onClose={close}
			title="Create pull request"
			description={branch === "" ? "Open a pull request for this branch." : `From ${branch}`}
			size="md"
			busy={busy}
			footer={
				<>
					<Button variant="ghost" size="sm" onClick={close} disabled={busy}>
						Cancel
					</Button>
					<Button type="submit" form={formId} variant="primary" size="sm" icon={GitPullRequest} loading={busy}>
						{busy ? "Creating…" : draft ? "Create draft PR" : "Create pull request"}
					</Button>
				</>
			}
		>
			<form id={formId} onSubmit={(event) => void submit(event)} className="flex flex-col gap-3.5">
				<Field label="Title" htmlFor={titleId}>
					<Input
						id={titleId}
						data-autofocus
						value={title}
						onChange={(event) => setTitle(event.target.value)}
						placeholder="What this pull request does"
						autoComplete="off"
						disabled={busy}
					/>
				</Field>
				<Field label="Description" htmlFor={bodyId} hint="Optional — what changed and why.">
					<Textarea
						id={bodyId}
						rows={4}
						value={body}
						onChange={(event) => setBody(event.target.value)}
						placeholder="Summary of the changes"
						disabled={busy}
						className="min-h-[5.5rem]"
					/>
				</Field>
				<Field label="Base branch" htmlFor={baseId} hint="Optional — leave empty to target the repository's main checkout branch.">
					<Input
						id={baseId}
						value={base}
						onChange={(event) => setBase(event.target.value)}
						placeholder="main"
						autoComplete="off"
						spellCheck={false}
						disabled={busy}
						className="font-mono"
					/>
				</Field>
				<div className="flex flex-col gap-2">
					<label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
						<input
							type="checkbox"
							checked={draft}
							onChange={(event) => setDraft(event.target.checked)}
							disabled={busy}
							className="size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent)]"
						/>
						Create as a draft pull request
					</label>
					<label
						className={
							canPush ? "flex cursor-pointer items-center gap-2 text-xs text-fg-muted" : "flex cursor-not-allowed items-center gap-2 text-xs text-fg-subtle"
						}
					>
						<input
							type="checkbox"
							checked={pushFirst && canPush}
							disabled={!canPush || busy}
							onChange={(event) => setPushFirst(event.target.checked)}
							className="size-3.5 shrink-0 cursor-pointer accent-[var(--color-accent)] disabled:cursor-not-allowed"
						/>
						Push the branch before creating it{canPush ? "" : " (not while a run works)"}
					</label>
				</div>
				{dirty ? (
					<p className="rounded-control border border-amber-500/25 bg-amber-500/8 px-2.5 py-2 text-[11px] leading-snug text-amber-100/90">
						There are uncommitted changes. They are not part of the pull request — commit them first to ship them.
					</p>
				) : null}
				{error === undefined ? null : (
					<p role="alert" className="rounded-control border border-red-500/30 bg-red-500/8 px-2.5 py-2 text-[11px] leading-snug break-words text-red-200">
						{error}
					</p>
				)}
			</form>
		</Modal>
	);
}
