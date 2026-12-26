import { memo, useMemo } from "react";
import { FileDiff } from "lucide-react";
import { parsePatch } from "../patch.ts";
import { cn } from "./ui.tsx";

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

/** A unified patch, one file at a time, with the line numbers of both sides. */
export const DiffView = memo(function DiffView({ patch, showHeader = true }: { patch: string; showHeader?: boolean }) {
	const files = useMemo(() => parsePatch(patch), [patch]);
	if (files.length === 0) return null;
	return (
		<div className="flex min-w-0 flex-col gap-2">
			{files.map((file, index) => (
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
						{file.lines.map((line, at) => (
							<div key={at} className={cn("flex min-w-max", LINE_CLASS[line.kind])}>
								<span className="w-10 shrink-0 border-r border-line/50 px-1.5 text-right text-fg-subtle tabular-nums select-none">
									{line.oldLine ?? ""}
								</span>
								<span className="w-10 shrink-0 border-r border-line/50 px-1.5 text-right text-fg-subtle tabular-nums select-none">
									{line.newLine ?? ""}
								</span>
								<span className={cn("w-5 shrink-0 text-center select-none", SIGN_CLASS[line.kind])}>{SIGN[line.kind]}</span>
								<span className="pr-3 whitespace-pre">{line.text}</span>
							</div>
						))}
					</div>
				</div>
			))}
		</div>
	);
});
