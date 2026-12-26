import { useEffect, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import type { MessageMode } from "@anvil-agent/client-api";
import { useStore } from "../store.ts";

const MAX_HEIGHT = 220;
const SELECT_CLASS =
	"max-w-44 truncate rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 outline-none focus:border-amber-500";

/** Where a message is written: it starts a run, or steers the one that is already at work. */
export function Composer({ draft, onDraft }: { draft: string; onDraft: (value: string) => void }) {
	const running = useStore((state) => state.runId !== undefined);
	const send = useStore((state) => state.send);
	const stop = useStore((state) => state.stop);
	const models = useStore((state) => state.models);
	const model = useStore((state) => state.model);
	const setModel = useStore((state) => state.setModel);
	const permissionModes = useStore((state) => state.server?.permissionModes);
	const permissionMode = useStore((state) => state.permissionMode);
	const setPermissionMode = useStore((state) => state.setPermissionMode);
	const [mode, setMode] = useState<MessageMode>("steer");
	const ref = useRef<HTMLTextAreaElement>(null);

	useEffect(() => {
		const element = ref.current;
		if (element === null) return;
		element.style.height = "auto";
		element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
	}, [draft]);

	const submit = () => {
		const text = draft.trim();
		if (text === "") return;
		onDraft("");
		void send(text, running ? mode : undefined);
	};

	const modelIds = [...new Set([...(model === undefined ? [] : [model]), ...(models?.models ?? []).map((choice) => choice.id)])];
	const modes = [...new Set([...(permissionMode === undefined ? [] : [permissionMode]), ...(permissionModes ?? [])])];

	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-4">
			<div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 focus-within:border-amber-500/50">
				<textarea
					ref={ref}
					value={draft}
					rows={1}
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
						submit();
					}}
					placeholder={running ? "Steer the run, or queue a follow-up…" : "Ask Anvil to build, fix or explain…"}
					className="block max-h-[220px] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
				/>
				<div className="flex flex-wrap items-center gap-2 px-2.5 pb-2">
					{running ? (
						<div className="flex rounded-lg border border-zinc-800 p-0.5 text-[11px]">
							{(["steer", "followUp"] as const).map((value) => (
								<button
									key={value}
									type="button"
									onClick={() => setMode(value)}
									className={`rounded px-2 py-0.5 ${
										mode === value ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
									}`}
								>
									{value === "steer" ? "Steer" : "Follow-up"}
								</button>
							))}
						</div>
					) : (
						<span className="px-1 text-[11px] text-zinc-600">Enter sends · Shift+Enter starts a line</span>
					)}
					<div className="ml-auto flex items-center gap-1.5">
						<select
							value={model ?? ""}
							onChange={(event) => setModel(event.target.value === "" ? undefined : event.target.value)}
							className={SELECT_CLASS}
							title="The model a run starts with"
						>
							{modelIds.length === 0 ? <option value="">model</option> : null}
							{modelIds.map((id) => (
								<option key={id} value={id}>
									{id}
								</option>
							))}
						</select>
						<select
							value={permissionMode ?? ""}
							onChange={(event) => setPermissionMode(event.target.value === "" ? undefined : event.target.value)}
							className={SELECT_CLASS}
							title="How much a run may do without asking"
						>
							{modes.length === 0 ? <option value="">permissions</option> : null}
							{modes.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
						</select>
						{running ? (
							<button
								type="button"
								onClick={() => void stop()}
								title="Stop the run (Esc)"
								className="flex size-7 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
							>
								<Square className="size-3.5" />
							</button>
						) : null}
						<button
							type="button"
							onClick={submit}
							disabled={draft.trim() === ""}
							title={running ? (mode === "steer" ? "Steer the run" : "Queue a follow-up") : "Send"}
							className="flex size-7 items-center justify-center rounded-lg bg-amber-500 text-zinc-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
						>
							<ArrowUp className="size-4" />
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
