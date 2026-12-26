import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { FileDiff, Plus, X } from "lucide-react";
import { parsePatch } from "../patch.ts";
import type { DiffAnnotation } from "../store.ts";
import { Button, cn } from "./ui.tsx";

const LINE_CLASS = {
	context: "text-fg-muted",
	add: "bg-emerald-500/[0.12] text-emerald-100",
	del: "bg-red-500/[0.12] text-red-100",
	hunk: "bg-surface-2/80 text-fg-subtle",
	meta: "text-fg-subtle",
} as const;

const SIGN_CLASS = {
	context: "text-fg-subtle",
	add: "text-emerald-400",
	del: "text-red-400",
	hunk: "text-fg-subtle",
	meta: "text-fg-subtle",
} as const;

const SIGN = { context: " ", add: "+", del: "-", hunk: "", meta: "" } as const;

export interface DiffViewProps {
	patch: string;
	showHeader?: boolean;
	/** The file the patch belongs to, used when the patch itself names no file (e.g. a checkpoint diff). */
	path?: string;
	/** Review comments for the session, pinned to file lines. Only read when `onAddAnnotation` is given. */
	annotations?: readonly DiffAnnotation[];
	/** When given, line numbers of added and context lines can be clicked to comment on that line. */
	onAddAnnotation?: (annotation: { path: string; line: number; text: string }) => void;
	onRemoveAnnotation?: (id: string) => void;
}

/**
 * A unified patch, one file at a time, with the line numbers of both sides. When `onAddAnnotation`
 * is given, clicking a line number of a changed or context line opens a small comment box under it,
 * and saved comments show pinned under their line.
 */
export const DiffView = memo(function DiffView({
	patch,
	showHeader = true,
	path,
	annotations,
	onAddAnnotation,
	onRemoveAnnotation,
}: DiffViewProps) {
	const files = useMemo(() => parsePatch(patch), [patch]);
	const [draftAt, setDraftAt] = useState<string>();
	const [text, setText] = useState("");
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const canAnnotate = onAddAnnotation !== undefined;

	useEffect(() => {
		if (draftAt !== undefined) inputRef.current?.focus();
	}, [draftAt]);

	// A patch that changes under the reader closes an open comment box rather than saving it to another line.
	useEffect(() => {
		setDraftAt(undefined);
		setText("");
	}, [patch]);

	if (files.length === 0) return null;

	const cancel = (): void => {
		setDraftAt(undefined);
		setText("");
	};

	return (
		<div className="flex min-w-0 flex-col gap-2">
			{files.map((file, index) => {
				const filePath = file.path !== "" ? file.path : (path ?? "");
				const mine = canAnnotate ? (annotations ?? []).filter((annotation) => annotation.path === filePath) : [];
				return (
					<div key={`${file.path}:${index}`} className="min-w-0 overflow-hidden rounded-card border border-line bg-surface-0">
						{!showHeader || file.path === "" ? null : (
							<div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2/80 px-2.5 py-1.5 font-mono text-[11px]">
								<span className="flex min-w-0 items-center gap-1.5">
									<FileDiff className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
									<span className="truncate text-fg" title={file.path}>
										{file.path}
									</span>
								</span>
								<span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums">
									<span className="text-emerald-400">+{file.added}</span>
									<span className="text-red-400">-{file.removed}</span>
								</span>
							</div>
						)}
						<div className="max-h-96 overflow-auto font-mono text-[11px] leading-5">
							{file.lines.map((line, at) => {
								const key = `${index}:${at}`;
								const lineNo = line.newLine;
								const annotatable = canAnnotate && lineNo !== undefined && (line.kind === "add" || line.kind === "context");
								const commenting = annotatable && draftAt === key;
								const pinned = annotatable ? mine.filter((annotation) => annotation.line === lineNo) : [];
								const save = (): void => {
									const value = text.trim();
									if (value === "" || lineNo === undefined || onAddAnnotation === undefined) return;
									onAddAnnotation({ path: filePath, line: lineNo, text: value });
									setDraftAt(undefined);
									setText("");
								};
								return (
									<Fragment key={key}>
										<div className={cn("flex min-w-max", LINE_CLASS[line.kind])}>
											<span className="w-10 shrink-0 border-r border-line/50 px-1.5 text-right text-fg-subtle tabular-nums select-none">
												{line.oldLine ?? ""}
											</span>
											{annotatable ? (
												<button
													type="button"
													onClick={() => {
														if (commenting) cancel();
														else {
															setText("");
															setDraftAt(key);
														}
													}}
													aria-label={`Comment on line ${lineNo}`}
													aria-expanded={commenting}
													title={commenting ? "Close the comment box" : `Add a comment on line ${lineNo}`}
													className={cn(
														"group/ln flex w-12 shrink-0 items-center justify-end gap-0.5 border-r border-line/50 px-1.5 text-right tabular-nums select-none transition-colors hover:bg-accent/15 hover:text-accent-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60",
														pinned.length > 0 || commenting ? "text-accent-fg" : "text-fg-subtle",
													)}
												>
													{pinned.length > 0 ? (
														<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
													) : (
														<Plus className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover/ln:opacity-100" aria-hidden />
													)}
													<span>{lineNo}</span>
												</button>
											) : (
												<span className="w-10 shrink-0 border-r border-line/50 px-1.5 text-right text-fg-subtle tabular-nums select-none">
													{line.newLine ?? ""}
												</span>
											)}
											<span className={cn("w-5 shrink-0 text-center select-none", SIGN_CLASS[line.kind])}>{SIGN[line.kind]}</span>
											<span className="pr-3 whitespace-pre">{line.text}</span>
										</div>
										{pinned.map((annotation) => (
											<div
												key={annotation.id}
												className="flex items-start gap-2 border-y border-accent/20 bg-accent/[0.07] px-2.5 py-1.5 font-sans text-[11px] leading-4 text-fg"
											>
												<span className="shrink-0 font-mono text-accent-fg">L{annotation.line}</span>
												<span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{annotation.text}</span>
												{onRemoveAnnotation === undefined ? null : (
													<button
														type="button"
														onClick={() => onRemoveAnnotation(annotation.id)}
														aria-label={`Remove the comment on line ${annotation.line}`}
														title="Remove comment"
														className="shrink-0 rounded p-0.5 text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
													>
														<X className="size-3" aria-hidden />
													</button>
												)}
											</div>
										))}
										{commenting ? (
											<div className="border-y border-accent/30 bg-surface-2/80 px-2.5 py-2 font-sans">
												<textarea
													ref={inputRef}
													value={text}
													rows={2}
													onChange={(event) => setText(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Escape") {
															event.preventDefault();
															event.stopPropagation();
															cancel();
															return;
														}
														if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
															event.preventDefault();
															save();
														}
													}}
													placeholder={`Comment on ${filePath}:${lineNo}`}
													aria-label={`Comment on ${filePath}:${lineNo}`}
													className="block w-full min-w-48 resize-y rounded-control border border-line-strong/70 bg-surface-0 px-2 py-1.5 text-[11px] leading-4 text-fg outline-none placeholder:text-fg-subtle focus-visible:border-accent/70 focus-visible:ring-2 focus-visible:ring-accent/25"
												/>
												<div className="mt-1.5 flex flex-wrap items-center gap-1.5">
													<Button
														size="xs"
														variant="primary"
														disabled={text.trim() === ""}
														onClick={save}
														title="Save the comment (Enter)"
													>
														Comment
													</Button>
													<Button size="xs" variant="ghost" onClick={cancel} title="Cancel (Esc)">
														Cancel
													</Button>
													<span className="ml-auto text-[10px] text-fg-subtle">Enter saves · Shift+Enter new line · Esc cancels</span>
												</div>
											</div>
										) : null}
									</Fragment>
								);
							})}
						</div>
					</div>
				);
			})}
		</div>
	);
});
