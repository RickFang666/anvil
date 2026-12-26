import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, CircleCheck, CircleDot, ListTodo, LoaderCircle } from "lucide-react";
import type { TodoItem } from "@anvil-agent/client-api";
import { groupRows } from "../group.ts";
import { useStore } from "../store.ts";
import { RowView } from "./Rows.tsx";

const SUGGESTIONS = [
	"Explain how this project is put together",
	"Run the tests and fix what fails",
	"Review the changes on this branch",
	"Write a README for this repository",
];

/** How far from the end still counts as following it. */
const FOLLOW_SLOP = 72;

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
	return (
		<div className="flex min-h-[55vh] flex-col items-center justify-center gap-5 text-center">
			<div>
				<h2 className="text-lg font-medium text-zinc-200">What should Anvil build?</h2>
				<p className="mt-1 text-xs text-zinc-500">Describe a task, or start from one of these.</p>
			</div>
			<div className="flex max-w-xl flex-wrap justify-center gap-2">
				{SUGGESTIONS.map((text) => (
					<button
						key={text}
						type="button"
						onClick={() => onPick(text)}
						className="rounded-full border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs text-zinc-300 transition hover:border-amber-500/50 hover:text-zinc-100"
					>
						{text}
					</button>
				))}
			</div>
		</div>
	);
}

/** The conversation: every row of it, with the newest kept in view while the reader follows along. */
export function Timeline({ onPick }: { onPick: (text: string) => void }) {
	const conversation = useStore((state) => state.conversation);
	const loading = useStore((state) => state.loading);
	const display = useMemo(() => groupRows(conversation.rows), [conversation.rows]);
	const scrollRef = useRef<HTMLDivElement>(null);
	const follow = useRef(true);
	const [following, setFollowing] = useState(true);
	const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
		count: display.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: () => 88,
		overscan: 12,
	});
	const sessionId = conversation.sessionId;

	useEffect(() => {
		follow.current = true;
		setFollowing(true);
		let second = 0;
		const first = requestAnimationFrame(() => {
			second = requestAnimationFrame(() => {
				if (display.length > 0) virtualizer.scrollToIndex(display.length - 1, { align: "end" });
			});
		});
		return () => {
			cancelAnimationFrame(first);
			cancelAnimationFrame(second);
		};
	}, [sessionId]);

	useEffect(() => {
		if (!follow.current || display.length === 0) return;
		virtualizer.scrollToIndex(display.length - 1, { align: "end" });
	}, [conversation, display.length, virtualizer]);

	const toLatest = () => {
		follow.current = true;
		setFollowing(true);
		if (display.length > 0) virtualizer.scrollToIndex(display.length - 1, { align: "end" });
	};

	return (
		<div className="relative min-h-0 flex-1">
			<div
				ref={scrollRef}
				onScroll={() => {
					const element = scrollRef.current;
					if (element === null) return;
					const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
					const next = distance < FOLLOW_SLOP;
					if (next === follow.current) return;
					follow.current = next;
					setFollowing(next);
				}}
				className="h-full overflow-y-auto"
			>
				<div className="mx-auto w-full max-w-3xl px-4 py-4">
					{display.length === 0 ? (
						loading ? (
							<p className="flex min-h-[55vh] items-center justify-center gap-2 text-xs text-zinc-500">
								<LoaderCircle className="size-3.5 animate-spin" />
								loading the session…
							</p>
						) : (
							<EmptyState onPick={onPick} />
						)
					) : (
						<div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
							{virtualizer.getVirtualItems().map((item) => {
								const row = display[item.index];
								if (row === undefined) return null;
								return (
									<div
										key={row.id}
										data-index={item.index}
										ref={virtualizer.measureElement}
										style={{
											position: "absolute",
											top: 0,
											left: 0,
											width: "100%",
											transform: `translateY(${item.start}px)`,
										}}
										className="pb-3"
									>
										<RowView display={row} />
									</div>
								);
							})}
						</div>
					)}
				</div>
			</div>
			{following || display.length === 0 ? null : (
				<button
					type="button"
					onClick={toLatest}
					className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/95 px-3 py-1 text-xs text-zinc-200 shadow-lg hover:border-amber-500/60"
				>
					<ArrowDown className="size-3.5" />
					Jump to latest
				</button>
			)}
		</div>
	);
}

function TodoMark({ status }: { status: string }) {
	if (status === "completed") return <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-emerald-400/80" />;
	if (status === "in_progress") return <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-amber-400" />;
	return <CircleDot className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />;
}

/** The todo list the run keeps, as a strip above the composer. */
export function TodoStrip({ todos }: { todos: TodoItem[] }) {
	const [open, setOpen] = useState(false);
	if (todos.length === 0) return null;
	const done = todos.filter((todo) => todo.status === "completed").length;
	const active = todos.find((todo) => todo.status === "in_progress");
	return (
		<div className="mx-auto w-full max-w-3xl px-4 pb-2">
			<div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
				<button
					type="button"
					onClick={() => setOpen((value) => !value)}
					className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 hover:text-zinc-200"
				>
					<ListTodo className="size-3.5 shrink-0 text-zinc-500" />
					<span className="shrink-0 font-medium text-zinc-300">Todos</span>
					<span className="shrink-0 text-zinc-500">
						{done}/{todos.length}
					</span>
					{active === undefined ? null : <span className="truncate text-zinc-500">· {active.content}</span>}
				</button>
				{open ? (
					<ul className="flex flex-col gap-1 border-t border-zinc-800 px-3 py-2 text-xs">
						{todos.map((todo, index) => (
							<li key={`${index}:${todo.content}`} className="flex items-start gap-2">
								<TodoMark status={todo.status} />
								<span className={todo.status === "completed" ? "text-zinc-500 line-through" : "text-zinc-300"}>
									{todo.content}
								</span>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</div>
	);
}
