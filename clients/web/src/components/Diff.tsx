import { memo, useMemo } from "react";
import { parsePatch } from "../patch.ts";

const LINE_CLASS = {
	context: "text-zinc-400",
	add: "bg-emerald-500/10 text-emerald-200",
	del: "bg-red-500/10 text-red-200",
	hunk: "bg-zinc-900 text-zinc-500",
	meta: "text-zinc-600",
} as const;

const SIGN = { context: " ", add: "+", del: "-", hunk: "", meta: "" } as const;

/** A unified patch, one file at a time, with the numbers of both sides. */
export const DiffView = memo(function DiffView({ patch }: { patch: string }) {
	const files = useMemo(() => parsePatch(patch), [patch]);
	return (
		<div className="flex flex-col gap-2">
			{files.map((file, index) => (
				<div key={`${file.path}:${index}`} className="overflow-hidden rounded border border-zinc-800">
					{file.path === "" ? null : (
						<div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-2 py-1 font-mono text-[11px]">
							<span className="truncate text-zinc-300">{file.path}</span>
							<span className="shrink-0">
								<span className="text-emerald-400">+{file.added}</span>{" "}
								<span className="text-red-400">-{file.removed}</span>
							</span>
						</div>
					)}
					<div className="max-h-96 overflow-auto bg-zinc-950/60 font-mono text-[11px] leading-5">
						{file.lines.map((line, at) => (
							<div key={at} className={`flex ${LINE_CLASS[line.kind]}`}>
								<span className="w-9 shrink-0 select-none px-1 text-right text-zinc-600">
									{line.oldLine ?? ""}
								</span>
								<span className="w-9 shrink-0 select-none px-1 text-right text-zinc-600">
									{line.newLine ?? ""}
								</span>
								<span className="w-4 shrink-0 select-none text-center text-zinc-600">
									{SIGN[line.kind]}
								</span>
								<span className="whitespace-pre pr-3">{line.text}</span>
							</div>
						))}
					</div>
				</div>
			))}
		</div>
	);
});
